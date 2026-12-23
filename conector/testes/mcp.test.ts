/** O nosso servidor MCP conversando com o cliente OFICIAL (o mesmo comportamento que o Claude segue). */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { aplicar, casaInicial } from '../../src/motor/casa.ts';
import { atenderMcp, type Contexto } from '../src/mcp.ts';
import { LigacaoVencida } from '../src/erros.ts';

const URL_MCP = 'https://acabou.exemplo.workers.dev/mcp';

function contexto(mudancas: Partial<Contexto> = {}) {
  let casa = casaInicial('victor@teste.com', 'u1', 'Victor');
  const c: Contexto = {
    banco: { abrir: async () => ({ dados: casa, gravar: async e => { casa = aplicar(casa, e); } }) },
    pessoa: { uid: 'u1', email: 'victor@teste.com' },
    escopos: ['casa:ler', 'casa:marcar'],
    revogar: async () => {},
    ...mudancas,
  };
  return { c, get casa() { return casa; } };
}

async function cliente(c: Contexto, modo: 'auto' | 'legacy') {
  const respostas: number[] = [];
  const cli = new Client({ name: 'teste', version: '1' }, { versionNegotiation: { mode: modo } });
  await cli.connect(new StreamableHTTPClientTransport(new URL(URL_MCP), {
    fetch: async (url, init) => { const r = await atenderMcp(new Request(url, init), c); respostas.push(r.status); return r; },
  }));
  return { cli, respostas };
}

const textoDe = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;

describe.each(['auto', 'legacy'] as const)('cliente oficial, modo %s', modo => {
  it('conecta, lista as 4 ferramentas e chama cada uma', async () => {
    const f = contexto();
    const { cli, respostas } = await cliente(f.c, modo);
    expect(cli.getNegotiatedProtocolVersion()).toBe(modo === 'auto' ? '2026-07-28' : '2025-11-25');
    const { tools } = await cli.listTools();
    expect(tools.map(t => t.name)).toEqual(['ver_casa', 'marcar_falta', 'marcar_tem_em_casa', 'criar_produtos']);
    expect(JSON.parse(textoDe(await cli.callTool({ name: 'ver_casa', arguments: {} }))).produtos.length).toBeGreaterThan(100);
    await cli.callTool({ name: 'marcar_falta', arguments: { ids: ['cafe'] } });
    expect(f.casa.itens.cafe!.falta).toBe(true);
    await cli.callTool({ name: 'marcar_tem_em_casa', arguments: { ids: ['cafe'] } });
    expect(f.casa.itens.cafe!.falta).toBe(false);
    const r = await cli.callTool({ name: 'criar_produtos', arguments: { produtos: [{ nome: 'champignon' }] } });
    expect(textoDe(r)).toContain('Champignon');
    expect(respostas.every(s => s < 300 || s === 405)).toBe(true);
    await cli.close();
  });
});

describe('erros e portas fechadas', () => {
  it('argumentos errados viram mensagem em português, com isError', async () => {
    const { cli } = await cliente(contexto().c, 'auto');
    for (const [name, args] of [['marcar_falta', {}], ['marcar_falta', { ids: 'cafe' }], ['criar_produtos', { produtos: 1 }]] as const) {
      const r = await cli.callTool({ name, arguments: args });
      expect(r.isError).toBe(true);
      expect(textoDe(r)).toContain('Mande de 1 a 50');
    }
  });
  it('sem o escopo de marcar, só lê', async () => {
    const f = contexto({ escopos: ['casa:ler'] });
    const { cli } = await cliente(f.c, 'auto');
    expect((await cli.callTool({ name: 'marcar_falta', arguments: { ids: ['cafe'] } })).isError).toBe(true);
    expect(f.casa.itens.cafe!.falta).toBe(false);
  });
  it('login vencido revoga', async () => {
    let revogou = false;
    const { cli } = await cliente(contexto({ banco: { abrir: async () => { throw new LigacaoVencida(); } }, revogar: async () => { revogou = true; } }).c, 'legacy');
    expect(textoDe(await cli.callTool({ name: 'ver_casa', arguments: {} }))).toContain('venceu');
    expect(revogou).toBe(true);
  });
  it('outro site, GET, lixo e método desconhecido', async () => {
    const { c } = contexto();
    const pedir = (init: RequestInit) => atenderMcp(new Request(URL_MCP, init), c);
    const corpo = (o: unknown) => ({ method: 'POST', body: JSON.stringify(o) });
    expect((await pedir({ ...corpo({ jsonrpc: '2.0', id: 1, method: 'ping' }), headers: { Origin: 'https://mal.exemplo.com' } })).status).toBe(403);
    expect((await pedir({ method: 'GET' })).status).toBe(405);
    expect((await pedir({ method: 'POST', body: 'x' })).status).toBe(400);
    expect((await pedir(corpo([{ jsonrpc: '2.0', id: 1, method: 'ping' }]))).status).toBe(400);
    expect((await pedir(corpo({ jsonrpc: '2.0', method: 'notifications/initialized' }))).status).toBe(202);
    expect(await (await pedir(corpo({ jsonrpc: '2.0', id: 2, method: 'resources/list' }))).json()).toMatchObject({ error: { code: -32601 } });
  });
});
