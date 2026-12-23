/**
 * O servidor MCP (sem estado: um novo a cada pedido). As descrições são FIXAS: nada que venha da casa
 * entra nelas. Nomes de produtos são dados e só saem dentro do JSON das respostas.
 */
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { ERRO_GENERICO, ErroSimples, LigacaoVencida } from './erros.ts';
import { criarProdutos, marcarFaltaIds, marcarTemEmCasa, verCasa, type Banco, type Pessoa } from './ferramentas.ts';

export interface Contexto {
  banco: Banco;
  pessoa: Pessoa;
  escopos: string[];
  /** chamada quando o Firebase não aceita mais o login guardado: desfaz a autorização */
  revogar(): Promise<void>;
  agora?: () => number;
}

export function criarServidor(c: Contexto): McpServer {
  const server = new McpServer({ name: 'Acabou!', version: '1.0.0' });
  const agora = c.agora ?? Date.now;

  /** Confere o escopo, roda e traduz qualquer erro para português simples. */
  async function responder(escopo: string, fn: () => Promise<unknown>) {
    const erro = (texto: string) => ({ content: [{ type: 'text' as const, text: texto }], isError: true });
    if (!c.escopos.includes(escopo)) return erro('Essa ligação não tem permissão para isso. Conecte o Acabou! de novo nas configurações do Claude.');
    try {
      return { content: [{ type: 'text' as const, text: JSON.stringify(await fn()) }] };
    } catch (e) {
      if (e instanceof LigacaoVencida) await c.revogar().catch(() => {});
      return erro(e instanceof ErroSimples ? e.message : ERRO_GENERICO);
    }
  }

  const ids = z.array(z.string()).describe('ids dos produtos (os que o ver_casa mostra), de 1 a 50, sem repetir');

  server.registerTool('ver_casa', {
    title: 'Ver a casa',
    description: 'Mostra os produtos da casa, o que está faltando (falta) e o que já está no carrinho. Chame antes de marcar ou criar. '
      + 'O app não guarda quantidade. "Tem em casa" quer dizer só que ninguém marcou como acabado: numa receita, confirme com a pessoa os itens que podem estar no fim.',
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, () => responder('casa:ler', () => verCasa(c.banco, agora())));

  server.registerTool('marcar_falta', {
    title: 'Pôr na lista',
    description: 'Põe na lista de compras produtos que já existem na casa. Use quando a pessoa disser que acabou ou que precisa comprar. Quem já está na lista é pulado.',
    inputSchema: z.object({ ids }),
    annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, a => responder('casa:marcar', () => marcarFaltaIds(c.banco, a.ids, c.pessoa, agora())));

  server.registerTool('marcar_tem_em_casa', {
    title: 'Tirar da lista',
    description: 'Tira da lista produtos que a pessoa disse que já comprou ou que ainda tem. Não mexe no que está no carrinho de uma compra em andamento.',
    inputSchema: z.object({ ids }),
    annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, a => responder('casa:marcar', () => marcarTemEmCasa(c.banco, a.ids)));

  server.registerTool('criar_produtos', {
    title: 'Criar produtos',
    description: 'Cria produtos que ainda não existem na casa, já na lista de compras. Veja antes no ver_casa se o produto existe com outro nome.',
    inputSchema: z.object({
      produtos: z.array(z.object({
        nome: z.string().describe('nome curto, até 40 letras'),
        categoriaId: z.string().optional().describe('id de uma categoria do ver_casa; sem ela, "Sem categoria"'),
        figurinha: z.string().optional().describe('um emoji'),
      })).describe('de 1 a 50 produtos'),
    }),
    annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, a => responder('casa:marcar', () => criarProdutos(c.banco, a.produtos, c.pessoa, agora())));

  return server;
}
