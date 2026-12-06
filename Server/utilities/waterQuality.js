const LEVEL_MIN = -900;
const LEVEL_MAX = 9000;
const DISCHARGE_LIMIT = 90000;
const NEIGHBOURS = 6;
const MIN_NEIGHBOURS = 4;
const SPIKE_FACTOR = 6 * 1.4826;

const plausibleLevel = v => (typeof v === 'number' && v > LEVEL_MIN && v < LEVEL_MAX ? v : null);
const plausibleDischarge = v => (typeof v === 'number' && Math.abs(v) < DISCHARGE_LIMIT ? v : null);

function medianSorted(arr, len = arr.length) {
  const mid = len >> 1;
  return len & 1 ? arr[mid] : (arr[mid - 1] + arr[mid]) * 0.5;
}

function median(values) {
  const buf = Float64Array.from(values);
  buf.sort();
  return medianSorted(buf);
}

function spikeMask(values) {
  const n = values.length;
  let count = 0;
  for (let i = 0; i < n; i++) if (values[i] !== null) count++;
  if (count <= MIN_NEIGHBOURS) return null;

  const present = new Float64Array(count);
  for (let i = 0, k = 0; i < n; i++) if (values[i] !== null) present[k++] = values[i];
  present.sort();
  const last = count - 1;
  const minVal = present[0];
  const maxVal = present[last];
  const floor = Math.max(0.1, present[Math.floor(0.99 * last)] - present[Math.floor(0.01 * last)]);

  const mask = new Uint8Array(n);
  const scratch = new Float64Array(NEIGHBOURS * 2);
  for (let i = 0; i < n; i++) {
    const value = values[i];
    if (value === null || Math.max(value - minVal, maxVal - value) <= floor) continue;

    let m = 0;
    const lo = Math.max(0, i - NEIGHBOURS);
    const hi = Math.min(n - 1, i + NEIGHBOURS);
    for (let j = lo; j <= hi; j++) if (j !== i && values[j] !== null) scratch[m++] = values[j];
    if (m < MIN_NEIGHBOURS) continue;

    const sub = scratch.subarray(0, m);
    sub.sort();
    const centre = medianSorted(sub, m);
    const deviation = Math.abs(value - centre);
    if (deviation <= Math.max(floor, Math.abs(centre) * 0.1)) continue;

    for (let k = 0; k < m; k++) sub[k] = Math.abs(sub[k] - centre);
    sub.sort();
    if (deviation > SPIKE_FACTOR * medianSorted(sub, m)) mask[i] = 1;
  }
  return mask;
}

function cleanReadings(records) {
  const n = records.length;
  const levels = new Array(n);
  const discharges = new Array(n);
  for (let i = 0; i < n; i++) {
    levels[i] = plausibleLevel(records[i].water_level);
    discharges[i] = plausibleDischarge(records[i].discharge);
  }
  const lMask = spikeMask(levels);
  const dMask = spikeMask(discharges);

  const cleaned = [];
  for (let i = 0; i < n; i++) {
    const r = records[i];
    const water_level = lMask && lMask[i] ? null : levels[i];
    const discharge = dMask && dMask[i] ? null : discharges[i];
    if (water_level === null && discharge === null) continue;
    cleaned.push(water_level === r.water_level && discharge === r.discharge ? r : { ...r, water_level, discharge });
  }
  return cleaned;
}

module.exports = { DISCHARGE_LIMIT, LEVEL_MAX, LEVEL_MIN, cleanReadings, median, plausibleDischarge, plausibleLevel };
