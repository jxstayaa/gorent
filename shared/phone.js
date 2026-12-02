import { parsePhoneNumberFromString, getCountries, getCountryCallingCode } from 'libphonenumber-js/max';

export { getCountries, getCountryCallingCode };

export function normalizePhone(value, country = 'LB') {
  if (!getCountries().includes(country)) throw new Error('Select a phone country code');
  if (!/^[+\d\s().-]+$/.test(String(value || ''))) throw new Error('Phone must contain a number without letters or extensions');
  const phone = parsePhoneNumberFromString(String(value), { defaultCountry: country, extract: false });
  if (!phone?.isPossible()) throw new Error(`Phone number has an invalid length for ${country}`);
  if (!phone.isValid()) throw new Error(`Enter a valid phone number for ${country}`);
  return { phone: phone.number, phoneCountry: phone.country || country };
}

export function phoneParts(customer, defaultCountry = 'LB') {
  const parsed = parsePhoneNumberFromString(customer?.phone || '', customer?.phoneCountry || defaultCountry);
  return { phoneCountry: parsed?.country || customer?.phoneCountry || defaultCountry, phone: parsed?.nationalNumber || customer?.phone || '' };
}
