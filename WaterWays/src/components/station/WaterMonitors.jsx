import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { useSettings } from '../utility/contexts/SettingsContext';
import { formatNumber } from '../utility/readings';
import './waterMonitors.css';

const REFRESH = 15 * 60 * 1000;
const MAX_AGE = 3 * 60 * 60 * 1000;
const GRCA = 'https://www.grandriver.ca/our-watershed/river-data/water-quality-data/';

function useReading(stationId, endpoint) {
  const [reading, setReading] = useState();

  useEffect(() => {
    const controller = new AbortController();
    let expiry;
    let loading = false;
    const load = async () => {
      if (document.hidden || loading) return;
      loading = true;
      try {
        const { data } = await axios.get(`${import.meta.env.VITE_API_BASE_URL}/details/${endpoint}/${stationId}`, { signal: controller.signal, timeout: 15000 });
        if (controller.signal.aborted) return;
        clearTimeout(expiry);
        const age = Date.now() - Date.parse(data?.reading?.observedAt);
        if (age >= 0 && age <= MAX_AGE) {
          setReading(data.reading);
          expiry = setTimeout(() => setReading(null), MAX_AGE - age + 1);
        } else {
          setReading(null);
        }
      } catch {
        if (!controller.signal.aborted) setReading(null);
      } finally {
        loading = false;
      }
    };
    load();
    const timer = setInterval(load, REFRESH);
    document.addEventListener('visibilitychange', load);
    return () => {
      clearInterval(timer);
      clearTimeout(expiry);
      document.removeEventListener('visibilitychange', load);
      controller.abort();
    };
  }, [stationId, endpoint]);

  return reading;
}

function comparison(first, latest, unit) {
  if (!Number.isFinite(first)) return null;
  const change = Math.round(Math.abs(latest - first) * 10) / 10;
  if (!change) return 'Same as 24 h ago';
  const amount = `${formatNumber(change, 1)} ${unit}`;
  return unit === 'NTU'
    ? `${amount} ${latest < first ? 'lower' : 'higher'} in 24 h`
    : `${amount} ${latest < first ? 'cooler' : 'warmer'} than 24 h ago`;
}

const Trend = ({ samples, label, unit }) => {
  if (!samples.every(Number.isFinite)) return null;
  const low = Math.min(...samples);
  const high = Math.max(...samples);
  const span = Math.max(high - low, 0.2);
  const y = value => 21 - (value - (low + high) / 2) / span * 34;
  const points = samples.map((value, i) => `${3 + i * 6},${y(value)}`).join(' ');
  const range = `${formatNumber(low, 1)} to ${formatNumber(high, 1)} ${unit}`;
  return (
    <svg className="monitor__trend" viewBox="0 0 152 42" role="img" aria-label={`${label} over 24 hours, range ${range}`}>
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx="147" cy={y(samples[24])} r="3.5" fill="currentColor" />
    </svg>
  );
};

const MonitorCard = ({ stationId, sensor, temperature = false }) => {
  const { settings } = useSettings();
  const fahrenheit = temperature && settings.temperatureUnit === 'fahrenheit';
  const reading = useReading(stationId, temperature ? 'water-temperature' : 'clarity');
  const raw = temperature ? reading?.hourlyCelsius : reading?.hourlyNtu;
  // Convert only real samples. The offset cancels when comparing the two endpoints.
  const samples = fahrenheit && Array.isArray(raw)
    ? raw.map(value => Number.isFinite(value) ? value * 9 / 5 + 32 : null)
    : raw;
  const latest = samples?.[24];
  const current = Array.isArray(samples) && samples.length === 25 && Number.isFinite(latest) && (temperature || latest >= 0);
  const title = temperature ? 'Water temperature' : 'Water clarity';
  const metric = temperature ? 'water temperature' : 'turbidity';
  const unit = temperature ? (fahrenheit ? '°F' : '°C') : 'NTU';
  const change = current && comparison(samples[0], latest, unit);

  return (
    <section className="ww-card monitor" aria-label={title}>
      <header>
        <h2 className="disp">{title}</h2>
        {current && (
          <time dateTime={reading.observedAt}>
            {new Date(reading.observedAt).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
          </time>
        )}
      </header>
      {current ? (
        <div className="monitor__reading">
          <div>
            <b className="num">{formatNumber(Math.abs(latest) < 0.05 ? 0 : latest, 1)} <small>{unit}</small></b>
            {change && <div className="monitor__change">{change}</div>}
          </div>
          <Trend samples={samples} label={temperature ? 'Water temperature' : 'Turbidity'} unit={unit} />
        </div>
      ) : <span>{reading === undefined ? `Loading ${metric}…` : `No recent ${metric} reading`}</span>}
      <div>
        GRCA · {sensor.name}
        {sensor.distanceKm === 0 ? ' · At station' : Number.isFinite(sensor.distanceKm) && ` · ≈${sensor.distanceKm} km from station`}
        <details>
          <summary>{temperature ? 'About these readings' : 'Lower NTU means clearer water'}</summary>
          <p>
            {temperature ? 'Water temperature is measured hourly at the monitor.' : 'Turbidity measures cloudiness in nephelometric turbidity units (NTU).'}
            {' '}These readings are provisional. Conditions can differ between the sensor and the gauge.
          </p>
          <a href={`${GRCA}${temperature ? 'water-temperature' : 'turbidity'}/`} target="_blank" rel="noreferrer">Provisional GRCA readings ↗</a>
          <p>Contains Information made available under <a href="https://data.grandriver.ca/docs/GRCA%20Open%20Data%20Licence%20v2.pdf" target="_blank" rel="noreferrer">Grand River Conservation Authority’s Open Data Licence v2.0.</a></p>
        </details>
      </div>
    </section>
  );
};

const WaterMonitors = ({ station }) => {
  if (!station?.claritySensor && !station?.waterTemperatureSensor) return null;
  const { station_id: id, claritySensor, waterTemperatureSensor } = station;
  return (
    <div className="water-monitors">
      {claritySensor && <MonitorCard stationId={id} sensor={claritySensor} />}
      {waterTemperatureSensor && <MonitorCard stationId={id} sensor={waterTemperatureSensor} temperature />}
    </div>
  );
};

export default WaterMonitors;
