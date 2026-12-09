/** Office rate used when L.L costs are merged into dollar reports. The admin sets it in Settings (lbpRate). */
export const DEFAULT_LBP_PER_USD = 89500;
/** A rate outside this range is a typo (a missing or extra zero), not a real L.L rate. */
export const LBP_RATE_MIN = 1000;
export const LBP_RATE_MAX = 1000000;
let rate = DEFAULT_LBP_PER_USD;
export const lbpRate = () => rate;
export const validLbpRate = (n) => Number.isFinite(+n) && +n >= LBP_RATE_MIN && +n <= LBP_RATE_MAX;
/** Use the rate saved in Settings; anything missing or invalid falls back to the default. */
export function setLbpRate(n) { rate = validLbpRate(n) ? +n : DEFAULT_LBP_PER_USD; }

export const isLbp = (currency) => currency === 'LBP';

/** An amount in US$, converting L.L at the office rate and rounding the result to the cent. */
export const toUsd = (amount, currency) => (isLbp(currency) ? Math.round(((+amount || 0) / rate) * 100) / 100 : +amount || 0);
