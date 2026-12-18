import React, { useMemo, useState } from 'react';
import Spinner from '../spinners/Spinner';
import LevelRuler from '../station/LevelRuler';
import ReadingsChart from '../station/ReadingsChart';
import WaterClarity from '../station/WaterClarity';
import WeatherStrip from '../station/WeatherStrip';
import { ChevronLeftIcon, ChevronRightIcon, TrendIcon } from '../icons/Icons';
import { describeChange, METRICS } from '../utility/readings';
import { summarizeReadings } from '../utility/waterSummary';
import './styling/waterData.css';

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOWS = [1, 3, 7, 14, 30];
const WINDOW_TITLES = { 1: 'Past 24 hours', 3: 'Past 3 days', 7: 'Past 7 days', 14: 'Past 14 days', 30: 'Past 30 days' };
// summarizeReadings names the series by its older keys.
const SUMMARY_KEY = { water_level: 'water', discharge: 'discharge' };

/** The level's change over 24 hours as a pill: "↑ 0.18 m in 24 h". */
const ChangePill = ({ summary, metric }) => {
  const change = describeChange(summary.change24h, summary.latest, metric);
  if (!change) return null;
  if (change.direction === 'flat') {
    return <span className="pill pill--flat"><TrendIcon direction="flat" />Steady over 24 h</span>;
  }
  const rising = change.direction === 'up';
  return (
    <span className={`pill ${rising ? 'pill--rise' : 'pill--fall'}`} aria-label={`${rising ? 'Up' : 'Down'} ${change.amount} ${metric.unit} in the past 24 hours`}>
      <TrendIcon direction={change.direction} />{change.amount} {metric.unit} in 24 h
    </span>
  );
};

/** Flow's change over 24 hours, in the flow colour when rising: "↑ 160 in 24 h". */
const FlowChange = ({ summary, metric }) => {
  const change = describeChange(summary.change24h, summary.latest, metric);
  if (!change) return null;
  if (change.direction === 'flat') return <span className="chg chg--flow">Steady over 24 h</span>;
  const rising = change.direction === 'up';
  return (
    <span className={`chg chg--flow${rising ? ' chg--up' : ''}`} aria-label={`${rising ? 'Up' : 'Down'} ${change.amount} ${metric.unit} in the past 24 hours`}>
      <TrendIcon direction={change.direction} />{change.amount} in 24 h
    </span>
  );
};

const Reading = ({ value, metric, className }) => (
  <div className={`num ${className}`}>{metric.format(value)}<small>{metric.unit}</small></div>
);

const Value = ({ value, metric }) => (typeof value === 'number'
  ? <span className="num">{metric.format(value)}<small>{metric.unit}</small></span>
  : <span className="faint" aria-label="No reading">—</span>);

// "Nov 12, 2:15 p.m.", as the chart's tooltip shows it.
const shortDateTime = (date) => date.toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** A change as an arrow and amount, in the flow colour for flow: "↑ 0.07 m". */
const Change = ({ change, latest, metric }) => {
  const described = describeChange(change, latest, metric);
  if (!described) return <span className="faint" aria-label="Not enough readings">—</span>;
  const flow = metric === METRICS.discharge;
  const rising = described.direction === 'up';
  const className = `chg${flow ? ' chg--flow' : ''}${rising ? ' chg--up' : ''}`;
  if (described.direction === 'flat') return <span className={className}><TrendIcon direction="flat" />Steady</span>;
  return (
    <span className={className}>
      <TrendIcon direction={described.direction} />
      <span className="visually-hidden">{rising ? 'Up' : 'Down'} </span>
      {described.amount} {metric.unit}
    </span>
  );
};

const aboveAverage = (summary, metric) => {
  const described = describeChange(summary.latest - summary.average, summary.latest, metric);
  if (!described || described.direction === 'flat') return 'Near average';
  return described.direction === 'up' ? 'Above average' : 'Below average';
};

/** The 24-hour and 7-day changes, average, low and high of each metric, side by side. */
const Conditions = ({ summaries, metrics }) => {
  const latestTime = new Date(Math.max(...metrics.map(m => summaries[m.field].latestTime.getTime())));
  const span = Math.max(...metrics.map(m => summaries[m.field].spanDays));
  const rows = [
    ['24 h', (s, m) => <Change change={s.change24h} latest={s.latest} metric={m} />],
    ['7 days', (s, m) => <Change change={s.change7d} latest={s.latest} metric={m} />],
    [`${span}-day average`, (s, m) => <><Value value={s.average} metric={m} /><span className="cond__detail">{aboveAverage(s, m)}</span></>],
    [`${span}-day low`, (s, m) => <><Value value={s.low} metric={m} /><time className="cond__detail" dateTime={s.lowTime.toISOString()}>{shortDateTime(s.lowTime)}</time></>],
    [`${span}-day high`, (s, m) => <><Value value={s.high} metric={m} /><time className="cond__detail" dateTime={s.highTime.toISOString()}>{shortDateTime(s.highTime)}</time></>]
  ];
  return (
    <section className="ww-card cond-card" aria-labelledby="cond-title">
      <div className="cond-card__head">
        <h2 className="disp cond-card__title" id="cond-title">Conditions</h2>
        <time className="faint" dateTime={latestTime.toISOString()}>{shortDateTime(latestTime)}</time>
      </div>
      <table className="cond">
        <thead>
          <tr>
            <td />
            {metrics.map(m => <th key={m.field} scope="col">{m.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, cell]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              {metrics.map(m => <td key={m.field}>{cell(summaries[m.field], m)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
};

const PAGE_SIZES = [10, 25, 50, 100];

const FirstIcon = () => <svg viewBox="0 0 24 24" className="ic" aria-hidden="true" focusable="false"><path d="M12 5l-7 7 7 7M19 5l-7 7 7 7" /></svg>;
const LastIcon = () => <svg viewBox="0 0 24 24" className="ic" aria-hidden="true" focusable="false"><path d="M5 5l7 7-7 7M12 5l7 7-7 7" /></svg>;

/** Every reading, newest first, a page at a time. */
const ReadingsTable = ({ readings, metrics }) => {
  const [pageSize, setPageSize] = useState(10);
  const [page, setPage] = useState(0);

  const rows = useMemo(() => readings
    .filter(reading => Object.values(METRICS).some(m => typeof reading[m.field] === 'number'))
    .reverse(), [readings]);

  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages - 1);
  const first = current * pageSize;
  const shown = rows.slice(first, first + pageSize);
  const count = (n) => n.toLocaleString('en-CA');

  return (
    <section className="ww-card readings-card" aria-labelledby="readings-title">
      <div className="readings-card__head">
        <h2 className="disp readings-card__title" id="readings-title">Readings</h2>
        <div className="readings-card__size">
          <span className="faint" id="readings-size">Per page</span>
          <div className="chips" role="group" aria-labelledby="readings-size">
            {PAGE_SIZES.map(size => (
              <button key={size} type="button" className={size === pageSize ? 'is-on' : undefined} aria-pressed={size === pageSize} onClick={() => { setPageSize(size); setPage(0); }}>
                {size}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="readings-card__scroll">
        <table className="readings">
          <thead>
            <tr>
              <th scope="col">Time</th>
              {metrics.map(m => <th key={m.field} scope="col" className="readings__r">{m.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {shown.map(reading => (
              <tr key={reading.time}>
                <td className="readings__time"><time dateTime={new Date(reading.time).toISOString()}>{shortDateTime(new Date(reading.time))}</time></td>
                {metrics.map(m => <td key={m.field} className="readings__r"><Value value={reading[m.field]} metric={m} /></td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="readings-card__foot">
        <span className="faint">{count(first + 1)}–{count(first + shown.length)} of {count(rows.length)}</span>
        <div className="readings-card__pager">
          <button type="button" className="ww-btn ww-btn--ghost ww-btn--icon" aria-label="First page" disabled={current === 0} onClick={() => setPage(0)}><FirstIcon /></button>
          <button type="button" className="ww-btn ww-btn--ghost ww-btn--icon" aria-label="Previous page" disabled={current === 0} onClick={() => setPage(current - 1)}><ChevronLeftIcon /></button>
          <button type="button" className="ww-btn ww-btn--ghost ww-btn--icon" aria-label="Next page" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}><ChevronRightIcon /></button>
          <button type="button" className="ww-btn ww-btn--ghost ww-btn--icon" aria-label="Last page" disabled={current >= pages - 1} onClick={() => setPage(pages - 1)}><LastIcon /></button>
        </div>
      </div>
    </section>
  );
};

/**
 * The Water tab: the latest level and flow with a ruler, the readings chart, the 30-day conditions, every
 * reading in a table, and a strip of weather.
 * readings are the past 30 days, oldest first, each with its time in ms.
 */
const WaterData = ({ station, readings, loading, error, onRetry, weatherData, forecastData, weeklyData, onOpenWeather }) => {
  const [days, setDays] = useState(30);
  const [chosenField, setChosenField] = useState(null);

  const summaries = useMemo(() => Object.fromEntries(Object.values(METRICS).map(metric => [
    metric.field, readings?.length ? summarizeReadings(readings, SUMMARY_KEY[metric.field]) : null
  ])), [readings]);

  const metrics = Object.values(METRICS).filter(metric => summaries[metric.field]);
  const metric = metrics.find(m => m.field === chosenField) || metrics[0];

  const shown = useMemo(() => {
    if (!readings || !metric) return [];
    const since = Date.now() - days * DAY_MS;
    return readings.filter(reading => reading.time >= since && typeof reading[metric.field] === 'number');
  }, [readings, metric, days]);

  const clarity = station?.claritySensor && (
    <WaterClarity key={station.station_id} stationId={station.station_id} sensor={station.claritySensor} />
  );

  const weather = (
    <WeatherStrip weatherData={weatherData} forecastData={forecastData} weeklyData={weeklyData} onOpen={onOpenWeather} />
  );

  if (loading) return <Spinner message="Loading readings…" />;

  if (error) {
    return (
      <div className="water-tab">
        <div className="ww-empty">
          <b>Couldn’t load this station’s readings</b>
          <span>Check your connection, then try again.</span>
          <button type="button" className="ww-btn water-tab__retry" onClick={onRetry}>Try again</button>
        </div>
        {clarity}
        {weather}
      </div>
    );
  }

  if (!metric) {
    return (
      <div className="water-tab">
        <div className="ww-empty">
          <b>No readings in the past 30 days</b>
          <span>This station hasn’t reported recently. Older records may be in History.</span>
        </div>
        {clarity}
        {weather}
      </div>
    );
  }

  const level = summaries.water_level;
  const flow = summaries.discharge;
  // The big reading is the level, or the flow at stations that only measure flow.
  const lead = level ? METRICS.water_level : METRICS.discharge;
  const leadSummary = summaries[lead.field];

  return (
    <div className="water-tab">
      <div className="water-tab__grid">
        <section className="ww-card now-card" aria-label="Latest reading">
          <div className="now-card__top">
            <div className="now-card__lead">
              <div className="now-card__label">{lead.label}</div>
              <Reading value={leadSummary.latest} metric={lead} className="now-card__big" />
              <ChangePill summary={leadSummary} metric={lead} />
              {level && (
                <div className="now-card__facts muted">
                  {flow && (
                    <div className="now-card__flowline">
                      Flow <b className="num">{METRICS.discharge.format(flow.latest)}</b> {METRICS.discharge.unit}
                    </div>
                  )}
                  <div>
                    30-day range <b className="num">{METRICS.water_level.format(level.low)}–{METRICS.water_level.format(level.high)}</b> m
                  </div>
                </div>
              )}
            </div>
            {level && (
              <>
                <div className="now-card__gauge now-card__gauge--wide">
                  <LevelRuler value={level.latest} low={level.low} high={level.high} height={210} rulerWidth={44} />
                </div>
                <div className="now-card__gauge now-card__gauge--phone">
                  <LevelRuler value={level.latest} low={level.low} high={level.high} height={168} />
                </div>
              </>
            )}
          </div>
          {level && flow && (
            <div className="now-card__flow">
              <div className="now-card__divider" />
              <div className="now-card__flowrow">
                <div className="now-card__lead">
                  <div className="now-card__label">Flow</div>
                  <Reading value={flow.latest} metric={METRICS.discharge} className="now-card__mid" />
                </div>
                <FlowChange summary={flow} metric={METRICS.discharge} />
              </div>
            </div>
          )}
        </section>

        {clarity}
        <section className="ww-card chart-card" aria-label={`${metric.label} chart`}>
          <div className="chart-card__head">
            <h2 className="disp chart-card__title">{WINDOW_TITLES[days]}</h2>
            <div className="chart-card__controls">
              {metrics.length > 1 && (
                <div className="seg" role="group" aria-label="Reading">
                  {metrics.map(m => (
                    <button key={m.field} type="button" className={m === metric ? 'is-on' : undefined} aria-pressed={m === metric} onClick={() => setChosenField(m.field)}>
                      {m.label}
                    </button>
                  ))}
                </div>
              )}
              <div className="chips" role="group" aria-label="Period">
                {WINDOWS.map(windowDays => (
                  <button
                    key={windowDays}
                    type="button"
                    className={`${windowDays === days ? 'is-on' : ''}${windowDays === 3 || windowDays === 14 ? ' chips__wide' : ''}`}
                    aria-pressed={windowDays === days}
                    aria-label={WINDOW_TITLES[windowDays]}
                    onClick={() => setDays(windowDays)}
                  >
                    {windowDays}d
                  </button>
                ))}
              </div>
            </div>
          </div>
          <ReadingsChart
            readings={shown}
            metric={metric}
            days={days}
            label={`${metric.label} over the ${WINDOW_TITLES[days].toLowerCase()}; ${metric.format(summaries[metric.field].latest)} ${metric.unit} now`}
          />
        </section>

        <Conditions summaries={summaries} metrics={metrics} />
        <ReadingsTable readings={readings} metrics={metrics} />
      </div>
      {weather}
    </div>
  );
};

export default WaterData;
