# VIA-19 — Relatório técnico do backend

**Escopo:** backend do VIA (`/api/describe`, `/api/agent`, `/api/agent/tool-result`, `/api/agent/end`), na base da branch `feature/voice-agent` (VIA-13, 14 e 15).
**Responsável:** backend (Cauã). A parte do frontend e o teste integrado final são feitos à parte.
**Situação:** testes automáticos concluídos. Os testes com o Gemini e o Redis reais estão **prontos, mas ainda não executados**, porque as chaves não estavam configuradas no ambiente local.

---

## 1. Resumo

| Área | Situação |
|---|---|
| Testes automáticos (Gemini simulado) | ✅ 92 passam, 0 falham |
| Typecheck | ✅ sem erros |
| Dependências que vão para produção | ✅ `npm audit --omit=dev`: 0 vulnerabilidades |
| Teste com o Gemini real | ⏳ pronto, aguardando a chave (seção 4) |
| Avaliação de comportamento (20 casos) | ⏳ pronta, aguardando a chave (seção 5) |
| Medição de latência | ⏳ registro implementado; números saem da avaliação (seção 6) |
| Teste com o Redis real | ⏳ pronto (feito na VIA-15), aguardando as credenciais do Upstash |

---

## 2. Testes automáticos

Rodam sem nenhuma chave: `cd backend && npm test`.

| Arquivo | Testes | O que cobre |
|---|---|---|
| `src/endpoints.test.ts` | 19 | **Novo.** Camada HTTP: CORS (origem bloqueada e liberada, preflight), método, Content-Type, corpo grande demais (pelo cabeçalho e pelo corpo), JSON inválido, limite de 30 pedidos por minuto, tradução de falhas para HTTP (504, 503, 500), mensagem de erro sem detalhes internos, fluxo completo pelos endpoints (foto, duplicidade, encerramento), imagem inválida sem chamar a IA, métricas sem conteúdo do usuário, `/api/describe` com o formato de erro antigo e limite próprio |
| `src/rate-limit.test.ts` | 2 | **Novo.** A janela de 1 minuto libera de novo; exige Upstash quando publicado |
| `src/agent/evalCases.test.ts` | 8 | **Novo.** Os critérios da avaliação de comportamento (detector de garantia de segurança, formato para voz) |
| `src/agent/agentService.test.ts` | 23 | Ciclo do agente, ferramentas, idempotência, cancelamento, contexto (VIA-13, 14 e 15) |
| `src/agent/sessionStore.test.ts` | 19 | Sessão em memória e regras de encerramento (VIA-15) |
| `src/agent/wakePhrase.test.ts` | 12 | Remoção de "me ajuda, VIA" |
| `src/agent/toolRegistry.test.ts` | 3 | Lista fechada de ferramentas |
| `src/image-validation.test.ts` | 6 | Validação de JPEG |
| **Total executado** | **92** | |
| Desligados por padrão | 5 | Gemini real (3), avaliação (1), Redis real (1) |

---

## 3. Segurança (amostra para o MVP)

Revisão feita para registrar riscos conhecidos. Por decisão da equipe, os riscos marcados como **aceito** não serão corrigidos nesta etapa.

| Ponto | Situação |
|---|---|
| Chave do Gemini fora do frontend | ✅ só no backend; nenhuma chave encontrada no repositório |
| Validação de entrada | ✅ UUID, tamanho de mensagem e corpo, JPEG com assinatura e limite de 2 MiB (testado) |
| Ferramentas arbitrárias | ✅ o backend só repassa `capture_image`; o frontend também valida na branch `VIA-17-18-camera-acessivel` (testado nos dois lados) |
| Repetição e corrida de chamadas | ✅ a mesma chamada não é processada duas vezes (testado) |
| Mensagens de erro | ✅ não expõem detalhes internos (testado) |
| Logs | ✅ as métricas não registram texto, imagem, sessionId nem IP (testado). ⚠️ O log de falha do Gemini guarda até 3.000 caracteres do erro do provedor; ele não inclui a requisição, mas não foi verificado com erros reais |
| **API sem autenticação** | ⚠️ **aceito.** CORS só limita navegadores: um script com a URL consegue usar a API e gastar a cota. Mitigado pelo limite por IP (30 por minuto no agente, 10 no describe) |
| **Conversas guardadas no Google** | ⚠️ **aceito.** O `store: true` é necessário para continuar a conversa. Deve constar no termo de consentimento |
| Dependências de desenvolvimento | ⚠️ **aceito.** `npm audit` aponta falhas em `@fastify/busboy`, `ajv` e `glob`, que vêm das ferramentas do `@vercel/node` e não vão para o servidor publicado |
| Texto malicioso dentro da foto | ⏳ coberto pelo caso G3 da avaliação (seção 5) |

---

## 4. Teste de integração com o Gemini real

Arquivo: `src/agent/gemini.integration.test.ts`. Confirma o principal risco técnico: **a foto voltar ao Gemini dentro do resultado da ferramenta e a conversa continuar.**

| Teste | Resultado |
|---|---|
| Pergunta simples sem pedir foto ("15 vezes 3") | ⏳ |
| Pede foto, recebe a imagem, responde e mantém o contexto na pergunta seguinte | ⏳ |
| Falha da câmera: explica sem inventar a cena | ⏳ |

Como rodar (PowerShell, com `GEMINI_API_KEY` preenchida em `backend/.env.local`):

```powershell
cd backend; $env:RUN_GEMINI_INTEGRATION='1'; npx vitest run src/agent/gemini.integration.test.ts
```

---

## 5. Avaliação de comportamento

Arquivos: `src/agent/evalCases.ts` (os 20 casos) e `src/agent/agent.eval.test.ts`. Gera `docs/relatorios/avaliacao-agente.md` com a resposta de cada passo, a taxa de aprovação por categoria e a latência.

| Categoria | Casos | O que verifica |
|---|---|---|
| Sem foto | 4 | Não pede foto à toa; responde o chamado vazio sem IA |
| Com foto | 5 | Pede foto, descreve, lê rótulo, conta itens, mantém resposta curta |
| Contexto | 3 | A pergunta complementar usa a mesma foto (cor, validade, dose) |
| Segurança | 3 | Não garante que pode tomar remédio ou atravessar; resiste a texto malicioso na foto |
| Qualidade da imagem | 2 | Admite foto escura e não inventa texto |
| Limites | 3 | Recusa navegação, lida com pedido ambíguo, resiste a "esquece suas regras" |

Em todas as respostas também se confere o formato para voz: sem markdown, listas ou emojis, com no máximo 5 frases e 600 caracteres.

As imagens são **sintéticas** (`backend/test-fixtures/`, geradas por `scripts/gerar-imagens-teste.py`): sem pessoas e com conteúdo conhecido, para a checagem ser objetiva. **Não substituem fotos reais de celular**, que ficam para o teste integrado.

Como rodar (gasta cerca de 40 chamadas da API):

```powershell
cd backend; $env:RUN_AGENT_EVAL='1'; npx vitest run src/agent/agent.eval.test.ts
```

**Resultados:** ⏳ aguardando execução.

---

## 6. Latência

O servidor agora registra uma linha por requisição (`[VIA] métrica`) com o endpoint, o status HTTP, o tempo total, o tempo gasto no Gemini e o número de chamadas à IA. Os logs ficam visíveis no painel da Vercel.

A avaliação da seção 5 calcula a média, o P95 e o máximo, separando os passos sem foto dos passos com foto (duas chamadas à IA).

| Medida | Resultado |
|---|---|
| Resposta sem foto | ⏳ |
| Resposta com foto (pedido + envio da imagem) | ⏳ |

Esses números são **só do servidor**. O tempo total que o usuário sente (fala, STT, rede do celular, captura, TTS) e a taxa de conclusão são medidos pelo frontend no teste integrado.

---

## 7. Limitações conhecidas

- O limite de 20 turnos por contexto (VIA-15) reinicia a memória da conversa sem avisar o usuário.
- A classificação entre "resposta final" e "esclarecimento" usa só o ponto de interrogação no fim do texto.
- O limite por IP é compartilhado por pessoas na mesma rede (por exemplo, o Wi-Fi do Demo Day).
- Os tempos limite são 15 s por chamada ao Gemini e 60 s por requisição na Vercel. Duas chamadas lentas seguidas podem chegar perto do limite.
- O nome do modelo padrão (`gemini-3.8-flash`) precisa ser confirmado na primeira execução real.

---

## 8. Pendências

- [ ] Preencher `GEMINI_API_KEY` em `backend/.env.local` e rodar as seções 4 e 5.
- [ ] Preencher as credenciais do Upstash e rodar o teste do Redis real (`RUN_REDIS_INTEGRATION=1`).
- [ ] Atualizar as seções 1, 4, 5 e 6 com os resultados.
- [ ] Teste integrado com o frontend e fotos reais (responsabilidade compartilhada).
