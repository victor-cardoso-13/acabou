/** Erro que pode ser mostrado à pessoa: a mensagem já está em português simples. */
export class ErroSimples extends Error {}

/** O Firebase não aceita mais o "refresh token" guardado (senha trocada, conta desativada…). */
export class LigacaoVencida extends ErroSimples {
  constructor() {
    super('A ligação com o Acabou! venceu. Conecte de novo nas configurações do Claude.');
  }
}

export const ERRO_GENERICO = 'Algo deu errado. Tente de novo daqui a pouco.';
