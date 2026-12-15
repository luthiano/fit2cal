/**
 * fit2cal — Configuração do usuário (Google Apps Script)
 * Licença: MIT
 *
 * Ajuste apenas os campos abaixo antes de executar previewSample(),
 * runFullBackfill() ou setupTrigger().
 *
 * Aviso: nunca publique este arquivo com IDs privados ou endereços pessoais
 * em repositórios públicos.
 */

const FIT2CAL_CONFIG = {
  /**
   * ID da pasta no Google Drive onde seus arquivos .fit são salvos
   * (ex.: pasta de backup do Zepp).
   * Como achar: abra a pasta no navegador e copie o trecho após "/folders/".
   */
  DRIVE_FOLDER_ID: 'COLE_AQUI_O_ID_DA_PASTA_NO_DRIVE',

  /**
   * Se true, também varre subpastas dentro da pasta principal (ex.: 2025/, 2026/).
   */
  INCLUDE_SUBFOLDERS: true,

  /**
   * Nome do calendário de destino na sua conta Google Calendar.
   * Ex.: 'Pessoal', 'Treinos' ou deixe vazio e preencha CALENDAR_ID.
   */
  CALENDAR_NAME: 'Pessoal',

  /**
   * Opcional: ID explícito do calendário (tem prioridade sobre CALENDAR_NAME).
   * Use 'primary' para sua agenda principal ou o e-mail/ID de um calendário secundário.
   */
  CALENDAR_ID: '',

  /**
   * Se false (padrão), aborta com aviso caso CALENDAR_NAME não exista,
   * evitando criar um calendário duplicado por acidente.
   */
  CREATE_CALENDAR_IF_MISSING: false,

  /**
   * Idioma dos títulos e descrições: 'pt-BR' ou 'en'.
   */
  LANGUAGE: 'pt-BR',

  /**
   * Anexar o arquivo .fit do Google Drive nativamente no evento do Calendar
   * (requer Serviço Avançado "Google Calendar API" habilitado no Apps Script).
   */
  ATTACH_DRIVE_FILE: true,

  /**
   * Incluir link do arquivo no Google Drive na descrição do evento.
   */
  INCLUDE_DRIVE_LINK_IN_DESCRIPTION: true,

  /**
   * Modo de identificação do local (campo "location" do evento):
   * - 'area' : Bairro, Cidade - UF (recomendado: útil e sem expor nº exato da casa)
   * - 'full' : Endereço completo retornado pelo Google Maps Geocoder
   * - 'off'  : Não preenche o campo local via geocodificação reversa
   */
  LOCATION_MODE: 'area',

  /**
   * Locais nomeados por geofence (opcional, prioridade máxima, 0 chamadas de rede).
   * Se um treino com GPS começar dentro do raio informado, o nome abaixo é usado.
   * Exemplo:
   * { name: 'Parque Central, Fortaleza - CE', lat: -3.745, lng: -38.490, radiusMeters: 600 }
   */
  NAMED_PLACES: [],

  /**
   * Locais padrão opcionais para treinos indoor / sem GPS (por chave de atividade).
   * Deixe vazio ('') se treina em locais variados.
   * Chaves suportadas: 'strength', 'treadmill', 'indoor_cycling', 'pool_swimming',
   * 'functional', 'yoga', 'pilates', 'indoor_rowing', 'elliptical', 'default_indoor'.
   */
  INDOOR_DEFAULT_LOCATIONS: {
    strength: '',
    treadmill: '',
    indoor_cycling: '',
    pool_swimming: '',
    default_indoor: ''
  },

  /**
   * Cor opcional do evento no Google Calendar ('1' a '11', ou '' para cor padrão do calendário).
   * Referência rápida: '1'=Lavanda, '2'=Sálvia, '7'=Pavão, '9'=Mirtilo, '10'=Manjericão.
   */
  EVENT_COLOR_ID: '',

  /**
   * Quantidade máxima de arquivos processados por execução do backfill histórico.
   * 25 arquivos levam ~15-35s, bem abaixo do limite de 6 min do Apps Script.
   */
  BACKFILL_BATCH_SIZE: 25,

  /**
   * Intervalo (em minutos) da sincronização automática criada por setupTrigger().
   * Valores válidos no Apps Script: 5, 10, 15 ou 30.
   */
  SYNC_INTERVAL_MINUTES: 30,

  /**
   * Se true, simula tudo e imprime no Log sem criar eventos no Calendar.
   */
  DRY_RUN: false
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { FIT2CAL_CONFIG };
}
