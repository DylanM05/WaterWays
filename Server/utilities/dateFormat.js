const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/;

function parseWallClock(value) {
  const m = WALL_CLOCK.exec(value || '');
  return m && { year: +m[1], month: +m[2], day: +m[3], hour: +(m[4] || 0), minute: m[5] || '0', second: (m[6] || '0').padStart(2, '0') };
}

const ordinal = d => `${d}${(d % 100 >= 11 && d % 100 <= 13) ? 'th' : ['th', 'st', 'nd', 'rd'][d % 10] || 'th'}`;
const clockTime = (p, sec) => `${p.hour % 12 || 12}:${p.minute}${sec ? `:${p.second}` : ''} ${p.hour < 12 ? 'am' : 'pm'}`;
const formatDate = v => { const p = parseWallClock(v); return p ? `${MONTHS[p.month - 1]} ${ordinal(p.day)} ${p.year}` : 'Invalid date'; };
const formatDateTime = v => { const p = parseWallClock(v); return p ? `${MONTHS[p.month - 1]} ${ordinal(p.day)} ${p.year}, ${clockTime(p, true)}` : 'Invalid date'; };
const formatTime = v => { const p = parseWallClock(v); return p ? clockTime(p, false) : 'Invalid date'; };

module.exports = { formatDate, formatDateTime, formatTime };
