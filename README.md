# fit2cal

Sincronize automaticamente seus arquivos de treino `.fit` (Google Drive) como eventos reais no **Google Calendar**, com anexo nativo do arquivo `.fit`, emoji por modalidade, suporte a treinos **outdoor e indoor**, e detecção inteligente de local — rodando 100% na sua própria conta Google via **Google Apps Script**, sem servidor, sem custo e sem terceiros.

> **English summary:** Self-hosted Google Apps Script that parses `.fit` workout files from a Google Drive folder (outdoor GPS and indoor workouts), creates real Google Calendar events with emoji titles, rich metrics, optional privacy-friendly location reverse geocoding, and native Google Drive `.fit` file attachments (`supportsAttachments: true`). Zero backend, zero OAuth Marketplace review, MIT licensed.

---

## Principais recursos

- **Importação histórica segura (Backfill em lotes):** importa dezenas ou centenas de arquivos `.fit` antigos em lotes configuráveis (padrão: 25 por execução), com continuação automática em 1 minuto e trava de tempo abaixo do limite de 6 minutos do Apps Script.
- **Sincronização incremental automática:** gatilho periódico (ex.: a cada 30 min) que processa apenas arquivos novos/atualizados.
- **Idempotência (zero duplicatas):** grava `fitFileId` em `extendedProperties.private` de cada evento; reexecuções nunca duplicam treinos.
- **Anexo nativo do `.fit` no evento:** vincula o arquivo do Google Drive direto no evento do Calendar (`Calendar.Events.insert` com `supportsAttachments: true`). Clicando no anexo, você abre o treino no Drive e pode visualizar mapa e gráficos interativos no [Free FIT Viewer](https://luthiano.com/free-fit-viewer/).
- **Títulos com emoji + suporte completo a treinos indoor:**
  - Outdoor com distância: `🏃‍♂️ Corrida · 8,2 km (47 min)`, `🚴 Ciclismo · 32,4 km (1h 10min)`
  - Indoor sem GPS: `🏋️ Musculação · 52 min`, `🏃‍♂️ Corrida (Esteira) · 5,0 km (30 min)`, `🏊 Natação (Piscina) · 1.500 m (35 min)`, `🧘 Ioga · 35 min`
- **Localização inteligente e privada (`location`):**
  - Treinos com GPS: usa o serviço nativo gratuito `Maps.newGeocoder().reverseGeocode()` do Apps Script (sem chave de API, até 1.000 consultas/dia em contas Gmail), com cache por célula de ~110 m, geofences nomeados (`NAMED_PLACES`) e modo padrão `'area'` (`Bairro, Cidade - UF`) para não expor o número exato de residência.
  - Treinos indoor (sem GPS): mantém o campo vazio por padrão ou usa mapeamento opcional em `INDOOR_DEFAULT_LOCATIONS`.
- **Parser `.fit` puro em JavaScript:** sem dependências externas, compatível com FIT 1.0/2.0, arquivos encadeados, timestamps comprimidos, `.fit.gz` e leitura em streaming de registros (baixo uso de memória).

---

## Como instalar e usar (5 minutos)

### 1. Criar o projeto no Google Apps Script
1. Acesse [script.google.com](https://script.google.com) na mesma conta Google do seu Drive e Calendar e clique em **Novo projeto** (renomeie para `fit2cal`).
2. Copie o conteúdo dos 4 arquivos de `src/` para o editor do Apps Script (criando um arquivo para cada):
   - `Config.gs`
   - `FitParser.gs`
   - `Formatter.gs`
   - `Sync.gs`
3. No menu lateral esquerdo do Apps Script, clique em **Serviços (`+`)**, selecione **Google Calendar API** (versão `v3`, identificador `Calendar`) e clique em **Adicionar**.
   - *(Opcional via `clasp`)* Se preferir subir pela linha de comando, o manifesto `src/appsscript.json` já declara o serviço avançado `Calendar v3`.

### 2. Configurar `Config.gs`
1. Abra no navegador a pasta do Google Drive onde o app (ex.: Zepp) salva os arquivos `.fit` e copie o ID após `/folders/` na URL.
2. Cole em `DRIVE_FOLDER_ID`.
3. Ajuste `CALENDAR_NAME` (padrão: `'Pessoal'`, ou informe `CALENDAR_ID`).
4. Ajuste `LOCATION_MODE` (`'area'`, `'full'` ou `'off'`), e opcionalmente `NAMED_PLACES` ou `INDOOR_DEFAULT_LOCATIONS`.

### 3. Testar antes de importar (Dry-run)
1. No menu superior do editor, escolha a função **`previewSample`** e clique em **Executar**.
2. Autorize as permissões da sua própria conta Google na primeira execução.
3. Confira nos **Registros de execução** os títulos, horários, locais e descrições gerados para até 5 arquivos reais (nenhum evento é criado nesta etapa).

### 4. Importar todo o histórico e ativar a automação
1. Execute **`runFullBackfill`** uma única vez: o script importa os arquivos antigos em lotes de 25 e agenda automaticamente a continuação em 1 minuto até concluir 100% do histórico.
2. Após concluir, execute **`setupTrigger`** uma vez para manter os novos treinos sincronizados automaticamente a cada 30 minutos.

---

## Módulo opcional: Importação histórica híbrida (`extras/ArchiveCsvImport.gs`)

Se você possui um histórico antigo (centenas ou milhares de treinos) vindo de um **export oficial de conta do Strava®** (`activities.csv` + pasta `activities/` contendo arquivos `.fit.gz`, `.tcx.gz` e `.gpx`), pode importá-lo sem duplicar o que já existe na agenda:

1. No mesmo projeto `fit2cal` no Apps Script, adicione um 5º arquivo chamado `ArchiveCsvImport.gs` com o conteúdo de [`extras/ArchiveCsvImport.gs`](extras/ArchiveCsvImport.gs).
2. Suba o `activities.csv` (e, opcionalmente, a pasta `activities/` com os arquivos `.fit.gz`, `.tcx.gz` e `.gpx`) para o Google Drive e preencha `CSV_FILE_ID` e `ACTIVITIES_FOLDER_ID` em `ARCHIVE_IMPORT_CONFIG`.
3. Execute **`previewArchiveDiff()`** para conferir no Log quantos treinos já existem no calendário (por ID exato ou janela de ±5 min + pista de treino) e quantos novos eventos serão criados.
4. Execute **`runArchiveBackfill()`** uma única vez: o importador cria lotes cadenciados (padrão: 35 eventos a cada 10 min, com pausa e backoff exponencial contra o filtro anti-spam do Google Calendar), anexa o arquivo original correspondente (`fit.gz`, `tcx.gz` ou `gpx`) e extrai o local inicial do GPS quando disponível.
5. **Reversibilidade:** todos os eventos criados recebem `fit2calSource='archive_csv'`; se precisar desfazer, **`rollbackArchiveImport()`** remove apenas esse lote sem afetar seus compromissos pessoais nem os treinos sincronizados pelo fluxo principal `.fit`.

---

## Módulo opcional: Exportar consistência anual para GitHub Gist (`extras/ExportHeatmapGist.gs`)

Alimenta automaticamente um **GitHub Gist público** com o arquivo `workouts.json` anônimo compatível com o widget **[workout-heatmap](https://github.com/luthiano/workout-heatmap)** (estilo calendário de contribuições do GitHub):

1. No mesmo projeto `fit2cal` no Apps Script, adicione o arquivo `ExportHeatmapGist.gs` com o conteúdo de [`extras/ExportHeatmapGist.gs`](extras/ExportHeatmapGist.gs).
2. Crie um **Personal Access Token** no GitHub com permissão restrita apenas a **Gists** e salve-o em *Configurações do projeto > Propriedades do script* com a chave `HEATMAP_GITHUB_TOKEN`.
3. Execute **`previewHeatmapExport()`** para confirmar no Log que apenas treinos gerados pelo `fit2cal` são agregados (compromissos pessoais da agenda são 100% ignorados) e que nenhum dado de GPS, endereço, horário exato ou FC é incluído.
4. Execute **`exportHeatmapToGist()`** para criar (ou atualizar) o Gist público `workouts.json`, copie o `GIST_ID` retornado para `HEATMAP_EXPORT_CONFIG.GIST_ID` e rode **`setupHeatmapDailyTrigger()`** uma única vez para atualização diária automática.

---

## Testes locais (Node.js)

Os mesmos arquivos `.gs` podem ser testados localmente com Node.js (sem dependências npm):

```bash
node tests/run-tests.js
```

---

## Privacidade e Propriedade Intelectual

- **Zero coleta de dados:** o código roda integralmente na sua conta Google. Nenhum dado é enviado a servidores de terceiros. Coordenadas GPS brutas nunca são gravadas na descrição do evento.
- **Projeto independente:** desenvolvido de forma independente, sem vínculo institucional com qualquer órgão público ou fabricante de dispositivos.
- **Marcas e formato `.FIT`:** o formato e protocolo `.FIT` (Flexible and Interoperable Data Transfer) é tecnologia proprietária da Garmin International, Inc. (Garmin Ltd. ou suas subsidiárias). Garmin®, ANT+®, Amazfit® e Zepp® (Zepp Health Corporation), COROS®, Polar®, Suunto®, Strava® (Strava, Inc.), Google Drive™, Google Calendar™ e Google Workspace™ (Google LLC) são marcas registradas de seus respectivos proprietários, mencionadas apenas de forma nominativa para descrever compatibilidade técnica com arquivos exportados pelo usuário.

## Licença

[MIT](LICENSE)
