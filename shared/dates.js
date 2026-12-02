// Dates are shown and typed as day/month/year (DD/MM/YYYY) everywhere. Stored values stay ISO (YYYY-MM-DD).

export function displayDate(value) {
  if (!value) return '';
  const [year, month, day] = value.slice(0, 10).split('-');
  return `${day}/${month}/${year}`;
}

/**
 * Rewrites month/date/year dates in saved text (invoice line descriptions written while the app was
 * month-first) as day/month/year. Only for the one-time conversion of text known to be month-first.
 */
export function monthFirstToDayFirst(value) {
  return String(value ?? '').replace(/\b(\d{2})\/(\d{2})\/(\d{4})\b/g, (full, month, day, year) => (
    +month >= 1 && +month <= 12 && +day >= 1 && +day <= 31 ? `${day}/${month}/${year}` : full
  ));
}

export function parseDate(value) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!match) return null;
  const [, day, month, year] = match;
  const date = new Date(`${year}-${month}-${day}T12:00`);
  if (isNaN(date) || date.getFullYear() !== +year || date.getMonth() + 1 !== +month || date.getDate() !== +day) return null;
  return `${year}-${month}-${day}`;
}
