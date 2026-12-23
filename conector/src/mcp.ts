/**
 * O servidor MCP, escrito à mão: sem estado, só ferramentas, só o que o Acabou! usa. Substitui o pacote
 * `agents` + SDK + zod, que passavam do limite de processamento do plano grátis (10 ms por pedido).
 * Atende as duas gerações do protocolo (Streamable HTTP):
 *  - a antiga (começa com `initialize`; 2025-11-25 e anteriores);
 *  - a 2026-07-28 (cada pedido traz a versão em `params._meta`; há `server/discover`).
 * Respostas sempre em JSON. As descrições são FIXAS: nada que venha da casa entra nelas; nomes de
 * produtos são dados e só saem dentro do JSON das respostas.
 */
import { ERRO_GENERICO, ErroSimples, LigacaoVencida } from './erros.ts';
import {
  criarProdutos, marcarFaltaIds, marcarTemEmCasa, verCasa, type Banco, type Pessoa, type ProdutoNovo,
} from './ferramentas.ts';

export interface Contexto {
  banco: Banco;
  pessoa: Pessoa;
  escopos: string[];
  /** chamada quando o Firebase não aceita mais o login guardado: desfaz a autorização */
  revogar(): Promise<void>;
  agora?: () => number;
}

const NOVA = '2026-07-28';
const ANTIGAS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const SERVIDOR = { name: 'Acabou!', version: '1.0.0' };
const MAXIMO_DO_PEDIDO = 100_000;

const texto = { type: 'string' };
const esquema = (propriedades: Record<string, unknown> = {}, obrigatorias: string[] = []) =>
  ({ type: 'object', properties: propriedades, ...(obrigatorias.length ? { required: obrigatorias } : {}) });
const ids = { type: 'array', items: texto, description: 'ids dos produtos (os que o ver_casa mostra), de 1 a 50, sem repetir' };
const grava = { destructiveHint: false, idempotentHint: true, openWorldHint: false };

interface Ferramenta {
  name: string;
  title: string;
  description: string;
  inputSchema: object;
  annotations: object;
  escopo: string;
  rodar(c: Contexto, args: Record<string, unknown>, agora: number): Promise<unknown>;
}

const FERRAMENTAS: Ferramenta[] = [
  {
    name: 'ver_casa', title: 'Ver a casa', escopo: 'casa:ler',
    description: 'Mostra os produtos da casa, o que está faltando (falta) e o que já está no carrinho. Chame antes de marcar ou criar. '
      + 'O app não guarda quantidade. "Tem em casa" quer dizer só que ninguém marcou como acabado: numa receita, confirme com a pessoa os itens que podem estar no fim.',
    inputSchema: esquema(),
    annotations: { readOnlyHint: true, openWorldHint: false },
    rodar: (c, _a, agora) => verCasa(c.banco, agora),
  },
  {
    name: 'marcar_falta', title: 'Pôr na lista', escopo: 'casa:marcar',
    description: 'Põe na lista de compras produtos que já existem na casa. Use quando a pessoa disser que acabou ou que precisa comprar. Quem já está na lista é pulado.',
    inputSchema: esquema({ ids }, ['ids']),
    annotations: grava,
    rodar: (c, a, agora) => marcarFaltaIds(c.banco, a.ids as string[], c.pessoa, agora),
  },
  {
    name: 'marcar_tem_em_casa', title: 'Tirar da lista', escopo: 'casa:marcar',
    description: 'Tira da lista produtos que a pessoa disse que já comprou ou que ainda tem. Não mexe no que está no carrinho de uma compra em andamento.',
    inputSchema: esquema({ ids }, ['ids']),
    annotations: grava,
    rodar: (c, a) => marcarTemEmCasa(c.banco, a.ids as string[]),
  },
  {
    name: 'criar_produtos', title: 'Criar produtos', escopo: 'casa:marcar',
    description: 'Cria produtos que ainda não existem na casa, já na lista de compras. Veja antes no ver_casa se o produto existe com outro nome.',
    inputSchema: esquema({
      produtos: {
        type: 'array', description: 'de 1 a 50 produtos',
        items: esquema({
          nome: { ...texto, description: 'nome curto, até 40 letras' },
          categoriaId: { ...texto, description: 'id de uma categoria do ver_casa; sem ela, "Sem categoria"' },
          figurinha: { ...texto, description: 'um emoji' },
        }, ['nome']),
      },
    }, ['produtos']),
    annotations: grava,
    rodar: (c, a, agora) => criarProdutos(c.banco, a.produtos as ProdutoNovo[], c.pessoa, agora),
  },
];

const LISTA = FERRAMENTAS.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations }));

/** Confere o escopo, roda e traduz qualquer erro para português simples. */
async function chamar(c: Contexto, f: Ferramenta, args: Record<string, unknown>) {
  const erro = (t: string) => ({ content: [{ type: 'text', text: t }], isError: true });
  if (!c.escopos.includes(f.escopo)) return erro('Essa ligação não tem permissão para isso. Conecte o Acabou! de novo nas configurações do Claude.');
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await f.rodar(c, args, (c.agora ?? Date.now)())) }] };
  } catch (e) {
    if (e instanceof LigacaoVencida) await c.revogar().catch(() => {});
    return erro(e instanceof ErroSimples ? e.message : ERRO_GENERICO);
  }
}

type Id = string | number | null;
const objeto = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const json = (corpo: unknown, status = 200) => Response.json(corpo, { status });
const falha = (id: Id, code: number, message: string, status = 200, data?: unknown) =>
  json({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } }, status);

export async function atenderMcp(request: Request, c: Contexto): Promise<Response> {
  // navegador de outro site não conversa com o conector (o Claude chama de servidor, sem Origin)
  const origem = request.headers.get('Origin');
  if (origem && origem !== 'https://claude.ai' && origem !== new URL(request.url).origin) return new Response(null, { status: 403 });
  // sem sessão e sem avisos do servidor: só POST
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });

  const cru = await request.text();
  if (cru.length > MAXIMO_DO_PEDIDO) return falha(null, -32600, 'Invalid Request', 413);
  let pedido: unknown;
  try { pedido = JSON.parse(cru); } catch { return falha(null, -32700, 'Parse error', 400); }
  const { jsonrpc, method, id } = objeto(pedido) as { jsonrpc?: unknown; method?: unknown; id?: unknown };
  if (jsonrpc !== '2.0' || typeof method !== 'string') return falha(null, -32600, 'Invalid Request', 400);
  if (id === undefined) return new Response(null, { status: 202 }); // aviso (notification): nada a responder
  if (typeof id !== 'string' && typeof id !== 'number') return falha(null, -32600, 'Invalid Request', 400);

  const params = objeto(objeto(pedido).params);
  const versao = objeto(params._meta)['io.modelcontextprotocol/protocolVersion'];
  const nova = typeof versao === 'string';
  const cabecalho = request.headers.get('MCP-Protocol-Version');

  if (nova) {
    if (versao !== NOVA) return falha(id, -32022, 'Unsupported protocol version', 400, { supported: [NOVA], requested: versao });
    // os cabeçalhos precisam repetir o que está no corpo
    if (cabecalho !== versao || request.headers.get('Mcp-Method') !== method
      || (method === 'tools/call' && request.headers.get('Mcp-Name') !== params.name)) return falha(id, -32020, 'Header mismatch', 400);
  } else if (method !== 'initialize' && cabecalho && !ANTIGAS.includes(cabecalho)) {
    return falha(id, -32600, 'Unsupported protocol version', 400);
  }

  const resultado = (r: Record<string, unknown>) => json({ jsonrpc: '2.0', id, result: nova ? { resultType: 'complete', ...r } : r });
  const validade = nova ? { ttlMs: 300_000, cacheScope: 'private' } : {};

  switch (method) {
    case 'initialize': {
      if (nova) break;
      const pedida = String(params.protocolVersion);
      return resultado({ protocolVersion: ANTIGAS.includes(pedida) ? pedida : ANTIGAS[0], capabilities: { tools: {} }, serverInfo: SERVIDOR });
    }
    case 'server/discover':
      if (!nova) break;
      return resultado({ supportedVersions: [NOVA], capabilities: { tools: {} }, _meta: { 'io.modelcontextprotocol/serverInfo': SERVIDOR }, ...validade });
    case 'ping':
      return resultado({});
    case 'tools/list':
      return resultado({ tools: LISTA, ...validade });
    case 'tools/call': {
      const f = FERRAMENTAS.find(x => x.name === params.name);
      if (!f) return falha(id, -32602, 'Unknown tool');
      return resultado(await chamar(c, f, objeto(params.arguments)));
    }
  }
  return falha(id, -32601, 'Method not found', nova ? 404 : 200);
}
