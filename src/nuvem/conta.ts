/**
 * Conta (Firebase Auth, e-mail + senha). Este arquivo só é carregado depois que o app abre,
 * para ele abrir rápido e funcionar mesmo sem internet.
 */
import { initializeApp } from 'firebase/app';
import {
  connectAuthEmulator, createUserWithEmailAndPassword, getAuth, onAuthStateChanged, sendPasswordResetEmail,
  signInWithEmailAndPassword, signOut, updateProfile,
} from 'firebase/auth';
import { firebaseConfig } from './config.ts';
import { mensagemDeErro } from '../motor/mensagens.ts';

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
auth.languageCode = 'pt'; // e-mail de "esqueci a senha" em português

// Só para testar no computador, sem mexer no banco de verdade ("?emu" + emulador ligado). Nunca vale no site publicado.
export const usandoEmulador = import.meta.env.DEV && new URLSearchParams(location.search).has('emu');
if (usandoEmulador) connectAuthEmulator(auth, 'http://127.0.0.1:9199', { disableWarnings: true });

export interface Usuario {
  uid: string;
  email: string;
  /** nome que a pessoa deu ao criar a conta ('' se a conta é antiga e não tem) */
  nome: string;
}

/** Nome digitado ao criar a conta: vale já, antes de o Firebase terminar de gravá-lo na conta. */
let nomeNovo = '';

/** Avisa quando alguém entra ou sai (e logo ao abrir, com quem já estava dentro). */
export function observarConta(fn: (u: Usuario | null) => void) {
  return onAuthStateChanged(auth, u => fn(u && !u.isAnonymous && u.email
    ? { uid: u.uid, email: u.email.trim().toLowerCase(), nome: u.displayName || nomeNovo }
    : null));
}

export async function entrar(email: string, senha: string) {
  await signInWithEmailAndPassword(auth, email.trim(), senha);
}

export async function criarConta(email: string, senha: string, nome: string) {
  nomeNovo = nome.trim().slice(0, 40);
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), senha);
  try { await updateProfile(cred.user, { displayName: nome.trim().slice(0, 40) }); } catch { /* o nome também fica salvo na casa */ }
}

/** Troca o nome da conta (aparece nos círculos e em "Ana · 7h15"). */
export async function trocarNome(nome: string) {
  if (auth.currentUser) await updateProfile(auth.currentUser, { displayName: nome.trim().slice(0, 40) });
}

export async function sair() {
  await signOut(auth);
}

export async function esqueciSenha(email: string) {
  await sendPasswordResetEmail(auth, email.trim());
}

export { mensagemDeErro };
