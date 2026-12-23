/**
 * Conector do Claude para o Acabou!: um Worker só, sem Durable Object.
 *  - OAuthProvider: o login (OAuth 2.1) e a porta do /mcp;
 *  - createMcpHandler: o servidor MCP sem estado.
 * Sem logs de senha, token, e-mail ou conteúdo da casa.
 */
import { OAuthError, OAuthProvider, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { createMcpHandler } from 'agents/mcp/server';
import { LigacaoVencida } from './erros.ts';
import type { Banco } from './ferramentas.ts';
import { buscarCasa, enderecos, gravar, renovar, type Enderecos } from './firebase.ts';
import { autorizar, ESCOPOS, retornoPermitido } from './login.ts';
import { criarServidor } from './mcp.ts';

export interface Env {
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  /** "1" só no `npm run dev` (nunca no wrangler.jsonc) */
  EMULADOR?: string;
}

interface Props { uid: string; email: string; refresh: string }

/** Duas travas: a variável (que só o `npm run dev` passa) E o endereço ser o do próprio computador. */
export function emDesenvolvimento(url: string, env: { EMULADOR?: string }): boolean {
  const h = new URL(url).hostname;
  return env.EMULADOR === '1' && (h === '127.0.0.1' || h === 'localhost');
}

function bancoDaPessoa(end: Enderecos, props: Props): Banco {
  return {
    async abrir() {
      const { idToken } = await renovar(end, props.refresh);
      const casa = await buscarCasa(end, idToken, props.email);
      return casa ? { dados: casa.dados, gravar: e => gravar(end, idToken, casa.nome, e) } : null;
    },
  };
}

function criarProvedor(origem: string, desenvolvimento: boolean) {
  const end = enderecos(desenvolvimento);

  const api = {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
      const props = (ctx as ExecutionContext & { props: Props }).props;
      const auth = (ctx as ExecutionContext & { auth: { token: string; scope: string[] } }).auth;
      return createMcpHandler(() => criarServidor({
        banco: bancoDaPessoa(end, props),
        pessoa: { uid: props.uid, email: props.email },
        escopos: auth.scope,
        async revogar() {
          const dono = await env.OAUTH_PROVIDER.unwrapToken(auth.token);
          if (dono) await env.OAUTH_PROVIDER.revokeGrant(dono.grantId, dono.userId);
        },
      }))(request, env, ctx);
    },
  };

  const resto = {
    async fetch(request: Request, env: Env): Promise<Response> {
      const caminho = new URL(request.url).pathname;
      if (caminho === '/authorize') return autorizar(request, env.OAUTH_PROVIDER, end, desenvolvimento);
      if (caminho === '/') return new Response('Conector do Claude para o Acabou!.', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      return new Response('Não encontrado.', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    },
  };

  return new OAuthProvider<Env>({
    apiRoute: '/mcp',
    apiHandler: api,
    defaultHandler: resto,
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/oauth/token',
    clientRegistrationEndpoint: '/oauth/register',
    clientIdMetadataDocumentEnabled: true,
    scopesSupported: ESCOPOS,
    requiredScopes: ['casa:ler', 'casa:marcar'],
    resourceMetadata: { resource: `${origem}/mcp`, authorization_servers: [origem], resource_name: 'Acabou!' },
    refreshTokenTTL: 90 * 86400,
    refreshTokenIdleTTL: 90 * 86400, // renova com o uso
    clientRegistrationTTL: 365 * 86400,
    // cadastro de cliente (DCR) só para quem devolve o acesso ao Claude
    clientRegistrationCallback: ({ clientMetadata }) => {
      const uris = clientMetadata.redirect_uris;
      if (Array.isArray(uris) && uris.length && uris.every(u => typeof u === 'string' && retornoPermitido(u, desenvolvimento))) return;
      return { code: 'invalid_redirect_uri', description: 'Este conector só aceita o Claude.' };
    },
    // a cada renovação do Claude, confere se o login do Firebase ainda vale
    tokenExchangeCallback: async ({ grantType, props }) => {
      if (grantType !== 'refresh_token') return;
      try {
        const novo = await renovar(end, (props as Props).refresh);
        if (novo.refresh !== (props as Props).refresh) return { newProps: { ...(props as Props), refresh: novo.refresh } };
      } catch (e) {
        if (e instanceof LigacaoVencida) throw new OAuthError('invalid_grant', { description: e.message });
        throw new OAuthError('temporarily_unavailable', { description: 'Tente de novo daqui a pouco.', statusCode: 503 });
      }
      return;
    },
    onError: () => {}, // nada de log com detalhes do pedido
  });
}

const provedores = new Map<string, OAuthProvider<Env>>();

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const origem = new URL(request.url).origin;
    const desenvolvimento = emDesenvolvimento(request.url, env);
    const chave = `${origem} ${desenvolvimento}`;
    let provedor = provedores.get(chave);
    if (!provedor) provedores.set(chave, provedor = criarProvedor(origem, desenvolvimento));
    return provedor.fetch(request, env, ctx);
  },
};
