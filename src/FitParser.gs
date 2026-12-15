/**
 * fit2cal — Pure JavaScript FIT (Flexible and Interoperable Data Transfer) binary parser
 * Compatible with Google Apps Script (V8) and Node.js.
 * License: MIT
 *
 * Zero external dependencies. Supports FIT Protocol 1.0 & 2.0, little/big-endian,
 * chained FIT files, compressed timestamp headers, developer data fields, and CRC-16 check.
 * Optimized for low memory usage by streaming record messages (#20).
 *
 * Intellectual Property Notice:
 * The .FIT (Flexible and Interoperable Data Transfer) format and protocol is a proprietary
 * technology owned by Garmin International, Inc. (Garmin Ltd. or its subsidiaries).
 * This module is an independent, clean-room read-only parser and is not affiliated with,
 * sponsored by, or endorsed by Garmin International, Inc. or any listed manufacturer.
 */

const FIT_EPOCH_MS = Date.UTC(1989, 11, 31, 0, 0, 0);
const FIT_SEMICIRCLE_TO_DEG = 180 / 2147483648;

const FIT_CRC_TABLE = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401,
  0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400
];

// Nominative identification of source hardware decoded from .fit headers.
// Brand names are trademarks of their respective owners (Garmin®, Amazfit®/Zepp®,
// COROS®, Polar®, Suunto®, Wahoo®, Apple®, Samsung®, etc.).
const FIT_MANUFACTURERS = {
  1: 'Garmin',
  2: 'Garmin',
  15: 'Dynastream',
  23: 'Suunto',
  32: 'Wahoo Fitness',
  41: 'Stages Cycling',
  71: 'TomTom',
  89: 'Tacx',
  107: 'Magene',
  115: 'Bryton',
  123: 'Polar',
  132: 'Huawei',
  255: 'Development',
  258: 'Lezyne',
  260: 'Zwift',
  263: 'Favero',
  265: 'Strava',
  267: 'Bryton',
  281: 'TrainerRoad',
  289: 'Hammerhead',
  294: 'COROS',
  297: 'Amazfit / Zepp',
  302: 'iGPSPORT',
  307: 'Huami / Zepp',
  312: 'Apple',
  315: 'Samsung',
  322: 'Amazfit / Zepp',
  339: 'Amazfit / Zepp'
};

const FIT_MESSAGE_SCHEMAS = {
  0: {
    name: 'file_id',
    fields: {
      0: { name: 'type' },
      1: { name: 'manufacturer' },
      2: { name: 'product' },
      4: { name: 'time_created', type: 'timestamp' },
      8: { name: 'product_name' }
    }
  },
  12: {
    name: 'sport',
    fields: {
      0: { name: 'sport' },
      1: { name: 'sub_sport' },
      3: { name: 'name' }
    }
  },
  18: {
    name: 'session',
    fields: {
      253: { name: 'timestamp', type: 'timestamp' },
      2: { name: 'start_time', type: 'timestamp' },
      3: { name: 'start_position_lat', type: 'semicircles' },
      4: { name: 'start_position_long', type: 'semicircles' },
      5: { name: 'sport' },
      6: { name: 'sub_sport' },
      7: { name: 'total_elapsed_time', scale: 1000 },
      8: { name: 'total_timer_time', scale: 1000 },
      9: { name: 'total_distance', scale: 100 },
      11: { name: 'total_calories' },
      14: { name: 'avg_speed', scale: 1000 },
      15: { name: 'max_speed', scale: 1000 },
      16: { name: 'avg_heart_rate' },
      17: { name: 'max_heart_rate' },
      18: { name: 'avg_cadence' },
      19: { name: 'max_cadence' },
      20: { name: 'avg_power' },
      21: { name: 'max_power' },
      22: { name: 'total_ascent' },
      23: { name: 'total_descent' },
      24: { name: 'total_training_effect', scale: 10 },
      26: { name: 'num_laps' },
      32: { name: 'num_active_lengths' },
      34: { name: 'normalized_power' },
      44: { name: 'pool_length', scale: 100 },
      57: { name: 'avg_temperature' },
      64: { name: 'min_heart_rate' },
      124: { name: 'enhanced_avg_speed', scale: 1000 },
      125: { name: 'enhanced_max_speed', scale: 1000 }
    }
  },
  19: {
    name: 'lap',
    fields: {
      253: { name: 'timestamp', type: 'timestamp' },
      2: { name: 'start_time', type: 'timestamp' },
      3: { name: 'start_position_lat', type: 'semicircles' },
      4: { name: 'start_position_long', type: 'semicircles' },
      7: { name: 'total_elapsed_time', scale: 1000 },
      8: { name: 'total_timer_time', scale: 1000 },
      9: { name: 'total_distance', scale: 100 },
      11: { name: 'total_calories' },
      13: { name: 'avg_speed', scale: 1000 },
      15: { name: 'avg_heart_rate' },
      16: { name: 'max_heart_rate' },
      25: { name: 'sport' },
      39: { name: 'sub_sport' },
      110: { name: 'enhanced_avg_speed', scale: 1000 }
    }
  },
  20: {
    name: 'record',
    fields: {
      253: { name: 'timestamp', type: 'timestamp' },
      0: { name: 'position_lat', type: 'semicircles' },
      1: { name: 'position_long', type: 'semicircles' },
      2: { name: 'altitude', scale: 5, offset: 500 },
      3: { name: 'heart_rate' },
      4: { name: 'cadence' },
      5: { name: 'distance', scale: 100 },
      6: { name: 'speed', scale: 1000 },
      7: { name: 'power' },
      73: { name: 'enhanced_speed', scale: 1000 },
      78: { name: 'enhanced_altitude', scale: 5, offset: 500 }
    }
  },
  23: {
    name: 'device_info',
    fields: {
      0: { name: 'device_index' },
      2: { name: 'manufacturer' },
      4: { name: 'product' },
      27: { name: 'product_name' }
    }
  },
  34: {
    name: 'activity',
    fields: {
      253: { name: 'timestamp', type: 'timestamp' },
      0: { name: 'total_timer_time', scale: 1000 },
      1: { name: 'num_sessions' }
    }
  }
};

function fitComputeCrc(bytes, start, end) {
  let crc = 0;
  for (let i = start; i < end; i++) {
    const byte = bytes[i];
    let tmp = FIT_CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ FIT_CRC_TABLE[byte & 0xf];
    tmp = FIT_CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ FIT_CRC_TABLE[(byte >> 4) & 0xf];
  }
  return crc & 0xffff;
}

/**
 * Pure JS UTF-8 decoder (works identically in Apps Script V8 and Node.js without TextDecoder).
 */
function fitDecodeUtf8(bytes, start, end) {
  let out = '';
  let i = start;
  while (i < end) {
    const c = bytes[i++];
    if (c === 0) break;
    if (c < 0x80) {
      out += String.fromCharCode(c);
    } else if ((c & 0xe0) === 0xc0 && i < end) {
      const c2 = bytes[i++];
      out += String.fromCharCode(((c & 0x1f) << 6) | (c2 & 0x3f));
    } else if ((c & 0xf0) === 0xe0 && i + 1 < end) {
      const c2 = bytes[i++];
      const c3 = bytes[i++];
      out += String.fromCharCode(((c & 0x0f) << 12) | ((c2 & 0x3f) << 6) | (c3 & 0x3f));
    } else if ((c & 0xf8) === 0xf0 && i + 2 < end) {
      const c2 = bytes[i++];
      const c3 = bytes[i++];
      const c4 = bytes[i++];
      const cp = ((c & 0x07) << 18) | ((c2 & 0x3f) << 12) | ((c3 & 0x3f) << 6) | (c4 & 0x3f);
      const adj = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (adj >> 10), 0xdc00 + (adj & 0x3ff));
    }
  }
  return out.trim();
}

function fitReadFieldValue(view, bytes, offset, size, baseType, littleEndian) {
  const typeNum = baseType & 0x1f;
  if (typeNum === 7) {
    const limit = Math.min(offset + size, bytes.length);
    const text = fitDecodeUtf8(bytes, offset, limit);
    return text.length > 0 ? text : null;
  }

  const elemSizes = {
    0: 1, 1: 1, 2: 1, 3: 2, 4: 2, 5: 4, 6: 4,
    8: 4, 9: 8, 10: 1, 11: 2, 12: 4, 13: 1, 14: 8, 15: 8, 16: 8
  };
  const elemSize = elemSizes[typeNum] || 1;
  if (size < elemSize || offset + elemSize > bytes.length) return null;

  let val = null;
  switch (typeNum) {
    case 0:
    case 2:
    case 13:
      val = view.getUint8(offset);
      return val === 0xff ? null : val;
    case 1:
      val = view.getInt8(offset);
      return val === 0x7f ? null : val;
    case 3:
      val = view.getInt16(offset, littleEndian);
      return val === 0x7fff ? null : val;
    case 4:
      val = view.getUint16(offset, littleEndian);
      return val === 0xffff ? null : val;
    case 5:
      val = view.getInt32(offset, littleEndian);
      return val === 0x7fffffff ? null : val;
    case 6:
      val = view.getUint32(offset, littleEndian);
      return val === 0xffffffff ? null : val;
    case 8:
      val = view.getFloat32(offset, littleEndian);
      return Number.isNaN(val) ? null : val;
    case 9:
      val = view.getFloat64(offset, littleEndian);
      return Number.isNaN(val) ? null : val;
    case 10:
      val = view.getUint8(offset);
      return val === 0 ? null : val;
    case 11:
      val = view.getUint16(offset, littleEndian);
      return val === 0 ? null : val;
    case 12:
      val = view.getUint32(offset, littleEndian);
      return val === 0 ? null : val;
    case 14:
    case 15:
    case 16:
      if (typeof view.getBigUint64 === 'function') {
        const big = typeNum === 14
          ? view.getBigInt64(offset, littleEndian)
          : view.getBigUint64(offset, littleEndian);
        return Number(big);
      }
      return null;
    default:
      return null;
  }
}

function fitApplyTransform(rawVal, fieldDef) {
  if (rawVal === null || rawVal === undefined) return null;
  if (!fieldDef) return rawVal;
  if (fieldDef.type === 'timestamp') {
    if (rawVal < 0x10000000) return null;
    return new Date(FIT_EPOCH_MS + rawVal * 1000);
  }
  if (fieldDef.type === 'semicircles') {
    const deg = rawVal * FIT_SEMICIRCLE_TO_DEG;
    if (!Number.isFinite(deg) || Math.abs(deg) > 180) return null;
    return deg;
  }
  let v = rawVal;
  if (fieldDef.scale) v = v / fieldDef.scale;
  if (fieldDef.offset) v = v - fieldDef.offset;
  return v;
}

function fitIsValidCoord(lat, lon) {
  if (lat === null || lon === null || lat === undefined || lon === undefined) return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
  if (Math.abs(lat) < 0.0001 && Math.abs(lon) < 0.0001) return false;
  return true;
}

/**
 * Converts Apps Script signed byte[] or Node Buffer/Uint8Array/ArrayBuffer into Uint8Array.
 */
function fitNormalizeBytes(input) {
  if (input instanceof Uint8Array) {
    return input;
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  if (Array.isArray(input)) {
    const out = new Uint8Array(input.length);
    for (let i = 0; i < input.length; i++) {
      out[i] = input[i] & 0xff;
    }
    return out;
  }
  if (input && input.buffer instanceof ArrayBuffer) {
    return new Uint8Array(input.buffer, input.byteOffset || 0, input.byteLength || input.length);
  }
  throw new Error('Entrada binária inválida para parseFitSummary.');
}

/**
 * Parses a .fit binary into a compact workout summary suitable for Google Calendar.
 *
 * @param {Array<number>|Uint8Array|ArrayBuffer} rawInput
 * @param {string} [fileName='activity.fit']
 * @returns {Object} Workout summary
 */
function parseFitSummary(rawInput, fileName) {
  const safeFileName = fileName || 'activity.fit';
  const bytes = fitNormalizeBytes(rawInput);
  if (bytes.length < 14) {
    throw new Error('Arquivo muito pequeno para ser um .FIT válido.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const fileIds = [];
  const sportMsgs = [];
  const sessions = [];
  const laps = [];
  const deviceInfos = [];
  const activities = [];
  let crcValid = true;
  let headerCount = 0;

  // Streaming accumulators for record (#20) messages to keep memory footprint minimal
  const recStats = {
    count: 0,
    firstTs: null,
    lastTs: null,
    gpsCount: 0,
    firstLat: null,
    firstLon: null,
    maxDistM: null,
    hrSum: 0,
    hrCount: 0,
    hrMax: null,
    cadSum: 0,
    cadCount: 0,
    powerSum: 0,
    powerCount: 0,
    lastAlt: null,
    ascentM: 0,
    descentM: 0,
    hasAlt: false
  };

  let fileOffset = 0;

  while (fileOffset + 12 <= bytes.length) {
    const headerSize = bytes[fileOffset];
    if (headerSize < 12 || fileOffset + headerSize > bytes.length) {
      if (headerCount > 0) break;
      throw new Error('Cabeçalho .FIT inválido.');
    }

    const sig = String.fromCharCode(
      bytes[fileOffset + 8],
      bytes[fileOffset + 9],
      bytes[fileOffset + 10],
      bytes[fileOffset + 11]
    );
    if (sig !== '.FIT') {
      if (headerCount > 0) break;
      throw new Error('Assinatura ".FIT" não encontrada.');
    }

    const dataSize = view.getUint32(fileOffset + 4, true);

    if (headerSize >= 14) {
      const storedHeaderCrc = view.getUint16(fileOffset + 12, true);
      if (storedHeaderCrc !== 0) {
        if (fitComputeCrc(bytes, fileOffset, fileOffset + 12) !== storedHeaderCrc) {
          crcValid = false;
        }
      }
    }

    const dataStart = fileOffset + headerSize;
    const dataEnd = Math.min(dataStart + dataSize, bytes.length);

    if (dataEnd + 2 <= bytes.length) {
      const storedFileCrc = view.getUint16(dataEnd, true);
      if (storedFileCrc !== 0) {
        if (fitComputeCrc(bytes, fileOffset, dataEnd) !== storedFileCrc) {
          crcValid = false;
        }
      }
    }

    headerCount++;

    const localDefinitions = {};
    let cursor = dataStart;
    let lastTimestampRaw = 0;

    while (cursor < dataEnd) {
      const recordHeader = bytes[cursor++];
      const isCompressedTs = (recordHeader & 0x80) !== 0;

      if (!isCompressedTs && (recordHeader & 0x40) !== 0) {
        const localMsgType = recordHeader & 0x0f;
        const hasDevFields = (recordHeader & 0x20) !== 0;
        if (cursor + 5 > dataEnd) break;

        cursor += 1; // reserved
        const arch = bytes[cursor++];
        const littleEndian = arch === 0;
        const globalMsgNum = view.getUint16(cursor, littleEndian);
        cursor += 2;
        const numFields = bytes[cursor++];

        const fields = [];
        for (let f = 0; f < numFields && cursor + 3 <= dataEnd; f++) {
          fields.push({
            num: bytes[cursor++],
            size: bytes[cursor++],
            baseType: bytes[cursor++]
          });
        }

        const devFields = [];
        if (hasDevFields && cursor < dataEnd) {
          const numDevFields = bytes[cursor++];
          for (let d = 0; d < numDevFields && cursor + 3 <= dataEnd; d++) {
            devFields.push({
              num: bytes[cursor++],
              size: bytes[cursor++],
              devDataIndex: bytes[cursor++]
            });
          }
        }

        localDefinitions[localMsgType] = {
          globalMsgNum,
          littleEndian,
          fields,
          devFields
        };
        continue;
      }

      const localMsgType = isCompressedTs ? ((recordHeader >> 5) & 0x03) : (recordHeader & 0x0f);
      const def = localDefinitions[localMsgType];
      if (!def) break;

      const schema = FIT_MESSAGE_SCHEMAS[def.globalMsgNum];
      const obj = schema ? {} : null;

      if (isCompressedTs && lastTimestampRaw > 0) {
        const timeOffset = recordHeader & 0x1f;
        if (timeOffset >= (lastTimestampRaw & 0x1f)) {
          lastTimestampRaw = (lastTimestampRaw & ~0x1f) + timeOffset;
        } else {
          lastTimestampRaw = (lastTimestampRaw & ~0x1f) + 0x20 + timeOffset;
        }
        if (obj) {
          obj.timestamp = new Date(FIT_EPOCH_MS + lastTimestampRaw * 1000);
        }
      }

      for (let f = 0; f < def.fields.length; f++) {
        const fd = def.fields[f];
        if (cursor + fd.size > dataEnd) {
          cursor = dataEnd;
          break;
        }

        if (fd.num === 253) {
          const tsRaw = fitReadFieldValue(view, bytes, cursor, fd.size, fd.baseType, def.littleEndian);
          if (tsRaw !== null && tsRaw >= 0x10000000) {
            lastTimestampRaw = tsRaw;
          }
        }

        if (obj && schema.fields[fd.num]) {
          const fieldSpec = schema.fields[fd.num];
          const rawVal = fitReadFieldValue(view, bytes, cursor, fd.size, fd.baseType, def.littleEndian);
          const transformed = fitApplyTransform(rawVal, fieldSpec);
          if (transformed !== null) {
            obj[fieldSpec.name] = transformed;
          }
        }
        cursor += fd.size;
      }

      for (let d = 0; d < def.devFields.length; d++) {
        cursor += def.devFields[d].size;
      }

      if (!obj) continue;

      switch (def.globalMsgNum) {
        case 0:
          fileIds.push(obj);
          break;
        case 12:
          sportMsgs.push(obj);
          break;
        case 18:
          sessions.push(obj);
          break;
        case 19:
          laps.push(obj);
          break;
        case 20:
          fitAccumulateRecord(recStats, obj);
          break;
        case 23:
          deviceInfos.push(obj);
          break;
        case 34:
          activities.push(obj);
          break;
      }
    }

    fileOffset = dataEnd + 2;
  }

  return fitBuildSummary({
    fileName: safeFileName,
    fileSize: bytes.length,
    crcValid,
    fileIds,
    sportMsgs,
    sessions,
    laps,
    deviceInfos,
    activities,
    recStats
  });
}

function fitAccumulateRecord(stats, rec) {
  stats.count++;
  if (rec.timestamp) {
    if (!stats.firstTs) stats.firstTs = rec.timestamp;
    stats.lastTs = rec.timestamp;
  }
  if (fitIsValidCoord(rec.position_lat, rec.position_long)) {
    stats.gpsCount++;
    if (stats.firstLat === null) {
      stats.firstLat = rec.position_lat;
      stats.firstLon = rec.position_long;
    }
  }
  if (rec.distance != null && (stats.maxDistM === null || rec.distance > stats.maxDistM)) {
    stats.maxDistM = rec.distance;
  }
  if (rec.heart_rate != null && rec.heart_rate > 30) {
    stats.hrSum += rec.heart_rate;
    stats.hrCount++;
    if (stats.hrMax === null || rec.heart_rate > stats.hrMax) {
      stats.hrMax = rec.heart_rate;
    }
  }
  if (rec.cadence != null && rec.cadence > 0) {
    stats.cadSum += rec.cadence;
    stats.cadCount++;
  }
  if (rec.power != null && rec.power > 0) {
    stats.powerSum += rec.power;
    stats.powerCount++;
  }
  const alt = rec.enhanced_altitude != null ? rec.enhanced_altitude : rec.altitude;
  if (alt != null) {
    stats.hasAlt = true;
    if (stats.lastAlt !== null) {
      const diff = alt - stats.lastAlt;
      if (diff > 0.6) stats.ascentM += diff;
      else if (diff < -0.6) stats.descentM += Math.abs(diff);
    }
    stats.lastAlt = alt;
  }
}

function fitBuildSummary(parsed) {
  const session = parsed.sessions[0] || {};
  const fileId = parsed.fileIds[0] || {};
  const sportMsg = parsed.sportMsgs[0] || {};
  const primaryDevice = parsed.deviceInfos.find(function (d) { return d.device_index === 0; })
    || parsed.deviceInfos[0]
    || {};
  const rec = parsed.recStats;

  const sportCode = session.sport != null
    ? session.sport
    : (sportMsg.sport != null ? sportMsg.sport : 0);
  const subSportCode = session.sub_sport != null
    ? session.sub_sport
    : (sportMsg.sub_sport != null ? sportMsg.sub_sport : 0);
  const customSportName = sportMsg.name || '';

  // Start & end time with resilient fallbacks (essential for indoor / non-GPS files)
  const startTime = session.start_time
    || rec.firstTs
    || fileId.time_created
    || (parsed.laps[0] && parsed.laps[0].start_time)
    || null;

  const timerSec = session.total_timer_time != null
    ? session.total_timer_time
    : (session.total_elapsed_time != null
      ? session.total_elapsed_time
      : (parsed.activities[0] && parsed.activities[0].total_timer_time != null
        ? parsed.activities[0].total_timer_time
        : (rec.firstTs && rec.lastTs ? Math.max(0, (rec.lastTs.getTime() - rec.firstTs.getTime()) / 1000) : 0)));

  const elapsedSec = session.total_elapsed_time != null
    ? session.total_elapsed_time
    : (rec.firstTs && rec.lastTs
      ? Math.max(timerSec, (rec.lastTs.getTime() - rec.firstTs.getTime()) / 1000)
      : timerSec);

  let endTime = null;
  if (startTime) {
    const durationForEventSec = Math.max(60, Math.round(elapsedSec || timerSec || 60));
    endTime = new Date(startTime.getTime() + durationForEventSec * 1000);
  }

  // Distance
  let totalDistanceM = session.total_distance != null
    ? session.total_distance
    : (rec.maxDistM != null ? rec.maxDistM : 0);

  if (!totalDistanceM && session.pool_length && session.num_active_lengths) {
    totalDistanceM = session.pool_length * session.num_active_lengths;
  }

  // Coordinates (session start -> lap start -> first GPS record)
  let startLat = null;
  let startLon = null;
  if (fitIsValidCoord(session.start_position_lat, session.start_position_long)) {
    startLat = session.start_position_lat;
    startLon = session.start_position_long;
  } else if (parsed.laps[0] && fitIsValidCoord(parsed.laps[0].start_position_lat, parsed.laps[0].start_position_long)) {
    startLat = parsed.laps[0].start_position_lat;
    startLon = parsed.laps[0].start_position_long;
  } else if (fitIsValidCoord(rec.firstLat, rec.firstLon)) {
    startLat = rec.firstLat;
    startLon = rec.firstLon;
  }

  const hasGps = rec.gpsCount >= 2 || (startLat !== null && startLon !== null);

  // Speed, HR, Cadence, Elevation
  const avgSpeedMs = session.enhanced_avg_speed != null
    ? session.enhanced_avg_speed
    : (session.avg_speed != null
      ? session.avg_speed
      : (timerSec > 0 && totalDistanceM > 0 ? totalDistanceM / timerSec : null));

  const avgHr = session.avg_heart_rate != null
    ? Math.round(session.avg_heart_rate)
    : (rec.hrCount > 0 ? Math.round(rec.hrSum / rec.hrCount) : null);

  const maxHr = session.max_heart_rate != null
    ? Math.round(session.max_heart_rate)
    : (rec.hrMax != null ? Math.round(rec.hrMax) : null);

  const isRunningFamily = sportCode === 1 || sportCode === 11 || sportCode === 17;
  const rawCadence = session.avg_cadence != null
    ? session.avg_cadence
    : (rec.cadCount > 0 ? rec.cadSum / rec.cadCount : null);
  const doubleCadence = isRunningFamily && rawCadence !== null && rawCadence >= 50 && rawCadence <= 115;
  const avgCadence = rawCadence !== null
    ? Math.round(doubleCadence ? rawCadence * 2 : rawCadence)
    : null;

  const avgPower = session.avg_power != null
    ? Math.round(session.avg_power)
    : (rec.powerCount > 0 ? Math.round(rec.powerSum / rec.powerCount) : null);

  const totalAscent = session.total_ascent != null
    ? Math.round(session.total_ascent)
    : (rec.hasAlt ? Math.round(rec.ascentM) : null);

  const totalDescent = session.total_descent != null
    ? Math.round(session.total_descent)
    : (rec.hasAlt ? Math.round(rec.descentM) : null);

  // Device label
  const mfgCode = fileId.manufacturer != null ? fileId.manufacturer : primaryDevice.manufacturer;
  const manufacturer = FIT_MANUFACTURERS[mfgCode] || (mfgCode ? ('Dispositivo #' + mfgCode) : 'Dispositivo FIT');
  const productName = primaryDevice.product_name || fileId.product_name || '';
  const alreadyHasBrand = productName && (
    productName.toLowerCase().indexOf(manufacturer.toLowerCase()) !== -1 ||
    (manufacturer === 'Amazfit / Zepp' && /amazfit|zepp/i.test(productName))
  );
  const deviceLabel = productName
    ? (alreadyHasBrand ? productName : (manufacturer + ' · ' + productName))
    : manufacturer;

  return {
    fileName: parsed.fileName,
    fileSize: parsed.fileSize,
    crcValid: parsed.crcValid,
    sportCode: sportCode,
    subSportCode: subSportCode,
    customSportName: customSportName,
    startTime: startTime,
    endTime: endTime,
    timerSec: timerSec,
    elapsedSec: elapsedSec,
    distanceKm: totalDistanceM / 1000,
    avgSpeedMs: avgSpeedMs,
    avgHr: avgHr,
    maxHr: maxHr,
    avgCadence: avgCadence,
    cadenceUnit: isRunningFamily ? 'spm' : 'rpm',
    avgPower: avgPower,
    totalAscent: totalAscent,
    totalDescent: totalDescent,
    calories: session.total_calories != null ? Math.round(session.total_calories) : null,
    trainingEffect: session.total_training_effect != null ? Number(session.total_training_effect.toFixed(1)) : null,
    poolLengthM: session.pool_length != null ? session.pool_length : null,
    numLaps: session.num_laps != null ? session.num_laps : parsed.laps.length,
    recordCount: rec.count,
    hasGps: hasGps,
    startLat: startLat,
    startLon: startLon,
    deviceLabel: deviceLabel
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    parseFitSummary,
    fitComputeCrc,
    fitDecodeUtf8,
    fitNormalizeBytes
  };
}
