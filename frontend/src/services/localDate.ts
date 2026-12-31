/**
 * Logical "study day" = the LOCAL calendar day, not SQLite `date('now')`
 * (UTC): with a negative offset a 23:30 local session landed on the wrong
 * day and broke streaks. Persisted timestamps stay UTC; only day labeling
 * changes. The offset is injectable so tests are deterministic.
 */

export interface LocalDayResolution {
  day: string;
  utcOffsetModifier: string;
}

/** Trap: never return '' for a 0 offset — SQLite treats it as an invalid modifier, `date(x, '')` is NULL for ALL rows, and "today"/streak stayed at zero for UTC users. `'0 minutes'` is valid. */
function formatUtcOffsetModifier(offsetMinutes: number): string {
  if (offsetMinutes === 0) return '0 minutes';
  const sign = offsetMinutes > 0 ? '+' : '-';
  return `${sign}${Math.abs(offsetMinutes)} minutes`;
}

export function parseUtcOffsetToMinutes(offset: string): number {
  const match = /^([+-])(\d{2}):?(\d{2})$/.exec(offset.trim());
  if (!match) throw new Error(`Desfase horario inválido: "${offset}" (se esperaba ±HH:MM).`);
  const sign = match[1] === '-' ? -1 : 1;
  return sign * (Number(match[2]) * 60 + Number(match[3]));
}

/** The offset is taken at THAT instant, not from "now": a fixed offset would be wrong across a DST change. */
export function resolveLocalDay(now: Date = new Date(), utcOffset?: string): LocalDayResolution {
  let offsetMinutes: number;
  if (utcOffset !== undefined) {
    // Explicit offset: deterministic path for tests and environments without a reliable local clock.
    offsetMinutes = parseUtcOffsetToMinutes(utcOffset);
  } else {
    // `getTimezoneOffset()` returns minutes TO SUBTRACT from local time, hence the inverted sign.
    offsetMinutes = -now.getTimezoneOffset();
  }

  const shifted = new Date(now.getTime() + offsetMinutes * 60_000);
  const day = shifted.toISOString().slice(0, 10);
  return { day, utcOffsetModifier: formatUtcOffsetModifier(offsetMinutes) };
}

/**
 * Local clock time, explicit `es-ES` + `h23`: a bare `toLocaleTimeString()`
 * follows the BROWSER locale (showed `6:27:01 PM` in this Spanish UI) and
 * `hour12: false` can yield `24:00:00` at midnight on some ICU versions.
 * Invalid instant -> '' (the caller decides; never an invented date).
 */
export function formatLocalClockTime(instant: string | number | Date): string {
  const date = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('es-ES', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  });
}

/**
 * Full local date + clock time, same explicit `es-ES` discipline as
 * `formatLocalClockTime` (the browser locale is not the UI's). Invalid
 * instant -> '' (never an invented date).
 */
export function formatLocalDateTime(instant: string | number | Date): string {
  const date = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(date.getTime())) return '';
  const day = date.toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
  return `${day}, ${formatLocalClockTime(date)}`;
}

/** Pure-UTC string arithmetic: using a local `Date` would make the shift depend on the process timezone. */
export function shiftIsoDay(day: string, deltaDays: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    throw new Error(`Día inválido: "${day}" (se esperaba YYYY-MM-DD).`);
  }
  const parsed = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime())) {
    throw new Error(`Día inválido: "${day}".`);
  }
  parsed.setUTCDate(parsed.getUTCDate() + deltaDays);
  return parsed.toISOString().slice(0, 10);
}

/** Without activity today the streak stays alive if there was activity yesterday (counts from yesterday; no artificial day is added). */
export function computeActiveStreak(studyDays: Iterable<string>, today: string): number {
  const days = studyDays instanceof Set ? studyDays : new Set(studyDays);
  if (days.has(today)) {
    return countBackwards(days, today);
  }
  const yesterday = shiftIsoDay(today, -1);
  if (!days.has(yesterday)) return 0;
  return countBackwards(days, yesterday);
}

function countBackwards(days: Set<string>, fromDay: string): number {
  let streak = 0;
  let cursor = fromDay;
  while (days.has(cursor)) {
    streak += 1;
    cursor = shiftIsoDay(cursor, -1);
  }
  return streak;
}