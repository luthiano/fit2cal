/**
 * fit2cal — Módulo opcional: Importação histórica híbrida via CSV + anexos (tcx.gz, fit.gz, gpx)
 * Compatível com o export oficial de conta do Strava® (activities.csv + pasta activities/).
 * Licença: MIT
 *
 * Reaproveita FIT2CAL_CONFIG (Config.gs), parseFitSummary (FitParser.gs),
 * classifyWorkoutActivity / buildEventTitle / resolveWorkoutLocation (Formatter.gs)
 * e resolveTargetCalendarId_ (Sync.gs) no mesmo projeto Google Apps Script.
 *
 * Funções principais:
 * 1. previewArchiveDiff()    -> Dry-run: mostra quantos treinos já existem no Calendar e quantos serão importados
 * 2. runArchiveBackfill()    -> Importação em lotes cadenciados com continuação automática e backoff
 * 3. removeArchiveTriggers() -> Remove gatilhos temporários deste importador
 * 4. rollbackArchiveImport() -> Desfaz (apaga) SOMENTE eventos marcados com fit2calSource='archive_csv'
 *
 * Aviso de marcas: Strava® é marca registrada da Strava, Inc. Este módulo é independente,
 * não utiliza a API do Strava e apenas lê arquivos exportados pelo próprio usuário.
 */

const ARCHIVE_IMPORT_CONFIG = {
  /**
   * ID do arquivo activities.csv enviado ao seu Google Drive.
   * Como achar: clique com o botão direito no arquivo no Drive -> Compartilhar -> Copiar link
   * e pegue o trecho entre "/d/" e "/view".
   */
  CSV_FILE_ID: 'COLE_AQUI_O_ID_DO_ACTIVITIES_CSV',

  /**
   * ID da pasta "activities" do export no Google Drive (contendo .fit.gz, .tcx.gz, .gpx).
   * Deixe vazio ('') se quiser importar apenas os dados do CSV sem anexos.
   */
  ACTIVITIES_FOLDER_ID: '',

  /**
   * Se true e ACTIVITIES_FOLDER_ID estiver preenchido, anexa o arquivo original
   * (.fit.gz, .tcx.gz, .gpx, .fit, .tcx ou .gpx.gz) nativamente no evento do Calendar.
   */
  ATTACH_ARCHIVE_FILES: true,

  /**
   * Se true, tenta extrair a coordenada inicial de GPS dos arquivos .fit.gz/.fit, .tcx.gz/.tcx
   * e .gpx/.gpx.gz para preencher o campo "location" (usando LOCATION_MODE e NAMED_PLACES de Config.gs).
   */
  EXTRACT_GPS_LOCATION_FROM_FILES: true,

  /**
   * Incluir link de referência do treino (https://www.strava.com/activities/<id>) na descrição.
   */
  INCLUDE_ACTIVITY_URL: true,

  /**
   * Os timestamps do export oficial do Strava vêm em UTC.
   * Mantenha true para o export padrão; mude para false apenas se o CSV estiver em hora local.
   */
  CSV_DATE_ASSUME_UTC: true,

  /**
   * Janela de tolerância (em minutos) para detectar treinos já existentes no Calendar
   * criados anteriormente (ex.: por Zapier, Notion ou cadastro manual).
   */
  DEDUP_WINDOW_MINUTES: 5,

  /**
   * Se true, evita confundir um treino com um compromisso comum no mesmo horário:
   * só considera duplicata heurística se o evento existente tiver pista de treino
   * (emoji/palavra-chave de esporte) ou duração parecida (±20%).
   */
  DEDUP_REQUIRE_WORKOUT_HINT: true,

  /**
   * Quantidade de novos eventos criados por lote (recomendado: 30-40 para evitar
   * o filtro anti-spam de velocidade do Google Calendar em históricos de 1.000+ treinos).
   */
  BATCH_SIZE: 35,

  /**
   * Intervalo (em minutos) entre lotes automáticos do backfill.
   * 35 eventos a cada 10 min = ~210/hora (~1.000 treinos em ~4h30 sem bloqueios).
   */
  BATCH_INTERVAL_MINUTES: 10,

  /**
   * Pausa (ms) entre inserções na API do Google Calendar.
   */
  INSERT_SLEEP_MS: 350,

  /**
   * Se true, apenas simula sem gravar eventos no Calendar.
   */
  DRY_RUN: false
};

const ARCHIVE_SOURCE_TAG = 'archive_csv';
const ARCHIVE_PROP_CURSOR_ROW = 'fit2cal_archive_cursor_row';

const PT_MONTHS_MAP = {
  jan: 0, janeiro: 0,
  fev: 1, fevereiro: 1, feb: 1, february: 1,
  mar: 2, 'março': 2, marco: 2, march: 2,
  abr: 3, abril: 3, apr: 3, april: 3,
  mai: 4, maio: 4, may: 4,
  jun: 5, junho: 5, june: 5,
  jul: 6, julho: 6, july: 6,
  ago: 7, agosto: 7, aug: 7, august: 7,
  set: 8, setembro: 8, sep: 8, sept: 8, september: 8,
  out: 9, outubro: 9, oct: 9, october: 9,
  nov: 10, novembro: 10, november: 10,
  dez: 11, dezembro: 11, dec: 11, december: 11
};

const WORKOUT_HINT_REGEX = /[\u{1F3C3}\u{1F6B4}\u{1F3CB}\u{1F3CA}\u{1F6B6}\u{1F9D8}\u{1F938}\u{1F6A3}\u{1F6B5}\u{1F97E}\u{1F3BE}\u{26BD}\u{1F3C0}\u{1F94A}\u{1F525}\u{1F3C5}]|corrida|\brun\b|running|treadmill|esteira|ciclismo|pedalada|\bride\b|cycling|bike|muscula|strength|weight|treino|workout|nata[çc][ãa]o|\bswim\b|caminhada|\bwalk\b|trilha|\bhike\b|ioga|yoga|pilates|funcional|hiit|crossfit|strava|fit2cal|zepp|amazfit|garmin/iu;

// ============================================================================
// FUNÇÕES PÚBLICAS (Google Apps Script)
// ============================================================================

/**
 * Dry-run completo: lê o activities.csv, cruza com a agenda de destino e a pasta activities/,
 * e imprime no Log quantos treinos já existem, quantos são novos e amostras formatadas.
 */
function previewArchiveDiff() {
  validateArchiveConfig_();
  const calendarId = resolveTargetCalendarId_();
  const activities = loadArchiveCsvActivities_();
  const fileIndex = indexArchiveFolderFiles_(ARCHIVE_IMPORT_CONFIG.ACTIVITIES_FOLDER_ID);

  if (!activities.length) {
    Logger.log('Nenhuma atividade válida encontrada no CSV.');
    return;
  }

  const range = getDateBounds_(activities);
  const existingEvents = fetchExistingCalendarEvents_(calendarId, range.minDate, range.maxDate);

  let alreadyExact = 0;
  let alreadyHeuristic = 0;
  let toCreate = 0;
  const formatCounts = { 'fit.gz': 0, 'tcx.gz': 0, gpx: 0, other: 0, none: 0 };
  const sampleNew = [];
  const sampleDups = [];

  for (let i = 0; i < activities.length; i++) {
    const act = activities[i];
    const match = findMatchingCalendarEvent(act, existingEvents, ARCHIVE_IMPORT_CONFIG);
    if (match.matched) {
      if (match.reason === 'exact_id') alreadyExact++;
      else {
        alreadyHeuristic++;
        if (sampleDups.length < 5) {
          sampleDups.push(act.startTime.toISOString() + ' | CSV: "' + act.rawName + '" <-> Cal: "' + match.eventSummary + '"');
        }
      }
      continue;
    }

    toCreate++;
    const matchedFile = matchArchiveDriveFile_(act.rawFilename, fileIndex);
    const fmtKey = classifyArchiveFileExt(matchedFile ? matchedFile.getName() : '');
    formatCounts[fmtKey] = (formatCounts[fmtKey] || 0) + 1;

    if (sampleNew.length < 5) {
      const normalized = archiveRowToSummary(act, null);
      const activityMeta = classifyWorkoutActivity(normalized);
      const title = buildEventTitle(normalized, activityMeta, FIT2CAL_CONFIG.LANGUAGE);
      sampleNew.push(
        title + ' | ' + act.startTime.toISOString() +
        ' | Anexo: ' + (matchedFile ? matchedFile.getName() : '(somente CSV)')
      );
    }
  }

  Logger.log('=== PRÉVIA DA IMPORTAÇÃO HISTÓRICA (DRY-RUN) ===');
  Logger.log('Total de atividades válidas no CSV: ' + activities.length);
  Logger.log('Já existentes (ID exato): ' + alreadyExact);
  Logger.log('Já existentes (duplicata por horário + treino): ' + alreadyHeuristic);
  Logger.log('Novos treinos a importar: ' + toCreate);
  Logger.log('Anexos encontrados para os novos treinos: fit.gz=' + formatCounts['fit.gz'] +
    ', tcx.gz=' + formatCounts['tcx.gz'] +
    ', gpx=' + formatCounts.gpx +
    ', outros=' + formatCounts.other +
    ', sem arquivo=' + formatCounts.none);

  if (sampleDups.length) {
    Logger.log('--- Amostra de duplicatas detectadas (serão ignoradas) ---');
    sampleDups.forEach(function (line) { Logger.log('  ' + line); });
  }
  if (sampleNew.length) {
    Logger.log('--- Amostra de novos eventos a criar ---');
    sampleNew.forEach(function (line) { Logger.log('  ' + line); });
  }
}

/**
 * Executa (ou continua) a importação histórica em lotes cadenciados com proteção
 * contra o limite de 6 min do Apps Script e o limite anti-spam do Google Calendar.
 */
function runArchiveBackfill() {
  validateArchiveConfig_();
  removeArchiveTriggers();

  const calendarId = resolveTargetCalendarId_();
  const activities = loadArchiveCsvActivities_();
  if (!activities.length) {
    Logger.log('Nenhuma atividade encontrada no CSV.');
    return;
  }

  const fileIndex = indexArchiveFolderFiles_(ARCHIVE_IMPORT_CONFIG.ACTIVITIES_FOLDER_ID);
  const props = PropertiesService.getScriptProperties();
  const startRow = Number(props.getProperty(ARCHIVE_PROP_CURSOR_ROW) || 0);

  if (startRow >= activities.length) {
    props.deleteProperty(ARCHIVE_PROP_CURSOR_ROW);
    Logger.log('Importação histórica já concluída (' + activities.length + ' linhas).');
    return;
  }

  // Carrega somente os eventos do calendário na faixa de datas das linhas ainda pendentes
  const pendingSlice = activities.slice(startRow);
  const range = getDateBounds_(pendingSlice);
  const existingEvents = fetchExistingCalendarEvents_(calendarId, range.minDate, range.maxDate);

  const batchSize = ARCHIVE_IMPORT_CONFIG.BATCH_SIZE || 35;
  const runStartedMs = Date.now();
  const MAX_RUN_MS = 4 * 60 * 1000;
  const geoDeps = buildGeoDeps_();

  let created = 0;
  let skipped = 0;
  let failed = 0;
  let rateLimited = false;
  let nextRow = startRow;

  for (let i = startRow; i < activities.length; i++) {
    if (created >= batchSize || (Date.now() - runStartedMs) >= MAX_RUN_MS) {
      break;
    }

    const act = activities[i];
    const match = findMatchingCalendarEvent(act, existingEvents, ARCHIVE_IMPORT_CONFIG);
    if (match.matched) {
      skipped++;
      nextRow = i + 1;
      continue;
    }

    try {
      const matchedFile = matchArchiveDriveFile_(act.rawFilename, fileIndex);
      let gpsCoords = null;
      if (matchedFile && ARCHIVE_IMPORT_CONFIG.EXTRACT_GPS_LOCATION_FROM_FILES) {
        gpsCoords = extractStartCoordsFromDriveFile_(matchedFile);
      }

      const summary = archiveRowToSummary(act, gpsCoords);
      const activityMeta = classifyWorkoutActivity(summary);
      const locationText = resolveWorkoutLocation(summary, activityMeta, FIT2CAL_CONFIG, geoDeps);
      const title = buildEventTitle(summary, activityMeta, FIT2CAL_CONFIG.LANGUAGE);
      const fileMeta = matchedFile
        ? { id: matchedFile.getId(), url: matchedFile.getUrl(), name: matchedFile.getName() }
        : null;
      const description = buildArchiveEventDescription(summary, activityMeta, act, fileMeta, locationText, FIT2CAL_CONFIG, ARCHIVE_IMPORT_CONFIG);

      const eventResource = {
        summary: title,
        description: description,
        start: { dateTime: summary.startTime.toISOString() },
        end: { dateTime: summary.endTime.toISOString() },
        extendedProperties: {
          private: {
            fit2calSource: ARCHIVE_SOURCE_TAG,
            stravaActivityId: String(act.activityId),
            fit2calVersion: FIT2CAL_VERSION
          }
        }
      };

      if (locationText) {
        eventResource.location = locationText;
      }
      if (FIT2CAL_CONFIG.EVENT_COLOR_ID) {
        eventResource.colorId = String(FIT2CAL_CONFIG.EVENT_COLOR_ID);
      }

      const optionalArgs = {};
      if (matchedFile && ARCHIVE_IMPORT_CONFIG.ATTACH_ARCHIVE_FILES) {
        eventResource.attachments = [
          {
            fileUrl: matchedFile.getUrl(),
            title: matchedFile.getName(),
            mimeType: resolveArchiveMimeType(matchedFile.getName())
          }
        ];
        optionalArgs.supportsAttachments = true;
      }

      if (ARCHIVE_IMPORT_CONFIG.DRY_RUN || FIT2CAL_CONFIG.DRY_RUN) {
        Logger.log('[DRY_RUN] Criaria: ' + title + ' | ' + summary.startTime.toISOString() +
          ' | Local: ' + (locationText || '(vazio)') +
          ' | Anexo: ' + (matchedFile ? matchedFile.getName() : 'nenhum'));
        created++;
        nextRow = i + 1;
        continue;
      }

      insertCalendarEventWithBackoff_(eventResource, calendarId, optionalArgs);
      // Atualiza o índice local em memória para prevenir duplicatas dentro do próprio CSV
      existingEvents.push({
        startMs: summary.startTime.getTime(),
        endMs: summary.endTime.getTime(),
        summary: title,
        description: description,
        stravaActivityId: String(act.activityId),
        fitFileId: ''
      });

      created++;
      nextRow = i + 1;
      Utilities.sleep(ARCHIVE_IMPORT_CONFIG.INSERT_SLEEP_MS || 350);
    } catch (err) {
      if (isRateLimitError_(err)) {
        rateLimited = true;
        Logger.log('Limite de taxa do Google Calendar atingido na linha ' + i + '. Pausando lote com segurança: ' + err.message);
        break;
      }
      failed++;
      nextRow = i + 1;
      Logger.log('Erro na atividade #' + act.activityId + ' (' + act.rawName + '): ' + err.message);
    }
  }

  if (nextRow < activities.length && !ARCHIVE_IMPORT_CONFIG.DRY_RUN && !FIT2CAL_CONFIG.DRY_RUN) {
    props.setProperty(ARCHIVE_PROP_CURSOR_ROW, String(nextRow));
    const waitMin = rateLimited ? 30 : (ARCHIVE_IMPORT_CONFIG.BATCH_INTERVAL_MINUTES || 10);
    ScriptApp.newTrigger('runArchiveBackfill')
      .timeBased()
      .after(waitMin * 60 * 1000)
      .create();
    Logger.log(
      'Lote concluído: criados=' + created +
      ', já existentes=' + skipped +
      ', erros=' + failed +
      ', progresso=' + nextRow + '/' + activities.length +
      '. Próximo lote agendado em ' + waitMin + ' minutos.'
    );
  } else {
    props.deleteProperty(ARCHIVE_PROP_CURSOR_ROW);
    Logger.log(
      'Importação histórica finalizada! Total=' + activities.length +
      ', criados neste lote=' + created +
      ', ignorados=' + skipped +
      ', erros=' + failed + '.'
    );
  }
}

/**
 * Remove gatilhos temporários de runArchiveBackfill (não mexe no gatilho contínuo do fit2cal).
 */
function removeArchiveTriggers() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(function (t) {
    if (t.getHandlerFunction() === 'runArchiveBackfill') {
      ScriptApp.deleteTrigger(t);
    }
  });
}

/**
 * Reseta apenas o cursor local do backfill histórico (não apaga eventos do Calendar).
 */
function resetArchiveCursor() {
  PropertiesService.getScriptProperties().deleteProperty(ARCHIVE_PROP_CURSOR_ROW);
  Logger.log('Cursor de importação histórica zerado.');
}

/**
 * Rollback seguro: apaga SOMENTE eventos criados por este módulo (fit2calSource='archive_csv').
 * Nunca apaga compromissos pessoais nem eventos sincronizados pelo fit2cal (.fit do Drive).
 */
function rollbackArchiveImport() {
  validateArchiveConfig_();
  removeArchiveTriggers();
  const calendarId = resolveTargetCalendarId_();
  const runStartedMs = Date.now();
  const MAX_RUN_MS = 4 * 60 * 1000;

  let pageToken = null;
  let deleted = 0;
  let hasMore = false;

  do {
    const resp = Calendar.Events.list(calendarId, {
      privateExtendedProperty: 'fit2calSource=' + ARCHIVE_SOURCE_TAG,
      maxResults: 100,
      singleEvents: false,
      showDeleted: false,
      pageToken: pageToken
    });
    const items = (resp && resp.items) || [];
    for (let i = 0; i < items.length; i++) {
      if ((Date.now() - runStartedMs) >= MAX_RUN_MS) {
        hasMore = true;
        break;
      }
      Calendar.Events.remove(calendarId, items[i].id);
      deleted++;
      Utilities.sleep(200);
    }
    if (hasMore) break;
    pageToken = resp.nextPageToken;
  } while (pageToken);

  PropertiesService.getScriptProperties().deleteProperty(ARCHIVE_PROP_CURSOR_ROW);
  Logger.log('Rollback: removidos ' + deleted + ' eventos com fit2calSource=' + ARCHIVE_SOURCE_TAG +
    (hasMore ? '. Execute rollbackArchiveImport() novamente para remover o restante.' : '. Concluído.'));
}

// ============================================================================
// PARSERS E LÓGICA PURA (TESTÁVEL EM NODE.JS / V8)
// ============================================================================

/**
 * Parser RFC-4180 de CSV em JS puro (suporta aspas, vírgulas internas, quebras de linha e BOM UTF-8).
 */
function parseCsvRows(text) {
  if (!text) return [];
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\r') {
        if (clean[i + 1] === '\n') i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else if (ch === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function normalizeHeaderKey(header) {
  return String(header || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function parseLocaleFloat(raw) {
  if (raw == null) return null;
  let s = String(raw).trim();
  if (!s) return null;
  // Trata "1.234,56" (PT-BR) vs "1,234.56" (EN) vs "8,21"
  if (s.indexOf(',') !== -1 && s.indexOf('.') !== -1) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (s.indexOf(',') !== -1) {
    s = s.replace(',', '.');
  }
  const num = Number(s);
  return Number.isFinite(num) ? num : null;
}

/**
 * Converte datas do export do Strava (EN, PT-BR ou ISO-8601) para Date.
 * Exemplos suportados:
 * - "Oct 12, 2021, 9:15:32 AM"
 * - "12 de out. de 2021, 09:15:32"
 * - "12 de out de 2021 09:15:32"
 * - "2021-10-12T09:15:32Z"
 */
function parseArchiveDate(raw, assumeUtc) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;

  // 1. ISO-8601
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?$/);
  if (iso) {
    if (iso[7]) return new Date(s);
    const y = Number(iso[1]);
    const mo = Number(iso[2]) - 1;
    const d = Number(iso[3]);
    const h = Number(iso[4]);
    const mi = Number(iso[5]);
    const se = Number(iso[6] || 0);
    return assumeUtc ? new Date(Date.UTC(y, mo, d, h, mi, se)) : new Date(y, mo, d, h, mi, se);
  }

  // 2. Português: "12 de out. de 2021, 09:15:32" ou "12 de out de 2021 09:15:32"
  const pt = s.match(/^(\d{1,2})\s+de\s+([a-zçáéíóú]+)\.?\s+de\s+(\d{4})[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?$/i);
  if (pt) {
    const day = Number(pt[1]);
    const monKey = pt[2].toLowerCase();
    const month = PT_MONTHS_MAP[monKey];
    const year = Number(pt[3]);
    let hour = Number(pt[4]);
    const min = Number(pt[5]);
    const sec = Number(pt[6] || 0);
    const ampm = pt[7] ? pt[7].toUpperCase() : null;
    if (ampm === 'PM' && hour < 12) hour += 12;
    if (ampm === 'AM' && hour === 12) hour = 0;
    if (month !== undefined) {
      return assumeUtc ? new Date(Date.UTC(year, month, day, hour, min, sec)) : new Date(year, month, day, hour, min, sec);
    }
  }

  // 3. Inglês: "Oct 12, 2021, 9:15:32 AM" ou "Oct 12, 2021 21:15:32"
  const en = s.match(/^([a-z]+)\.?\s+(\d{1,2}),\s*(\d{4})[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?$/i);
  if (en) {
    const monKey = en[1].toLowerCase();
    const month = PT_MONTHS_MAP[monKey];
    const day = Number(en[2]);
    const year = Number(en[3]);
    let hour = Number(en[4]);
    const min = Number(en[5]);
    const sec = Number(en[6] || 0);
    const ampm = en[7] ? en[7].toUpperCase() : null;
    if (ampm === 'PM' && hour < 12) hour += 12;
    if (ampm === 'AM' && hour === 12) hour = 0;
    if (month !== undefined) {
      return assumeUtc ? new Date(Date.UTC(year, month, day, hour, min, sec)) : new Date(year, month, day, hour, min, sec);
    }
  }

  // Fallback nativo
  const parsed = new Date(assumeUtc && !/[Z+-]\d{2}:?\d{2}$/.test(s) ? (s + ' UTC') : s);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Mapeia o texto da coluna "Activity Type" / "Tipo de atividade" para (sportCode, subSportCode) do FIT.
 */
function mapArchiveSportType(rawType, rawName) {
  const t = normalizeHeaderKey(rawType);
  const n = normalizeHeaderKey(rawName);

  if (/trail run|corrida em trilha|trilha.*corrida/.test(t)) return { sportCode: 1, subSportCode: 3 };
  if (/virtual run|corrida virtual|treadmill|esteira/.test(t) || (/run|corrida/.test(t) && /esteira|treadmill/.test(n))) {
    return { sportCode: 1, subSportCode: 1 };
  }
  if (/^run$|^corrida$/.test(t) || /corrida/.test(t)) return { sportCode: 1, subSportCode: 0 };

  if (/virtual ride|pedalada virtual|spinning|indoor cycl/.test(t) || (/ride|pedalada|ciclismo/.test(t) && /indoor|spinning|rolo|zwift/.test(n))) {
    return { sportCode: 2, subSportCode: 6 };
  }
  if (/mountain bike|mtb/.test(t)) return { sportCode: 2, subSportCode: 8 };
  if (/gravel/.test(t)) return { sportCode: 2, subSportCode: 46 };
  if (/ride|pedalada|ciclismo|ebike|e-bike/.test(t)) return { sportCode: 2, subSportCode: 7 };

  if (/weight training|treino com peso|musculacao|strength/.test(t)) return { sportCode: 10, subSportCode: 20 };
  if (/crossfit|hiit|funcional|functional/.test(t)) return { sportCode: 62, subSportCode: 70 };
  if (/yoga|ioga/.test(t)) return { sportCode: 10, subSportCode: 43 };
  if (/pilates/.test(t)) return { sportCode: 10, subSportCode: 44 };
  if (/swim|natacao/.test(t)) return { sportCode: 5, subSportCode: /mar|aberta|open/.test(n) ? 18 : 17 };
  if (/hike|trilha|caminhada em trilha/.test(t)) return { sportCode: 17, subSportCode: 0 };
  if (/walk|caminhada/.test(t)) return { sportCode: 11, subSportCode: 0 };
  if (/elliptical|eliptico/.test(t)) return { sportCode: 4, subSportCode: 15 };
  if (/stair|escada/.test(t)) return { sportCode: 43, subSportCode: 16 };
  if (/row|remo/.test(t)) return { sportCode: 21, subSportCode: /indoor/.test(n) ? 14 : 0 };
  if (/soccer|futebol/.test(t)) return { sportCode: 7, subSportCode: 0 };
  if (/tennis|tenis|racquet|beach tennis|padel/.test(t)) return { sportCode: 8, subSportCode: 0 };
  if (/basketball|basquete/.test(t)) return { sportCode: 6, subSportCode: 0 };
  if (/kayak|caiaque|stand up|sup/.test(t)) return { sportCode: 41, subSportCode: 0 };
  if (/workout|treino/.test(t)) return { sportCode: 10, subSportCode: 0 };

  return { sportCode: 0, subSportCode: 0 };
}

/**
 * Converte texto de activities.csv em lista de atividades normalizadas,
 * tratando cabeçalhos EN/PT-BR e colunas duplicadas (ex.: Distance em km + Distance em metros).
 */
function parseStravaActivitiesCsv(csvText, assumeUtc) {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) return [];

  const headerIndices = {};
  rows[0].forEach(function (h, idx) {
    const key = normalizeHeaderKey(h);
    if (!headerIndices[key]) headerIndices[key] = [];
    headerIndices[key].push(idx);
  });

  const findIndices = function (aliases) {
    const found = [];
    for (let a = 0; a < aliases.length; a++) {
      const list = headerIndices[aliases[a]];
      if (list && list.length) {
        for (let j = 0; j < list.length; j++) found.push(list[j]);
      }
    }
    return found;
  };

  const getFirstText = function (row, aliases) {
    const idxs = findIndices(aliases);
    for (let i = 0; i < idxs.length; i++) {
      const val = (row[idxs[i]] || '').trim();
      if (val) return val;
    }
    return '';
  };

  const getFirstNum = function (row, aliases) {
    const idxs = findIndices(aliases);
    for (let i = 0; i < idxs.length; i++) {
      const n = parseLocaleFloat(row[idxs[i]]);
      if (n !== null) return n;
    }
    return null;
  };

  const resolveDistanceKm = function (row, rawType) {
    const idxs = findIndices(['distance', 'distancia']);
    const vals = [];
    for (let i = 0; i < idxs.length; i++) {
      const n = parseLocaleFloat(row[idxs[i]]);
      if (n !== null && n >= 0) vals.push(n);
    }
    if (!vals.length) return 0;
    if (vals.length >= 2) {
      const first = vals[0];
      const second = vals[1];
      // No export do Strava, a 1ª coluna costuma ser km e a 2ª metros (ex.: 8.21 vs 8210.5)
      if (second > 0 && (first === 0 || (second / Math.max(first, 0.001)) > 100)) {
        return second / 1000;
      }
      if (first > 0 && second > 0 && (first / second) > 100) {
        return first / 1000;
      }
      return first;
    }
    // Apenas 1 coluna de distância: para natação costuma vir em metros (>50); demais em km
    const only = vals[0];
    if (/swim|natacao/i.test(rawType) && only > 50) return only / 1000;
    return only;
  };

  const activities = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.length < 3) continue;

    const activityId = getFirstText(row, ['activity id', 'id da atividade']);
    const rawDate = getFirstText(row, ['activity date', 'data da atividade']);
    const startTime = parseArchiveDate(rawDate, assumeUtc !== false);
    if (!startTime) continue;

    const rawName = getFirstText(row, ['activity name', 'nome da atividade']);
    const rawType = getFirstText(row, ['activity type', 'tipo de atividade']);
    const rawDesc = getFirstText(row, ['activity description', 'descricao da atividade']);
    const rawFilename = getFirstText(row, ['filename', 'nome do arquivo']);

    const elapsedSec = getFirstNum(row, ['elapsed time', 'tempo decorrido']) || 0;
    const movingSec = getFirstNum(row, ['moving time', 'tempo de movimentacao']) || elapsedSec;
    const distanceKm = resolveDistanceKm(row, rawType);
    const avgHr = getFirstNum(row, ['average heart rate', 'frequencia cardiaca media']);
    const maxHr = getFirstNum(row, ['max heart rate', 'frequencia cardiaca maxima']);
    const elevGain = getFirstNum(row, ['elevation gain', 'ganho de elevacao']);
    const elevLoss = getFirstNum(row, ['elevation loss', 'perda de elevacao']);
    const calories = getFirstNum(row, ['calories', 'calorias']);
    const avgCadence = getFirstNum(row, ['average cadence', 'cadencia media']);
    const avgPower = getFirstNum(row, ['average watts', 'potencia media', 'weighted average power']);
    const avgSpeedMs = getFirstNum(row, ['average speed', 'velocidade media']);

    activities.push({
      activityId: activityId || ('row_' + r),
      startTime: startTime,
      rawName: rawName,
      rawType: rawType,
      rawDesc: rawDesc,
      rawFilename: rawFilename,
      elapsedSec: Math.round(elapsedSec),
      movingSec: Math.round(movingSec),
      distanceKm: distanceKm,
      avgHr: avgHr ? Math.round(avgHr) : null,
      maxHr: maxHr ? Math.round(maxHr) : null,
      totalAscent: elevGain ? Math.round(elevGain) : null,
      totalDescent: elevLoss ? Math.round(elevLoss) : null,
      calories: calories ? Math.round(calories) : null,
      avgCadence: avgCadence ? Math.round(avgCadence) : null,
      avgPower: avgPower ? Math.round(avgPower) : null,
      avgSpeedMs: avgSpeedMs && avgSpeedMs > 0 ? avgSpeedMs : null
    });
  }

  // Ordena do mais antigo para o mais recente
  activities.sort(function (a, b) {
    return a.startTime.getTime() - b.startTime.getTime();
  });
  return activities;
}

/**
 * Converte uma linha do CSV + coordenadas GPS opcionais extraídas do arquivo bruto
 * para o formato padrão "summary" consumido por Formatter.gs.
 */
function archiveRowToSummary(act, gpsCoords) {
  const mapped = mapArchiveSportType(act.rawType, act.rawName);
  const timerSec = act.movingSec || act.elapsedSec || 60;
  const elapsedSec = Math.max(timerSec, act.elapsedSec || timerSec);
  const endTime = new Date(act.startTime.getTime() + Math.max(60, elapsedSec) * 1000);
  const distM = (act.distanceKm || 0) * 1000;

  let avgSpeedMs = act.avgSpeedMs;
  if (!avgSpeedMs && timerSec > 0 && distM > 0) {
    avgSpeedMs = distM / timerSec;
  }

  const hasGps = Boolean(gpsCoords && gpsCoords.lat != null && gpsCoords.lon != null);
  const isRunningFamily = mapped.sportCode === 1 || mapped.sportCode === 11 || mapped.sportCode === 17;

  return {
    fileName: act.rawFilename || ('activity_' + act.activityId),
    sportCode: mapped.sportCode,
    subSportCode: mapped.subSportCode,
    customSportName: act.rawType || act.rawName || '',
    startTime: act.startTime,
    endTime: endTime,
    timerSec: timerSec,
    elapsedSec: elapsedSec,
    distanceKm: act.distanceKm || 0,
    avgSpeedMs: avgSpeedMs,
    avgHr: act.avgHr,
    maxHr: act.maxHr,
    avgCadence: act.avgCadence,
    cadenceUnit: isRunningFamily ? 'spm' : 'rpm',
    avgPower: act.avgPower,
    totalAscent: act.totalAscent,
    totalDescent: act.totalDescent,
    calories: act.calories,
    trainingEffect: null,
    hasGps: hasGps,
    startLat: hasGps ? gpsCoords.lat : null,
    startLon: hasGps ? gpsCoords.lon : null,
    deviceLabel: ''
  };
}

/**
 * Extrai a primeira coordenada GPS válida de um arquivo GPX (texto XML).
 */
function extractStartCoordsFromGpxText(xmlText) {
  if (!xmlText) return null;
  const head = xmlText.slice(0, 65536);
  let m = head.match(/<trkpt\b[^>]*\blat=["']([^"']+)["'][^>]*\blon=["']([^"']+)["']/i);
  if (!m) {
    m = head.match(/<trkpt\b[^>]*\blon=["']([^"']+)["'][^>]*\blat=["']([^"']+)["']/i);
    if (m) return validateCoordsPair(Number(m[2]), Number(m[1]));
  }
  if (!m) return null;
  return validateCoordsPair(Number(m[1]), Number(m[2]));
}

/**
 * Extrai a primeira coordenada GPS válida de um arquivo TCX (texto XML).
 */
function extractStartCoordsFromTcxText(xmlText) {
  if (!xmlText) return null;
  const head = xmlText.slice(0, 131072);
  const m = head.match(/<Position>\s*<LatitudeDegrees>([^<]+)<\/LatitudeDegrees>\s*<LongitudeDegrees>([^<]+)<\/LongitudeDegrees>/i);
  if (!m) return null;
  return validateCoordsPair(Number(m[1]), Number(m[2]));
}

function validateCoordsPair(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  if (Math.abs(lat) < 0.0001 && Math.abs(lon) < 0.0001) return null;
  return { lat: lat, lon: lon };
}

function classifyArchiveFileExt(fileName) {
  const lower = String(fileName || '').toLowerCase();
  if (!lower) return 'none';
  if (/\.fit\.gz$/.test(lower)) return 'fit.gz';
  if (/\.tcx\.gz$/.test(lower)) return 'tcx.gz';
  if (/\.gpx(\.gz)?$/.test(lower)) return 'gpx';
  return 'other';
}

function resolveArchiveMimeType(fileName) {
  const lower = String(fileName || '').toLowerCase();
  if (/\.gz$/.test(lower)) return 'application/gzip';
  if (/\.fit$/.test(lower)) return 'application/vnd.ant.fit';
  if (/\.gpx$/.test(lower)) return 'application/gpx+xml';
  if (/\.tcx$/.test(lower)) return 'application/vnd.garmin.tcx+xml';
  return 'application/octet-stream';
}

/**
 * Verifica se a atividade do CSV já corresponde a algum evento existente no Calendar.
 * Camada 1: ID exato (stravaActivityId em extendedProperties).
 * Camada 2: Janela de horário (±DEDUP_WINDOW_MINUTES) + pista de treino (ou duração ±20%).
 */
function findMatchingCalendarEvent(act, existingEvents, cfg) {
  const windowMs = ((cfg && cfg.DEDUP_WINDOW_MINUTES) || 5) * 60 * 1000;
  const requireHint = !cfg || cfg.DEDUP_REQUIRE_WORKOUT_HINT !== false;
  const targetStartMs = act.startTime.getTime();
  const targetDurMs = Math.max(60, act.elapsedSec || act.movingSec || 60) * 1000;
  const targetId = String(act.activityId);

  for (let i = 0; i < existingEvents.length; i++) {
    const ev = existingEvents[i];

    // Camada 1: ID exato
    if (ev.stravaActivityId && ev.stravaActivityId === targetId) {
      return { matched: true, reason: 'exact_id', eventSummary: ev.summary };
    }

    // Camada 2: proximidade temporal + sinal de treino
    if (ev.startMs == null) continue;
    const diffMs = Math.abs(ev.startMs - targetStartMs);
    if (diffMs > windowMs) continue;

    if (!requireHint) {
      return { matched: true, reason: 'time_window', eventSummary: ev.summary };
    }

    const combinedText = (ev.summary || '') + ' ' + (ev.description || '');
    const hasHint = Boolean(ev.fitFileId) || WORKOUT_HINT_REGEX.test(combinedText);
    const evDurMs = ev.endMs != null ? Math.max(0, ev.endMs - ev.startMs) : 0;
    const durRatio = (evDurMs > 0 && targetDurMs > 0) ? Math.abs(evDurMs - targetDurMs) / targetDurMs : 1;
    const durationClose = durRatio <= 0.2;

    if (hasHint || durationClose) {
      return { matched: true, reason: 'heuristic', eventSummary: ev.summary };
    }
  }

  return { matched: false, reason: null, eventSummary: '' };
}

function buildArchiveEventDescription(summary, activityMeta, act, fileMeta, locationText, mainConfig, archiveConfig) {
  const base = buildEventDescription(summary, activityMeta, fileMeta, locationText, mainConfig);
  const extra = [];

  if (act.rawName) {
    const isEn = mainConfig && mainConfig.LANGUAGE === 'en';
    extra.push((isEn ? 'Original title: ' : 'Título original: ') + act.rawName);
  }
  if (act.rawDesc) {
    extra.push(act.rawDesc);
  }
  if (archiveConfig && archiveConfig.INCLUDE_ACTIVITY_URL && /^\d+$/.test(String(act.activityId))) {
    extra.push('Strava: https://www.strava.com/activities/' + act.activityId);
  }

  if (!extra.length) return base;
  return base.replace(/\nSincronizado por fit2cal$/, '\n' + extra.join('\n') + '\n\nSincronizado por fit2cal (arquivo histórico)');
}

// ============================================================================
// AUXILIARES APPS SCRIPT (Drive + Calendar + Backoff)
// ============================================================================

function loadArchiveCsvActivities_() {
  const file = DriveApp.getFileById(ARCHIVE_IMPORT_CONFIG.CSV_FILE_ID);
  const text = file.getBlob().getDataAsString('UTF-8');
  return parseStravaActivitiesCsv(text, ARCHIVE_IMPORT_CONFIG.CSV_DATE_ASSUME_UTC);
}

function indexArchiveFolderFiles_(folderId) {
  const map = {};
  if (!folderId) return map;
  const folder = DriveApp.getFolderById(folderId);
  const files = folder.getFiles();
  while (files.hasNext()) {
    const f = files.next();
    if (f.isTrashed()) continue;
    const name = f.getName().toLowerCase();
    map[name] = f;
    // Também indexa sem ".gz" caso o usuário tenha descompactado os arquivos antes de subir
    if (/\.gz$/.test(name)) {
      const noGz = name.slice(0, -3);
      if (!map[noGz]) map[noGz] = f;
    }
  }
  return map;
}

function matchArchiveDriveFile_(rawFilename, fileIndex) {
  if (!rawFilename || !fileIndex) return null;
  const base = String(rawFilename).replace(/^.*[/\\]/, '').trim().toLowerCase();
  if (!base) return null;
  if (fileIndex[base]) return fileIndex[base];
  if (/\.gz$/.test(base) && fileIndex[base.slice(0, -3)]) return fileIndex[base.slice(0, -3)];
  if (fileIndex[base + '.gz']) return fileIndex[base + '.gz'];
  return null;
}

function extractStartCoordsFromDriveFile_(file) {
  try {
    const name = file.getName().toLowerCase();
    let blob = file.getBlob();
    if (/\.gz$/.test(name)) {
      blob = Utilities.ungzip(blob);
    }

    if (/\.fit(\.gz)?$/.test(name)) {
      const parsed = parseFitSummary(blob.getBytes(), file.getName());
      return parsed.hasGps && parsed.startLat != null && parsed.startLon != null
        ? { lat: parsed.startLat, lon: parsed.startLon }
        : null;
    }
    if (/\.gpx(\.gz)?$/.test(name)) {
      return extractStartCoordsFromGpxText(blob.getDataAsString('UTF-8'));
    }
    if (/\.tcx(\.gz)?$/.test(name)) {
      return extractStartCoordsFromTcxText(blob.getDataAsString('UTF-8'));
    }
  } catch (err) {
    // Arquivo antigo corrompido nunca impede a importação do evento pelo CSV
  }
  return null;
}

function getDateBounds_(activities) {
  let minMs = activities[0].startTime.getTime();
  let maxMs = minMs;
  for (let i = 1; i < activities.length; i++) {
    const t = activities[i].startTime.getTime();
    if (t < minMs) minMs = t;
    if (t > maxMs) maxMs = t;
  }
  const padMs = 24 * 60 * 60 * 1000;
  return {
    minDate: new Date(minMs - padMs),
    maxDate: new Date(maxMs + padMs)
  };
}

function fetchExistingCalendarEvents_(calendarId, minDate, maxDate) {
  const events = [];
  let pageToken = null;

  do {
    const resp = Calendar.Events.list(calendarId, {
      timeMin: minDate.toISOString(),
      timeMax: maxDate.toISOString(),
      singleEvents: true,
      showDeleted: false,
      maxResults: 2500,
      pageToken: pageToken,
      fields: 'nextPageToken,items(summary,description,start,end,extendedProperties)'
    });
    const items = (resp && resp.items) || [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      // Ignora eventos de dia inteiro (viagens, feriados) para não bloquear treinos no mesmo dia
      if (!it.start || !it.start.dateTime) continue;
      const priv = (it.extendedProperties && it.extendedProperties.private) || {};
      events.push({
        startMs: new Date(it.start.dateTime).getTime(),
        endMs: (it.end && it.end.dateTime) ? new Date(it.end.dateTime).getTime() : null,
        summary: it.summary || '',
        description: it.description || '',
        stravaActivityId: priv.stravaActivityId || '',
        fitFileId: priv.fitFileId || ''
      });
    }
    pageToken = resp.nextPageToken;
  } while (pageToken);

  return events;
}

function insertCalendarEventWithBackoff_(eventResource, calendarId, optionalArgs) {
  let delayMs = 2000;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      return Calendar.Events.insert(eventResource, calendarId, optionalArgs);
    } catch (err) {
      if (!isRateLimitError_(err) || attempt === 4) {
        throw err;
      }
      Utilities.sleep(delayMs + Math.floor(Math.random() * 500));
      delayMs *= 2;
    }
  }
}

function isRateLimitError_(err) {
  const msg = String((err && err.message) || err || '').toLowerCase();
  return msg.indexOf('rate limit') !== -1 ||
    msg.indexOf('quota') !== -1 ||
    msg.indexOf('too many') !== -1 ||
    msg.indexOf('403') !== -1 ||
    msg.indexOf('429') !== -1;
}

function validateArchiveConfig_() {
  if (!ARCHIVE_IMPORT_CONFIG.CSV_FILE_ID || ARCHIVE_IMPORT_CONFIG.CSV_FILE_ID.indexOf('COLE_AQUI') !== -1) {
    throw new Error('Configure ARCHIVE_IMPORT_CONFIG.CSV_FILE_ID em ArchiveCsvImport.gs antes de executar.');
  }
  if (typeof Calendar === 'undefined' || !Calendar.Events) {
    throw new Error('Habilite o Serviço Avançado "Google Calendar API" (Calendar v3) no Apps Script.');
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ARCHIVE_IMPORT_CONFIG,
    parseCsvRows,
    parseArchiveDate,
    parseStravaActivitiesCsv,
    mapArchiveSportType,
    archiveRowToSummary,
    extractStartCoordsFromGpxText,
    extractStartCoordsFromTcxText,
    classifyArchiveFileExt,
    resolveArchiveMimeType,
    findMatchingCalendarEvent,
    buildArchiveEventDescription
  };
}
