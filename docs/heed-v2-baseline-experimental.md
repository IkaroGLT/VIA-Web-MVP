# Heed V2 — Baseline experimental para demonstração

**Projeto:** VIA Web MVP  
**Data do registro:** 06/12/2026  
**Branch de referência:** `feature/voice-agent`  
**Status:** baseline experimental; integração ao projeto principal ainda depende das etapas técnicas de migração e validação.

---

## 1. Decisão da equipe

Para manter o avanço das demais funcionalidades do VIA e preparar a apresentação, a equipe decidiu **manter temporariamente o modelo Heed V2 atual como baseline experimental de demonstração**, mesmo com falsos positivos identificados nos testes.

Neste momento:

- Não será iniciado um novo treinamento do modelo.
- Não serão feitos ajustes oportunistas de threshold, EnergyGate ou arquitetura apenas para melhorar os resultados da apresentação.
- O resultado atual será preservado como referência experimental.
- A prioridade permanece na evolução das demais Issues do VIA.
- A integração definitiva do Heed V2 ao fluxo principal de voz deverá seguir o planejamento técnico próprio e não é considerada concluída por este registro.

Esta decisão é uma priorização de escopo e prazo, **não uma aprovação técnica do detector para uso confiável**.

## 2. Configuração avaliada

A configuração experimental registrada foi:

| Parâmetro | Valor |
|---|---|
| Palavra de ativação | `VIA` |
| Threshold | `0.737` |
| Runtime de referência | ONNX Runtime Web — WASM |
| Janela de análise | 1 segundo |
| Avanço entre janelas | 100 ms |
| Regra de ativação | Duas janelas consecutivas acima do threshold |
| EnergyGate | Habilitado |
| EMA | Usada para visualização; a decisão de ativação utiliza a probabilidade bruta |

A configuração acima descreve a PoC experimental. Não significa que todos esses componentes já estejam integrados à branch principal do VIA Web MVP.

## 3. Resultados observados

Os resultados abaixo vêm de uma amostra pequena e exploratória. Servem para documentar o comportamento observado, não para estimar desempenho em uso real.

### 3.1. Amostras positivas

| Grupo | Amostras detectadas | Resultado |
|---|---:|---|
| Gravações humanas positivas | 4 de 4 | Todas detectadas |
| Amostras sintéticas positivas | 3 de 3 | Todas detectadas |

A detecção das amostras positivas é um sinal inicial, mas a quantidade de exemplos ainda é insuficiente para afirmar robustez entre pessoas, microfones, ambientes ou condições acústicas.

### 3.2. Amostras negativas

| Grupo | Amostras com falso positivo | Total | Taxa por arquivo |
|---|---:|---:|---:|
| Gravações humanas negativas | 8 | 8 | 100% |
| Amostras sintéticas negativas | 8 | 18 | 44,4% |

Nas oito gravações humanas negativas foram observadas 13 ativações no total. Os exemplos incluíam expressões como “bom dia”, “fala comigo”, “me ajuda”, “que horas são”, “tia”, “uma via”, “viaja” e “vida”.

**Observação sobre os relatórios:** os oito arquivos negativos humanos foram identificados com prefixo `neg_` e acabaram agrupados pelo avaliador sob o rótulo `sintetica_negativa`. A origem real desses oito arquivos é gravação humana. Portanto, a tabela deste documento corrige a classificação por origem; os resultados de detecção registrados permanecem os mesmos.

### 3.3. Interpretação

O principal problema observado é a alta incidência de ativações indevidas em fala que não deveria acionar a palavra de ativação. O EnergyGate, isoladamente, não impediu esses falsos positivos.

Com os dados atuais, o detector **não está validado para escuta contínua confiável**. Os resultados também não permitem concluir, sem auditoria adicional, se a causa está concentrada nos dados de treinamento, na diversidade acústica, no pipeline de áudio, no modelo ou na combinação desses fatores.

## 4. Limitações e uso na apresentação

Se o detector for utilizado na apresentação:

1. Apresentá-lo como protótipo experimental de reconhecimento da palavra de ativação.
2. Não afirmar que a detecção é confiável, robusta ou pronta para uso cotidiano.
3. Não utilizá-lo como mecanismo de segurança, prevenção de acidentes ou orientação de deslocamento.
4. Explicar que os testes identificaram falsos positivos e que a melhoria do modelo permanece como trabalho futuro.
5. Se ocorrerem ativações indevidas repetidas durante a demonstração, desabilitar a ativação automática e utilizar um acionamento manual para continuar a apresentação.

A palavra de ativação não deve ser apresentada como substituta de bengala, cão-guia, técnicas de orientação e mobilidade ou outros recursos assistivos.

## 5. Próximas etapas

Após a apresentação e a conclusão das prioridades atuais do VIA:

- Auditar os dados positivos e negativos e sua representatividade.
- Revisar a separação entre treino, validação e teste.
- Investigar os falsos positivos com gravações humanas.
- Verificar a equivalência do pré-processamento entre a PoC e o runtime no navegador.
- Definir uma nova estratégia de treinamento e avaliação.
- Ampliar os testes com diferentes falantes, dispositivos e ambientes.
- Estabelecer critérios mínimos de aceitação antes de habilitar escuta contínua no produto.

Qualquer novo modelo deverá ser comparado com esta baseline usando conjuntos de avaliação independentes e métricas explícitas de falsos positivos e falsos negativos.

## 6. Escopo deste registro

Este documento registra a decisão de priorização e os resultados experimentais disponíveis em 06/12/2026. Ele não altera o modelo, os thresholds, o EnergyGate, o runtime ou o código de integração do detector.

A migração do mecanismo de palavra de ativação no VIA Web MVP continua sendo uma atividade técnica separada, sujeita a revisão, testes e integração por Pull Request.

---

**Conclusão:** o Heed V2 atual será preservado como baseline experimental para a demonstração, com suas limitações declaradas. O treinamento e a otimização do detector ficam adiados, sem que isso represente validação para uso contínuo ou em cenários críticos.
