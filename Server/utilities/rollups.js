const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const METRICS = ['water_level', 'discharge'];
const startOf = (date, unitMs) => Math.floor(date.getTime() / unitMs) * unitMs;

function rollup(items, unitMs, weighted) {
  const buckets = new Map();
  for (const item of items) {
    const key = startOf(item.date_time, unitMs);
    let b = buckets.get(key);
    if (!b) {
      b = { sample_count: 0, water_level: [0, Infinity, -Infinity, 0], discharge: [0, Infinity, -Infinity, 0] };
      buckets.set(key, b);
    }
    b.sample_count += weighted ? (item.sample_count || 0) : 1;
    for (const metric of METRICS) {
      const val = item[metric];
      if (typeof val !== 'number') continue;
      const w = weighted ? (item[`${metric}_count`] ?? item.sample_count ?? 1) : 1;
      const lo = weighted ? (item[`${metric}_min`] ?? val) : val;
      const hi = weighted ? (item[`${metric}_max`] ?? val) : val;
      const acc = b[metric];
      acc[0] += val * w;
      if (lo < acc[1]) acc[1] = lo;
      if (hi > acc[2]) acc[2] = hi;
      acc[3] += w;
    }
  }
  return [...buckets.entries()].sort(([a], [b]) => a - b).map(([time, b]) => {
    const fig = { date_time: new Date(time), sample_count: b.sample_count };
    for (const m of METRICS) {
      const [sum, lo, hi, count] = b[m];
      fig[m] = count ? sum / count : null;
      fig[`${m}_min`] = lo === Infinity ? null : lo;
      fig[`${m}_max`] = hi === -Infinity ? null : hi;
      fig[`${m}_count`] = count;
    }
    return fig;
  });
}

const hourlyFromReadings = readings => rollup(readings, HOUR_MS, false);
const dailyFromHourly = hours => rollup(hours, DAY_MS, true);

function readingsWithHourly(readings, hours) {
  const covered = new Set(readings.map(r => startOf(r.date_time, HOUR_MS)));
  const merged = [];
  for (const h of hours) {
    if (covered.has(startOf(h.date_time, HOUR_MS))) continue;
    merged.push({
      date_time: new Date(h.date_time.getTime() + HOUR_MS / 2),
      water_level: h.water_level ?? null,
      discharge: h.discharge ?? null,
      water_level_min: h.water_level_min ?? null,
      water_level_max: h.water_level_max ?? null,
      discharge_min: h.discharge_min ?? null,
      discharge_max: h.discharge_max ?? null
    });
  }
  for (const r of readings) merged.push(r);
  return merged.sort((a, b) => a.date_time.getTime() - b.date_time.getTime());
}

module.exports = { HOUR_MS, dailyFromHourly, hourlyFromReadings, readingsWithHourly };
