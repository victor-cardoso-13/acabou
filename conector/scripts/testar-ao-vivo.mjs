// Teste no navegador: prints da tela de login (normal e com erro) e o app aberto (?emu) mostrando NA HORA
// o que o conector marcou. Pré-requisitos: emulador (9199/8189), `npm run dev` aqui (8787) e, na pasta do app,
// `npx vite --port 5199`. Uso: node scripts/testar-ao-vivo.mjs [pasta dos prints]
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const APP = 'http://localhost:5199/?emu';
const BASE = 'http://127.0.0.1:8787';
const RETORNO = 'https://claude.ai/api/mcp/auth_callback';
const PRINTS = process.argv[2] ?? '../prints';
mkdirSync(PRINTS, { recursive: true });

let falhas = 0;
const ok = (r, v, x = '') => { if (!v) falhas++; console.log(v ? 'OK    ' : 'FALHOU', r, v ? '' : x); };
const formulario = (url, campos, headers = {}) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(campos), redirect: 'manual' });
// máquina lenta na 1ª vez (antivírus examinando arquivos): prazos folgados
const PRAZO = 180000;
const espera = (p, f, ms = PRAZO) => p.waitForFunction(f, null, { timeout: ms }).then(() => true).catch(() => false);

// o claude.ai não é chamado de verdade: o navegador o resolve para uma porta fechada
const b = await chromium.launch({ args: ['--host-resolver-rules=MAP claude.ai 127.0.0.1:9'] });

console.log('--- conta e casa pelo app ---');
const email = `victor${Date.now().toString(36)}@teste.com`;
const doCelular = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
doCelular.setDefaultTimeout(PRAZO);
const celular = await doCelular.newPage();
await celular.goto(APP);
await celular.click('#lTroca');
await celular.fill('#lNome', 'Victor'); await celular.fill('#lEmail', email); await celular.fill('#lSenha', 'senha123');
await celular.click('#lOk');
await celular.click('#cCriar');
ok('app aberto com a casa nova', await espera(celular, () => !!document.querySelector('[data-id="cafe"]')));

const { client_id } = await (await fetch(`${BASE}/oauth/register`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ client_name: 'Claude (teste)', redirect_uris: [RETORNO], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }),
})).json();
const verificador = randomBytes(32).toString('base64url');
const autorizar = `${BASE}/authorize?` + new URLSearchParams({
  response_type: 'code', client_id, redirect_uri: RETORNO, state: 's', scope: 'casa:ler casa:marcar offline_access', resource: `${BASE}/mcp`,
  code_challenge: createHash('sha256').update(verificador).digest('base64url'), code_challenge_method: 'S256',
});

console.log('--- tela de login ---');
let codigo = '';
const telas = [['iphone-440', 440, 800, 3], ['iphone-390', 390, 844, 3], ['ipad', 1180, 820, 2]];
for (const [nome, width, height, escala] of telas) {
  const ctx = await b.newContext({ viewport: { width, height }, deviceScaleFactor: escala, isMobile: width < 500, hasTouch: true });
  ctx.setDefaultTimeout(PRAZO);
  const p = await ctx.newPage();
  const violacoes = [];
  p.on('console', m => { if (/Content Security Policy/i.test(m.text())) violacoes.push(m.text()); });
  await p.goto(autorizar);
  await p.screenshot({ path: `${PRINTS}/conector-login-${nome}.png` });
  ok(`${nome}: sem rolagem lateral e campos com letra ≥ 16 px`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('input:not([type=hidden])')].every(i => parseFloat(getComputedStyle(i).fontSize) >= 16)));
  await p.fill('#email', email); await p.fill('#senha', 'errada1'); await p.click('button.sim');
  ok(`${nome}: senha errada mostra a mensagem`, await espera(p, () => document.body.innerText.includes('E-mail ou senha incorretos.')));
  await p.screenshot({ path: `${PRINTS}/conector-login-${nome}-erro.png`, fullPage: true });
  await p.fill('#senha', 'senha123');
  const volta = p.waitForRequest(r => r.url().startsWith(RETORNO + '?'), { timeout: PRAZO }).catch(() => null);
  await p.click('button.sim');
  const pedido = await volta;
  ok(`${nome}: a senha certa leva de volta ao claude.ai (a CSP deixa)`, pedido && violacoes.length === 0, violacoes.join(' | '));
  if (pedido) codigo = new URL(pedido.url()).searchParams.get('code') ?? '';
  await ctx.close();
}

console.log('--- ao vivo ---');
const { access_token } = await (await formulario(`${BASE}/oauth/token`, { grant_type: 'authorization_code', code: codigo, redirect_uri: RETORNO, client_id, code_verifier: verificador, resource: `${BASE}/mcp` })).json();
ok('o conector recebeu o token', !!access_token);
let n = 0;
const ferramenta = async (name, args) => (await fetch(`${BASE}/mcp`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${access_token}` },
  body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }),
})).text();
await ferramenta('marcar_falta', { ids: ['cafe', 'sal', 'alho'] });
ok('o app mostra na hora o que o Claude marcou', await espera(celular, () => ['cafe', 'sal', 'alho'].every(id => document.querySelector(`[data-id="${id}"]`)?.classList.contains('falta'))));
await ferramenta('criar_produtos', { produtos: [{ nome: 'Champignon', figurinha: '🍄' }] });
ok('o produto criado aparece', await espera(celular, () => document.body.innerText.includes('Champignon')));
const marcas = await celular.locator('.item.falta .tag').allInnerTexts();
ok('assinado "Victor (Claude)"', marcas.length === 4 && marcas.every(t => t.startsWith('Victor (Claude) · ')), JSON.stringify(marcas));
const cortadas = await celular.evaluate(() => [...document.querySelectorAll('.item.falta')].filter(b => b.scrollWidth > b.clientWidth + 1).length);
ok('a marca cabe no botão', cortadas === 0, `${cortadas} botões estourando`);
ok('o círculo continua com a letra V', (await celular.locator('.avs .av').first().innerText()) === 'V');
await celular.locator('[data-id="cafe"]').scrollIntoViewIfNeeded();
await celular.screenshot({ path: `${PRINTS}/conector-app-em-casa.png` });
await celular.click('[data-tab="mercado"]');
await celular.screenshot({ path: `${PRINTS}/conector-app-mercado.png` });

console.log(falhas ? `\n${falhas} FALHOU(ARAM)` : '\nTUDO COMO ESPERADO');
await b.close();
process.exit(falhas ? 1 : 0);
