# Configuração do Porcupine na VIA

## 1. Instalar dependências

Na pasta `frontend/web`:

```powershell
npm install
```

As dependências oficiais são `@picovoice/porcupine-web` e
`@picovoice/web-voice-processor`.

## 2. Gerar os modelos

No Picovoice Console:

1. Crie uma palavra-chave personalizada com a frase **VIA**.
2. Selecione o idioma português (`pt`) e a plataforma **Web (WASM)**.
3. Baixe o arquivo de palavra-chave `.ppn`.
4. Obtenha o modelo de parâmetros `.pv` correspondente ao idioma português.

Coloque os arquivos em `public/models` com estes nomes:

- `via.ppn`
- `porcupine_params_pt.pv`

O modelo de palavra-chave e o modelo de parâmetros são arquivos diferentes e
ambos são necessários. Não use um arquivo de outra plataforma ou idioma.

## 3. Configurar o ambiente local

Copie `.env.example` para `.env.local` e preencha
`VITE_PICOVOICE_ACCESS_KEY` com a AccessKey da sua conta Picovoice.

```powershell
Copy-Item .env.example .env.local
```

As variáveis de caminho já possuem os valores padrão esperados. Ajuste-as
somente se os nomes/locais dos modelos forem diferentes.

**Atenção à AccessKey:** variáveis com prefixo `VITE_` são incorporadas ao
código entregue ao navegador. Portanto, essa chave não é um segredo de
servidor e pode ser extraída do bundle. Não a versione no Git; configure as
restrições de domínio/uso disponíveis no Picovoice Console e acompanhe os
limites da sua conta. Nunca coloque uma chave privada de backend em uma
variável `VITE_`.

## 4. Inicialização e microfone

A função `createPorcupineWakeWordDetector()` apenas cria a composição do
detector; ela não abre o microfone. A captura começa somente quando o
coordenador chamar `start()`, após a aplicação obter a autorização do usuário.
O navegador precisa estar em contexto seguro (HTTPS ou localhost) e o usuário
precisa conceder permissão ao microfone.

O coordenador pausa o detector antes de iniciar a conversa e o retoma quando
a sessão retorna ao estado de espera. Isso evita que o Porcupine concorra com
o reconhecimento de fala da conversa.

## 5. Validação

```powershell
npm test
npm run lint
npm run build
```

Os testes automatizados simulam o runtime e o ciclo de vida. A validação real
do microfone exige os modelos válidos, uma AccessKey configurada e teste em
um navegador compatível.

## Limitações

A implementação web não garante detecção contínua quando a aba está em segundo
plano, o navegador está suspenso ou o dispositivo está bloqueado. Isso depende
das políticas do navegador e do sistema operacional.
