# Modelos do Porcupine

Coloque nesta pasta os dois arquivos binários gerados/baixados no Picovoice Console:

- `via.ppn`: palavra personalizada **VIA**, gerada para a plataforma **Web (WASM)** e idioma português (`pt`).
- `porcupine_params_pt.pv`: modelo de parâmetros do Porcupine correspondente ao idioma português.

Os nomes podem ser alterados por `VITE_PORCUPINE_KEYWORD_PATH` e
`VITE_PORCUPINE_MODEL_PATH` no arquivo `.env.local`.

Não substitua o modelo português por um modelo de outro idioma: a documentação
do Picovoice exige o arquivo `.pv` correspondente ao idioma da palavra-chave.
Os arquivos binários não são incluídos neste commit; obtenha-os no Picovoice
Console/repositório oficial e valide os termos de distribuição aplicáveis.
