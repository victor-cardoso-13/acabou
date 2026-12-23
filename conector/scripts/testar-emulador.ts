// Teste de ponta a ponta do conector contra o emulador: login OAuth → token → as 4 ferramentas.
// Pré-requisito: emulador (Auth 9199, Firestore 8189, com as regras de verdade) e `npm run dev` (porta 8787).
// Uso: node scripts/testar-emulador.ts
import { createHash, randomBytes } from 'node:crypto';
import { aplicar, casaInicial, comecarCompras, marcarFalta, pegar } from '../../src/motor/casa.ts';
import { deCampos, paraCampos, montarGravacao } from '../src/valores.ts';

const BASE = process.env.CONECTOR ?? 'http://127.0.0.1:8787';
const AUTH = 'http://127.0.0.1:9199/identitytoolkit.googleapis.com/v1';
const DOCS = 'http://127.0.0.1:8189/v1/projects/jogos-sem-anuncio/databases/(default)/documents';
const RETORNO = 'https://claude.ai/api/mcp/auth_callback';
const dono = { Authorization: 'Bearer owner' }; // no emulador, passa por cima das regras (só para preparar e conferir)

let falhas = 0;
const ok = (rotulo: string, v: unknown, extra: unknown = '') => {
  if (!v) falhas++;
  console.log(v ? 'OK    ' : 'FALHOU', rotulo, v ? '' : JSON.stringify(extra)?.slice(0, 500));
};

const post = (url: string, corpo: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(corpo), redirect: 'manual' });
const formulario = (url: string, campos: Record<string, string>, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(campos), redirect: 'manual' });

/* ---------- contas e casas ---------- */

const suf = Date.now().toString(36);
async function criarConta(nome: string) {
  const email = `${nome.toLowerCase()}${suf}@teste.com`;
  const r = await (await post(`${AUTH}/accounts:signUp?key=teste`, { email, password: 'senha123', returnSecureToken: true })).json() as { localId: string; idToken: string };
  return { nome, email, uid: r.localId, idToken: r.idToken };
}
type Conta = Awaited<ReturnType<typeof criarConta>>;

async function criarCasa(c: Conta) {
  const id = `casa${c.nome}${suf}`;
  await post(`${DOCS}/casas?documentId=${id}`, { fields: paraCampos(casaInicial(c.email, c.uid, c.nome) as never) }, dono);
  return id;
}
async function lerDoc(id: string) {
  const r = await (await fetch(`${DOCS}/casas/${id}`, { headers: dono })).json() as { fields: never };
  return deCampos(r.fields) as ReturnType<typeof casaInicial>;
}
async function gravarComoDono(id: string, escritas: Record<string, unknown>) {
  const nome = `projects/jogos-sem-anuncio/databases/(default)/documents/casas/${id}`;
  const r = await post(`${DOCS}:commit`, { writes: [montarGravacao(nome, escritas)] }, dono);
  if (!r.ok) throw new Error(await r.text());
}

/* ---------- OAuth ---------- */

const registrar = (redirect: string) => post(`${BASE}/oauth/register`, {
  client_name: 'Claude (teste)', redirect_uris: [redirect], token_endpoint_auth_method: 'none',
  grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
});

function pedido(clientId: string, redirect = RETORNO) {
  const verificador = randomBytes(32).toString('base64url');
  const url = `${BASE}/authorize?` + new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: redirect, state: 'estado1',
    code_challenge: createHash('sha256').update(verificador).digest('base64url'), code_challenge_method: 'S256',
    scope: 'casa:ler casa:marcar offline_access', resource: `${BASE}/mcp`,
  });
  return { url, verificador };
}
async function abrirTela(url: string) {
  const r = await fetch(url, { redirect: 'manual' });
  const html = await r.text();
  const cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  return { r, html, cookie, handle: /name="handle" value="([^"]+)"/.exec(html)?.[1] ?? '' };
}
const enviar = (t: { cookie: string; handle: string }, email: string, senha: string, decisao = 'permitir') =>
  formulario(`${BASE}/authorize`, { handle: t.handle, email, senha, decisao }, { Cookie: t.cookie });

async function ligar(clientId: string, c: Conta) {
  const p = pedido(clientId);
  const tela = await abrirTela(p.url);
  const r = await enviar(tela, c.email, 'senha123');
  const destino = new URL(r.headers.get('location') ?? 'http://x/');
  const t = await (await formulario(`${BASE}/oauth/token`, {
    grant_type: 'authorization_code', code: destino.searchParams.get('code') ?? '', redirect_uri: RETORNO,
    client_id: clientId, code_verifier: p.verificador, resource: `${BASE}/mcp`,
  })).json() as { access_token: string; refresh_token: string; scope: string };
  return { ...t, destino };
}

/* ---------- MCP ---------- */

let numero = 0;
async function rpc(token: string | null, method: string, params: unknown) {
  const r = await post(`${BASE}/mcp`, { jsonrpc: '2.0', id: ++numero, method, params }, {
    Accept: 'application/json, text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}),
  });
  const texto = await r.text();
  const linha = texto.startsWith('{') ? texto : texto.split('\n').find(l => l.startsWith('data:'))?.slice(5);
  return { status: r.status, headers: r.headers, corpo: linha ? JSON.parse(linha) : texto };
}
async function ferramenta(token: string, name: string, args: unknown) {
  const r = await rpc(token, 'tools/call', { name, arguments: args });
  const texto: string = r.corpo?.result?.content?.[0]?.text ?? '';
  const erro = r.corpo?.result?.isError === true || r.status !== 200;
  return { status: r.status, erro, texto, dados: !erro && texto ? JSON.parse(texto) : null };
}

/* ---------- roteiro ---------- */

console.log('--- porta fechada e descoberta ---');
const semToken = await rpc(null, 'tools/list', {});
ok('sem token: 401 com o caminho da descoberta', semToken.status === 401 && semToken.headers.get('www-authenticate')?.includes('resource_metadata='), semToken.headers.get('www-authenticate'));
ok('token inventado: 401', (await rpc('a:b:c', 'tools/list', {})).status === 401);
const meta = await (await fetch(`${BASE}/.well-known/oauth-authorization-server`)).json() as Record<string, unknown>;
ok('anuncia PKCE S256, cadastro, CIMD, cliente público e offline_access',
  String(meta.code_challenge_methods_supported) === 'S256' && !!meta.registration_endpoint && meta.client_id_metadata_document_supported === true
  && (meta.token_endpoint_auth_methods_supported as string[]).includes('none') && (meta.scopes_supported as string[]).includes('offline_access'), meta);
const recurso = await (await fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`)).json() as Record<string, unknown>;
ok('o recurso é o próprio /mcp', recurso.resource === `${BASE}/mcp`, recurso);

console.log('--- quem pode receber o acesso ---');
ok('cadastro com redirect de outro site é recusado', (await registrar('https://mal.exemplo.com/volta')).status === 400);
const { client_id } = await (await registrar(RETORNO)).json() as { client_id: string };
ok('cadastro com o redirect do Claude é aceito', !!client_id);
for (const ruim of ['https://mal.exemplo.com/volta', 'https://claude.ai/outro', 'https://claude.ai.mal.com/api/mcp/auth_callback']) {
  const r = await fetch(pedido(client_id, ruim).url, { redirect: 'manual' });
  ok(`/authorize recusa ${ruim} sem redirecionar`, r.status === 400 && !r.headers.get('location'), r.status);
}

console.log('--- login ---');
const A = await criarConta('Ana'), B = await criarConta('Bia'), S = await criarConta('Semcasa');
const casaA = await criarCasa(A), casaB = await criarCasa(B);
let tela = await abrirTela(pedido(client_id).url);
const csp = tela.r.headers.get('content-security-policy') ?? '';
ok('tela abre, sem script, com os cabeçalhos fechados', tela.r.status === 200 && !!tela.handle && !tela.html.includes('<script')
  && csp.includes("default-src 'none'") && csp.includes("frame-ancestors 'none'") && tela.r.headers.get('referrer-policy') === 'no-referrer'
  && tela.r.headers.get('cache-control') === 'no-store', csp);
let r = await enviar({ ...tela, cookie: '' }, A.email, 'senha123');
ok('POST sem o cookie (outro site) é recusado', r.status === 400 && !r.headers.get('location'), r.status);
r = await enviar(tela, A.email, 'errada');
let html = await r.text();
ok('senha errada: mensagem simples e tela de novo', r.status === 401 && html.includes('E-mail ou senha incorretos.'), r.status);
r = await enviar({ cookie: r.headers.getSetCookie().map(c => c.split(';')[0]).join('; '), handle: /name="handle" value="([^"]+)"/.exec(html)?.[1] ?? '' }, A.email, 'senha123');
ok('da tela de erro, a senha certa liga', r.status === 302 && r.headers.get('location')?.startsWith(RETORNO + '?code='), r.status);
tela = await abrirTela(pedido(client_id).url);
html = await (await enviar(tela, `ninguem${suf}@teste.com`, 'x')).text();
ok('e-mail que não existe: a MESMA mensagem', html.includes('E-mail ou senha incorretos.'));
tela = await abrirTela(pedido(client_id).url);
r = await enviar(tela, S.email, 'senha123');
html = await r.text();
ok('conta sem casa não conclui', r.status === 401 && html.includes('crie ou entre numa casa primeiro'), r.status);
tela = await abrirTela(pedido(client_id).url);
r = await enviar(tela, '', '', 'cancelar');
ok('Cancelar volta ao Claude com access_denied', r.status === 302 && r.headers.get('location')?.includes('error=access_denied'), r.status);

console.log('--- token e ferramentas ---');
const a = await ligar(client_id, A), b = await ligar(client_id, B);
ok('A recebe token e refresh token', a.access_token && a.refresh_token, a);
const init = await rpc(a.access_token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
ok('initialize responde', init.corpo?.result?.serverInfo?.name === 'Acabou!', init.corpo);
const lista = (await rpc(a.access_token, 'tools/list', {})).corpo.result.tools;
ok('as 4 ferramentas, com as marcas certas', lista.map((t: any) => t.name).join() === 'ver_casa,marcar_falta,marcar_tem_em_casa,criar_produtos'
  && lista[0].annotations.readOnlyHint === true && lista.slice(1).every((t: any) => t.annotations.destructiveHint === false), lista);

const antes = await lerDoc(casaA), bAntes = await lerDoc(casaB);
const vista = await ferramenta(a.access_token, 'ver_casa', {});
ok('ver_casa mostra os produtos, sem e-mail nem uid', vista.dados?.produtos.length > 100 && !vista.texto.includes(A.email) && !vista.texto.includes(A.uid), vista.texto.slice(0, 200));

const m = await ferramenta(a.access_token, 'marcar_falta', { ids: ['cafe'] });
let doc = await lerDoc(casaA);
ok('marcar_falta grava, assinado "Ana (Claude)"', m.dados?.mudou.length === 1 && doc.itens.cafe!.falta && doc.itens.cafe!.quem === 'Ana (Claude)' && doc.itens.cafe!.por === A.uid, m.texto);
const semCafe = (d: typeof doc) => ({ ...d, itens: { ...d.itens, cafe: null } });
const igual = (x: unknown, y: unknown) => JSON.stringify(ordenar(x)) === JSON.stringify(ordenar(y));
function ordenar(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(ordenar);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).sort(([p], [q]) => p.localeCompare(q)).map(([k, w]) => [k, ordenar(w)]));
  return v;
}
ok('todo o resto do documento ficou idêntico', igual(semCafe(antes), semCafe(doc)));
ok('...e no próprio café só mudaram os campos da marcação', igual({ ...antes.itens.cafe, falta: true, quem: 'Ana (Claude)', por: A.uid, quando: doc.itens.cafe!.quando }, doc.itens.cafe));

// a Bia está no mercado (casa da Ana) com o sal no carrinho
let c = aplicar(doc, marcarFalta(doc, 'sal', 'Bia', 'u2', Date.now() - 1000));
await gravarComoDono(casaA, { ...marcarFalta(doc, 'sal', 'Bia', 'u2', Date.now() - 1000), ...comecarCompras('u2', Date.now(), 'shibata') });
await gravarComoDono(casaA, pegar(c, 'sal', Date.now()));
let t = await ferramenta(a.access_token, 'marcar_tem_em_casa', { ids: ['sal', 'cafe'] });
doc = await lerDoc(casaA);
ok('marcar_tem_em_casa tira o café e recusa o que está no carrinho', t.dados?.mudou.length === 1 && !doc.itens.cafe!.falta && doc.itens.sal!.carrinho && t.texto.includes('carrinho'), t.texto);
t = await ferramenta(a.access_token, 'marcar_falta', { ids: ['sal'] });
ok('remarcar não zera o carrinho', (await lerDoc(casaA)).itens.sal!.carrinho === true, t.texto);
ok('ver_casa diz que há alguém no mercado', (await ferramenta(a.access_token, 'ver_casa', {})).dados?.alguemNoMercado === true);

const cr = await ferramenta(a.access_token, 'criar_produtos', { produtos: [{ nome: 'Champignon de teste' }, { nome: 'cafe' }] });
doc = await lerDoc(casaA);
const novo = Object.entries(doc.itens).find(([, i]) => i.nome === 'Champignon de teste');
ok('criar_produtos cria um e marca o que já existia (sem duplicar)', cr.dados?.criados.length === 1 && cr.dados?.mudou.length === 1
  && !!novo && Object.keys(doc.itens).length === Object.keys(antes.itens).length + 1, cr.texto);
ok('erro em português e com isError', (await ferramenta(a.access_token, 'marcar_falta', { ids: [] })).texto.includes('Mande de 1 a 50'));

console.log('--- a casa dos outros ---');
ok('a Bia não vê o produto novo da Ana', !(await ferramenta(b.access_token, 'ver_casa', {})).texto.includes('Champignon de teste'));
const aAntes = await lerDoc(casaA);
const bb = await ferramenta(b.access_token, 'marcar_falta', { ids: [novo![0], 'alho'] });
ok('com o id da casa da Ana: "desconhecido"; o alho muda só na casa da Bia', bb.dados?.idsDesconhecidos[0] === novo![0]
  && igual(aAntes, await lerDoc(casaA)) && (await lerDoc(casaB)).itens.alho!.falta && !bAntes.itens.alho!.falta, bb.texto);

console.log('--- renovar e cortar o acesso ---');
const renovar = (refresh: string) => formulario(`${BASE}/oauth/token`, { grant_type: 'refresh_token', refresh_token: refresh, client_id });
const novoToken = await (await renovar(a.refresh_token)).json() as { access_token: string; refresh_token: string };
ok('o Claude renova o acesso', !!novoToken.access_token && !!novoToken.refresh_token, novoToken);
ok('...e o token novo funciona', (await ferramenta(novoToken.access_token, 'ver_casa', {})).dados?.produtos.length > 100);

// O Firebase de verdade recusa o login guardado quando a senha é trocada. O emulador NÃO faz isso,
// então aqui a recusa é provocada apagando a conta (o conector trata as duas recusas do mesmo jeito).
await post(`${AUTH}/accounts:delete?key=teste`, { idToken: A.idToken });
t = await ferramenta(novoToken.access_token, 'ver_casa', {});
ok('login recusado pelo Firebase: avisa que a ligação venceu', t.erro && t.texto.includes('venceu'), t.texto);
ok('...e a autorização foi revogada (401)', (await rpc(novoToken.access_token, 'tools/list', {})).status === 401);
ok('...e não dá para renovar', (await renovar(novoToken.refresh_token)).status === 400);
await post(`${AUTH}/accounts:delete?key=teste`, { idToken: B.idToken });
const renovacaoB = await renovar(b.refresh_token);
const corpoB = await renovacaoB.text();
ok('recusado antes de o Claude renovar: a renovação dá invalid_grant', renovacaoB.status === 400 && corpoB.includes('invalid_grant'), corpoB);

console.log(falhas ? `\n${falhas} FALHOU(ARAM)` : '\nTUDO COMO ESPERADO');
process.exit(falhas ? 1 : 0);
