/**
 * Tradução entre o JSON comum e o formato da API REST do Firestore, e montagem da gravação.
 * A parte delicada: `updateMask` diz QUAIS campos mudam. Sem ela o documento inteiro seria substituído.
 */
import { APAGAR, type Escritas } from '../../src/motor/tipos.ts';

export type ValorFirestore =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { stringValue: string }
  | { timestampValue: string }
  | { arrayValue: { values?: ValorFirestore[] } }
  | { mapValue: { fields?: Record<string, ValorFirestore> } };

export function paraValor(v: unknown): ValorFirestore {
  if (v === null) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isSafeInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(paraValor) } };
  if (typeof v === 'object') return { mapValue: { fields: paraCampos(v as Record<string, unknown>) } };
  throw new TypeError(`valor que o Firestore não guarda: ${typeof v}`);
}

export function paraCampos(objeto: Record<string, unknown>): Record<string, ValorFirestore> {
  return Object.fromEntries(Object.entries(objeto).map(([k, v]) => [k, paraValor(v)]));
}

export function deValor(v: ValorFirestore): unknown {
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values ?? []).map(deValor);
  if ('mapValue' in v) return deCampos(v.mapValue.fields);
  return null;
}

export function deCampos(campos: Record<string, ValorFirestore> | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(campos ?? {}).map(([k, v]) => [k, deValor(v)]));
}

/** 'itens.cafe.falta' → '`itens`.`cafe`.`falta`' (entre crases, um id que começa com número também vale). */
export function caminhoFirestore(caminho: string): string {
  return caminho.split('.').map(p => '`' + p.replace(/\\/g, '\\\\').replace(/`/g, '\\`') + '`').join('.');
}

/**
 * Uma gravação do `documents:commit`: só os caminhos das escritas (os apagados entram na máscara e ficam
 * de fora dos campos) e só se o documento já existir.
 */
export function montarGravacao(nomeDoDocumento: string, escritas: Escritas) {
  const arvore: Record<string, unknown> = {};
  for (const [caminho, valor] of Object.entries(escritas)) {
    if (valor === APAGAR) continue;
    const partes = caminho.split('.');
    let alvo = arvore;
    for (const p of partes.slice(0, -1)) alvo = (alvo[p] ??= {}) as Record<string, unknown>;
    alvo[partes[partes.length - 1]!] = valor;
  }
  return {
    update: { name: nomeDoDocumento, fields: paraCampos(arvore) },
    updateMask: { fieldPaths: Object.keys(escritas).map(caminhoFirestore) },
    currentDocument: { exists: true },
  };
}
