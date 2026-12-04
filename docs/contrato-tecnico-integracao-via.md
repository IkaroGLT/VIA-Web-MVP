# Contrato Técnico de Integração --- VIA

**Status:** Proposta para aprovação técnica\
**Projeto:** VIA-Web-MVP\
**Escopo:** Integração entre Frontend e Backend para interação por voz,
agente de IA, ferramentas e análise de imagens.

> Este documento descreve o contrato proposto. Os endpoints `/api/agent`
> e `/api/agent/tool-result` ainda precisam ser implementados e não
> devem ser considerados existentes. O endpoint `/api/describe` já faz
> parte do projeto e deve ser inspecionado/reaproveitado antes de
> qualquer duplicação.

------------------------------------------------------------------------

## 1. Objetivo

Definir como o Frontend e o Backend se comunicam para entregar o fluxo
principal da VIA:

1.  O usuário fala com a VIA.
2.  O Frontend reconhece a fala e envia o texto ao Backend.
3.  O Backend interpreta a solicitação usando o agente Gemini.
4.  Quando necessário, o Backend solicita uma ferramenta.
5.  O Frontend executa a operação local autorizada, como capturar uma
    imagem.
6.  O Backend processa o resultado e retorna uma resposta.
7.  O Frontend reproduz a resposta por voz.

O contrato busca evitar formatos incompatíveis entre as implementações
dos dois integrantes.

## 2. Responsabilidades

  -----------------------------------------------------------------------
  Frontend                            Backend
  ----------------------------------- -----------------------------------
  Capturar voz e converter em texto   Receber e interpretar a mensagem
  (STT)                               

  Gerenciar sessão e estado da        Gerenciar contexto temporário da
  conversa                            conversa

  Controlar câmera e capturar imagem  Analisar imagem com IA

  Enviar solicitações à API           Executar o agente Gemini

  Executar ferramentas locais         Decidir quando solicitar
  autorizadas                         ferramentas

  Reproduzir respostas por voz (TTS)  Retornar texto estruturado

  Comunicar estados e erros ao        Validar requisições, segurança e
  usuário                             erros
  -----------------------------------------------------------------------

**Regra central:** o Backend não acessa diretamente microfone, câmera ou
recursos do navegador. Ele solicita uma ferramenta; o Frontend executa a
operação local autorizada e devolve o resultado.

## 3. Arquitetura do fluxo

``` mermaid
sequenceDiagram
    actor U as Usuário
    participant F as Frontend VIA
    participant B as Backend VIA
    participant AI as Gemini

    U->>F: "VIA, o que tem na minha frente?"
    F->>F: STT e identificação da solicitação
    F->>B: POST /api/agent
    B->>AI: Interpreta mensagem e contexto
    AI-->>B: Solicita ferramenta capture_image
    B-->>F: Retorna chamada de ferramenta
    F->>F: Captura imagem
    F->>B: POST /api/agent/tool-result
    B->>AI: Envia resultado da ferramenta
    AI-->>B: Gera resposta final
    B-->>F: Retorna texto da resposta
    F->>U: TTS reproduz resposta
```

A chamada de ferramenta não é uma resposta final. O Frontend deve
distinguir entre uma resposta que pode ser falada e uma solicitação de
operação que precisa ser executada.

## 4. Endpoints propostos

  ---------------------------------------------------------------------------------
  Método            Endpoint                   Responsabilidade   Situação
  ----------------- -------------------------- ------------------ -----------------
  `POST`            `/api/agent`               Enviar mensagem e  Proposto
                                               iniciar o          
                                               processamento do   
                                               agente             

  `POST`            `/api/agent/tool-result`   Devolver o         Proposto
                                               resultado de uma   
                                               ferramenta ao      
                                               agente             

  `POST`            `/api/describe`            Análise direta de  Já existente no
                                               imagem             projeto;
                                                                  verificar
                                                                  implementação
                                                                  atual
  ---------------------------------------------------------------------------------

Os dois primeiros endpoints são novos e dependem de implementação. O
endpoint `/api/describe` deve ser reaproveitado quando adequado,
evitando duplicar a lógica de validação e análise de imagens.

## 5. Contrato de comunicação

### 5.1. Enviar mensagem ao agente

**Frontend → Backend**

`POST /api/agent`

Header:

``` http
Content-Type: application/json
```

Corpo:

``` json
{
  "sessionId": "uuid-da-sessao",
  "message": "O que tem na minha frente?",
  "locale": "pt-BR"
}
```

  Campo         Tipo              Obrigatório Descrição
  ------------- --------------- ------------- ------------------------------------
  `sessionId`   string (UUID)             Sim Identifica a sessão atual
  `message`     string                    Sim Texto reconhecido pelo STT
  `locale`      string                    Não Idioma da conversa; padrão `pt-BR`

O Frontend gera o `sessionId` no início da sessão e reutiliza o mesmo
identificador nas mensagens seguintes. O Backend associa o histórico
temporário a esse identificador.

#### Resposta direta

Quando o agente consegue responder sem ferramenta:

``` json
{
  "success": true,
  "sessionId": "uuid-da-sessao",
  "status": "completed",
  "response": {
    "type": "final",
    "text": "Você está em um ambiente interno. Posso ajudar a identificar algum objeto específico?"
  }
}
```

#### Solicitação de ferramenta

Quando o agente precisa de uma operação do Frontend:

``` json
{
  "success": true,
  "sessionId": "uuid-da-sessao",
  "status": "requires_tool",
  "toolCall": {
    "id": "tool-call-001",
    "name": "capture_image",
    "arguments": {
      "purpose": "describe_surroundings"
    },
    "confirmationRequired": false
  }
}
```

#### Pedido de esclarecimento

Quando falta informação:

``` json
{
  "success": true,
  "sessionId": "uuid-da-sessao",
  "status": "completed",
  "response": {
    "type": "clarification",
    "text": "Você quer que eu descreva o ambiente ou procure um objeto específico?"
  }
}
```

O Frontend reproduz a pergunta por TTS e volta a ouvir a resposta do
usuário, mantendo a sessão ativa.

### 5.2. Devolver resultado de ferramenta

**Frontend → Backend**

`POST /api/agent/tool-result`

Corpo para uma captura concluída:

``` json
{
  "sessionId": "uuid-da-sessao",
  "toolCallId": "tool-call-001",
  "toolName": "capture_image",
  "status": "completed",
  "result": {
    "imageBase64": "BASE64_DA_IMAGEM",
    "mimeType": "image/jpeg"
  }
}
```

  Campo          Tipo        Obrigatório Descrição
  -------------- -------- -------------- -----------------------------------
  `sessionId`    string              Sim Identificador da sessão original
  `toolCallId`   string              Sim Identificador da chamada pendente
  `toolName`     string              Sim Ferramenta executada
  `status`       string              Sim `completed` ou `failed`
  `result`       object     Se concluída Resultado da execução

Após receber o resultado, o Backend deverá:

1.  Validar se a chamada pertence à sessão e ainda está pendente.
2.  Validar conteúdo, formato e tamanho da imagem.
3.  Reaproveitar o serviço de análise visual existente, quando adequado.
4.  Enviar o resultado da ferramenta ao agente Gemini.
5.  Obter a resposta final do agente.
6.  Retornar a resposta estruturada ao Frontend.

Resposta esperada:

``` json
{
  "success": true,
  "sessionId": "uuid-da-sessao",
  "status": "completed",
  "response": {
    "type": "final",
    "text": "À sua frente há uma mesa com um copo e um prato."
  }
}
```

#### Falha na execução da ferramenta

Exemplo de retorno quando o Frontend não consegue capturar a imagem:

``` json
{
  "sessionId": "uuid-da-sessao",
  "toolCallId": "tool-call-001",
  "toolName": "capture_image",
  "status": "failed",
  "error": {
    "code": "CAMERA_CAPTURE_FAILED",
    "message": "Não foi possível capturar a imagem."
  }
}
```

O Backend deve informar ao agente que a ferramenta falhou, para que ele
explique o problema ao usuário sem inventar o resultado da análise.

> **Ponto a fechar na implementação:** o formato de `result` deve ser
> discriminado por ferramenta. Para `capture_image`, contém a imagem;
> para outras ferramentas, conterá o resultado específico. O schema
> final deve ser tipado e validado nos dois lados.

## 6. Contrato de ferramentas

No MVP, serão utilizadas ferramentas previamente definidas. O agente não
pode executar código arbitrário nem inventar ferramentas.

  -----------------------------------------------------------------------
  Ferramenta              Execução                Finalidade
  ----------------------- ----------------------- -----------------------
  `capture_image`         Frontend                Capturar uma imagem
                                                  solicitada pelo
                                                  usuário/agente

  `describe_image`        Backend                 Analisar a imagem com
                                                  IA

  `get_current_time`      A definir               Informar o horário
                                                  atual

  `get_weather`           A definir               Consultar informações
                                                  meteorológicas
  -----------------------------------------------------------------------

`capture_image` e `describe_image` representam etapas relacionadas: o
Frontend captura a imagem e o Backend realiza a análise.

As ferramentas de horário e clima ficam previstas, mas podem permanecer
fora da primeira entrega se não forem necessárias para a demonstração.

### 6.1. Regras de autorização

-   Se o usuário pedir explicitamente para descrever o ambiente, essa
    solicitação autoriza a captura necessária para cumprir o pedido.
-   Se a IA sugerir uma ação que não foi solicitada, o Frontend deve
    pedir confirmação antes de executá-la.
-   A confirmação deve ser individual para cada operação que exigir
    autorização.
-   A IA não pode acessar câmera, microfone ou outros recursos
    diretamente.
-   O cancelamento da sessão deve impedir a execução de operações
    pendentes.
-   O Frontend deve validar se a chamada recebida pertence à lista de
    ferramentas permitidas e se seus argumentos correspondem ao schema
    esperado.

## 7. Contrato de resposta

O Backend deve sempre retornar uma resposta estruturada, não apenas uma
string.

  -----------------------------------------------------------------------
  Tipo                    Quando utilizar         Comportamento do
                                                  Frontend
  ----------------------- ----------------------- -----------------------
  `final`                 Resposta concluída      Reproduzir por voz

  `clarification`         Informação insuficiente Falar a pergunta e
                                                  ouvir novamente

  `status`                Informação sobre        Comunicar ao usuário
                          andamento ou operação   quando necessário

  `error`                 Falha não recuperável   Informar o problema e
                          no fluxo atual          permitir nova tentativa
                                                  quando possível
  -----------------------------------------------------------------------

Exemplo:

``` json
{
  "success": true,
  "sessionId": "uuid-da-sessao",
  "status": "completed",
  "response": {
    "type": "final",
    "text": "Encontrei uma mochila preta próxima à cadeira."
  }
}
```

O Backend retorna texto. A conversão de texto para áudio é
responsabilidade do Frontend.

## 8. Tratamento de erros

As respostas de erro devem seguir um formato consistente:

``` json
{
  "success": false,
  "error": {
    "code": "ERROR_CODE",
    "message": "Descrição compreensível do problema.",
    "retryable": true
  }
}
```

Códigos previstos:

  Código                     Significado
  -------------------------- ----------------------------------
  `INVALID_REQUEST`          Requisição inválida
  `SESSION_NOT_FOUND`        Sessão inexistente ou expirada
  `INVALID_TOOL_CALL`        Chamada de ferramenta inválida
  `TOOL_EXECUTION_FAILED`    Falha ao executar ferramenta
  `IMAGE_TOO_LARGE`          Imagem acima do limite permitido
  `INVALID_IMAGE`            Imagem inválida ou não suportada
  `AI_SERVICE_UNAVAILABLE`   Serviço de IA indisponível
  `AI_TIMEOUT`               Tempo limite da IA excedido
  `RATE_LIMITED`             Limite de requisições atingido
  `INTERNAL_ERROR`           Erro interno inesperado

Códigos HTTP sugeridos:

     HTTP Uso
  ------- --------------------------------------------------
    `200` Processamento concluído ou ferramenta solicitada
    `400` Requisição inválida
    `404` Sessão ou chamada não encontrada
    `413` Conteúdo acima do limite
    `422` Conteúdo não processável
    `429` Limite de requisições
    `500` Erro interno
    `503` Serviço de IA indisponível
    `504` Tempo limite excedido

O Frontend não deve encerrar a sessão automaticamente por uma falha
recuperável. Deve informar o usuário por voz e permitir nova tentativa
quando apropriado.

## 9. Regras técnicas obrigatórias

### 9.1. Frontend

1.  Manter o `sessionId` durante toda a conversa.
2.  Enviar ao Backend somente mensagens reconhecidas pelo STT.
3.  Controlar câmera e microfone no navegador.
4.  Capturar imagem somente quando a solicitação exigir.
5.  Validar se a sessão ainda está ativa antes de processar respostas.
6.  Ignorar respostas atrasadas de operações canceladas.
7.  Converter as respostas recebidas em áudio usando TTS.
8.  Não expor chaves de API do Gemini ou de outros serviços.
9.  Validar ferramentas recebidas contra uma lista permitida e seus
    schemas.
10. Impedir que uma operação cancelada continue alterando o estado atual
    da sessão.

### 9.2. Backend

1.  Validar todas as requisições recebidas.
2.  Manter o histórico temporário da conversa por sessão.
3.  Integrar o Gemini por meio de um serviço independente.
4.  Disponibilizar somente ferramentas previamente autorizadas.
5.  Validar imagens antes de processá-las.
6.  Não confiar em resultados de ferramentas sem validar a chamada
    correspondente.
7.  Controlar timeout, limite de requisições e erros externos.
8.  Não expor chaves de serviços ao Frontend.
9.  Validar o estado da sessão e a validade de cada `toolCallId`.
10. Impedir a execução duplicada de uma mesma chamada de ferramenta.

### 9.3. Imagens

Reaproveitar os limites já definidos no serviço de descrição do projeto:

-   Formato esperado: JPEG.
-   Imagem decodificada: até 2 MiB.
-   Corpo da requisição: até 3,2 MiB.

Os limites devem ser conferidos com a implementação atual do Backend
antes da integração. Não criar regras divergentes entre os endpoints.

### 9.4. Sessões e idempotência

-   O histórico será temporário, com prazo de expiração definido no
    Backend.
-   Não será implementada memória permanente neste escopo.
-   Cada chamada de ferramenta terá um `toolCallId` único.
-   O Backend deve impedir que uma chamada já concluída seja processada
    novamente por repetição de requisição.
-   O cancelamento deve invalidar operações pendentes no contexto da
    sessão. Como requisições HTTP podem chegar atrasadas, Frontend e
    Backend devem validar o estado antes de aplicar resultados.

## 10. Estrutura de implementação sugerida

A organização abaixo é uma proposta. Antes de criar arquivos, conferir a
estrutura real do repositório e reaproveitar serviços existentes.

### Frontend --- responsabilidade do integrante de Frontend

``` text
frontend/web/src/
  services/
    agent/
      agentService.ts
      agentTypes.ts
      agentToolHandler.ts
    voice/
      voiceSessionController.ts
      ...
    camera/
      cameraService.ts
      ...
```

-   `agentService.ts`: comunicação HTTP com o Backend.
-   `agentTypes.ts`: tipos TypeScript dos contratos.
-   `agentToolHandler.ts`: recebe e encaminha ferramentas autorizadas.
-   `cameraService.ts`: captura e prepara a imagem.
-   `voiceSessionController.ts`: coordena o fluxo de voz, reaproveitando
    o controlador existente.

### Backend --- responsabilidade do integrante de Backend

``` text
backend/
  api/
    agent.ts
    agent-tool-result.ts
    describe.ts
  src/
    agent/
      agentService.ts
      agentTypes.ts
      toolRegistry.ts
      conversationManager.ts
    gemini.ts
    image-validation.ts
```

-   `agent.ts`: recebe mensagens e inicia o agente.
-   `agent-tool-result.ts`: recebe resultados de ferramentas.
-   `agentService.ts`: coordena o ciclo de interação com Gemini.
-   `toolRegistry.ts`: registra ferramentas permitidas.
-   `conversationManager.ts`: controla o contexto temporário.
-   `describe.ts`: permanece como serviço de análise de imagem
    existente.

Os nomes e caminhos podem ser adaptados à arquitetura real. Não duplicar
serviços que já estejam implementados.

## 11. Critérios de aceite da integração

A integração será considerada concluída quando os dois integrantes
validarem os seguintes cenários:

-   [ ] Frontend envia uma mensagem reconhecida por voz.
-   [ ] Backend recebe e interpreta a mensagem.
-   [ ] Backend devolve uma resposta textual estruturada.
-   [ ] Frontend reproduz a resposta por voz.
-   [ ] Backend solicita uma ferramenta quando necessário.
-   [ ] Frontend captura a imagem por solicitação de voz.
-   [ ] Backend analisa a imagem e devolve a descrição.
-   [ ] Usuário consegue fazer uma pergunta complementar mantendo o
    contexto.
-   [ ] Falhas de conexão ou IA são comunicadas por voz.
-   [ ] Cancelamento impede que respostas antigas sejam reproduzidas ou
    aplicadas.
-   [ ] Chamadas de ferramenta duplicadas não são executadas duas vezes.
-   [ ] O fluxo principal pode ser realizado sem depender de interação
    visual durante a conversa, após a configuração e concessão das
    permissões necessárias.

## 12. Fluxo principal de demonstração

1.  **Ativação:** usuário diz "VIA".
2.  **Solicitação:** usuário pergunta "O que tem na minha frente?".
3.  **Interpretação:** Backend identifica a necessidade de capturar uma
    imagem.
4.  **Captura e análise:** Frontend captura a imagem; Backend realiza a
    análise com Gemini.
5.  **Resposta:** VIA responde por voz: "À sua frente há uma mesa, um
    copo e um prato".
6.  **Continuidade:** usuário pergunta "Qual é a cor do copo?" e VIA
    utiliza o contexto da conversa para responder.

A demonstração deve apresentar também um tratamento honesto para falhas
de conexão ou indisponibilidade da IA. Não afirmar que a análise
generativa funciona offline.

## 13. Ordem de implementação

  -----------------------------------------------------------------------
  Etapa                   Responsável             Entrega
  ----------------------- ----------------------- -----------------------
  1\. Definir tipos       Ambos                   Contratos TypeScript e
  compartilhados                                  JSON

  2\. Criar endpoint do   Backend                 `POST /api/agent`
  agente                                          

  3\. Criar cliente HTTP  Frontend                `agentService.ts`

  4\. Integrar Gemini e   Backend                 Respostas e
  contexto                                        continuidade

  5\. Integrar chamadas   Ambos                   Solicitação e retorno
  de ferramentas                                  

  6\. Integrar captura de Frontend                Captura acionada por
  imagem                                          voz

  7\. Integrar análise    Backend                 Descrição via Gemini
  visual                                          

  8\. Integrar TTS e      Frontend                Resposta falada
  fluxo completo                                  

  9\. Testes integrados   Ambos                   Fluxo principal
                                                  validado
  -----------------------------------------------------------------------

## 14. Decisões para aprovação conjunta

Antes da implementação, os dois integrantes devem confirmar estas
decisões:

1.  **Sessão:** o Frontend gera o UUID e o Backend mantém o histórico
    temporário associado a ele.
2.  **Imagem:** o Frontend envia a imagem em Base64 no retorno da
    ferramenta; o Backend reaproveita a lógica existente de validação e
    descrição.
3.  **Ferramentas:** o Backend solicita; o Frontend executa operações
    locais autorizadas; o Backend processa o resultado e continua a
    conversa.
4.  **Formato de retorno:** todas as respostas seguem os schemas
    estruturados deste contrato, com validação em ambos os lados.
5.  **Escopo inicial:** priorizar o fluxo de conversa e descrição de
    imagem. Ferramentas de clima e horário podem ficar para uma etapa
    posterior.

**Este documento é a proposta de contrato técnico para aprovação dos
dois integrantes.** Após a aprovação, deve servir como referência para
implementação, revisão de código e testes de integração.
