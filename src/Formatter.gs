/**
 * fit2cal — Classificação de esportes (outdoor e indoor), formatação de eventos
 * e resolução inteligente de localização (geofence + cache + Apps Script Maps Geocoder).
 * Licença: MIT
 */

/**
 * Classifica o treino a partir de sportCode, subSportCode, customSportName e hasGps.
 * Retorna: { key, emoji, labelPt, labelEn, isIndoor, paceMode }
 * paceMode: 'pace' (min/km), 'speed' (km/h), 'swim' (min/100m), 'none'
 */
function classifyWorkoutActivity(summary) {
  const s = summary.sportCode;
  const sub = summary.subSportCode;
  const rawName = (summary.customSportName || '').toLowerCase();

  // 1. Sub-esportes específicos (têm prioridade porque distinguem indoor vs outdoor)
  if (sub === 20 || /strength|muscula|weight|forca|força|hypertrophy|calisten/i.test(rawName)) {
    return { key: 'strength', emoji: '🏋️', labelPt: 'Musculação', labelEn: 'Strength Training', isIndoor: true, paceMode: 'none' };
  }
  if (sub === 1 || /treadmill|esteira/i.test(rawName)) {
    return { key: 'treadmill', emoji: '🏃‍♂️', labelPt: 'Corrida (Esteira)', labelEn: 'Treadmill Run', isIndoor: true, paceMode: 'pace' };
  }
  if (sub === 5 || sub === 6 || /spin|indoor.*cycl|ciclismo.*indoor|ergometr/i.test(rawName)) {
    return { key: 'indoor_cycling', emoji: '🚴', labelPt: 'Ciclismo Indoor', labelEn: 'Indoor Cycling', isIndoor: true, paceMode: 'speed' };
  }
  if (sub === 17 || (s === 5 && !summary.hasGps)) {
    return { key: 'pool_swimming', emoji: '🏊', labelPt: 'Natação (Piscina)', labelEn: 'Pool Swimming', isIndoor: true, paceMode: 'swim' };
  }
  if (sub === 18) {
    return { key: 'open_water', emoji: '🏊', labelPt: 'Natação (Águas Abertas)', labelEn: 'Open Water Swim', isIndoor: false, paceMode: 'swim' };
  }
  if (sub === 43 || /yoga|ioga/i.test(rawName)) {
    return { key: 'yoga', emoji: '🧘', labelPt: 'Ioga', labelEn: 'Yoga', isIndoor: true, paceMode: 'none' };
  }
  if (sub === 44 || /pilates/i.test(rawName)) {
    return { key: 'pilates', emoji: '🤸', labelPt: 'Pilates', labelEn: 'Pilates', isIndoor: true, paceMode: 'none' };
  }
  if (sub === 19 || /flexib|stretch|alongamento|mobilidade/i.test(rawName)) {
    return { key: 'mobility', emoji: '🤸', labelPt: 'Mobilidade / Alongamento', labelEn: 'Mobility / Stretching', isIndoor: true, paceMode: 'none' };
  }
  if (sub === 15 || /elliptical|eliptico|elíptico/i.test(rawName)) {
    return { key: 'elliptical', emoji: '🏃', labelPt: 'Elíptico', labelEn: 'Elliptical', isIndoor: true, paceMode: 'none' };
  }
  if (sub === 16 || s === 43 || /stair|escada|step/i.test(rawName)) {
    return { key: 'stair_climbing', emoji: '🪜', labelPt: 'Escada', labelEn: 'Stair Climbing', isIndoor: true, paceMode: 'none' };
  }
  if (sub === 14 || /indoor.*row|remo.*indoor/i.test(rawName)) {
    return { key: 'indoor_rowing', emoji: '🚣', labelPt: 'Remo Indoor', labelEn: 'Indoor Rowing', isIndoor: true, paceMode: 'none' };
  }
  if (sub === 70 || s === 62 || /hiit|funcional|functional|crossfit|circuit/i.test(rawName)) {
    return { key: 'functional', emoji: '🔥', labelPt: 'Treino Funcional / HIIT', labelEn: 'Functional / HIIT', isIndoor: !summary.hasGps, paceMode: 'none' };
  }
  if (sub === 26 || /cardio|aerob/i.test(rawName)) {
    return { key: 'cardio', emoji: '❤️‍🔥', labelPt: 'Cardio', labelEn: 'Cardio', isIndoor: !summary.hasGps, paceMode: 'none' };
  }
  if (sub === 27) {
    return { key: 'indoor_walking', emoji: '🚶', labelPt: 'Caminhada Indoor', labelEn: 'Indoor Walking', isIndoor: true, paceMode: 'pace' };
  }
  if (sub === 3 && s === 1) {
    return { key: 'trail_run', emoji: '🏔️', labelPt: 'Corrida de Trilha', labelEn: 'Trail Run', isIndoor: false, paceMode: 'pace' };
  }
  if (sub === 8 && s === 2) {
    return { key: 'mtb', emoji: '🚵', labelPt: 'Mountain Bike', labelEn: 'Mountain Bike', isIndoor: false, paceMode: 'speed' };
  }
  if (sub === 46 && s === 2) {
    return { key: 'gravel', emoji: '🚴', labelPt: 'Gravel', labelEn: 'Gravel Cycling', isIndoor: false, paceMode: 'speed' };
  }
  if (/jump.*rope|corda/i.test(rawName)) {
    return { key: 'jump_rope', emoji: '🪢', labelPt: 'Pular Corda', labelEn: 'Jump Rope', isIndoor: true, paceMode: 'none' };
  }

  // 2. Esporte principal (FIT Sport enum)
  switch (s) {
    case 1: // Running
      return summary.hasGps
        ? { key: 'running', emoji: '🏃‍♂️', labelPt: 'Corrida', labelEn: 'Run', isIndoor: false, paceMode: 'pace' }
        : { key: 'treadmill', emoji: '🏃‍♂️', labelPt: 'Corrida Indoor', labelEn: 'Indoor Run', isIndoor: true, paceMode: 'pace' };
    case 2: // Cycling
      return summary.hasGps
        ? { key: 'cycling', emoji: '🚴', labelPt: 'Ciclismo', labelEn: 'Cycling', isIndoor: false, paceMode: 'speed' }
        : { key: 'indoor_cycling', emoji: '🚴', labelPt: 'Ciclismo Indoor', labelEn: 'Indoor Cycling', isIndoor: true, paceMode: 'speed' };
    case 4: // Fitness equipment
      return { key: 'fitness', emoji: '🏋️', labelPt: 'Academia / Fitness', labelEn: 'Fitness Workout', isIndoor: true, paceMode: 'none' };
    case 5: // Swimming
      return { key: 'swimming', emoji: '🏊', labelPt: 'Natação', labelEn: 'Swimming', isIndoor: !summary.hasGps, paceMode: 'swim' };
    case 6: // Basketball
      return { key: 'basketball', emoji: '🏀', labelPt: 'Basquete', labelEn: 'Basketball', isIndoor: !summary.hasGps, paceMode: 'none' };
    case 7: // Soccer
      return { key: 'soccer', emoji: '⚽', labelPt: 'Futebol', labelEn: 'Soccer', isIndoor: false, paceMode: 'none' };
    case 8: // Tennis
    case 64: // Racquet
      return { key: 'tennis', emoji: '🎾', labelPt: 'Tênis / Raquete', labelEn: 'Tennis / Racquet', isIndoor: !summary.hasGps, paceMode: 'none' };
    case 10: // Training (muito usado por Amazfit/Zepp para musculação/treino livre)
      return { key: 'strength', emoji: '🏋️', labelPt: 'Treino / Musculação', labelEn: 'Training / Strength', isIndoor: !summary.hasGps, paceMode: 'none' };
    case 11: // Walking
      return { key: 'walking', emoji: '🚶', labelPt: 'Caminhada', labelEn: 'Walk', isIndoor: !summary.hasGps, paceMode: 'pace' };
    case 15:
    case 18:
      return { key: 'multisport', emoji: '🏅', labelPt: 'Multiesporte', labelEn: 'Multisport', isIndoor: !summary.hasGps, paceMode: 'none' };
    case 17: // Hiking
      return { key: 'hiking', emoji: '🥾', labelPt: 'Trilha / Caminhada', labelEn: 'Hiking', isIndoor: false, paceMode: 'pace' };
    case 21: // Rowing
      return { key: 'rowing', emoji: '🚣', labelPt: 'Remo', labelEn: 'Rowing', isIndoor: !summary.hasGps, paceMode: 'none' };
    case 37: // Mountaineering
      return { key: 'mountaineering', emoji: '⛰️', labelPt: 'Montanhismo', labelEn: 'Mountaineering', isIndoor: false, paceMode: 'none' };
    case 41: // Kayaking
      return { key: 'kayaking', emoji: '🛶', labelPt: 'Caiaque', labelEn: 'Kayaking', isIndoor: false, paceMode: 'none' };
    case 53: // Boxing
      return { key: 'boxing', emoji: '🥊', labelPt: 'Boxe / Luta', labelEn: 'Boxing', isIndoor: true, paceMode: 'none' };
    default:
      return {
        key: 'default_indoor',
        emoji: '🏅',
        labelPt: summary.customSportName || 'Treino',
        labelEn: summary.customSportName || 'Workout',
        isIndoor: !summary.hasGps,
        paceMode: summary.distanceKm >= 0.3 ? 'pace' : 'none'
      };
  }
}

function formatNumberLocale(value, decimals, lang) {
  const fixed = Number(value).toFixed(decimals);
  return lang === 'en' ? fixed : fixed.replace('.', ',');
}

function formatShortDuration(seconds, lang) {
  const totalMin = Math.max(1, Math.round((seconds || 0) / 60));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) {
    return m > 0 ? (h + 'h ' + String(m).padStart(2, '0') + 'min') : (h + 'h');
  }
  return totalMin + ' min';
}

function formatExactDuration(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return h + 'h ' + String(m).padStart(2, '0') + 'm ' + String(sec).padStart(2, '0') + 's';
  }
  return m + ':' + String(sec).padStart(2, '0');
}

function formatSpeedMetric(speedMs, paceMode, lang) {
  if (!speedMs || speedMs <= 0.1 || !Number.isFinite(speedMs) || paceMode === 'none') {
    return null;
  }
  if (paceMode === 'speed') {
    return formatNumberLocale(speedMs * 3.6, 1, lang) + ' km/h';
  }
  if (paceMode === 'swim') {
    const secPer100m = 100 / speedMs;
    if (secPer100m > 600) return null;
    const m = Math.floor(secPer100m / 60);
    const s = Math.round(secPer100m % 60);
    return (s === 60 ? (m + 1) + ':00' : m + ':' + String(s).padStart(2, '0')) + ' /100m';
  }
  // pace (min/km)
  const secPerKm = 1000 / speedMs;
  if (secPerKm > 1800) return null;
  const m = Math.floor(secPerKm / 60);
  const s = Math.round(secPerKm % 60);
  return (s === 60 ? (m + 1) + ':00' : m + ':' + String(s).padStart(2, '0')) + ' /km';
}

/**
 * Monta o título padronizado com emoji.
 * Exemplos:
 * - "🏃‍♂️ Corrida · 8,2 km (47 min)"
 * - "🏋️ Musculação · 52 min"
 * - "🏊 Natação (Piscina) · 1.500 m (38 min)"
 */
function buildEventTitle(summary, activity, lang) {
  const label = lang === 'en' ? activity.labelEn : activity.labelPt;
  const dur = formatShortDuration(summary.timerSec || summary.elapsedSec, lang);
  const distKm = summary.distanceKm || 0;

  if (activity.paceMode === 'swim' && distKm >= 0.05) {
    const meters = Math.round(distKm * 1000);
    const metersStr = lang === 'en' ? String(meters) : meters.toLocaleString('pt-BR');
    return activity.emoji + ' ' + label + ' · ' + metersStr + ' m (' + dur + ')';
  }

  if (distKm >= 0.1) {
    const distStr = formatNumberLocale(distKm, 1, lang);
    return activity.emoji + ' ' + label + ' · ' + distStr + ' km (' + dur + ')';
  }

  return activity.emoji + ' ' + label + ' · ' + dur;
}

/**
 * Monta a descrição limpa e rica em métricas (sem coordenadas GPS brutas).
 */
function buildEventDescription(summary, activity, fileMeta, locationText, config) {
  const lang = (config && config.LANGUAGE) || 'pt-BR';
  const isEn = lang === 'en';
  const label = isEn ? activity.labelEn : activity.labelPt;
  const lines = [];

  lines.push((isEn ? 'Workout summary' : 'Resumo do treino') + ' (' + activity.emoji + ' ' + label + ')');
  lines.push('');

  const activeDur = formatExactDuration(summary.timerSec || summary.elapsedSec);
  lines.push((isEn ? '• Active duration: ' : '• Duração ativa: ') + activeDur);

  if (summary.elapsedSec && summary.timerSec && (summary.elapsedSec - summary.timerSec) >= 60) {
    lines.push((isEn ? '• Total elapsed: ' : '• Tempo total: ') + formatExactDuration(summary.elapsedSec));
  }

  if (summary.distanceKm >= 0.05) {
    if (activity.paceMode === 'swim') {
      lines.push((isEn ? '• Distance: ' : '• Distância: ') + Math.round(summary.distanceKm * 1000) + ' m');
    } else {
      lines.push((isEn ? '• Distance: ' : '• Distância: ') + formatNumberLocale(summary.distanceKm, 2, lang) + ' km');
    }
  }

  const speedText = formatSpeedMetric(summary.avgSpeedMs, activity.paceMode, lang);
  if (speedText) {
    const speedLabel = activity.paceMode === 'speed'
      ? (isEn ? '• Avg speed: ' : '• Velocidade média: ')
      : (isEn ? '• Avg pace: ' : '• Ritmo médio: ');
    lines.push(speedLabel + speedText);
  }

  if (summary.avgHr || summary.maxHr) {
    const hrParts = [];
    if (summary.avgHr) hrParts.push((isEn ? 'avg ' : 'média ') + summary.avgHr + ' bpm');
    if (summary.maxHr) hrParts.push((isEn ? 'max ' : 'máx ') + summary.maxHr + ' bpm');
    lines.push((isEn ? '• Heart rate: ' : '• Frequência cardíaca: ') + hrParts.join(' · '));
  }

  if (summary.calories) {
    lines.push((isEn ? '• Calories: ' : '• Calorias: ') + summary.calories + ' kcal');
  }

  if (summary.totalAscent != null && summary.totalAscent > 0) {
    let elev = '+' + summary.totalAscent + ' m';
    if (summary.totalDescent != null && summary.totalDescent > 0) {
      elev += ' / -' + summary.totalDescent + ' m';
    }
    lines.push((isEn ? '• Elevation: ' : '• Elevação: ') + elev);
  }

  if (summary.avgCadence) {
    lines.push((isEn ? '• Avg cadence: ' : '• Cadência média: ') + summary.avgCadence + ' ' + summary.cadenceUnit);
  }

  if (summary.avgPower) {
    lines.push((isEn ? '• Avg power: ' : '• Potência média: ') + summary.avgPower + ' W');
  }

  if (summary.trainingEffect) {
    lines.push((isEn ? '• Training Effect: ' : '• Efeito de treino: ') + formatNumberLocale(summary.trainingEffect, 1, lang));
  }

  if (locationText) {
    lines.push((isEn ? '• Location: ' : '• Local: ') + locationText);
  }

  if (summary.deviceLabel) {
    lines.push((isEn ? '• Device: ' : '• Dispositivo: ') + summary.deviceLabel);
  }

  if (fileMeta && fileMeta.url && (!config || config.INCLUDE_DRIVE_LINK_IN_DESCRIPTION !== false)) {
    lines.push('');
    lines.push((isEn ? 'FIT file (Google Drive): ' : 'Arquivo .FIT (Google Drive): ') + fileMeta.url);
    lines.push(isEn
      ? 'Tip: open the attached .FIT file in Google Drive with Free FIT Viewer for map & interactive charts.'
      : 'Dica: clique no anexo .FIT para abrir no Google Drive e visualizar mapa e gráficos no Free FIT Viewer.');
  }

  lines.push('');
  lines.push('Sincronizado por fit2cal');

  return lines.join('\n');
}

function fitHaversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = function (deg) { return (deg * Math.PI) / 180; };
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Extrai "Bairro, Cidade - UF" (modo 'area') ou endereço completo ('full')
 * a partir de uma resposta do Google Maps Geocoder.
 */
function extractAddressFromGeocodeResponse(response, mode) {
  if (!response || response.status !== 'OK' || !response.results || !response.results.length) {
    return '';
  }

  const first = response.results[0];
  if (mode === 'full') {
    return first.formatted_address || '';
  }

  // Modo 'area': extrai bairro/sublocalidade + cidade + estado (sem rua/número residencial)
  const comps = first.address_components || [];
  const findComp = function (types, shortName) {
    for (let i = 0; i < comps.length; i++) {
      const c = comps[i];
      for (let t = 0; t < types.length; t++) {
        if (c.types && c.types.indexOf(types[t]) !== -1) {
          return shortName ? c.short_name : c.long_name;
        }
      }
    }
    return '';
  };

  const neighborhood = findComp(['sublocality_level_1', 'sublocality', 'neighborhood'], false);
  const city = findComp(['administrative_area_level_2', 'locality'], false);
  const state = findComp(['administrative_area_level_1'], true);
  const country = findComp(['country'], true);

  const parts = [];
  if (neighborhood) parts.push(neighborhood);
  if (city && city !== neighborhood) {
    parts.push(state ? (city + ' - ' + state) : city);
  } else if (state) {
    parts.push(state);
  }
  if (!parts.length && country) parts.push(country);

  return parts.join(', ') || first.formatted_address || '';
}

/**
 * Resolve o campo "location" do evento com prioridade:
 * 1) Geofence local (NAMED_PLACES) -> 0 chamadas de rede
 * 2) Cache por grade (~110m)
 * 3) Google Apps Script Maps.newGeocoder().reverseGeocode(lat, lng)
 * 4) Fallback opcional para treinos indoor (INDOOR_DEFAULT_LOCATIONS)
 */
function resolveWorkoutLocation(summary, activity, config, deps) {
  const mode = (config && config.LOCATION_MODE) || 'area';

  // Sem coordenadas GPS (treino indoor)
  if (!summary.hasGps || summary.startLat == null || summary.startLon == null) {
    const defaults = (config && config.INDOOR_DEFAULT_LOCATIONS) || {};
    return defaults[activity.key] || defaults.default_indoor || '';
  }

  // 1. Geofence de locais nomeados (funciona mesmo se LOCATION_MODE === 'off')
  const namedPlaces = (config && config.NAMED_PLACES) || [];
  for (let i = 0; i < namedPlaces.length; i++) {
    const p = namedPlaces[i];
    if (p && p.name && p.lat != null && p.lng != null) {
      const dist = fitHaversineMeters(summary.startLat, summary.startLon, p.lat, p.lng);
      if (dist <= (p.radiusMeters || 300)) {
        return p.name;
      }
    }
  }

  if (mode === 'off') {
    return '';
  }

  // 2. Cache por célula geográfica (~110 m)
  const cellKey = 'fit2cal_geo_' + mode + '_' + summary.startLat.toFixed(3) + '_' + summary.startLon.toFixed(3);

  if (deps && typeof deps.cacheGet === 'function') {
    const cached = deps.cacheGet(cellKey);
    if (cached) return cached;
  }

  // 3. Geocodificação reversa nativa do Apps Script (gratuita, sem API key)
  if (!deps || typeof deps.reverseGeocode !== 'function') {
    return '';
  }

  try {
    const response = deps.reverseGeocode(summary.startLat, summary.startLon, (config && config.LANGUAGE) || 'pt-BR');
    const resolved = extractAddressFromGeocodeResponse(response, mode);
    if (resolved && typeof deps.cachePut === 'function') {
      deps.cachePut(cellKey, resolved);
    }
    return resolved;
  } catch (err) {
    // Nunca quebra a sincronização se a cota diária do geocoder acabar
    return '';
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    classifyWorkoutActivity,
    buildEventTitle,
    buildEventDescription,
    formatShortDuration,
    formatExactDuration,
    formatSpeedMetric,
    extractAddressFromGeocodeResponse,
    resolveWorkoutLocation,
    fitHaversineMeters
  };
}
