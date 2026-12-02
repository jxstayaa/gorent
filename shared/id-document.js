import { transliterateArabic } from './transliterate.js';

export const MAX_ID_BYTES = 5 * 1024 * 1024;
export const ID_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

export function validateIdDocument(document) {
  if (!document || !ID_TYPES.includes(document.type) || typeof document.name !== 'string' || document.name.length > 200) throw new Error('Use a JPG, PNG, WebP or PDF ID document');
  if (typeof document.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(document.data) || document.data.length % 4 !== 0) throw new Error('Invalid document data');
  const size = document.data.length * 3 / 4 - (document.data.endsWith('==') ? 2 : document.data.endsWith('=') ? 1 : 0);
  if (size > MAX_ID_BYTES || size < 4) throw new Error('ID document must be between 4 bytes and 5 MB');
  // Verify the file signature as well as the supplied MIME type.
  const starts = { 'image/jpeg': '/9j/', 'image/png': 'iVBORw0KGgo', 'image/webp': 'UklGR', 'application/pdf': 'JVBERi0' };
  if (!document.data.startsWith(starts[document.type])) throw new Error('ID document content does not match its file type');
  return { name: document.name, type: document.type, data: document.data, size };
}

export function documentMetadata(document) {
  if (!document) return null;
  const { data, ...metadata } = document;
  return metadata;
}

// ---------------------------------------------------------------- field extraction
// OCR output from real ID photos is noisy: Arabic-Indic digits, bidi marks, missing colons,
// labels on one line with the value on the next, and EU licences that number their fields.
// Everything here proposes candidates only. The operator reviews and applies them in the form.

const INVISIBLE = /[​-‏‪-‮⁦-⁩؜ـً-ٰٟ﻿]/g;
const toAsciiDigits = (s) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776));
// One-for-one substitutions, so an index into the key line is the same index into the original line.
const keyOf = (line) => line.replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي');

const LABELS = [
  ['ignore', 'place\\s*of\\s*birth|geburtsort|lieu\\s*de\\s*naissance|محل\\s*الولاده|مكان\\s*الولاده'],
  ['father', 'اسم\\s*الا?ب|father\'?s?\\s*name'],
  ['mother', 'اسم\\s*الا?م|mother\'?s?\\s*name'],
  ['name', 'full\\s*name|الاسم\\s*الكامل|الاسم\\s*والشهره|الاسم\\s*الثلاثي'],
  ['surname', 'name\\s*/\\s*surname|surname|family\\s*name|last\\s*name|nom\\s*de\\s*famille|nom|الشه[رو]ه|الكنيه|اسم\\s*العايله'],
  ['given', 'given\\s*names?|first\\s*names?|forenames?|vornamen?|pr[ée]noms?|(?:ا?ل)?اسم'],
  ['name', 'name'],
  ['dateOfBirth', 'date\\s*of\\s*birth|birth\\s*date|d\\.?o\\.?b\\.?|geburtstag|geburtsdatum|date\\s*de\\s*naissance|تاريخ\\s*ال\\S{0,3}لاده|تاريخ\\s*الميلاد'],
  ['licenseNumber', '(?:driving\\s*)?licen[cs]e\\s*(?:number|no\\.?)|رقم\\s*الرخصه'],
  ['idNumber', 'id(?:entity)?\\s*(?:card\\s*)?(?:number|no\\.?|#)?|passport\\s*(?:number|no\\.?)|document\\s*(?:number|no\\.?)|personal\\s*(?:number|no\\.?)|رقم\\s*الهويه|رقم\\s*جواز\\s*السفر|رقم\\s*البطاقه'],
  ['nationality', 'nationality|nationalit[ée]|staatsangeh\\S*|citizenship|الجنسيه'],
  ['address', 'address|adresse|anschrift|domicile|العنوان|محل\\s*الاقامه|مكان\\s*الاقامه'],
  ['expiry', 'date\\s*of\\s*expiry|expiry\\s*date|expiry|expires|valid\\s*until|g[üu]ltig\\s*bis|date\\s*d.expiration|صالحه\\s*لغايه|تاريخ\\s*الانتهاء'],
].map(([field, label]) => ({
  field,
  re: new RegExp(`^[^\\p{L}\\p{N}]{0,4}(?:${label})(?![\\p{L}])\\s*[:：.,؛_»|-]*\\s*(.*)$`, 'iu'),
  // Multilingual cards print "Name/Surname/Nom": drop the label's translations before the value.
  more: new RegExp(`^(?:\\s*[/|:]?\\s*(?:${label})(?![\\p{L}]))+\\s*[:：.,؛_»|-]*\\s*`, 'iu'),
}));

const NATIONALITIES = { lebanese: 'Lebanese', libanaise: 'Lebanese', libanais: 'Lebanese', لبناني: 'Lebanese', لبنانيه: 'Lebanese', deutsch: 'German', german: 'German', allemande: 'German', française: 'French', francaise: 'French', français: 'French', french: 'French', syrian: 'Syrian', سوري: 'Syrian', سوريه: 'Syrian' };

function isoDate(year, month, day) {
  const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const date = new Date(`${iso}T12:00`);
  if (isNaN(date) || date.getFullYear() !== +year || date.getMonth() + 1 !== +month || date.getDate() !== +day) return null;
  return iso;
}

/** Dates printed on ID cards are day/month/year or year/month/day. */
function findDates(value) {
  const dates = [];
  for (const m of String(value).matchAll(/(?<!\d)(?:(\d{1,2})\s*[./-]\s*(\d{1,2})\s*[./-]\s*(\d{4})|(\d{4})\s*[./-]\s*(\d{1,2})\s*[./-]\s*(\d{1,2}))(?!\d)/g)) {
    const date = m[1] ? isoDate(m[3], m[2], m[1]) : isoDate(m[4], m[5], m[6]);
    if (date) dates.push(date);
  }
  return dates;
}

const yearsAgo = (iso) => (Date.now() - new Date(`${iso}T12:00`)) / (365.25 * 864e5);
// Customers are adults; a licence's issue date read in place of the birth date is not.
const plausibleBirth = (iso) => yearsAgo(iso) >= 16 && yearsAgo(iso) <= 100;

function cleanName(value) {
  if (!value) return '';
  let tokens = value.replace(/[^\p{L}\s'’-]/gu, ' ').split(/\s+/).filter(Boolean);
  const arabic = (t) => /\p{Script=Arabic}/u.test(t);
  tokens = tokens.some(arabic) ? tokens.filter((t) => /^\p{Script=Arabic}+$/u.test(t)) : tokens.filter((t) => /^\p{L}[\p{L}'’-]*$/u.test(t));
  tokens = tokens.filter((t) => t.length > 1 && !/^(?:dr|pr|mr|mrs|ms|prof|الدكتور|السيد|السيده)$/i.test(t));
  // Two or three letters alone are OCR noise, not a name.
  return tokens.join('').length >= 4 ? tokens.join(' ') : '';
}

function cleanNationality(value) {
  const name = cleanName(value);
  if (!name) return '';
  return NATIONALITIES[keyOf(name.split(' ')[0]).toLowerCase()] || name;
}

const cleanCode = (value) => /[A-Z0-9][A-Z0-9 -]{2,}[A-Z0-9]/i.exec(value || '')?.[0].replace(/[ -]/g, '').toUpperCase() || '';

// MRZ check digits (ICAO 9303), also used by EU driving licences.
function checkDigit(value, check) {
  const weights = [7, 3, 1];
  const total = [...value].reduce((sum, c, i) => sum + (c === '<' ? 0 : /\d/.test(c) ? +c : c.charCodeAt(0) - 55) * weights[i % 3], 0);
  return String(total % 10) === check;
}
const DIGIT_LIKE = { O: '0', D: '0', Q: '0', U: '0', I: '1', Z: '2', S: '5', B: '8', G: '6' };
const numeric = (value) => value.replace(/[A-Z]/g, (c) => DIGIT_LIKE[c] || c);
/** Accepts a field when its check digit matches, trying OCR letter-for-digit misreads only when exactly one variant fixes it. */
function checked(value, check) {
  check = numeric(check || '');
  if (checkDigit(value, check)) return value;
  const positions = [...value].map((c, i) => (DIGIT_LIKE[c] ? i : -1)).filter((i) => i >= 0);
  if (!positions.length || positions.length > 6) return null;
  const valid = [];
  for (let mask = 1; mask < 1 << positions.length; mask++) {
    const chars = [...value];
    positions.forEach((p, bit) => { if (mask & (1 << bit)) chars[p] = DIGIT_LIKE[chars[p]]; });
    if (checkDigit(chars.join(''), check)) valid.push(chars.join(''));
  }
  return valid.length === 1 ? valid[0] : null;
}

function mrzBirth(value) {
  value = numeric(value);
  if (!/^\d{6}$/.test(value)) return null;
  const now = new Date();
  let fullYear = Math.floor(now.getFullYear() / 100) * 100 + +value.slice(0, 2);
  if (`${fullYear}-${value.slice(2, 4)}-${value.slice(4)}` > now.toISOString().slice(0, 10)) fullYear -= 100;
  return isoDate(fullYear, value.slice(2, 4), value.slice(4));
}

function mrzName(value) {
  const [surname, ...given] = value.replace(/<+$/, '').split('<<');
  return { surname: surname.replace(/</g, ' ').trim(), given: given.join(' ').replace(/</g, ' ').replace(/\s+/g, ' ').trim() };
}

function readMrz(lines) {
  const mrz = lines.map((line) => line.replace(/\s/g, '').toUpperCase().replace(/[«‹(\[{]/g, '<'));
  const out = {};
  for (let i = 0; i < mrz.length; i++) {
    const [a, b = '', c = ''] = mrz.slice(i, i + 3);
    // TD1 (ID cards): three lines of 30.
    if (/^[IAC][A-Z<][A-Z<]{3}[A-Z0-9<]{23,27}$/.test(a) && /^[0-9A-Z<]{28,32}$/.test(b) && /^[A-Z<]{28,32}$/.test(c) && c.includes('<<')) {
      const doc = checked(a.slice(5, 14), a[14]);
      if (doc) out.idNumber = doc.replace(/</g, '');
      if (checkDigit(numeric(b.slice(0, 6)), numeric(b[6]))) out.dateOfBirth = mrzBirth(b.slice(0, 6));
      if (/^[A-Z]{3}$/.test(b.slice(15, 18))) out.nationality = b.slice(15, 18);
      return Object.assign(out, mrzName(c));
    }
    // TD3 (passports, 2×44) and TD2 (2×36) share the second-line layout.
    if (/^[PIAC][A-Z<][A-Z<]{3}[A-Z<]{29,41}$/.test(a) && a.slice(5).includes('<<') && /^[A-Z0-9<]{34,46}$/.test(b)) {
      const doc = checked(b.slice(0, 9), b[9]);
      if (doc) out.idNumber = doc.replace(/</g, '');
      if (/^[A-Z]{3}$/.test(b.slice(10, 13))) out.nationality = b.slice(10, 13);
      if (checkDigit(numeric(b.slice(13, 19)), numeric(b[19]))) out.dateOfBirth = mrzBirth(b.slice(13, 19));
      return Object.assign(out, mrzName(a.slice(5)));
    }
    // EU driving licence (ISO 18013): D1 + country + 9-character licence number + check digit … surname.
    const licence = /^D[1I<]([A-Z]{3})([A-Z0-9<]{9})([0-9A-Z])[0-9A-Z<]*?\d([A-Z]{2,}(?:<[A-Z]+)*)[0-9<]*$/.exec(a);
    if (licence && a.length >= 26) {
      const number = checked(licence[2], licence[3]);
      if (number) out.licenseNumber = number.replace(/</g, '');
      out.surname = licence[4].replace(/</g, ' ');
    }
  }
  return out;
}

export function extractIdFields(text) {
  const lines = toAsciiDigits(String(text)).replace(INVISIBLE, '').split(/\r?\n/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const keys = lines.map(keyOf);
  const all = keys.join('\n');
  const is = {
    licence: /permis\s*de\s*conduire|driving\s*licen|driver'?s?\s*licen|f[üu]hrerschein|patente\s*di\s*guida|rijbewijs|رخصه\s*سوق|رخصه\s*قياده/i.test(all),
    // EU-format licences carry a Latin title; the old Arabic-only Lebanese licence does not number its fields.
    numberedLicence: /permis\s*de\s*conduire|driving\s*licen|driver'?s?\s*licen|f[üu]hrerschein|patente\s*di\s*guida|rijbewijs/i.test(all),
    lebaneseId: /بطاقه\s*هويه/.test(all) && /اللبنانيه|الجمهوريه|الداخليه/.test(all),
    germanId: /personalausw|desrepublik\s*deutsch/i.test(all),
    powerOfAttorney: /وكاله/.test(all) && /اوكل/.test(all),
  };
  const labelAt = (i) => LABELS.find(({ re }) => re.test(keys[i]));
  const raw = {};
  const take = (field, value) => { if (value && raw[field] == null) raw[field] = value; };

  lines.forEach((line, i) => {
    const label = labelAt(i);
    if (!label) return;
    const tail = label.re.exec(keys[i])[1];
    const rest = tail.slice(label.more.exec(tail)?.[0].length || 0);
    let value = line.slice(line.length - rest.length).trim();
    // A label printed alone (common on multilingual cards) has its value on the next line.
    if (!value.replace(/[^\p{L}\p{N}]/gu, '') && lines[i + 1] && !labelAt(i + 1)) value = lines[i + 1];
    take(label.field, value);
  });

  if (is.numberedLicence) {
    // EU-format licences (new Lebanese ones too) number the fields: 1 surname, 2 given names, 3 birth date, 4b expiry, 5 number.
    for (const line of lines) {
      const m = /^[^\p{L}\p{N}]{0,3}(?:\p{L}\s)?(1|2|3|4\s?[abc]|5)\s*[.,]?\s+(.+)$/iu.exec(line);
      const field = m && { 1: 'surname', 2: 'given', 3: 'dateOfBirth', '4b': 'expiry', 5: 'licenseNumber' }[m[1].replace(/\s/g, '').toLowerCase()];
      if (!field) continue;
      // OCR noise on these cards often mixes scripts on one line; a real value uses one.
      const mixed = /\p{Script=Arabic}/u.test(m[2]) && /[A-Za-z]{2}/.test(m[2]);
      if (!mixed) take(field, m[2]);
    }
  }

  const fields = {};
  const given = cleanName(raw.given), surname = cleanName(raw.surname);
  fields.name = cleanName(raw.name) || [given, surname].filter(Boolean).join(' ');
  fields.idNumber = cleanCode(raw.idNumber);
  fields.nationality = cleanNationality(raw.nationality);
  fields.dateOfBirth = findDates(raw.dateOfBirth || '').find(plausibleBirth);
  fields.address = raw.address?.replace(/[|_»<>~=]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (is.licence) {
    fields.licenseNumber = cleanCode(raw.licenseNumber);
    fields.licenseExpiry = findDates(raw.expiry || '').at(-1);
  }

  if (is.powerOfAttorney && !fields.name) {
    // "أوكل بموجب هذا السند السيد / <name> / ..." names the person authorised to drive.
    for (let i = 0; i < keys.length && !fields.name; i++) {
      const m = /اوكل.*?\S{0,2}[سم]يد\S?\s*\/\s*([^/]+?)\s*\//d.exec(keys[i]);
      if (m) fields.name = cleanName(lines[i].slice(...m.indices[1]));
    }
    if (!fields.nationality && /لبناني\S?\s*الجنسيه/.test(all)) fields.nationality = 'Lebanese';
  }

  // Check-digit-validated machine-readable zones win over printed labels.
  const mrz = readMrz(lines);
  if (mrz.surname) fields.name = mrz.given ? `${mrz.given} ${mrz.surname}` : given ? `${given} ${mrz.surname}` : mrz.surname;
  for (const key of ['idNumber', 'nationality', 'dateOfBirth', 'licenseNumber']) if (mrz[key]) fields[key] = mrz[key];

  if (!fields.nationality) {
    if (is.lebaneseId || (is.licence && /(?<!\p{L})lebanese(?!\p{L})/iu.test(all))) fields.nationality = 'Lebanese';
    else if (is.germanId) fields.nationality = 'German';
  }
  if (is.lebaneseId && !fields.idNumber) {
    // The card number is printed alone at the bottom: 12 digits starting with zeros.
    const number = keys.map((key) => /(?<!\d)(00\d{10})(?!\d)/.exec(key.replace(/[\s.]/g, ''))?.[1]).find(Boolean);
    if (number) fields.idNumber = number;
  }
  if (is.licence || is.lebaneseId || is.germanId) {
    // Unlabelled dates: a single plausible birth date (16–100 years ago) is the birth date; on a licence the latest future date is its expiry.
    const dates = [...new Set(findDates(lines.join('\n')))];
    const births = dates.filter(plausibleBirth);
    if (!fields.dateOfBirth && births.length === 1) fields.dateOfBirth = births[0];
    if (is.licence && !fields.licenseExpiry) fields.licenseExpiry = dates.filter((d) => yearsAgo(d) < 0).sort().at(-1);
  }
  // Customer records are kept in English. The Arabic reading stays alongside so the operator can check the spelling.
  for (const key of ['name', 'address']) {
    if (!/\p{Script=Arabic}/u.test(fields[key] || '')) continue;
    fields[`${key}Arabic`] = fields[key];
    fields[key] = transliterateArabic(fields[key]);
  }
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value));
}

/** Combines the fields read by several OCR passes: the value most passes agree on wins, then the earlier pass. */
export function mergeIdFields(results) {
  const merged = {};
  for (const key of new Set(results.flatMap(Object.keys))) {
    const counts = new Map();
    for (const fields of results) if (fields[key]) counts.set(fields[key], (counts.get(fields[key]) || 0) + 1);
    merged[key] = [...counts].reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];
  }
  return merged;
}
