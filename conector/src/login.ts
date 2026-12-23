/**
 * A tela de login (/authorize): HTML puro, sem JavaScript. Segue o docs/consent-page.md da biblioteca:
 * o pedido do cliente fica guardado no servidor, e o formulário leva só um código de uso único,
 * preso ao navegador que abriu a página (contra CSRF).
 */
import { AuthorizationError, CimdFetchError, type AuthRequest, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { escapar } from '../../src/ui/seguranca.ts';
import { ERRO_GENERICO, ErroSimples } from './erros.ts';
import { buscarCasa, entrar, type Enderecos } from './firebase.ts';

export const RETORNO_DO_CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
export const ESCOPOS = ['casa:ler', 'casa:marcar', 'offline_access'];

/** Só o Claude recebe o acesso. Endereço do próprio computador (loopback) vale apenas em desenvolvimento. */
export function retornoPermitido(uri: string, desenvolvimento: boolean): boolean {
  if (uri === RETORNO_DO_CLAUDE) return true;
  if (!desenvolvimento) return false;
  try {
    const u = new URL(uri);
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  } catch { return false; }
}

const ESTILO = `
:root{--tinta:#3b2f2a;--creme:#fbf6ee;--papel:#fffaf1;--suave:#7a6a60;--ambar:#e8a33d;--forte:#b8730f;--linha:#ead9bd}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:radial-gradient(circle at 50% 0%,#fffaf2,#f6eee2 70%);
color:var(--tinta);font:600 16px/1.45 ui-rounded,'Nunito',-apple-system,system-ui,sans-serif}
main{width:100%;max-width:400px;background:var(--papel);border:1px solid var(--linha);border-radius:22px;padding:24px 20px;box-shadow:0 10px 30px rgba(59,47,42,.08)}
h1{font-size:24px;line-height:1.15;margin:0 0 6px;text-wrap:balance}
p{margin:0 0 14px}
.suave{color:var(--suave);font-size:14px}
.pode{background:var(--creme);border:1px solid var(--linha);border-radius:14px;padding:12px 14px;font-size:14px}
.pode p:last-child{margin:0}
.destino{margin-top:10px}
.erro{background:#fbe9e7;border:1px solid #e6b8b0;color:#8c2a20;border-radius:14px;padding:12px 14px}
label{display:block;font-size:14px;margin:0 0 4px}
input{display:block;width:100%;font:inherit;font-size:17px;color:var(--tinta);background:#fff;border:2px solid var(--linha);border-radius:14px;padding:13px 14px;margin:0 0 14px}
input:focus-visible,button:focus-visible{outline:3px solid var(--forte);outline-offset:2px}
button{display:block;width:100%;font:inherit;font-size:17px;font-weight:800;border-radius:999px;padding:15px;cursor:pointer}
.sim{background:var(--ambar);border:0;color:var(--tinta);margin:4px 0 10px}
.nao{background:none;border:0;color:var(--suave)}
`;

function pagina(corpo: string, status: number, headers: Headers, desenvolvimento: boolean): Response {
  const nonce = crypto.randomUUID().replace(/-/g, '');
  // form-action vale também para o redirecionamento depois do envio: por isso o claude.ai está na lista.
  const destinos = `'self' https://claude.ai${desenvolvimento ? ' http://127.0.0.1:* http://localhost:*' : ''}`;
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Content-Security-Policy', `default-src 'none'; style-src 'nonce-${nonce}'; form-action ${destinos}; base-uri 'none'; frame-ancestors 'none'`);
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(
    `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<title>Ligar o Acabou! ao Claude</title><style nonce="${nonce}">${ESTILO}</style></head><body><main>${corpo}</main></body></html>`,
    { status, headers },
  );
}

export function paginaDeAviso(texto: string, status: number, desenvolvimento: boolean): Response {
  return pagina(`<h1>Ligar o Acabou! ao Claude</h1><p class="erro" role="alert">${escapar(texto)}</p><p class="suave">Volte ao Claude e toque em conectar de novo.</p>`, status, new Headers(), desenvolvimento);
}

async function formulario(
  oauth: OAuthHelpers, pedido: AuthRequest, desenvolvimento: boolean, erro = '', email = '', cabecalhos = new Headers(),
): Promise<Response> {
  const consentimento = await oauth.beginConsent(pedido);
  for (const c of consentimento.headers.getSetCookie()) cabecalhos.append('Set-Cookie', c);
  const destino = new URL(pedido.redirectUri).hostname;
  return pagina(`
<h1>Ligar o Acabou! ao Claude</h1>
<p>Entre com a sua conta do Acabou!.</p>
<div class="pode"><p><b>O Claude vai poder:</b> ver os produtos da casa, marcar o que falta ou o que já tem, e criar produtos.</p>
<p><b>Não vai poder:</b> apagar nada, nem mexer em membros.</p></div>
<p class="suave destino">O acesso vai para <b>${escapar(destino)}</b>.</p>
${erro ? `<p class="erro" role="alert">${escapar(erro)}</p>` : ''}
<form method="post" action="/authorize">
<input type="hidden" name="handle" value="${escapar(consentimento.handle)}">
<label for="email">E-mail</label>
<input id="email" name="email" type="email" autocomplete="username" autocapitalize="none" maxlength="120" required value="${escapar(email)}">
<label for="senha">Senha</label>
<input id="senha" name="senha" type="password" autocomplete="current-password" maxlength="200" required>
<button class="sim" name="decisao" value="permitir">Entrar e permitir</button>
<button class="nao" name="decisao" value="cancelar" formnovalidate>Cancelar</button>
</form>`, erro ? 401 : 200, cabecalhos, desenvolvimento);
}

export async function autorizar(request: Request, oauth: OAuthHelpers, end: Enderecos, desenvolvimento: boolean): Promise<Response> {
  const recusa = () => paginaDeAviso('Este pedido não veio do Claude. Por segurança, nada foi liberado.', 400, desenvolvimento);
  try {
    if (request.method === 'GET') {
      // antes de qualquer coisa: para onde o acesso iria? (também evita redirecionar um erro para outro site)
      if (!retornoPermitido(new URL(request.url).searchParams.get('redirect_uri') ?? '', desenvolvimento)) return recusa();
      const pedido = await oauth.parseAuthRequest(request);
      if (!pedido.codeChallenge || pedido.codeChallengeMethod !== 'S256') return recusa();
      return await formulario(oauth, pedido, desenvolvimento);
    }
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } });

    const form = await request.formData();
    const campo = (nome: string, max: number) => String(form.get(nome) ?? '').slice(0, max);
    const handle = campo('handle', 500);
    if (campo('decisao', 20) !== 'permitir') {
      const negado = await oauth.denyConsent(request, handle);
      return new Response(null, { status: 302, headers: negado.headers });
    }
    // gasta o código ANTES do login: um POST forjado de outro site morre aqui, sem tentar senha nenhuma
    const aprovado = await oauth.approveConsent(request, handle);
    const pedido = aprovado.request;
    if (!retornoPermitido(pedido.redirectUri, desenvolvimento)) return recusa();
    const email = campo('email', 120).trim();
    try {
      const sessao = await entrar(end, email, campo('senha', 200));
      if (!(await buscarCasa(end, sessao.idToken, sessao.email))) {
        throw new ErroSimples('Abra o Acabou! e crie ou entre numa casa primeiro.');
      }
      const pedidos = pedido.scope.filter(s => ESCOPOS.includes(s));
      const { redirectTo } = await oauth.completeAuthorization({
        request: pedido,
        userId: sessao.uid,
        metadata: {},
        scope: pedidos.length ? pedidos : ESCOPOS,
        // a biblioteca guarda isto criptografado; a senha nunca entra aqui
        props: { uid: sessao.uid, email: sessao.email, refresh: sessao.refresh },
      });
      aprovado.headers.set('Location', redirectTo);
      return new Response(null, { status: 302, headers: aprovado.headers });
    } catch (e) {
      if (e instanceof AuthorizationError) throw e;
      return await formulario(oauth, pedido, desenvolvimento, e instanceof ErroSimples ? e.message : ERRO_GENERICO, email, aprovado.headers);
    }
  } catch (e) {
    if (e instanceof AuthorizationError && e.redirectTo) return Response.redirect(e.redirectTo, 302);
    if (e instanceof AuthorizationError) return paginaDeAviso('Essa página venceu ou já foi usada.', 400, desenvolvimento);
    if (e instanceof CimdFetchError) return paginaDeAviso('Não consegui conferir o aplicativo que pediu o acesso.', 400, desenvolvimento);
    return paginaDeAviso(ERRO_GENERICO, 500, desenvolvimento);
  }
}
