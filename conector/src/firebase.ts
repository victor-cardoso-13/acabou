/**
 * Firebase pela API REST. O conector age como a PESSOA logada (sem conta de serviço), então quem manda
 * continua sendo o `firestore.rules`. Nada daqui vai para log: senha, token, e-mail e conteúdo da casa.
 */
import { escolherCasa } from '../../src/motor/casa.ts';
import { mensagemDeErro } from '../../src/motor/mensagens.ts';
import type { Escritas } from '../../src/motor/tipos.ts';
import { firebaseConfig } from '../../src/nuvem/config.ts';
import { ERRO_GENERICO, ErroSimples, LigacaoVencida } from './erros.ts';
import { deCampos, montarGravacao, type ValorFirestore } from './valores.ts';

const CHAVE = firebaseConfig.apiKey;
const BANCO = `projects/${firebaseConfig.projectId}/databases/(default)/documents`;

export interface Enderecos { auth: string; token: string; firestore: string }

/** Os endereços do emulador só são usados em desenvolvimento (ver `emDesenvolvimento` em index.ts). */
export function enderecos(emulador: boolean): Enderecos {
  return emulador
    ? {
      auth: 'http://127.0.0.1:9199/identitytoolkit.googleapis.com/v1',
      token: 'http://127.0.0.1:9199/securetoken.googleapis.com/v1',
      firestore: 'http://127.0.0.1:8189/v1',
    }
    : {
      auth: 'https://identitytoolkit.googleapis.com/v1',
      token: 'https://securetoken.googleapis.com/v1',
      firestore: 'https://firestore.googleapis.com/v1',
    };
}

async function chamar(url: string, init: RequestInit): Promise<{ status: number; corpo: any }> {
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(8000) });
    return { status: r.status, corpo: await r.json().catch(() => null) };
  } catch {
    throw new ErroSimples('Não consegui falar com o Acabou! agora. Tente de novo daqui a pouco.');
  }
}

const json = (corpo: unknown, token?: string): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(corpo),
});

export interface Sessao { uid: string; email: string; refresh: string; idToken: string }

/** Login com e-mail e senha. A senha só passa por aqui; não é guardada. */
export async function entrar(end: Enderecos, email: string, senha: string): Promise<Sessao> {
  const { status, corpo } = await chamar(
    `${end.auth}/accounts:signInWithPassword?key=${CHAVE}`,
    json({ email: email.trim(), password: senha, returnSecureToken: true }),
  );
  if (status !== 200) {
    const codigo = String(corpo?.error?.message ?? '');
    if (codigo.startsWith('TOO_MANY_ATTEMPTS')) throw new ErroSimples(mensagemDeErro({ code: 'auth/too-many-requests' }));
    if (status === 400) throw new ErroSimples(mensagemDeErro({ code: 'auth/invalid-credential' }));
    throw new ErroSimples(ERRO_GENERICO);
  }
  const mail = String(corpo?.email ?? '').trim().toLowerCase();
  if (!mail || !corpo?.localId || !corpo?.refreshToken || !corpo?.idToken) throw new ErroSimples(ERRO_GENERICO);
  return { uid: String(corpo.localId), email: mail, refresh: String(corpo.refreshToken), idToken: String(corpo.idToken) };
}

const RECUSAS = ['TOKEN_EXPIRED', 'USER_DISABLED', 'USER_NOT_FOUND', 'INVALID_REFRESH_TOKEN', 'INVALID_GRANT'];

/** Refresh token do Firebase → ID token novo. */
export async function renovar(end: Enderecos, refresh: string): Promise<{ idToken: string; refresh: string }> {
  const { status, corpo } = await chamar(`${end.token}/token?key=${CHAVE}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh }).toString(),
  });
  if (status === 200 && corpo?.id_token) return { idToken: String(corpo.id_token), refresh: String(corpo.refresh_token || refresh) };
  const codigo = String(corpo?.error?.message ?? '');
  if (RECUSAS.some(r => codigo.startsWith(r))) throw new LigacaoVencida();
  throw new ErroSimples(ERRO_GENERICO);
}

export interface CasaRemota {
  /** nome completo do documento: projects/…/documents/casas/{id} */
  nome: string;
  dados: Record<string, unknown>;
}

/** A casa da pessoa: a mesma consulta e a mesma escolha do app. */
export async function buscarCasa(end: Enderecos, idToken: string, email: string): Promise<CasaRemota | null> {
  const { status, corpo } = await chamar(`${end.firestore}/${BANCO}:runQuery`, json({
    structuredQuery: {
      from: [{ collectionId: 'casas' }],
      where: { fieldFilter: { field: { fieldPath: 'membros' }, op: 'ARRAY_CONTAINS', value: { stringValue: email } } },
    },
  }, idToken));
  if (status !== 200 || !Array.isArray(corpo)) throw new ErroSimples(ERRO_GENERICO);
  const casas = (corpo as { document?: { name: string; fields?: Record<string, ValorFirestore> } }[])
    .flatMap(l => (l.document ? [{ id: l.document.name.split('/').pop()!, nome: l.document.name, dados: deCampos(l.document.fields) }] : []));
  const escolhida = escolherCasa(casas, email);
  return escolhida ? { nome: escolhida.nome, dados: escolhida.dados } : null;
}

/** Grava as escritas do motor de uma vez só, e ESPERA terminar (aqui não há cache offline). */
export async function gravar(end: Enderecos, idToken: string, nomeDoDocumento: string, escritas: Escritas): Promise<void> {
  const { status } = await chamar(`${end.firestore}/${BANCO}:commit`, json({ writes: [montarGravacao(nomeDoDocumento, escritas)] }, idToken));
  if (status === 403) throw new ErroSimples(mensagemDeErro({ code: 'permission-denied' }));
  if (status !== 200) throw new ErroSimples('Não consegui gravar agora. Nada foi mudado; tente de novo daqui a pouco.');
}
