/**
 * fit2cal — Orquestração Google Drive (.fit) -> Google Calendar (Apps Script)
 * Licença: MIT
 *
 * Funções principais para executar no editor do Google Apps Script:
 * 1. previewSample()     -> Testa até 5 arquivos sem criar eventos (dry-run)
 * 2. runFullBackfill()   -> Importa todo o histórico em lotes automáticos (ex.: 106 arquivos)
 * 3. setupTrigger()      -> Ativa sincronização automática recorrente (a cada 30 min)
 * 4. syncNewWorkouts()   -> Sincronização incremental executada pelo gatilho
 * 5. removeTriggers()    -> Desativa todos os gatilhos do fit2cal
 */

const FIT2CAL_VERSION = '0.1.0';
const PROP_LAST_SYNC_MS = 'fit2cal_last_sync_ms';
const PROP_SYNCED_IDS = 'fit2cal_synced_ids_json';
const PROP_BACKFILL_OFFSET = 'fit2cal_backfill_offset';
const OVERLAP_WINDOW_MS = 10 * 60 * 1000; // 10 min de margem contra atraso de relógio/sync

/**
 * Pré-visualiza até 5 arquivos .fit da pasta configurada sem criar nenhum evento.
 * Ideal para validar emojis, métricas, treinos indoor e detecção de local antes do backfill.
 */
function previewSample() {
  validateConfig_();
  const files = listFitFiles_(FIT2CAL_CONFIG.DRIVE_FOLDER_ID, FIT2CAL_CONFIG.INCLUDE_SUBFOLDERS);
  Logger.log('Total de arquivos .fit encontrados na pasta: ' + files.length);

  const sample = pickRepresentativeSample_(files, 5);
  const geoDeps = buildGeoDeps_();

  sample.forEach(function (file, idx) {
    try {
      const parsed = readAndParseDriveFile_(file);
      const activity = classifyWorkoutActivity(parsed);
      const locationText = resolveWorkoutLocation(parsed, activity, FIT2CAL_CONFIG, geoDeps);
      const title = buildEventTitle(parsed, activity, FIT2CAL_CONFIG.LANGUAGE);
      const description = buildEventDescription(
        parsed,
        activity,
        { id: file.getId(), url: file.getUrl(), name: file.getName() },
        locationText,
        FIT2CAL_CONFIG
      );

      Logger.log('--- Amostra ' + (idx + 1) + '/' + sample.length + ': ' + file.getName() + ' ---');
      Logger.log('Título: ' + title);
      Logger.log('Início: ' + (parsed.startTime ? parsed.startTime.toISOString() : 'N/A') +
        ' | Fim: ' + (parsed.endTime ? parsed.endTime.toISOString() : 'N/A'));
      Logger.log('GPS: ' + (parsed.hasGps ? 'Sim' : 'Não (Indoor)') + ' | Local: ' + (locationText || '(vazio)'));
      Logger.log('Descrição:\n' + description);
    } catch (err) {
      Logger.log('Erro ao ler amostra ' + file.getName() + ': ' + err.message);
    }
  });
}

/**
 * Inicia (ou continua) a importação histórica completa em lotes seguros.
 * Se restarem arquivos após o lote atual, agenda automaticamente a próxima rodada em 1 minuto
 * e remove o gatilho temporário assim que concluir 100%.
 */
function runFullBackfill() {
  validateConfig_();
  clearTemporaryBackfillTriggers_();

  const calendarId = resolveTargetCalendarId_();
  const allFiles = listFitFiles_(FIT2CAL_CONFIG.DRIVE_FOLDER_ID, FIT2CAL_CONFIG.INCLUDE_SUBFOLDERS);
  // Ordena do mais antigo para o mais recente
  allFiles.sort(function (a, b) {
    return a.getDateCreated().getTime() - b.getDateCreated().getTime();
  });

  const props = PropertiesService.getScriptProperties();
  const syncedSet = loadSyncedIds_(props);
  const batchSize = FIT2CAL_CONFIG.BACKFILL_BATCH_SIZE || 25;
  const geoDeps = buildGeoDeps_();
  const runStartedMs = Date.now();
  const MAX_RUN_MS = 4 * 60 * 1000; // trava de segurança abaixo do limite de 6 min do Apps Script

  let created = 0;
  let skipped = 0;
  let failed = 0;
  let processedInBatch = 0;
  let remaining = 0;

  for (let i = 0; i < allFiles.length; i++) {
    const file = allFiles[i];
    const fileId = file.getId();

    if (syncedSet[fileId]) {
      skipped++;
      continue;
    }

    if (processedInBatch >= batchSize || (Date.now() - runStartedMs) >= MAX_RUN_MS) {
      remaining++;
      continue;
    }

    const result = processSingleFitFile_(file, calendarId, syncedSet, geoDeps);
    if (result === 'created') {
      created++;
      processedInBatch++;
    } else if (result === 'skipped') {
      skipped++;
    } else {
      failed++;
      processedInBatch++;
    }

    // Pequena pausa para respeitar limites de taxa das APIs Google Calendar + Maps
    Utilities.sleep(150);
  }

  saveSyncedIds_(props, syncedSet);

  if (remaining > 0 && !FIT2CAL_CONFIG.DRY_RUN) {
    ScriptApp.newTrigger('runFullBackfill')
      .timeBased()
      .after(60 * 1000)
      .create();
    Logger.log(
      'Backfill em andamento: criados=' + created +
      ', já existentes=' + skipped +
      ', erros=' + failed +
      ', restantes=' + remaining +
      '. Próximo lote agendado automaticamente em 1 minuto.'
    );
  } else {
    props.setProperty(PROP_LAST_SYNC_MS, String(Date.now()));
    props.deleteProperty(PROP_BACKFILL_OFFSET);
    Logger.log(
      'Backfill concluído! Total de arquivos=' + allFiles.length +
      ', criados neste lote=' + created +
      ', ignorados=' + skipped +
      ', erros=' + failed + '.'
    );
  }
}

/**
 * Sincronização incremental executada pelo gatilho recorrente.
 * Processa apenas arquivos .fit modificados após o último cursor (com janela de segurança).
 */
function syncNewWorkouts() {
  validateConfig_();
  const calendarId = resolveTargetCalendarId_();
  const props = PropertiesService.getScriptProperties();
  const lastSyncMs = Number(props.getProperty(PROP_LAST_SYNC_MS) || 0);
  const cutoffMs = lastSyncMs > 0 ? Math.max(0, lastSyncMs - OVERLAP_WINDOW_MS) : 0;

  const allFiles = listFitFiles_(FIT2CAL_CONFIG.DRIVE_FOLDER_ID, FIT2CAL_CONFIG.INCLUDE_SUBFOLDERS);
  const candidates = allFiles.filter(function (f) {
    return f.getLastUpdated().getTime() >= cutoffMs;
  });

  if (!candidates.length) {
    Logger.log('syncNewWorkouts: nenhum arquivo .fit novo.');
    return;
  }

  const syncedSet = loadSyncedIds_(props);
  const geoDeps = buildGeoDeps_();
  let created = 0;
  let skipped = 0;
  let failed = 0;

  candidates.forEach(function (file) {
    const res = processSingleFitFile_(file, calendarId, syncedSet, geoDeps);
    if (res === 'created') created++;
    else if (res === 'skipped') skipped++;
    else failed++;
  });

  saveSyncedIds_(props, syncedSet);
  if (!FIT2CAL_CONFIG.DRY_RUN) {
    props.setProperty(PROP_LAST_SYNC_MS, String(Date.now()));
  }

  Logger.log('syncNewWorkouts concluído: criados=' + created + ', ignorados=' + skipped + ', erros=' + failed);
}

/**
 * Cria o gatilho automático recorrente para syncNewWorkouts().
 */
function setupTrigger() {
  validateConfig_();
  removeTriggers();

  const interval = FIT2CAL_CONFIG.SYNC_INTERVAL_MINUTES || 30;
  ScriptApp.newTrigger('syncNewWorkouts')
    .timeBased()
    .everyMinutes(interval)
    .create();

  Logger.log('Gatilho automático criado: syncNewWorkouts() a cada ' + interval + ' minutos.');
}

/**
 * Remove todos os gatilhos criados pelo fit2cal.
 */
function removeTriggers() {
  const triggers = ScriptApp.getProjectTriggers();
  let removed = 0;
  triggers.forEach(function (t) {
    const fn = t.getHandlerFunction();
    if (fn === 'syncNewWorkouts' || fn === 'runFullBackfill') {
      ScriptApp.deleteTrigger(t);
      removed++;
    }
  });
  Logger.log('Gatilhos removidos: ' + removed);
}

/**
 * Limpa apenas o estado local do script (não apaga nenhum evento do Google Calendar).
 */
function resetSyncState() {
  const props = PropertiesService.getScriptProperties();
  props.deleteProperty(PROP_LAST_SYNC_MS);
  props.deleteProperty(PROP_SYNCED_IDS);
  props.deleteProperty(PROP_BACKFILL_OFFSET);
  Logger.log('Estado local do fit2cal limpo. Eventos existentes no Calendar continuarão protegidos por fitFileId.');
}

// --- Funções internas ---

function processSingleFitFile_(file, calendarId, syncedSet, geoDeps) {
  const fileId = file.getId();
  const fileName = file.getName();

  if (syncedSet[fileId]) {
    return 'skipped';
  }

  // Checagem idempotente diretamente no Calendar (previne duplicatas mesmo se o cache local for limpo)
  if (eventExistsByFitFileId_(calendarId, fileId)) {
    syncedSet[fileId] = true;
    return 'skipped';
  }

  try {
    const summary = readAndParseDriveFile_(file);
    if (!summary.startTime || !summary.endTime) {
      Logger.log('Ignorado (sem timestamp válido): ' + fileName);
      return 'failed';
    }

    const activity = classifyWorkoutActivity(summary);
    const locationText = resolveWorkoutLocation(summary, activity, FIT2CAL_CONFIG, geoDeps);
    const title = buildEventTitle(summary, activity, FIT2CAL_CONFIG.LANGUAGE);
    const description = buildEventDescription(
      summary,
      activity,
      { id: fileId, url: file.getUrl(), name: fileName },
      locationText,
      FIT2CAL_CONFIG
    );

    const eventResource = {
      summary: title,
      description: description,
      start: { dateTime: summary.startTime.toISOString() },
      end: { dateTime: summary.endTime.toISOString() },
      extendedProperties: {
        private: {
          fitFileId: fileId,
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
    if (FIT2CAL_CONFIG.ATTACH_DRIVE_FILE) {
      eventResource.attachments = [
        {
          fileUrl: file.getUrl(),
          title: fileName,
          mimeType: 'application/vnd.ant.fit'
        }
      ];
      optionalArgs.supportsAttachments = true;
    }

    if (FIT2CAL_CONFIG.DRY_RUN) {
      Logger.log('[DRY_RUN] Criaria evento: ' + title + ' | ' + summary.startTime.toISOString() +
        ' | Local: ' + (locationText || '(vazio)'));
      return 'created';
    }

    Calendar.Events.insert(eventResource, calendarId, optionalArgs);
    syncedSet[fileId] = true;
    Logger.log('Evento criado: ' + title + ' (' + fileName + ')');
    return 'created';
  } catch (err) {
    Logger.log('Erro ao processar ' + fileName + ' (' + fileId + '): ' + err.message);
    return 'failed';
  }
}

function readAndParseDriveFile_(file) {
  let blob = file.getBlob();
  const name = file.getName();
  if (/\.fit\.gz$/i.test(name)) {
    blob = Utilities.ungzip(blob);
  }
  const bytes = blob.getBytes();
  return parseFitSummary(bytes, name);
}

function listFitFiles_(folderId, includeSubfolders) {
  const root = DriveApp.getFolderById(folderId);
  const results = [];
  collectFitFilesRecursive_(root, includeSubfolders, results);
  return results;
}

function collectFitFilesRecursive_(folder, includeSubfolders, out) {
  const files = folder.getFiles();
  while (files.hasNext()) {
    const f = files.next();
    if (f.isTrashed()) continue;
    const name = f.getName();
    if (/\.fit(\.gz)?$/i.test(name)) {
      out.push(f);
    }
  }

  if (includeSubfolders) {
    const subs = folder.getFolders();
    while (subs.hasNext()) {
      const sub = subs.next();
      if (!sub.isTrashed()) {
        collectFitFilesRecursive_(sub, true, out);
      }
    }
  }
}

function resolveTargetCalendarId_() {
  if (FIT2CAL_CONFIG.CALENDAR_ID) {
    return FIT2CAL_CONFIG.CALENDAR_ID;
  }

  const targetName = (FIT2CAL_CONFIG.CALENDAR_NAME || '').trim();
  if (!targetName) {
    return 'primary';
  }

  let pageToken = null;
  do {
    const list = Calendar.CalendarList.list({ pageToken: pageToken });
    const items = (list && list.items) || [];
    for (let i = 0; i < items.length; i++) {
      const cal = items[i];
      const summary = (cal.summaryOverride || cal.summary || '').trim();
      if (summary.toLowerCase() === targetName.toLowerCase()) {
        return cal.id;
      }
    }
    pageToken = list.nextPageToken;
  } while (pageToken);

  if (FIT2CAL_CONFIG.CREATE_CALENDAR_IF_MISSING) {
    const created = Calendar.Calendars.insert({ summary: targetName });
    Logger.log('Calendário criado: ' + targetName + ' (' + created.id + ')');
    return created.id;
  }

  throw new Error(
    'Calendário "' + targetName + '" não encontrado na conta Google Calendar. ' +
    'Confirme o nome exato em Config.gs (ou informe CALENDAR_ID / ative CREATE_CALENDAR_IF_MISSING).'
  );
}

function eventExistsByFitFileId_(calendarId, fileId) {
  try {
    const resp = Calendar.Events.list(calendarId, {
      privateExtendedProperty: 'fitFileId=' + fileId,
      maxResults: 1,
      showDeleted: false
    });
    return Boolean(resp && resp.items && resp.items.length > 0);
  } catch (err) {
    return false;
  }
}

function buildGeoDeps_() {
  const cache = CacheService.getScriptCache();
  return {
    cacheGet: function (key) {
      return cache.get(key);
    },
    cachePut: function (key, val) {
      cache.put(key, val, 21600); // 6 horas (máximo do CacheService)
    },
    reverseGeocode: function (lat, lng, lang) {
      return Maps.newGeocoder()
        .setLanguage(lang || 'pt-BR')
        .reverseGeocode(lat, lng);
    }
  };
}

function loadSyncedIds_(props) {
  const raw = props.getProperty(PROP_SYNCED_IDS);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (err) {
    return {};
  }
}

function saveSyncedIds_(props, syncedSet) {
  // ScriptProperties tem limite de 9 KB por propriedade; mantém só os últimos 150 IDs no cache rápido
  // (a idempotência definitiva fica sempre garantida pela consulta privateExtendedProperty no Calendar).
  const keys = Object.keys(syncedSet);
  const trimmed = {};
  const start = Math.max(0, keys.length - 150);
  for (let i = start; i < keys.length; i++) {
    trimmed[keys[i]] = true;
  }
  props.setProperty(PROP_SYNCED_IDS, JSON.stringify(trimmed));
}

function clearTemporaryBackfillTriggers_() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(function (t) {
    if (t.getHandlerFunction() === 'runFullBackfill') {
      ScriptApp.deleteTrigger(t);
    }
  });
}

function pickRepresentativeSample_(files, maxCount) {
  if (files.length <= maxCount) return files;
  const sorted = files.slice().sort(function (a, b) {
    return b.getLastUpdated().getTime() - a.getLastUpdated().getTime();
  });
  // Pega os mais recentes + 1 mais antigo para variedade
  const picked = sorted.slice(0, maxCount - 1);
  picked.push(sorted[sorted.length - 1]);
  return picked;
}

function validateConfig_() {
  if (!FIT2CAL_CONFIG.DRIVE_FOLDER_ID || FIT2CAL_CONFIG.DRIVE_FOLDER_ID.indexOf('COLE_AQUI') !== -1) {
    throw new Error('Configure FIT2CAL_CONFIG.DRIVE_FOLDER_ID em Config.gs antes de executar.');
  }
  if (typeof Calendar === 'undefined' || !Calendar.Events) {
    throw new Error('Habilite o Serviço Avançado "Google Calendar API" (identificador: Calendar) no menu Serviços (+) do Apps Script.');
  }
}
