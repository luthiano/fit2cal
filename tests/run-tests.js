/**
 * Automated Node.js test suite for fit2cal (.gs modules).
 * Validates:
 * 1. Real .FIT binary parsing (outdoor 8km run with GPS, signed-byte Apps Script input)
 * 2. Synthetic indoor strength training .FIT (no GPS, no distance, sport=10 / sub_sport=20)
 * 3. Synthetic indoor treadmill run .FIT (distance without GPS, sport=1 / sub_sport=1)
 * 4. Synthetic outdoor cycling .FIT (GPS + speed km/h)
 * 5. Synthetic pool swimming .FIT (pool_length + num_active_lengths, min/100m pace)
 * 6. Smart location resolution (geofence priority, cache reuse, area vs full vs off, indoor fallback)
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { parseFitSummary, fitComputeCrc } = require('../src/FitParser.gs');
const {
  classifyWorkoutActivity,
  buildEventTitle,
  buildEventDescription,
  resolveWorkoutLocation
} = require('../src/Formatter.gs');

const FIT_EPOCH_MS = Date.UTC(1989, 11, 31, 0, 0, 0);

function toFitTimestamp(date) {
  return Math.floor((date.getTime() - FIT_EPOCH_MS) / 1000);
}

function degToSemicircles(deg) {
  return Math.round((deg * 2147483648) / 180);
}

/**
 * Minimal FIT binary builder for unit testing synthetic workouts (outdoor & indoor).
 */
function buildSyntheticFit(opts) {
  const chunks = [];
  const pushBytes = (arr) => chunks.push(Uint8Array.from(arr));

  const pushDef = (localNum, globalMsgNum, fields) => {
    const buf = new ArrayBuffer(6 + fields.length * 3);
    const view = new DataView(buf);
    view.setUint8(0, 0x40 | (localNum & 0x0f));
    view.setUint8(1, 0);
    view.setUint8(2, 0); // little-endian
    view.setUint16(3, globalMsgNum, true);
    view.setUint8(5, fields.length);
    fields.forEach((f, idx) => {
      view.setUint8(6 + idx * 3, f.num);
      view.setUint8(6 + idx * 3 + 1, f.size);
      view.setUint8(6 + idx * 3 + 2, f.baseType);
    });
    chunks.push(new Uint8Array(buf));
  };

  const pushData = (localNum, fields, values) => {
    const total = 1 + fields.reduce((acc, f) => acc + f.size, 0);
    const buf = new ArrayBuffer(total);
    const view = new DataView(buf);
    view.setUint8(0, localNum & 0x0f);
    let off = 1;
    fields.forEach((f) => {
      const val = values[f.name];
      if (f.baseType === 0x00 || f.baseType === 0x02) view.setUint8(off, val);
      else if (f.baseType === 0x84) view.setUint16(off, val, true);
      else if (f.baseType === 0x85) view.setInt32(off, val, true);
      else if (f.baseType === 0x86) view.setUint32(off, val, true);
      else if (f.baseType === 0x07) {
        const enc = Buffer.from(String(val || ''), 'utf8');
        for (let i = 0; i < f.size; i++) {
          view.setUint8(off + i, i < enc.length ? enc[i] : 0);
        }
      }
      off += f.size;
    });
    chunks.push(new Uint8Array(buf));
  };

  // file_id (#0)
  const fileIdFields = [
    { name: 'type', num: 0, size: 1, baseType: 0x00 },
    { name: 'manufacturer', num: 1, size: 2, baseType: 0x84 },
    { name: 'time_created', num: 4, size: 4, baseType: 0x86 }
  ];
  pushDef(0, 0, fileIdFields);
  pushData(0, fileIdFields, {
    type: 4,
    manufacturer: opts.manufacturer || 297,
    time_created: toFitTimestamp(opts.startTime)
  });

  // optional sport (#12)
  if (opts.customSportName) {
    const sportFields = [
      { name: 'sport', num: 0, size: 1, baseType: 0x00 },
      { name: 'sub_sport', num: 1, size: 1, baseType: 0x00 },
      { name: 'name', num: 3, size: 24, baseType: 0x07 }
    ];
    pushDef(1, 12, sportFields);
    pushData(1, sportFields, {
      sport: opts.sport,
      sub_sport: opts.subSport || 0,
      name: opts.customSportName
    });
  }

  // session (#18)
  const sessFields = [
    { name: 'timestamp', num: 253, size: 4, baseType: 0x86 },
    { name: 'start_time', num: 2, size: 4, baseType: 0x86 },
    { name: 'sport', num: 5, size: 1, baseType: 0x00 },
    { name: 'sub_sport', num: 6, size: 1, baseType: 0x00 },
    { name: 'total_elapsed_time', num: 7, size: 4, baseType: 0x86 },
    { name: 'total_timer_time', num: 8, size: 4, baseType: 0x86 },
    { name: 'total_distance', num: 9, size: 4, baseType: 0x86 },
    { name: 'total_calories', num: 11, size: 2, baseType: 0x84 },
    { name: 'avg_heart_rate', num: 16, size: 1, baseType: 0x02 },
    { name: 'max_heart_rate', num: 17, size: 1, baseType: 0x02 }
  ];
  if (opts.lat != null && opts.lon != null) {
    sessFields.push({ name: 'start_position_lat', num: 3, size: 4, baseType: 0x85 });
    sessFields.push({ name: 'start_position_long', num: 4, size: 4, baseType: 0x85 });
  }
  if (opts.poolLengthM) {
    sessFields.push({ name: 'pool_length', num: 44, size: 2, baseType: 0x84 });
    sessFields.push({ name: 'num_active_lengths', num: 32, size: 2, baseType: 0x84 });
  }
  pushDef(2, 18, sessFields);
  pushData(2, sessFields, {
    timestamp: toFitTimestamp(new Date(opts.startTime.getTime() + opts.elapsedSec * 1000)),
    start_time: toFitTimestamp(opts.startTime),
    sport: opts.sport,
    sub_sport: opts.subSport || 0,
    total_elapsed_time: Math.round(opts.elapsedSec * 1000),
    total_timer_time: Math.round(opts.timerSec * 1000),
    total_distance: Math.round((opts.distanceM || 0) * 100),
    total_calories: opts.calories || 0,
    avg_heart_rate: opts.avgHr || 0xff,
    max_heart_rate: opts.maxHr || 0xff,
    start_position_lat: opts.lat != null ? degToSemicircles(opts.lat) : 0,
    start_position_long: opts.lon != null ? degToSemicircles(opts.lon) : 0,
    pool_length: opts.poolLengthM ? Math.round(opts.poolLengthM * 100) : 0,
    num_active_lengths: opts.numActiveLengths || 0
  });

  // Concatenate data messages
  const dataSize = chunks.reduce((acc, c) => acc + c.length, 0);
  const full = new Uint8Array(14 + dataSize + 2);
  const view = new DataView(full.buffer);
  view.setUint8(0, 14);
  view.setUint8(1, 0x20);
  view.setUint16(2, 2140, true);
  view.setUint32(4, dataSize, true);
  full[8] = '.'.charCodeAt(0);
  full[9] = 'F'.charCodeAt(0);
  full[10] = 'I'.charCodeAt(0);
  full[11] = 'T'.charCodeAt(0);
  view.setUint16(12, fitComputeCrc(full, 0, 12), true);

  let offset = 14;
  chunks.forEach((c) => {
    full.set(c, offset);
    offset += c.length;
  });
  view.setUint16(14 + dataSize, fitComputeCrc(full, 0, 14 + dataSize), true);
  return full;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('PASS:', name);
}

// 1. Outdoor 8km .fit test (uses real sample-run-8km.fit if sibling repo exists, else synthetic outdoor run)
test('Outdoor 8km .fit file (Apps Script signed bytes)', () => {
  const samplePath = path.resolve(__dirname, '../../free-fit-viewer/assets/sample-run-8km.fit');
  const rawBytes = fs.existsSync(samplePath)
    ? fs.readFileSync(samplePath)
    : buildSyntheticFit({
        startTime: new Date('2026-12-09T09:00:00Z'),
        sport: 1,
        subSport: 2,
        elapsedSec: 2520,
        timerSec: 2520,
        distanceM: 8000,
        calories: 560,
        avgHr: 152,
        maxHr: 174,
        lat: -3.7450,
        lon: -38.4835
      });
  const signedBytes = Array.from(rawBytes, (b) => (b > 127 ? b - 256 : b));
  const summary = parseFitSummary(signedBytes, 'sample-run-8km.fit');
  assert.strictEqual(summary.crcValid, true);
  assert.strictEqual(summary.hasGps, true);
  assert(summary.distanceKm > 7.5 && summary.distanceKm < 8.6, 'Expected ~8 km');
  assert(summary.startLat !== null && summary.startLon !== null, 'Expected valid GPS start coords');

  const act = classifyWorkoutActivity(summary);
  assert.strictEqual(act.emoji, '🏃‍♂️');
  assert.strictEqual(act.isIndoor, false);

  const title = buildEventTitle(summary, act, 'pt-BR');
  assert(title.startsWith('🏃‍♂️ Corrida · '), 'Unexpected title: ' + title);
  assert(title.includes('km ('), 'Title should contain distance and duration: ' + title);
});

// 2. Indoor strength training (no GPS, no distance, Amazfit/Zepp style)
test('Indoor strength training .fit (no GPS, no distance)', () => {
  const bytes = buildSyntheticFit({
    startTime: new Date('2026-12-10T10:00:00Z'),
    sport: 10,
    subSport: 20,
    customSportName: 'Strength training',
    elapsedSec: 3120,
    timerSec: 3120,
    distanceM: 0,
    calories: 380,
    avgHr: 128,
    maxHr: 158
  });

  const summary = parseFitSummary(bytes, '20261210_strength.fit');
  assert.strictEqual(summary.crcValid, true);
  assert.strictEqual(summary.hasGps, false);
  assert.strictEqual(summary.startLat, null);

  const act = classifyWorkoutActivity(summary);
  assert.strictEqual(act.key, 'strength');
  assert.strictEqual(act.emoji, '🏋️');
  assert.strictEqual(act.isIndoor, true);

  const title = buildEventTitle(summary, act, 'pt-BR');
  assert.strictEqual(title, '🏋️ Musculação · 52 min');

  const desc = buildEventDescription(summary, act, { url: 'https://drive.google.com/file/d/abc/view' }, '', { LANGUAGE: 'pt-BR' });
  assert(desc.includes('Frequência cardíaca: média 128 bpm · máx 158 bpm'));
  assert(desc.includes('Calorias: 380 kcal'));
  assert(!desc.includes('Distância:'), 'Strength training with 0 distance should omit distance');
});

// 3. Indoor treadmill run (distance without GPS)
test('Indoor treadmill run .fit (distance without GPS)', () => {
  const bytes = buildSyntheticFit({
    startTime: new Date('2026-12-11T09:30:00Z'),
    sport: 1,
    subSport: 1,
    elapsedSec: 1800,
    timerSec: 1800,
    distanceM: 5000,
    calories: 360,
    avgHr: 149,
    maxHr: 168
  });

  const summary = parseFitSummary(bytes, 'treadmill.fit');
  assert.strictEqual(summary.hasGps, false);
  const act = classifyWorkoutActivity(summary);
  assert.strictEqual(act.key, 'treadmill');
  assert.strictEqual(act.isIndoor, true);
  const title = buildEventTitle(summary, act, 'pt-BR');
  assert.strictEqual(title, '🏃‍♂️ Corrida (Esteira) · 5,0 km (30 min)');
});

// 4. Outdoor cycling with GPS
test('Outdoor cycling .fit (GPS + speed km/h)', () => {
  const bytes = buildSyntheticFit({
    startTime: new Date('2026-12-12T08:00:00Z'),
    sport: 2,
    subSport: 7,
    elapsedSec: 4320,
    timerSec: 4200,
    distanceM: 32400,
    calories: 820,
    avgHr: 142,
    maxHr: 171,
    lat: -3.7275,
    lon: -38.4912
  });

  const summary = parseFitSummary(bytes, 'ride.fit');
  assert.strictEqual(summary.hasGps, true);
  const act = classifyWorkoutActivity(summary);
  assert.strictEqual(act.emoji, '🚴');
  const title = buildEventTitle(summary, act, 'pt-BR');
  assert.strictEqual(title, '🚴 Ciclismo · 32,4 km (1h 10min)');

  const desc = buildEventDescription(summary, act, null, 'Meireles, Fortaleza - CE', { LANGUAGE: 'pt-BR' });
  assert(desc.includes('Velocidade média: 27,8 km/h'));
  assert(desc.includes('Local: Meireles, Fortaleza - CE'));
});

// 5. Pool swimming (pool_length * num_active_lengths)
test('Pool swimming .fit (meters & /100m pace)', () => {
  const bytes = buildSyntheticFit({
    startTime: new Date('2026-12-13T07:00:00Z'),
    sport: 5,
    subSport: 17,
    elapsedSec: 2280,
    timerSec: 2100,
    distanceM: 0,
    poolLengthM: 25,
    numActiveLengths: 60,
    calories: 450
  });

  const summary = parseFitSummary(bytes, 'swim.fit');
  const act = classifyWorkoutActivity(summary);
  assert.strictEqual(act.key, 'pool_swimming');
  const title = buildEventTitle(summary, act, 'pt-BR');
  assert(title.startsWith('🏊 Natação (Piscina) · 1') && title.includes('500 m (35 min)'), 'Got: ' + title);
});

// 6. Location resolution: geofence, cache, area vs full vs off, indoor default
test('Smart location resolution (geofence, area privacy mode, cache, indoor fallback)', () => {
  const sampleSummary = { hasGps: true, startLat: -3.7275, startLon: -38.4912 };
  const runAct = { key: 'running', isIndoor: false };

  // Geofence hit -> 0 geocode calls
  let geocodeCalls = 0;
  const mockDeps = {
    cache: {},
    cacheGet(k) { return this.cache[k] || null; },
    cachePut(k, v) { this.cache[k] = v; },
    reverseGeocode() {
      geocodeCalls++;
      return {
        status: 'OK',
        results: [{
          formatted_address: 'Av. Beira Mar, 2500 - Meireles, Fortaleza - CE, 60165-121, Brasil',
          address_components: [
            { long_name: 'Meireles', short_name: 'Meireles', types: ['sublocality_level_1', 'sublocality'] },
            { long_name: 'Fortaleza', short_name: 'Fortaleza', types: ['administrative_area_level_2'] },
            { long_name: 'Ceará', short_name: 'CE', types: ['administrative_area_level_1'] },
            { long_name: 'Brasil', short_name: 'BR', types: ['country'] }
          ]
        }]
      };
    }
  };

  const geoHit = resolveWorkoutLocation(sampleSummary, runAct, {
    LOCATION_MODE: 'area',
    NAMED_PLACES: [{ name: 'Orla Beira-Mar, Fortaleza - CE', lat: -3.7276, lng: -38.4910, radiusMeters: 300 }]
  }, mockDeps);
  assert.strictEqual(geoHit, 'Orla Beira-Mar, Fortaleza - CE');
  assert.strictEqual(geocodeCalls, 0);

  // Area mode (privacy-friendly: no house number) + cache reuse
  const areaLoc1 = resolveWorkoutLocation(sampleSummary, runAct, { LOCATION_MODE: 'area', NAMED_PLACES: [] }, mockDeps);
  assert.strictEqual(areaLoc1, 'Meireles, Fortaleza - CE');
  assert.strictEqual(geocodeCalls, 1);

  const areaLoc2 = resolveWorkoutLocation(sampleSummary, runAct, { LOCATION_MODE: 'area', NAMED_PLACES: [] }, mockDeps);
  assert.strictEqual(areaLoc2, 'Meireles, Fortaleza - CE');
  assert.strictEqual(geocodeCalls, 1, 'Second lookup on same grid cell must hit cache');

  // Full mode
  const fullLoc = resolveWorkoutLocation(sampleSummary, runAct, { LOCATION_MODE: 'full', NAMED_PLACES: [] }, mockDeps);
  assert(fullLoc.includes('Av. Beira Mar, 2500'));

  // Off mode
  const offLoc = resolveWorkoutLocation(sampleSummary, runAct, { LOCATION_MODE: 'off', NAMED_PLACES: [] }, mockDeps);
  assert.strictEqual(offLoc, '');

  // Indoor fallback
  const indoorLoc = resolveWorkoutLocation(
    { hasGps: false, startLat: null, startLon: null },
    { key: 'strength', isIndoor: true },
    { LOCATION_MODE: 'area', INDOOR_DEFAULT_LOCATIONS: { strength: 'Academia Exemplo' } },
    mockDeps
  );
  assert.strictEqual(indoorLoc, 'Academia Exemplo');
});

console.log('\nAll ' + passed + ' tests passed!');
