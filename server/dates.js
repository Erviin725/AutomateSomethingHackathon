// Date helpers. All dates are plain 'YYYY-MM-DD' strings; arithmetic is done in UTC so
// there are no daylight-saving surprises. "Today" is computed in the hotel's timezone.

export const HOTEL_TZ = 'Europe/Skopje';
const DAY_MS = 86400000;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];

const todayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: HOTEL_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
});

export function todayISO() {
  return todayFormatter.format(new Date());
}

function toUTC(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function fromUTC(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(iso, n) {
  return fromUTC(toUTC(iso) + n * DAY_MS);
}

/** Number of days from a to b (b - a). */
export function diffDays(a, b) {
  return Math.round((toUTC(b) - toUTC(a)) / DAY_MS);
}

export function isValidISO(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [y, m, d] = iso.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  return fromUTC(Date.UTC(y, m - 1, d)) === iso;
}

export function weekdayName(iso) {
  return WEEKDAYS[new Date(toUTC(iso)).getUTCDay()];
}

export function weekdayShort(iso) {
  return weekdayName(iso).slice(0, 3);
}

export function monthShort(iso) {
  return MONTHS[Number(iso.slice(5, 7)) - 1].slice(0, 3);
}

/** "Friday, 18 December 2026" */
export function displayDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return `${weekdayName(iso)}, ${d} ${MONTHS[m - 1]} ${y}`;
}

/** Monday of the week containing iso. */
export function mondayOf(iso) {
  const dow = new Date(toUTC(iso)).getUTCDay(); // 0 = Sunday
  return addDays(iso, dow === 0 ? -6 : 1 - dow);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Lenient date parsing (see API_CONTRACT.md §0):
 *  - 'YYYY-MM-DD' or a full ISO timestamp (date part is used)
 *  - 'MM-DD' / '--MM-DD' without a year: the next occurrence on or after `notBefore`
 *    (for check-in) or strictly after `after` (for check-out).
 * Returns the ISO date or null when the value cannot be understood.
 */
export function parseDateInput(value, { notBefore = null, after = null } = {}) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  let m = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/.exec(s);
  if (m) return isValidISO(m[1]) ? m[1] : null;

  m = /^(?:--)?(\d{1,2})-(\d{1,2})$/.exec(s);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  const base = after || notBefore || todayISO();
  let year = Number(base.slice(0, 4));
  for (let i = 0; i < 6; i += 1, year += 1) {
    const candidate = `${year}-${pad2(month)}-${pad2(day)}`;
    if (!isValidISO(candidate)) continue; // e.g. 02-29 in a non-leap year
    if (after && candidate <= after) continue;
    if (!after && notBefore && candidate < notBefore) continue;
    return candidate;
  }
  return null;
}
