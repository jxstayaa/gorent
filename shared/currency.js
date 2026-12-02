/** Fixed office rate used when L.L costs are merged into dollar reports. */
export const LBP_PER_USD = 90000;

export const isLbp = (currency) => currency === 'LBP';

/** An amount in US$, converting L.L at the office rate and rounding the result to the cent. */
export const toUsd = (amount, currency) => (isLbp(currency) ? Math.round(((+amount || 0) / LBP_PER_USD) * 100) / 100 : +amount || 0);
