import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { formatNumber } from '../utility/readings';
import './waterClarity.css';

const REFRESH = 15 * 60 * 1000;
const MAX_AGE = 3 * 60 * 60 * 1000;

function comparison(first, latest) {
  if (!Number.isFinite(first)) return null;
  const change = Math.round(Math.abs(latest - first) * 10) / 10;
  if (!change) return 'Same as 24 h ago';
  return `${formatNumber(change, 1)} NTU ${latest < first ? 'lower' : 'higher'} in 24 h`;
}

const Trend = ({ samples }) => {
  if (!samples.every(Number.isFinite)) return null;
  const low = Math.min(...samples);
  const high = Math.max(...samples);
  const span = Math.max(high - low, 0.2);
  const points = samples.map((value, i) => `${3 + i * 6},${21 - (value - (low + high) / 2) / span * 34}`).join(' ');
  return (
    <svg className="clarity__trend" viewBox="0 0 150 42" role="img" aria-label={`Turbidity over 24 hours, range ${low} to ${high} NTU`}>
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
};

const WaterClarity = ({ stationId, sensor }) => {
  const [reading, setReading] = useState();

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      if (document.hidden) return;
      try {
        const { data } = await axios.get(`${import.meta.env.VITE_API_BASE_URL}/details/clarity/${stationId}`, { signal: controller.signal });
        if (!controller.signal.aborted) setReading(data?.reading ?? null);
      } catch {
        if (!controller.signal.aborted) setReading(null);
      }
    };
    load();
    const timer = setInterval(load, REFRESH);
    document.addEventListener('visibilitychange', load);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
      controller.abort();
    };
  }, [stationId]);

  const samples = reading?.hourlyNtu;
  const latest = samples?.[24];
  const observed = new Date(reading?.observedAt);
  const age = Date.now() - observed.getTime();
  const current = age >= 0 && age <= MAX_AGE && samples?.length === 25 && Number.isFinite(latest) && latest >= 0;
  const change = current && comparison(samples[0], latest);
  return (
    <section className="ww-card clarity" aria-label="Water clarity">
      <div>
        <h2 className="disp">Water clarity</h2>
        <div className="clarity__site">
          GRCA · {sensor.name}
          {sensor.distanceKm === 0 ? ' · At station' : Number.isFinite(sensor.distanceKm) && ` · ≈${sensor.distanceKm} km from station`}
        </div>
      </div>
      {current ? (
        <div className="clarity__reading">
          <div>
            <b className="num">{formatNumber(latest, 1)} <small>NTU</small></b>
            {change && <div className="clarity__change">{change}</div>}
          </div>
          <Trend samples={samples} />
        </div>
      ) : <span>{reading === undefined ? 'Loading turbidity…' : 'No recent turbidity reading'}</span>}
      <div>
        {current && (
          <time dateTime={reading.observedAt}>
            {observed.toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
          </time>
        )}
        <details>
          <summary>Lower NTU means clearer water</summary>
          <p>Turbidity measures cloudiness in nephelometric turbidity units (NTU). These readings are provisional. Conditions can differ between the sensor and the gauge.</p>
          <a href="https://www.grandriver.ca/our-watershed/river-data/water-quality-data/turbidity/" target="_blank" rel="noreferrer">Provisional GRCA readings ↗</a>
          <p>Contains Information made available under <a href="https://data.grandriver.ca/docs/GRCA%20Open%20Data%20Licence%20v2.pdf" target="_blank" rel="noreferrer">Grand River Conservation Authority’s Open Data Licence v2.0.</a></p>
        </details>
      </div>
    </section>
  );
};

export default WaterClarity;
