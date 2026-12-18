export const TIMEZONE = 'America/Sao_Paulo';

const DAY_MS = 86_400_000;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toUtcMs(year: number, month: number, day: number): number {
  const dt = new Date(0);
  dt.setUTCFullYear(year, month - 1, day);
  return dt.getTime();
}

function parseIsoDateParts(value: string): { year: number; month: number; day: number } {
  if (!isValidIsoDate(value)) {
    throw new Error(`Invalid ISO date: "${value}"`);
  }
  const [year, month, day] = value.split('-').map(Number);
  return { year, month, day };
}

function formatUtcMsToIsoDate(utcMs: number): string {
  const dt = new Date(utcMs);
  const year = String(dt.getUTCFullYear()).padStart(4, '0');
  const month = pad2(dt.getUTCMonth() + 1);
  const day = pad2(dt.getUTCDate());
  return `${year}-${month}-${day}`;
}

function addDays(isoDate: string, deltaDays: number): string {
  const { year, month, day } = parseIsoDateParts(isoDate);
  return formatUtcMsToIsoDate(toUtcMs(year, month, day) + deltaDays * DAY_MS);
}

function diffDaysInclusive(startDate: string, endDate: string): number {
  const s = parseIsoDateParts(startDate);
  const e = parseIsoDateParts(endDate);
  const startMs = toUtcMs(s.year, s.month, s.day);
  const endMs = toUtcMs(e.year, e.month, e.day);
  if (endMs < startMs) {
    throw new Error(`startDate (${startDate}) must not be after endDate (${endDate})`);
  }
  return Math.round((endMs - startMs) / DAY_MS) + 1;
}

/**
 * Returns today's date as YYYY-MM-DD in America/Sao_Paulo.
 */
export function getTodayInSaoPaulo(now: Date = new Date()): string {
  if (Number.isNaN(now.getTime())) {
    throw new Error('Invalid Date supplied to getTodayInSaoPaulo');
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;

  if (!year || !month || !day) {
    throw new Error('Failed to format date in America/Sao_Paulo');
  }

  return `${year}-${month}-${day}`;
}

/**
 * Validates that a string is a strictly valid YYYY-MM-DD calendar date.
 */
export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(0);
  dt.setUTCFullYear(year, month - 1, day);
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Returns the number of calendar days in a YYYY-MM month.
 */
export function getDaysInMonth(month: string): number {
  if (!/^\d{4}-\d{2}$/.test(month)) {
    throw new Error(`Invalid month format "${month}". Expected YYYY-MM.`);
  }
  const [year, monthNum] = month.split('-').map(Number);
  if (year < 1 || monthNum < 1 || monthNum > 12) {
    throw new Error(`Invalid calendar month "${month}".`);
  }
  const dt = new Date(0);
  dt.setUTCFullYear(year, monthNum, 0);
  return dt.getUTCDate();
}

/**
 * Validates a YYYY-MM month string and returns its inclusive startDate and endDate.
 */
export function getMonthRange(month: string): { startDate: string; endDate: string } {
  const lastDay = getDaysInMonth(month);
  return {
    startDate: `${month}-01`,
    endDate: `${month}-${pad2(lastDay)}`,
  };
}

/**
 * Returns the inclusive startDate and endDate of the current month in America/Sao_Paulo.
 */
export function getCurrentMonthRange(now?: Date): { startDate: string; endDate: string } {
  const today = getTodayInSaoPaulo(now);
  return getMonthRange(today.slice(0, 7));
}

/**
 * Shifts a YYYY-MM month string by monthOffset months.
 */
export function shiftYearMonth(month: string, monthOffset: number): string {
  if (!/^\d{4}-\d{2}$/.test(month)) {
    throw new Error(`Invalid month format "${month}". Expected YYYY-MM.`);
  }
  const [year, monthNum] = month.split('-').map(Number);
  if (year < 1 || monthNum < 1 || monthNum > 12) {
    throw new Error(`Invalid calendar month "${month}".`);
  }
  const dt = new Date(0);
  dt.setUTCFullYear(year, monthNum - 1 + monthOffset, 1);
  return `${String(dt.getUTCFullYear()).padStart(4, '0')}-${pad2(dt.getUTCMonth() + 1)}`;
}

/**
 * If startDate..endDate is a full calendar month, returns the previous calendar month.
 * Otherwise returns an equal-length period immediately preceding startDate.
 */
export function getPreviousPeriodRange(
  startDate: string,
  endDate: string
): { startDate: string; endDate: string } {
  const totalDays = diffDaysInclusive(startDate, endDate);
  const ym = startDate.slice(0, 7);
  if (ym === endDate.slice(0, 7)) {
    const fullMonth = getMonthRange(ym);
    if (startDate === fullMonth.startDate && endDate === fullMonth.endDate) {
      return getMonthRange(shiftYearMonth(ym, -1));
    }
  }

  return {
    startDate: addDays(startDate, -totalDays),
    endDate: addDays(startDate, -1),
  };
}

/**
 * Computes elapsed days in [startDate, endDate] relative to today in America/Sao_Paulo:
 * - If today is within [startDate, endDate]: days from startDate through today inclusive.
 * - If the range is in the past (today > endDate): full days in range.
 * - If the range is in the future (today < startDate): 1.
 */
export function getElapsedDaysInRange(
  startDate: string,
  endDate: string,
  now?: Date
): number {
  const fullDays = diffDaysInclusive(startDate, endDate);
  const today = getTodayInSaoPaulo(now);

  if (today < startDate) {
    return 1;
  }
  if (today > endDate) {
    return fullDays;
  }
  return diffDaysInclusive(startDate, today);
}

/**
 * Resolves the previous-period comparison window for spending pace:
 * - When `today` (in America/Sao_Paulo) falls inside an in-progress range
 *   (`today >= startDate && today < endDate`), aligns the comparison end date
 *   to the same number of elapsed days in the previous period (`mtd`), clamped
 *   to the previous period's end date so shorter previous months (e.g. Feb)
 *   never overflow.
 * - Otherwise compares against the full previous period (`full_period`).
 */
export function getPreviousComparisonRange(
  startDate: string,
  endDate: string,
  now?: Date
): {
  comparisonWindow: 'mtd' | 'full_period';
  startDate: string;
  endDate: string;
  fullStartDate: string;
  fullEndDate: string;
} {
  const prevFull = getPreviousPeriodRange(startDate, endDate);
  const today = getTodayInSaoPaulo(now);
  const elapsedDays = getElapsedDaysInRange(startDate, endDate, now);

  if (today >= startDate && today < endDate) {
    const candidateEnd = addDays(prevFull.startDate, elapsedDays - 1);
    const comparisonEndDate =
      candidateEnd <= prevFull.endDate ? candidateEnd : prevFull.endDate;
    return {
      comparisonWindow: 'mtd',
      startDate: prevFull.startDate,
      endDate: comparisonEndDate,
      fullStartDate: prevFull.startDate,
      fullEndDate: prevFull.endDate,
    };
  }

  return {
    comparisonWindow: 'full_period',
    startDate: prevFull.startDate,
    endDate: prevFull.endDate,
    fullStartDate: prevFull.startDate,
    fullEndDate: prevFull.endDate,
  };
}
