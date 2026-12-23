import { describe, expect, it } from 'vitest';
import { aplicar, casaInicial, comecarCompras, listarItens, marcarFalta, pegar } from '../../src/motor/casa.ts';
import { LIMITES, type Casa, type Escritas } from '../../src/motor/tipos.ts';
import { ErroSimples } from '../src/erros.ts';
import { criarProdutos, marcarFaltaIds, marcarTemEmCasa, quemAssina, verCasa, type Banco } from '../src/ferramentas.ts';

const EU = { uid: 'u1', email: 'victor@teste.com' };
const AGORA = 1_766_500_000_000;

/** Firestore de mentira: guarda a casa na memória e conta as gravações. */
function falso(inicial: Casa | Record<string, unknown> | null = casaInicial(EU.email, EU.uid, 'Victor')) {
  let dados = inicial as Casa | null;
  const gravacoes: Escritas[] = [];
  const banco: Banco = {
    abrir: async () => dados && { dados: structuredClone(dados), gravar: async e => { gravacoes.push(e); dados = aplicar(dados!, e); } },
  };
  return { banco, gravacoes, get casa() { return dados!; } };
}

/** Ana está no mercado com o café no carrinho. */
function casaEmCompra(): Casa {
  let c = casaInicial(EU.email, EU.uid, 'Victor');
  c = aplicar(c, marcarFalta(c, 'cafe', 'Ana', 'u2', AGORA - 5000));
  c = aplicar(c, comecarCompras('u2', AGORA - 4000, 'shibata'));
  return aplicar(c, pegar(c, 'cafe', AGORA - 1000));
}

describe('ver_casa', () => {
  it('mostra categorias e produtos, sem e-mails, uids nem membros', async () => {
    const f = falso(casaEmCompra());
    const r = await verCasa(f.banco, AGORA);
    expect(r.alguemNoMercado).toBe(true);
    expect(r.produtos.find(p => p.id === 'cafe')).toMatchObject({ falta: true, noCarrinho: true });
    expect(r.produtos.length).toBe(listarItens(f.casa).length);
    const texto = JSON.stringify(r);
    for (const segredo of [EU.email, 'u2', 'membros', 'Victor']) expect(texto).not.toContain(segredo);
    expect(f.gravacoes).toEqual([]);
  });
  it('sem casa: mensagem simples', async () => {
    await expect(verCasa(falso(null).banco, AGORA)).rejects.toThrow(ErroSimples);
  });
});

describe('marcar_falta', () => {
  it('uma gravação só, assinada por "Victor (Claude)"', async () => {
    const f = falso();
    const r = await marcarFaltaIds(f.banco, ['cafe', 'sal', 'naoexiste'], EU, AGORA);
    expect(r.mudou.length).toBe(2);
    expect(r.idsDesconhecidos).toEqual(['naoexiste']);
    expect(f.gravacoes.length).toBe(1);
    expect(f.casa.itens.cafe).toMatchObject({ falta: true, quem: 'Victor (Claude)', por: 'u1', quando: AGORA });
  });
  it('pula quem já falta e NÃO zera o carrinho de quem está comprando', async () => {
    const f = falso(casaEmCompra());
    const antes = structuredClone(f.casa.itens.cafe);
    const r = await marcarFaltaIds(f.banco, ['cafe'], EU, AGORA);
    expect(r.mudou).toEqual([]);
    expect(r.pulados[0]!.motivo).toContain('carrinho');
    expect(f.casa.itens.cafe).toEqual(antes);
    expect(f.gravacoes).toEqual([]);
  });
  it('limites: nada, 51, repetido e id torto', async () => {
    const f = falso();
    const muitos = Array.from({ length: 51 }, (_, k) => `x${k}`);
    for (const ids of [[], muitos, ['cafe', 'cafe'], ['a.b'], ['a'.repeat(41)]]) {
      await expect(marcarFaltaIds(f.banco, ids, EU, AGORA)).rejects.toThrow(ErroSimples);
    }
    expect(f.gravacoes).toEqual([]);
  });
  it('não grava em casa no formato antigo (o conector não migra)', async () => {
    const { mercados: _m, cidade: _c, ...velha } = casaInicial(EU.email, EU.uid, 'Victor');
    const f = falso({ ...velha, corredores: [], aprender: false });
    await expect(marcarFaltaIds(f.banco, ['cafe'], EU, AGORA)).rejects.toThrow(/Abra o Acabou/);
    expect(f.gravacoes).toEqual([]);
  });
});

describe('marcar_tem_em_casa', () => {
  it('tira da lista; recusa o que está no carrinho; pula o que não estava na lista', async () => {
    let c = casaEmCompra();
    c = aplicar(c, marcarFalta(c, 'sal', 'Ana', 'u2', AGORA));
    const f = falso(c);
    const r = await marcarTemEmCasa(f.banco, ['cafe', 'sal', 'alho']);
    expect(r.mudou).toEqual([f.casa.itens.sal!.nome]);
    expect(r.pulados.map(p => p.motivo)).toEqual(['está no carrinho agora; termine a compra no app', 'não estava na lista']);
    expect(f.casa.itens.cafe).toMatchObject({ falta: true, carrinho: true });
    expect(f.gravacoes.length).toBe(1);
  });
  it('se nada muda, não grava', async () => {
    const f = falso();
    await marcarTemEmCasa(f.banco, ['sal']);
    expect(f.gravacoes).toEqual([]);
  });
});

describe('criar_produtos', () => {
  it('cria já em falta, com figurinha sugerida, sem corredor, e a ordem não repete', async () => {
    const f = falso();
    const maior = Math.max(...listarItens(f.casa).map(i => i.ordem));
    const r = await criarProdutos(f.banco, [{ nome: 'creme de leite fresco' }, { nome: 'champignon', figurinha: '🍄', categoriaId: 'inventada' }], EU, AGORA);
    expect(r.criados).toEqual(['Creme de leite fresco', 'Champignon']);
    expect(f.gravacoes.length).toBe(1);
    const novos = listarItens(f.casa).filter(i => i.ordem > maior);
    expect(novos.map(i => i.ordem)).toEqual([maior + 1, maior + 2]);
    expect(novos[0]).toMatchObject({ ic: '🥛', falta: true, quem: 'Victor (Claude)', cor: {}, cat: null });
    expect(novos[1]).toMatchObject({ ic: '🍄', cat: null });
  });
  it('não duplica "Pão"/"pao": marca o que já existe', async () => {
    const f = falso();
    await criarProdutos(f.banco, [{ nome: 'Pão de teste' }], EU, AGORA);
    const total = listarItens(f.casa).length;
    const r = await criarProdutos(f.banco, [{ nome: 'pao de TESTE' }], EU, AGORA + 1);
    expect(r).toMatchObject({ criados: [], mudou: [] });
    expect(r.pulados[0]!.motivo).toBe('já estava na lista');
    expect(listarItens(f.casa).length).toBe(total);
    await marcarTemEmCasa(f.banco, [listarItens(f.casa).at(-1)!.id]);
    expect((await criarProdutos(f.banco, [{ nome: 'pao de teste' }], EU, AGORA)).mudou).toEqual(['Pão de teste']);
    await expect(criarProdutos(f.banco, [{ nome: 'Pão' }, { nome: 'pao' }], EU, AGORA)).rejects.toThrow(/repetidos/);
  });
  it('não zera o carrinho ao "criar" o que já está sendo comprado', async () => {
    const f = falso(casaEmCompra());
    await criarProdutos(f.banco, [{ nome: f.casa.itens.cafe!.nome.toUpperCase() }], EU, AGORA);
    expect(f.casa.itens.cafe!.carrinho).toBe(true);
    expect(f.gravacoes).toEqual([]);
  });
  it('nome vazio ou grande demais, e mais de 50, são recusados', async () => {
    const f = falso();
    for (const lista of [[{ nome: '  ' }], [{ nome: 'x'.repeat(LIMITES.nome + 1) }], Array.from({ length: 51 }, (_, k) => ({ nome: `n${k}` }))]) {
      await expect(criarProdutos(f.banco, lista, EU, AGORA)).rejects.toThrow(ErroSimples);
    }
    expect(f.gravacoes).toEqual([]);
  });
  it(`para nos ${LIMITES.itens} produtos e conta o que ficou de fora`, async () => {
    const c = casaInicial(EU.email, EU.uid, 'Victor');
    for (let k = Object.keys(c.itens).length; k < LIMITES.itens - 1; k++) c.itens[`z${k}`] = { ...c.itens.cafe!, nome: `Z ${k}`, ordem: k };
    const f = falso(c);
    const r = await criarProdutos(f.banco, [{ nome: 'Cabe' }, { nome: 'Não cabe' }], EU, AGORA);
    expect(r.criados).toEqual(['Cabe']);
    expect(r.pulados[0]!.nome).toBe('Não cabe');
    expect(Object.keys(f.casa.itens).length).toBe(LIMITES.itens);
  });
});

describe('quem assina', () => {
  it('usa o nome da casa, senão o do e-mail, dentro do limite', () => {
    const c = casaInicial(EU.email, EU.uid, '');
    expect(quemAssina(c, EU)).toBe('Victor (Claude)');
    c.nomes.u1 = 'N'.repeat(40);
    expect(quemAssina(c, EU).length).toBe(LIMITES.nome);
    expect(quemAssina(c, EU).endsWith(' (Claude)')).toBe(true);
  });
});
