/**
 * fit2cal — Módulo opcional: Exportador de Consistência de Treinos para GitHub Gist
 * Gera o arquivo público e anônimo `workouts.json` (schema v1) compatível com
 * https://github.com/luthiano/workout-heatmap
 *
 * Licença: MIT
 *
 * PRIVACIDADE POR ARQUITETURA:
 * - Lê APENAS eventos criados pelo fit2cal (com `extendedProperties.private` próprio:
 *   `fit2calVersion`, `fitFileId` ou `fit2calSource`). Compromissos pessoais do calendário
 *   são 100% ignorados.
 * - Publica APENAS agregados diários: data (YYYY-MM-DD), quantidade de treinos, minutos
 *   ativos, distância em km e modalidade.
 * - NUNCA publica horários exatos, coordenadas GPS, bairros/endereços, frequência cardíaca
 *   ou descrições de eventos.
 *
 * Como usar no projeto fit2cal (Google Apps Script):
 * 1. Adicione este arquivo ao seu projeto fit2cal no Apps Script.
 * 2. Em "Configurações do projeto > Propriedades do script", crie a propriedade:
 *      HEATMAP_GITHUB_TOKEN = <seu Personal Access Token do GitHub com permissão apenas em Gists>
 * 3. Execute `previewHeatmapExport()` para validar no Log antes de publicar.
 * 4. Execute `exportHeatmapToGist()` uma vez: se GIST_ID estiver vazio, ele cria o Gist
 *    público e imprime no Log o GIST_ID e a URL raw pronta para o <workout-heatmap>.
 * 5. Cole o GIST_ID em HEATMAP_EXPORT_CONFIG.GIST_ID e execute `setupHeatmapDailyTrigger()`.
 */

const HEATMAP_EXPORT_CONFIG = {
  GIST_ID: '',
  GIST_FILENAME: 'workouts.json',
  GIST_DESCRIPTION: 'Anonymized daily workout consistency data (fit2cal -> workout-heatmap)',
  YEARS_BACK: 3,
  TIMEZONE: 'America/Fortaleza',
  DAILY_HOUR: 4,
  DRY_RUN: false
};

const PROP_HEATMAP_TOKEN = 'HEATMAP_GITHUB_TOKEN';
const PROP_HEATMAP_LAST_HASH = 'fit2cal_heatmap_last_hash';

function previewHeatmapExport() {
  const calendarId = resolveTargetCalendarId_();
  const result = collectFit2calHeatmapData_(calendarId, HEATMAP_EXPORT_CONFIG);

  const dayKeys = Object.keys(result.payload.days);
  let totalWorkouts = 0;
  let totalMinutes = 0;
  let totalKm = 0;
  dayKeys.forEach(function (k) {
    const d = result.payload.days[k];
    totalWorkouts += d.count;
    totalMinutes += d.minutes;
    totalKm += d.km;
  });

  Logger.log('=== Pré-visualização ExportHeatmapGist (DRY-RUN) ===');
  Logger.log('Eventos fit2cal incluídos: ' + result.includedEvents);
  Logger.log('Outros eventos da agenda ignorados (privacidade): ' + result.ignoredEvents);
  Logger.log('Dias ativos agregados: ' + dayKeys.length);
  Logger.log('Totais do período: ' + totalWorkouts + ' treinos | ' +
    (totalMinutes / 60).toFixed(1) + ' h | ' + totalKm.toFixed(1) + ' km');

  const sampleDays = {};
  dayKeys.slice(-5).forEach(function (k) {
    sampleDays[k] = result.payload.days[k];
  });
  Logger.log('Amostra dos últimos 5 dias ativos:\n' + JSON.stringify(sampleDays, null, 2));
}

function exportHeatmapToGist(forceUpload) {
  const calendarId = resolveTargetCalendarId_();
  const result = collectFit2calHeatmapData_(calendarId, HEATMAP_EXPORT_CONFIG);
  const daysFingerprint = computeSimpleHash_(JSON.stringify(result.payload.days));
  const props = PropertiesService.getScriptProperties();

  if (!forceUpload && HEATMAP_EXPORT_CONFIG.GIST_ID && props.getProperty(PROP_HEATMAP_LAST_HASH) === daysFingerprint) {
    Logger.log('exportHeatmapToGist: nenhuma alteração nos treinos desde o último envio.');
    return;
  }

  const jsonContent = JSON.stringify(result.payload, null, 2) + '\n';

  if (HEATMAP_EXPORT_CONFIG.DRY_RUN) {
    Logger.log('[DRY_RUN] Enviaria ' + Object.keys(result.payload.days).length +
      ' dias ativos (' + jsonContent.length + ' bytes) para o Gist.');
    return;
  }

  const token = props.getProperty(PROP_HEATMAP_TOKEN);
  if (!token) {
    throw new Error(
      'Token do GitHub não encontrado. Adicione a propriedade de script "' + PROP_HEATMAP_TOKEN +
      '" em Configurações do projeto > Propriedades do script (PAT com permissão apenas para Gists).'
    );
  }

  const filesObj = {};
  filesObj[HEATMAP_EXPORT_CONFIG.GIST_FILENAME] = { content: jsonContent };

  const gistId = String(HEATMAP_EXPORT_CONFIG.GIST_ID || '').trim();
  const isUpdate = Boolean(gistId);
  const url = isUpdate
    ? 'https://api.github.com/gists/' + encodeURIComponent(gistId)
    : 'https://api.github.com/gists';

  const body = isUpdate
    ? { description: HEATMAP_EXPORT_CONFIG.GIST_DESCRIPTION, files: filesObj }
    : { description: HEATMAP_EXPORT_CONFIG.GIST_DESCRIPTION, public: true, files: filesObj };

  const response = UrlFetchApp.fetch(url, {
    method: isUpdate ? 'patch' : 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'fit2cal-workout-heatmap'
    },
    payload: JSON.stringify(body)
  });

  const status = response.getResponseCode();
  const respText = response.getContentText();
  if (status < 200 || status >= 300) {
    throw new Error('Falha ao publicar Gist no GitHub (HTTP ' + status + '): ' + respText.slice(0, 300));
  }

  const parsed = JSON.parse(respText);
  props.setProperty(PROP_HEATMAP_LAST_HASH, daysFingerprint);

  const ownerLogin = parsed.owner && parsed.owner.login ? parsed.owner.login : 'SEU_USUARIO';
  const stableRawUrl = 'https://gist.githubusercontent.com/' + ownerLogin + '/' +
    parsed.id + '/raw/' + encodeURIComponent(HEATMAP_EXPORT_CONFIG.GIST_FILENAME);

  Logger.log(
    (isUpdate ? 'Gist atualizado com sucesso!' : 'Novo Gist público criado com sucesso!') +
    '\nGIST_ID: ' + parsed.id +
    '\nURL raw estável (use no <workout-heatmap src="...">): ' + stableRawUrl +
    '\nDias ativos publicados: ' + Object.keys(result.payload.days).length +
    ' (eventos pessoais ignorados: ' + result.ignoredEvents + ')'
  );
}

function setupHeatmapDailyTrigger() {
  removeHeatmapTriggers();
  const hour = Math.max(0, Math.min(23, Number(HEATMAP_EXPORT_CONFIG.DAILY_HOUR) || 4));
  ScriptApp.newTrigger('exportHeatmapToGist')
    .timeBased()
    .everyDays(1)
    .atHour(hour)
    .create();
  Logger.log('Gatilho diário criado: exportHeatmapToGist() rodará todos os dias por volta das ' + hour + 'h.');
}

function removeHeatmapTriggers() {
  const triggers = ScriptApp.getProjectTriggers();
  let removed = 0;
  triggers.forEach(function (tr) {
    if (tr.getHandlerFunction() === 'exportHeatmapToGist') {
      ScriptApp.deleteTrigger(tr);
      removed++;
    }
  });
  Logger.log('Gatilhos de heatmap removidos: ' + removed);
}

function isFit2calManagedEvent(eventItem) {
  if (!eventItem || !eventItem.extendedProperties || !eventItem.extendedProperties.private) {
    return false;
  }
  const priv = eventItem.extendedProperties.private;
  return Boolean(priv.fit2calVersion || priv.fitFileId || priv.fit2calSource);
}

function inferCanonicalSportFromFit2calTitle(title) {
  const raw = String(title || '');
  const lower = raw.toLowerCase();

  if (raw.indexOf('🏔️') !== -1 || /trail|trilha/.test(lower)) {
    return /corrida|run/.test(lower) ? 'run' : 'hike';
  }
  if (raw.indexOf('🥾') !== -1 || raw.indexOf('⛰️') !== -1 || /hik|montanh/.test(lower)) return 'hike';
  if (raw.indexOf('🏃') !== -1 || /corrida|esteira|treadmill|\brun\b/.test(lower)) return 'run';
  if (raw.indexOf('🏋') !== -1 || /muscula|strength|força|forca|academia|fitness|training/.test(lower)) return 'strength';
  if (raw.indexOf('🚴') !== -1 || raw.indexOf('🚵') !== -1 || /ciclismo|cycl|bike|gravel|spin|mtb/.test(lower)) return 'ride';
  if (raw.indexOf('🏊') !== -1 || /nata|swim/.test(lower)) return 'swim';
  if (raw.indexOf('🚶') !== -1 || /caminh|walk/.test(lower)) return 'walk';
  if (raw.indexOf('🧘') !== -1 || raw.indexOf('🤸') !== -1 || /ioga|yoga|pilates|mobilidade|alongamento|stretch/.test(lower)) return 'yoga';
  if (raw.indexOf('🔥') !== -1 || raw.indexOf('❤️‍🔥') !== -1 || raw.indexOf('🥊') !== -1 || raw.indexOf('🪢') !== -1 || raw.indexOf('🪜') !== -1 || /hiit|funcional|functional|cardio|elíptico|eliptico|elliptical|escada|stair|box|corda/.test(lower)) return 'hiit';
  if (raw.indexOf('🚣') !== -1 || raw.indexOf('🛶') !== -1 || /remo|row|caiaque|kayak/.test(lower)) return 'row';
  return 'other';
}

function extractWorkoutMinutes(eventItem) {
  const priv = (eventItem && eventItem.extendedProperties && eventItem.extendedProperties.private) || {};
  if (priv.fit2calMinutes && Number(priv.fit2calMinutes) > 0) {
    return Math.round(Number(priv.fit2calMinutes));
  }

  const title = String((eventItem && eventItem.summary) || '');
  const hmMatch = title.match(/(\d+)\s*h\s*(\d{1,2})\s*min/i);
  if (hmMatch) {
    return Number(hmMatch[1]) * 60 + Number(hmMatch[2]);
  }
  const hOnlyMatch = title.match(/[·(]\s*(\d+)\s*h(?:\s*\)|$)/i);
  if (hOnlyMatch) {
    return Number(hOnlyMatch[1]) * 60;
  }
  const minMatch = title.match(/(\d+)\s*min\b/i);
  if (minMatch) {
    return Number(minMatch[1]);
  }

  const startIso = eventItem && eventItem.start && eventItem.start.dateTime;
  const endIso = eventItem && eventItem.end && eventItem.end.dateTime;
  if (startIso && endIso) {
    const diffMin = Math.round((new Date(endIso).getTime() - new Date(startIso).getTime()) / 60000);
    if (diffMin > 0 && diffMin <= 720) return diffMin;
  }
  return 0;
}

function extractWorkoutKm(eventItem) {
  const priv = (eventItem && eventItem.extendedProperties && eventItem.extendedProperties.private) || {};
  if (priv.fit2calKm !== undefined && priv.fit2calKm !== '') {
    const n = Number(priv.fit2calKm);
    if (Number.isFinite(n) && n >= 0) return Math.round(n * 100) / 100;
  }

  const title = String((eventItem && eventItem.summary) || '');
  const kmMatch = title.match(/(\d+(?:[.,]\d+)?)\s*km\b/i);
  if (kmMatch) {
    const val = Number(kmMatch[1].replace(',', '.'));
    return Number.isFinite(val) && val > 0 ? Math.round(val * 100) / 100 : 0;
  }

  const mMatch = title.match(/(\d{1,3}(?:\.\d{3})+|\d+)\s*m(?:\s*\(|$)/i);
  if (mMatch) {
    const meters = Number(mMatch[1].replace(/\./g, ''));
    if (Number.isFinite(meters) && meters >= 50) {
      return Math.round((meters / 1000) * 100) / 100;
    }
  }

  return 0;
}

function formatEventLocalDate(startObj, timezone) {
  if (!startObj) return null;
  if (startObj.date && /^\d{4}-\d{2}-\d{2}$/.test(startObj.date)) {
    return startObj.date;
  }
  if (!startObj.dateTime) return null;
  const dt = new Date(startObj.dateTime);
  if (isNaN(dt.getTime())) return null;

  if (typeof Utilities !== 'undefined' && Utilities.formatDate) {
    return Utilities.formatDate(dt, timezone || 'America/Fortaleza', 'yyyy-MM-dd');
  }

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone || 'America/Fortaleza',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(dt);
  const map = {};
  parts.forEach(function (p) { map[p.type] = p.value; });
  return map.year + '-' + map.month + '-' + map.day;
}

function aggregateCalendarEventsToHeatmap(events, options) {
  const opts = options || {};
  const timezone = opts.TIMEZONE || 'America/Fortaleza';
  const nowDate = opts.now instanceof Date ? opts.now : new Date();

  const days = {};
  let includedEvents = 0;
  let ignoredEvents = 0;

  (events || []).forEach(function (ev) {
    if (!isFit2calManagedEvent(ev)) {
      ignoredEvents++;
      return;
    }

    const dateKey = formatEventLocalDate(ev.start, timezone);
    if (!dateKey) {
      ignoredEvents++;
      return;
    }

    const sport = inferCanonicalSportFromFit2calTitle(ev.summary);
    const minutes = extractWorkoutMinutes(ev);
    const km = extractWorkoutKm(ev);

    if (!days[dateKey]) {
      days[dateKey] = { count: 0, minutes: 0, km: 0, types: [], byType: {} };
    }
    const bucket = days[dateKey];
    bucket.count += 1;
    bucket.minutes += minutes;
    bucket.km = Math.round((bucket.km + km) * 100) / 100;
    if (bucket.types.indexOf(sport) === -1) {
      bucket.types.push(sport);
    }
    if (!bucket.byType[sport]) {
      bucket.byType[sport] = { count: 0, minutes: 0, km: 0 };
    }
    bucket.byType[sport].count += 1;
    bucket.byType[sport].minutes += minutes;
    bucket.byType[sport].km = Math.round((bucket.byType[sport].km + km) * 100) / 100;
    includedEvents++;
  });

  const sortedDays = {};
  Object.keys(days).sort().forEach(function (k) {
    sortedDays[k] = days[k];
  });

  const updatedAt = formatEventLocalDate({ dateTime: nowDate.toISOString() }, timezone);

  return {
    includedEvents: includedEvents,
    ignoredEvents: ignoredEvents,
    payload: {
      version: 1,
      source: 'fit2cal',
      timezone: timezone,
      updatedAt: updatedAt,
      days: sortedDays
    }
  };
}

function collectFit2calHeatmapData_(calendarId, cfg) {
  const yearsBack = Math.max(1, Number(cfg.YEARS_BACK) || 3);
  const now = new Date();
  const minDate = new Date(Date.UTC(now.getUTCFullYear() - yearsBack, 0, 1));

  const allItems = [];
  let pageToken = null;
  do {
    const params = {
      timeMin: minDate.toISOString(),
      timeMax: now.toISOString(),
      singleEvents: true,
      orderBy: 'startTime',
      maxResults: 2500,
      fields: 'nextPageToken,items(summary,start,end,extendedProperties)'
    };
    if (pageToken) params.pageToken = pageToken;
    const resp = Calendar.Events.list(calendarId, params);
    if (resp && resp.items && resp.items.length) {
      Array.prototype.push.apply(allItems, resp.items);
    }
    pageToken = resp && resp.nextPageToken;
  } while (pageToken);

  return aggregateCalendarEventsToHeatmap(allItems, {
    TIMEZONE: cfg.TIMEZONE,
    now: now
  });
}

function computeSimpleHash_(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h * 16777619) >>> 0;
  }
  return String(h);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    HEATMAP_EXPORT_CONFIG,
    isFit2calManagedEvent,
    inferCanonicalSportFromFit2calTitle,
    extractWorkoutMinutes,
    extractWorkoutKm,
    formatEventLocalDate,
    aggregateCalendarEventsToHeatmap
  };
}
