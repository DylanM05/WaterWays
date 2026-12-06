// Rolling water readings up into coarser tiers: five-minute readings into hours, hours into days.
// Each figure keeps its mean, min, max and how many readings it covers per metric, so coarser figures
// built from it (daily from hourly) have exactly the mean of the underlying readings, and no peak is lost.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const startOfMs = (date, unitMs) => Math.floor(date.getTime() / unitMs) * unitMs;

function createBucket(time) {
  return {
    time,
    sampleCount: 0,
    wlSum: 0,
    wlMin: Infinity,
    wlMax: -Infinity,
    wlCount: 0,
    dSum: 0,
    dMin: Infinity,
    dMax: -Infinity,
    dCount: 0
  };
}

function finalizeBucket(b) {
  return {
    date_time: new Date(b.time),
    sample_count: b.sampleCount,
    water_level: b.wlCount ? b.wlSum / b.wlCount : null,
    water_level_min: b.wlMin === Infinity ? null : b.wlMin,
    water_level_max: b.wlMax === -Infinity ? null : b.wlMax,
    water_level_count: b.wlCount,
    discharge: b.dCount ? b.dSum / b.dCount : null,
    discharge_min: b.dMin === Infinity ? null : b.dMin,
    discharge_max: b.dMax === -Infinity ? null : b.dMax,
    discharge_count: b.dCount
  };
}

function rollup(items, unitMs, weighted) {
  const buckets = new Map();
  let lastKey = -Infinity;
  let lastBucket = null;
  let maxInsertedKey = -Infinity;
  let ordered = true;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const key = startOfMs(item.date_time, unitMs);
    let b;
    if (key === lastKey) {
      b = lastBucket;
    } else {
      b = buckets.get(key);
      if (!b) {
        if (key < maxInsertedKey) ordered = false;
        else maxInsertedKey = key;
        b = createBucket(key);
        buckets.set(key, b);
      }
      lastKey = key;
      lastBucket = b;
    }

    b.sampleCount += weighted ? (item.sample_count || 0) : 1;

    const wl = item.water_level;
    if (typeof wl === 'number') {
      // Hours stored before per-metric counts existed fall back to their overall reading count.
      const w = weighted ? (item.water_level_count ?? item.sample_count ?? 1) : 1;
      const lo = weighted ? (item.water_level_min ?? wl) : wl;
      const hi = weighted ? (item.water_level_max ?? wl) : wl;
      b.wlSum += wl * w;
      if (lo < b.wlMin) b.wlMin = lo;
      if (hi > b.wlMax) b.wlMax = hi;
      b.wlCount += w;
    }

    const d = item.discharge;
    if (typeof d === 'number') {
      const w = weighted ? (item.discharge_count ?? item.sample_count ?? 1) : 1;
      const lo = weighted ? (item.discharge_min ?? d) : d;
      const hi = weighted ? (item.discharge_max ?? d) : d;
      b.dSum += d * w;
      if (lo < b.dMin) b.dMin = lo;
      if (hi > b.dMax) b.dMax = hi;
      b.dCount += w;
    }
  }

  const out = new Array(buckets.size);
  if (ordered) {
    let idx = 0;
    for (const b of buckets.values()) out[idx++] = finalizeBucket(b);
    return out;
  }

  const sorted = [...buckets.values()].sort((a, b) => a.time - b.time);
  for (let i = 0; i < sorted.length; i++) out[i] = finalizeBucket(sorted[i]);
  return out;
}

/** Five-minute readings (time-ordered, already cleaned) to one figure per UTC hour. */
function hourlyFromReadings(readings) {
  return rollup(readings, HOUR_MS, false);
}

/** Hourly figures to one figure per UTC day; means are weighted by how many readings each hour had. */
function dailyFromHourly(hours) {
  return rollup(hours, DAY_MS, true);
}

/**
 * Five-minute readings plus hourly figures for the stretch where only hours are kept, as one time-ordered
 * series. An hourly figure is placed at the middle of its hour, and skipped if that hour still has readings.
 */
function readingsWithHourly(readings, hours) {
  const coveredHours = new Set();
  for (let i = 0; i < readings.length; i++) {
    coveredHours.add(startOfMs(readings[i].date_time, HOUR_MS));
  }
  const merged = [];
  for (let i = 0; i < hours.length; i++) {
    const hour = hours[i];
    if (coveredHours.has(startOfMs(hour.date_time, HOUR_MS))) continue;
    merged.push({
      date_time: new Date(hour.date_time.getTime() + HOUR_MS / 2),
      water_level: hour.water_level ?? null,
      discharge: hour.discharge ?? null,
      // The hour's own range, so highs and lows over the chart stay exact.
      water_level_min: hour.water_level_min ?? null,
      water_level_max: hour.water_level_max ?? null,
      discharge_min: hour.discharge_min ?? null,
      discharge_max: hour.discharge_max ?? null
    });
  }
  for (let i = 0; i < readings.length; i++) merged.push(readings[i]);
  return merged.sort((a, b) => a.date_time.getTime() - b.date_time.getTime());
}

module.exports = { HOUR_MS, dailyFromHourly, hourlyFromReadings, readingsWithHourly };
