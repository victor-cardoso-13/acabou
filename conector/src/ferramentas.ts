/**
 * As 4 ferramentas do Claude. Só usam o motor do app (nenhuma regra é copiada) e um "banco" de 2 métodos,
 * para os testes rodarem sem internet. Cada chamada faz NO MÁXIMO uma gravação.
 */
import {
  achar, alguemNoMercado, aplicar, criarProduto, jaTemMercados, lerCasa, limparFigurinha, listarItens, marcarFalta,
  nomeDoEmail, tirarFalta,
} from '../../src/motor/casa.ts';
import { normalizarNome } from '../../src/motor/busca.ts';
import { sugerirEmoji } from '../../src/motor/emoji.ts';
import { LIMITES, type Casa, type Escritas } from '../../src/motor/tipos.ts';
import { ErroSimples } from './erros.ts';

export const MAXIMO_POR_CHAMADA = 50;
const SUFIXO = ' (Claude)';

export interface Banco {
  /** a casa da pessoa (crua, como veio da nuvem) ou null se ela não está em nenhuma */
  abrir(): Promise<{ dados: unknown; gravar(escritas: Escritas): Promise<void> } | null>;
}
export interface Pessoa { uid: string; email: string }

async function abrir(banco: Banco) {
  const aberta = await banco.abrir();
  if (!aberta) throw new ErroSimples('Essa conta não está em nenhuma casa. Abra o Acabou! e crie ou entre numa casa primeiro.');
  return aberta;
}

/** Para gravar, a casa precisa estar no formato atual. O conector nunca faz a migração. */
async function abrirParaGravar(banco: Banco) {
  const aberta = await abrir(banco);
  if (!jaTemMercados(aberta.dados)) throw new ErroSimples('Abra o Acabou! no celular uma vez (ele atualiza a casa) e peça de novo.');
  return { ...aberta, casa: lerCasa(aberta.dados) };
}

/** "Ana (Claude)", dentro do limite de nome do app. */
export function quemAssina(casa: Casa, p: Pessoa): string {
  const nome = casa.nomes[p.uid] || nomeDoEmail(p.email);
  return nome.slice(0, LIMITES.nome - SUFIXO.length).trim() + SUFIXO;
}

function conferirQuantidade(lista: unknown[]): void {
  if (!Array.isArray(lista) || lista.length < 1 || lista.length > MAXIMO_POR_CHAMADA) {
    throw new ErroSimples(`Mande de 1 a ${MAXIMO_POR_CHAMADA} produtos por vez.`);
  }
}

function conferirIds(ids: string[]): void {
  conferirQuantidade(ids);
  if (!ids.every(id => typeof id === 'string' && /^[A-Za-z0-9]{1,40}$/.test(id))) throw new ErroSimples('Há um id inválido. Use os ids que o ver_casa mostra.');
  if (new Set(ids).size !== ids.length) throw new ErroSimples('Há ids repetidos. Mande cada produto uma vez só.');
}

export async function verCasa(banco: Banco, agora: number) {
  const casa = lerCasa((await abrir(banco)).dados);
  return {
    categorias: casa.categorias.map(c => ({ id: c.id, nome: c.nome })),
    produtos: listarItens(casa).map(i => ({
      id: i.id, nome: i.nome,
      categoria: i.cat && achar(casa, { tipo: 'categorias' }, i.cat) ? i.cat : null,
      falta: i.falta, noCarrinho: i.falta && i.carrinho,
    })),
    alguemNoMercado: alguemNoMercado(casa, agora),
  };
}

export interface Resposta {
  mudou: string[];
  criados: string[];
  pulados: { nome: string; motivo: string }[];
  idsDesconhecidos: string[];
}
const vazia = (): Resposta => ({ mudou: [], criados: [], pulados: [], idsDesconhecidos: [] });

/** Junta as escritas e aplica na cópia local, para a próxima decisão já enxergar a anterior. */
function acumulador(inicial: Casa) {
  let casa = inicial;
  const escritas: Escritas = {};
  return {
    get casa() { return casa; },
    somar(e: Escritas) { Object.assign(escritas, e); casa = aplicar(casa, e); },
    async gravarEm(gravar: (e: Escritas) => Promise<void>) { if (Object.keys(escritas).length) await gravar(escritas); },
  };
}

/** Marca "falta", pulando quem já está: remarcar zeraria o carrinho de quem está comprando. */
function marcarUm(a: ReturnType<typeof acumulador>, id: string, r: Resposta, p: Pessoa, agora: number): void {
  const i = a.casa.itens[id];
  if (!i) { r.idsDesconhecidos.push(id); return; }
  if (i.falta) {
    r.pulados.push({ nome: i.nome, motivo: i.carrinho ? 'já está na lista, e no carrinho de quem está comprando' : 'já estava na lista' });
    return;
  }
  a.somar(marcarFalta(a.casa, id, quemAssina(a.casa, p), p.uid, agora));
  r.mudou.push(i.nome);
}

export async function marcarFaltaIds(banco: Banco, ids: string[], p: Pessoa, agora: number): Promise<Resposta> {
  conferirIds(ids);
  const { casa, gravar } = await abrirParaGravar(banco);
  const a = acumulador(casa), r = vazia();
  for (const id of ids) marcarUm(a, id, r, p, agora);
  await a.gravarEm(gravar);
  return r;
}

export async function marcarTemEmCasa(banco: Banco, ids: string[]): Promise<Resposta> {
  conferirIds(ids);
  const { casa, gravar } = await abrirParaGravar(banco);
  const a = acumulador(casa), r = vazia();
  for (const id of ids) {
    const i = a.casa.itens[id];
    if (!i) r.idsDesconhecidos.push(id);
    else if (!i.falta) r.pulados.push({ nome: i.nome, motivo: 'não estava na lista' });
    else if (i.carrinho) r.pulados.push({ nome: i.nome, motivo: 'está no carrinho agora; termine a compra no app' });
    else { a.somar(tirarFalta(a.casa, id)); r.mudou.push(i.nome); }
  }
  await a.gravarEm(gravar);
  return r;
}

export interface ProdutoNovo { nome: string; categoriaId?: string; figurinha?: string }

export async function criarProdutos(banco: Banco, produtos: ProdutoNovo[], p: Pessoa, agora: number): Promise<Resposta> {
  conferirQuantidade(produtos);
  const nomes = produtos.map(x => String(x?.nome ?? '').replace(/\s+/g, ' ').trim());
  if (nomes.some(n => !n || n.length > LIMITES.nome)) throw new ErroSimples(`Cada produto precisa de um nome de até ${LIMITES.nome} letras.`);
  if (new Set(nomes.map(normalizarNome)).size !== nomes.length) throw new ErroSimples('Há nomes repetidos. Mande cada produto uma vez só.');

  const { casa, gravar } = await abrirParaGravar(banco);
  const a = acumulador(casa), r = vazia();
  produtos.forEach((produto, k) => {
    const nome = nomes[k]!;
    const existente = listarItens(a.casa).find(i => normalizarNome(i.nome) === normalizarNome(nome));
    if (existente) { marcarUm(a, existente.id, r, p, agora); return; }
    if (Object.keys(a.casa.itens).length >= LIMITES.itens) {
      r.pulados.push({ nome, motivo: `a casa já tem o máximo de ${LIMITES.itens} produtos` });
      return;
    }
    // figurinha grande demais não é cortada (cortar parte um emoji ao meio): sugere outra
    const dada = String(produto.figurinha ?? '').trim();
    const ic = dada && dada.length <= LIMITES.figurinha ? limparFigurinha(dada) : sugerirEmoji(nome, listarItens(a.casa));
    const { id, escritas } = criarProduto(
      a.casa, { nome, ic, cat: produto.categoriaId ?? null, cor: {} }, true, quemAssina(a.casa, p), p.uid, agora,
    );
    a.somar(escritas);
    r.criados.push(a.casa.itens[id]!.nome);
  });
  await a.gravarEm(gravar);
  return r;
}
