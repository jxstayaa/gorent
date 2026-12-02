import { useEffect, useRef, useState } from 'preact/hooks';
import { getCountries, getCountryCallingCode, normalizePhone } from '../../shared/phone.js';

const names = new Intl.DisplayNames(['en'], { type: 'region' });
export const phoneCountries = getCountries().map((country) => ({ value: country, label: `${names.of(country)} +${getCountryCallingCode(country)}` })).sort((a, b) => a.label.localeCompare(b.label));

export function PhoneInput({ country, value, onCountry, onInput }) {
  const input = useRef(null);
  const [touched, setTouched] = useState(false);
  let error = '';
  if (value) { try { normalizePhone(value, country); } catch (e) { error = e.message; } }
  useEffect(() => input.current?.setCustomValidity(error), [error]);
  return <div class="phone-input">
    <select aria-label="Phone country code" value={country} onChange={(e) => onCountry(e.currentTarget.value)}>
      {phoneCountries.map((c) => <option value={c.value}>{c.label}</option>)}
    </select>
    <input ref={input} aria-label="Phone number" aria-invalid={touched && !!error} required type="tel" autoComplete="tel-national" placeholder="Phone number" value={value} onBlur={() => setTouched(true)} onInput={(e) => onInput(e.currentTarget.value)} />
    {touched && error && <span class="field-hint neg" role="alert">{error}</span>}
  </div>;
}
