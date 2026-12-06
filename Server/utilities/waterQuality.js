// Environment Canada marks missing readings with sentinels such as 99999, -99999 and -999, sometimes
// shifted by a datum correction (e.g. -99998.98). No Canadian gauge datum sits below -900 m or above
// 9,000 m, and no river comes near 90,000 m³/s, so anything outside these bounds is not a measurement.
const LEVEL_MIN = -900;
const LEVEL_MAX = 9000;
const DISCHARGE_LIMIT = 90000;

// Spike filter: compare each reading with the median of its neighbours (Hampel filter).
const NEIGHBOURS = 6;        // readings on each side; 30 minutes at the usual 5-minute interval
const MIN_NEIGHBOURS = 4;
const MAD_TO_SIGMA = 1.4826; // scales median absolute deviation to a standard-deviation estimate
const SPIKE_SIGMAS = 6;
const SPIKE_FACTOR = SPIKE_SIGMAS * MAD_TO_SIGMA;

function plausibleLevel(value) {
    return typeof value === 'number' && value > LEVEL_MIN && value < LEVEL_MAX ? value : null;
}

function plausibleDischarge(value) {
    return typeof value === 'number' && Math.abs(value) < DISCHARGE_LIMIT ? value : null;
}

function medianSorted(sorted, len = sorted.length) {
    const mid = len >> 1;
    return len & 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function median(values) {
    const buf = Float64Array.from(values);
    buf.sort();
    return medianSorted(buf, buf.length);
}

/**
 * Flags isolated spikes in a time-ordered series (NaN marks missing values). A step change
 * (dam release, rapid rise) survives because half of its neighbours move with it; a one-off
 * glitch has no neighbours that agree. Only deviations larger than the station's whole normal
 * range count, so quantized or noisy series are left alone.
 */
function spikeMask(values) {
    const n = values.length;
    let count = 0;
    for (let i = 0; i < n; i++) {
        if (values[i] === values[i]) count++;
    }
    if (count <= MIN_NEIGHBOURS) return null;

    const present = new Float64Array(count);
    for (let i = 0, k = 0; i < n; i++) {
        const v = values[i];
        if (v === v) present[k++] = v;
    }
    present.sort();
    const last = count - 1;
    const minVal = present[0];
    const maxVal = present[last];
    const floor = Math.max(0.1, present[Math.floor(0.99 * last)] - present[Math.floor(0.01 * last)]);

    const mask = new Uint8Array(n);
    const scratch = new Float64Array(NEIGHBOURS * 2);
    for (let i = 0; i < n; i++) {
        const value = values[i];
        if (value !== value || (value - minVal <= floor && maxVal - value <= floor)) continue;

        let m = 0;
        let localMin = Infinity;
        let localMax = -Infinity;
        const lo = i > NEIGHBOURS ? i - NEIGHBOURS : 0;
        const hi = i + NEIGHBOURS < n ? i + NEIGHBOURS : n - 1;
        for (let j = lo; j <= hi; j++) {
            if (j === i) continue;
            const v = values[j];
            if (v === v) {
                scratch[m++] = v;
                if (v < localMin) localMin = v;
                if (v > localMax) localMax = v;
            }
        }
        if (m < MIN_NEIGHBOURS) continue;
        // The neighbour median lies in [localMin, localMax], so |value - centre| <= max(value - localMin, localMax - value).
        if (value - localMin <= floor && localMax - value <= floor) continue;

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

/**
 * Removes implausible values and isolated spikes from time-ordered readings. Readings left with no
 * values are dropped.
 */
function cleanReadings(records) {
    const n = records.length;
    const levels = new Float64Array(n);
    const discharges = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const record = records[i];
        const l = plausibleLevel(record.water_level);
        const d = plausibleDischarge(record.discharge);
        levels[i] = l === null ? NaN : l;
        discharges[i] = d === null ? NaN : d;
    }
    const levelSpikes = spikeMask(levels);
    const dischargeSpikes = spikeMask(discharges);

    const cleaned = [];
    for (let i = 0; i < n; i++) {
        const record = records[i];
        const l = levels[i];
        const d = discharges[i];
        const water_level = (l !== l || (levelSpikes && levelSpikes[i])) ? null : l;
        const discharge = (d !== d || (dischargeSpikes && dischargeSpikes[i])) ? null : d;
        if (water_level === null && discharge === null) continue;
        cleaned.push(
            water_level === record.water_level && discharge === record.discharge
                ? record
                : { ...record, water_level, discharge }
        );
    }
    return cleaned;
}

module.exports = {
    DISCHARGE_LIMIT,
    LEVEL_MAX,
    LEVEL_MIN,
    cleanReadings,
    median,
    plausibleDischarge,
    plausibleLevel
};
