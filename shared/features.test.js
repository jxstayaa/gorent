import test from 'node:test';
import assert from 'node:assert/strict';
import { displayDate, parseDate, monthFirstToDayFirst } from './dates.js';
import { normalizePhone } from './phone.js';
import { extractIdFields, validateIdDocument } from './id-document.js';
import { transliterateArabic } from './transliterate.js';
import { invoiceTotals } from './calc.js';
import { agencyExpenses, carReport, carLifetime } from './reporting.js';

test('day/month/year dates reject impossible dates', () => {
  assert.equal(displayDate('2026-11-02T13:00'), '02/11/2026');
  assert.equal(parseDate('02/11/2026'), '2026-11-02');
  assert.equal(parseDate('29/02/2024'), '2024-02-29');
  for (const invalid of ['29/02/2025', '31/04/2026', '01/13/2026', '02/11/26']) assert.equal(parseDate(invalid), null);
  assert.equal(monthFirstToDayFirst('Car rental · 11/06/2026 20:00 → 11/17/2026 14:39'), 'Car rental · 06/11/2026 20:00 → 17/11/2026 14:39');
  assert.equal(monthFirstToDayFirst('Note 17/11/2026'), 'Note 17/11/2026');
});

test('phone validation normalizes international codes and rejects invalid lengths', () => {
  assert.deepEqual(normalizePhone('71 123 456', 'LB'), { phone: '+96171123456', phoneCountry: 'LB' });
  assert.equal(normalizePhone('01 234 567', 'LB').phone, '+9611234567');
  assert.equal(normalizePhone('020 7946 0018', 'GB').phone, '+442079460018');
  for (const phone of ['71', '711234567890', '71abcdef', '+961123456789012345']) assert.throws(() => normalizePhone(phone, 'LB'));
});

test('VAT checkbox preserves the stored rate and discounts before VAT', () => {
  const inv = { items: [{ qty: 1, unitPrice: 200 }], discountRate: 10, taxRate: 11 };
  assert.equal(invoiceTotals(inv).total, 199.8);
  assert.equal(invoiceTotals({ ...inv, applyVat: false }).total, 180);
  assert.equal(invoiceTotals({ ...inv, applyVat: true }).tax, 19.8);
});

test('ID extraction proposes labelled English and Arabic fields without fabricating dates', () => {
  assert.deepEqual(extractIdFields('Full name: Test Person\nID number: AB1234\nDate of birth: 02/03/1990\nNationality: Lebanese'), { name: 'Test Person', idNumber: 'AB1234', dateOfBirth: '1990-03-02', nationality: 'Lebanese' });
  assert.equal(extractIdFields('الاسم الكامل: اسم تجريبي\nتاريخ الميلاد: 31/02/1990').nameArabic, 'اسم تجريبي');
  assert.equal(extractIdFields('Date of birth: 31/02/1990').dateOfBirth, undefined);
  assert.equal(extractIdFields('تاريخ الميلاد: ٠٢/٠٣/١٩٩٠').dateOfBirth, '1990-03-02');
  assert.deepEqual(extractIdFields('Unlabelled unclear text'), {});
  assert.throws(() => validateIdDocument({ name: 'fake.png', type: 'image/png', data: 'aGVsbG8=' }));
});

test('ID extraction reads real-world card layouts from noisy OCR text', () => {
  // Lebanese ID: hamza spelling, bidi marks, no colon, Arabic-Indic digits, year-first date, card number at the bottom.
  const lebanese = 'الجمهورية اللبنانية\nوزارة الداخلية بطاقة هوية\nالإسم‎ سامي x\nالشهرة: تجربة |\nاسم الاب : خليل\nاسم الام وشهرتها: ليلى\nمحل الولادة: بيروت\nتاريخ الولادة: ١٩٨٨/١١/٠٨\n٠٠٠٠٥١٢٣٤٥٦٧';
  assert.deepEqual(extractIdFields(lebanese), { name: 'Sami Tajarabeh', idNumber: '000051234567', nationality: 'Lebanese', dateOfBirth: '1988-11-08', nameArabic: 'سامي تجربة' });
  // Multilingual card with each value on the line after its label.
  const german = 'BUNDESREPUBLIK DEUTSCHLAND PERSONALAUSWEIS\nName/Surname/Nom\nMUSTER\nVornamen/Given names/Prénoms\nERIKA ANNA\nGeburtstag/Date of birth\n14.01.1981';
  assert.deepEqual(extractIdFields(german), { name: 'ERIKA ANNA MUSTER', nationality: 'German', dateOfBirth: '1981-01-14' });
  // EU licence: numbered fields, the issue date is not a birth date, and the licence MRZ number is check-digit fixed (O read as D).
  const licence = 'PERMIS DE CONDUIRE\n1. DUPONT\n2. JEAN\n3. 14.07.1990 (PARIS)\n4a. 20.04.2018\n4b. 20.04.2040\nD1FRA18AHD29887330420DUPONT1';
  assert.deepEqual(extractIdFields(licence), { name: 'JEAN DUPONT', dateOfBirth: '1990-07-14', licenseNumber: '18AH02988', licenseExpiry: '2040-04-20' });
  assert.equal(extractIdFields('PERMIS DE CONDUIRE\n3. 20.04.2018').dateOfBirth, undefined);
  // The old Arabic-only Lebanese licence has no numbered fields: OCR noise starting with "1" is not a surname.
  assert.equal(extractIdFields('رخصة سوق خصوصية\n1 اي ممصي').name, undefined);
  // A power of attorney to drive names the authorised person between slashes.
  assert.equal(extractIdFields('وكالة عامة بقيادة السيارات\nأوكل بموجب هذا السند السيد / احمد عبد الكريم الحاج / لبناني الجنسية').name, 'Ahmad Abdul Karim El Hajj');
  assert.equal(transliterateArabic('أودات جورج عازوري'), 'Audette Georges Azoury');
  assert.equal(transliterateArabic('احمد جمال'), 'Ahmad Jammal');
  assert.equal(extractIdFields('Name : Dr. Test Person -').name, 'Test Person');
  assert.equal(extractIdFields('Lebanese Dental Association\nName: Test Person').nationality, undefined);
});

test('passport MRZ extraction checks ID and birth date digits', () => {
  const text = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL898902C36UTO7408122F1204159ZE184226B<<<<<10';
  const fields = extractIdFields(text);
  assert.equal(fields.name, 'ANNA MARIA ERIKSSON');
  assert.equal(fields.idNumber, 'L898902C3');
  assert.equal(fields.dateOfBirth, '1974-08-12');
  assert.equal(extractIdFields(text.replace('L898902C36', 'L898902C35')).idNumber, undefined);
});

test('a price paid for an agency paper is an expense', () => {
  assert.deepEqual(agencyExpenses([
    { id: 'd', title: 'Trade license', category: 'License', cost: 40, currency: 'USD', costDate: '2026-11-02' },
    { id: 'free', title: 'Note', cost: 0 },
  ]), [{ id: 'agency:d', documentId: 'd', date: '2026-11-02', category: 'License', amount: 40, currency: 'USD', description: 'Trade license', vendor: '', paymentMethod: '', reference: 'Agency', paidBy: '', agency: true }]);
});

test('car report separates invoice dates, receipt dates, direct costs and return mileage', () => {
  const data = {
    cars: [{ id: 'car' }, { id: 'other' }],
    invoices: [
      { id: 'a', carId: 'car', date: '2026-10-10', items: [{ qty: 1, unitPrice: 200 }], discountRate: 10, taxRate: 11, payments: [{ date: '2026-11-01', amount: 50 }] },
      { id: 'b', carId: 'car', date: '2026-09-01', items: [{ qty: 1, unitPrice: 100 }], payments: [{ date: '2026-10-15', amount: 100 }] },
      { id: 'c', carId: 'car', status: 'void', date: '2026-10-01', items: [{ qty: 1, unitPrice: 999 }], payments: [{ date: '2026-10-15', amount: 999 }] },
      { id: 'd', carId: 'other', date: '2026-10-01', items: [{ qty: 1, unitPrice: 999 }] },
    ],
    rentals: [{ carId: 'car', status: 'completed', startDate: '2026-09-30T10:00', endDate: '2026-10-02T10:00', returnDate: '2026-10-02T10:00', startMileage: 10.25, endMileage: 110.75 }],
    maintenance: [{ carId: 'car', status: 'completed', date: '2026-10-01', cost: 20 }, { carId: 'car', status: 'scheduled', date: '2026-10-01', cost: 999 }],
    expenses: [{ carId: 'car', date: '2026-10-01', amount: 30 }, { date: '2026-10-01', amount: 999 }],
  };
  const r = carReport(data, 'car', '2026-10-01', '2026-10-31', new Date('2026-11-01T00:00'));
  assert.equal(r.revenue, 180); assert.equal(r.tax, 19.8);
  assert.equal(r.collected, 100); assert.equal(r.balance, 149.8);
  assert.equal(r.costs, 50); assert.equal(r.profit, 130);
  assert.equal(r.distance, 100.5); assert.equal(r.returned, 1);
  assert.equal(r.rentals.length, 1);
});

test('utilization clips to the observed period and merges overlapping rentals', () => {
  const data = { cars: [{ id: 'car' }], invoices: [], expenses: [], maintenance: [], rentals: [
    { carId: 'car', status: 'completed', startDate: '2026-10-01T00:00', returnDate: '2026-10-03T00:00', endDate: '2026-10-03T00:00' },
    { carId: 'car', status: 'active', startDate: '2026-10-02T00:00', endDate: '2026-10-20T00:00' },
  ] };
  const r = carReport(data, 'car', '2026-10-01', '2026-12-31', new Date('2026-10-05T00:00'));
  assert.equal(r.days, 4); assert.equal(r.utilization, 100);
  const future = carReport(data, 'car', '2027-01-01', '2027-12-31', new Date('2026-10-05T00:00'));
  assert.equal(future.days, 0); assert.equal(future.utilization, 0);
});

test('car report keeps L.L costs apart and can merge them at 89,500 L.L per dollar', async () => {
  const { carReport: report } = await import('./reporting.js');
  const { toUsd, lbpRate } = await import('./currency.js');
  assert.equal(lbpRate(), 89500);
  assert.equal(toUsd(447500, 'LBP'), 5);
  assert.equal(toUsd(5, 'USD'), 5);
  const data = {
    cars: [{ id: 'c' }], rentals: [], invoices: [{ id: 'i', carId: 'c', status: 'sent', date: '2026-11-10', items: [{ qty: 1, unitPrice: 100 }], taxRate: 0, payments: [] }],
    maintenance: [{ carId: 'c', status: 'completed', date: '2026-11-10', cost: 20, currency: 'USD' }, { carId: 'c', status: 'completed', date: '2026-11-10', cost: 895000, currency: 'LBP' }],
    expenses: [{ carId: 'c', date: '2026-11-10', amount: 5, currency: 'USD' }, { carId: 'c', date: '2026-11-10', amount: 447500, currency: 'LBP' }],
  };
  const r = report(data, 'c', '2026-11-01', '2026-11-30', new Date('2026-11-30T12:00'));
  assert.equal(r.costs, 25);
  assert.equal(r.costsLbp, 1342500);
  assert.equal(r.profit, r.revenue - 25);
  assert.equal(r.merged.maintenanceCost, 30);
  assert.equal(r.merged.expenseCost, 10);
  assert.equal(r.merged.costs, 40);
  assert.equal(r.merged.profit, r.revenue - 40);
});

test('initial cost of a car stays out of the monthly profit; lifetime shows depreciation once sold', () => {
  const data = {
    cars: [{ id: 'g', purchaseDate: '2026-11-25', purchasePrice: 110000 }],
    invoices: [], rentals: [], maintenance: [{ carId: 'g', status: 'completed', date: '2026-12-10', cost: 200 }],
    expenses: [
      { carId: 'g', date: '2026-12-09', amount: 5600, currency: 'USD', initialCost: true, description: 'Registration' },
      { carId: 'g', date: '2026-12-09', amount: 65, currency: 'USD', initialCost: true },
      { carId: 'g', date: '2026-12-09', amount: 45, currency: 'USD', description: 'elzami' },
    ],
  };
  const month = carReport(data, 'g', '2026-12-01', '2026-12-31', new Date('2026-12-31T12:00'));
  assert.equal(month.costs, 245); assert.equal(month.expenses.length, 1);
  let L = carLifetime(data, 'g', new Date('2026-12-31T12:00'));
  assert.equal(L.initialCost, 115665); assert.equal(L.feesTotal, 5665);
  assert.equal(L.runningCosts, 245); assert.equal(L.sold, false); assert.equal(L.depreciation, null);
  assert.equal(L.toEarnBack, 115910);
  data.cars[0].saleDate = '2031-11-25'; data.cars[0].salePrice = 60000;
  L = carLifetime(data, 'g', new Date('2032-01-01T12:00'));
  assert.equal(L.depreciation, 55665); assert.equal(L.net, -245 - 55665);
  assert.ok(Math.abs(L.years - 5) < 0.01); assert.ok(Math.abs(L.perYear - 11133) < 5);
});

test('the L.L rate comes from Settings; a typo falls back to the default', async () => {
  const { toUsd, setLbpRate, lbpRate, validLbpRate } = await import('./currency.js');
  try {
    setLbpRate(100000); assert.equal(toUsd(1100000, 'LBP'), 11);
    setLbpRate('89500'); assert.equal(toUsd(1100000, 'LBP'), 12.29);
    assert.equal(validLbpRate(89500000), false); assert.equal(validLbpRate(895), false);
    setLbpRate(89500000); assert.equal(lbpRate(), 89500);
    setLbpRate(undefined); assert.equal(lbpRate(), 89500);
  } finally { setLbpRate(89500); }
});
