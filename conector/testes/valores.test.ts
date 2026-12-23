import { describe, expect, it } from 'vitest';
import { casaInicial, marcarFalta } from '../../src/motor/casa.ts';
import { APAGAR } from '../../src/motor/tipos.ts';
import { caminhoFirestore, deCampos, montarGravacao, paraCampos } from '../src/valores.ts';

describe('Firestore ↔ JSON', () => {
  it('ida e volta de uma casa inteira', () => {
    const casa = casaInicial('ana@teste.com', 'u1', 'Ana');
    expect(deCampos(paraCampos(casa as unknown as Record<string, unknown>))).toEqual(casa);
  });
  it('inteiro vai como texto em integerValue; quebrado vai em doubleValue', () => {
    expect(paraCampos({ a: 1766500000000, b: 1.5, c: null, d: [], e: {} })).toEqual({
      a: { integerValue: '1766500000000' }, b: { doubleValue: 1.5 }, c: { nullValue: null },
      d: { arrayValue: { values: [] } }, e: { mapValue: { fields: {} } },
    });
    expect(deCampos({ v: { arrayValue: {} }, m: { mapValue: {} }, t: { timestampValue: '2026-12-23T00:00:00Z' } }))
      .toEqual({ v: [], m: {}, t: '2026-12-23T00:00:00Z' });
  });
});

describe('a gravação', () => {
  it('cada parte do caminho entre crases', () => {
    expect(caminhoFirestore('itens.cafe.falta')).toBe('`itens`.`cafe`.`falta`');
    expect(caminhoFirestore('itens.1a`b')).toBe('`itens`.`1a\\`b`');
  });
  it('a máscara tem só os caminhos das escritas, e o documento precisa existir', () => {
    const casa = casaInicial('ana@teste.com', 'u1', 'Ana');
    const escritas = marcarFalta(casa, 'cafe', 'Ana (Claude)', 'u1', 123);
    const g = montarGravacao('projects/p/documents/casas/x', escritas);
    expect(g.updateMask.fieldPaths).toEqual(Object.keys(escritas).map(caminhoFirestore));
    expect(g.currentDocument).toEqual({ exists: true });
    expect(Object.keys(g.update.fields)).toEqual(['itens']);
    expect(deCampos(g.update.fields)).toEqual({ itens: { cafe: { falta: true, quem: 'Ana (Claude)', por: 'u1', quando: 123, carrinho: false, pegouEm: 0, semEstoque: false } } });
  });
  it('campo apagado entra na máscara e fica fora dos campos', () => {
    const g = montarGravacao('d', { 'noMercado.u1': APAGAR, 'itens.a.falta': false });
    expect(g.updateMask.fieldPaths).toEqual(['`noMercado`.`u1`', '`itens`.`a`.`falta`']);
    expect(deCampos(g.update.fields)).toEqual({ itens: { a: { falta: false } } });
  });
});
