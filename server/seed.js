import './env.js';

// Fills an empty install with demo data through the real API (so all business rules apply).
// Usage: start the server, then:  node server/seed.js [admin password]
const BASE = process.env.API || `http://localhost:${process.env.PORT || 8080}`;
const password = process.argv[2] || process.env.ADMIN_PASSWORD || 'admin123';

let token = '';
async function call(method, url, body) {
  const res = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${url}: ${data.error}`);
  return data;
}
const pad = (n) => String(n).padStart(2, '0');
const day = (offset, h = 10) => { const d = new Date(); d.setDate(d.getDate() + offset); d.setHours(h, 0, 0, 0); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(h)}:00`; };
const date = (offset) => day(offset).slice(0, 10);

({ token } = await call('POST', '/api/login', { username: 'admin', password }));
const boot = await call('GET', '/api/bootstrap');
if (boot.cars.length) { console.log('Database already has cars – skipping seed.'); process.exit(0); }

await call('PUT', '/api/settings', { company: { name: 'GoRent', address: '12 Airport Road', phone: '+1 555 0100', email: 'office@gorent.example', taxNumber: 'TX-0099123', website: '' }, taxRate: 10 });

const carsIn = [
  ['ABC-101', 'Toyota', 'Corolla', 2023, 'White', 'Sedan', 35, 210, 750, 18200],
  ['ABC-102', 'Toyota', 'Yaris', 2022, 'Silver', 'Economy', 28, 170, 600, 40150],
  ['ABC-103', 'Hyundai', 'Tucson', 2024, 'Black', 'SUV', 55, 330, 1200, 9100],
  ['ABC-104', 'Kia', 'Picanto', 2021, 'Red', 'Economy', 22, 130, 480, 61200],
  ['ABC-105', 'Nissan', 'Patrol', 2023, 'Grey', 'SUV', 110, 660, 2500, 22050],
  ['ABC-106', 'Mercedes', 'C200', 2024, 'Blue', 'Luxury', 120, 720, 2800, 5400],
  ['ABC-107', 'Toyota', 'Hiace', 2020, 'White', 'Van', 75, 450, 1700, 98400],
];
const cars = [];
for (const [plate, make, model, year, color, category, dailyRate, weeklyRate, monthlyRate, mileage] of carsIn) {
  cars.push(await call('POST', '/api/cars', {
    plate, make, model, year, color, category, dailyRate, weeklyRate, monthlyRate, mileage, deposit: dailyRate * 5,
    transmission: 'Automatic', fuel: category === 'Van' ? 'Diesel' : 'Petrol', seats: category === 'Van' ? 12 : 5,
    insuranceExpiry: date(plate === 'ABC-104' ? 12 : 200), registrationExpiry: date(plate === 'ABC-107' ? -3 : 150),
    nextServiceKm: mileage + (plate === 'ABC-102' ? 400 : 8000), nextServiceDate: date(90), purchaseDate: date(-500), purchasePrice: dailyRate * 600,
  }));
}

const people = [
  ['John Carter', '71 111 001', 'P1234567', 'DL-889911'],
  ['Maria Gomez', '71 111 002', 'P7654321', 'DL-221144'],
  ['Ahmed Saleh', '71 111 003', 'P1112223', 'DL-554433'],
  ['Li Wei', '71 111 004', 'P9998887', 'DL-778899'],
  ['Emma Brown', '71 111 005', 'P5556667', 'DL-112233'],
];
const customers = [];
for (const [name, phone, idNumber, licenseNumber] of people) {
  customers.push(await call('POST', '/api/customers', { type: 'individual', name, phone, idNumber, licenseNumber, licenseExpiry: date(name === 'Li Wei' ? 20 : 700), email: name.split(' ')[0].toLowerCase() + '@mail.example' }));
}
customers.push(await call('POST', '/api/customers', { type: 'company', name: 'Rachel Stone', companyName: 'Atlas Engineering LLC', phone: '71 111 006', licenseNumber: 'DL-445566', licenseExpiry: date(900) }));

const gps = { name: 'GPS', price: 5, perDay: true };
const seat = { name: 'Child seat', price: 4, perDay: true };

// Completed rentals spread over the past months
const history = [
  [0, 0, -150, 5], [1, 1, -140, 3], [2, 2, -120, 7, [gps]], [4, 3, -100, 4], [5, 4, -90, 2], [0, 2, -75, 6], [3, 1, -60, 10],
  [6, 0, -45, 3], [2, 4, -35, 5, [seat]], [1, 3, -25, 4], [4, 0, -18, 6, [gps]], [5, 1, -12, 3], [0, 4, -9, 2],
];
let i = 0;
for (const [c, u, start, len, extras = []] of history) {
  const r = await call('POST', '/api/rentals', { carId: cars[c].id, customerId: customers[u].id, startDate: day(start), endDate: day(start + len), extras, deposit: 100 });
  const car = (await call('GET', '/api/bootstrap')).cars.find((x) => x.id === cars[c].id);
  await call('POST', `/api/rentals/${r.id}/checkout`, { startMileage: car.mileage, fuelOut: 'Full' });
  const late = i % 5 === 3;
  const { invoice } = await call('POST', `/api/rentals/${r.id}/return`, {
    returnDate: day(start + len + (late ? 1 : 0), late ? 14 : 9), endMileage: car.mileage + len * 180, fuelIn: i % 4 ? 'Full' : '3/4',
    extraCharges: i % 4 ? [] : [{ description: 'Fuel refill', amount: 15 }], depositRefunded: true,
  });
  const totalDue = invoice.items.reduce((s, x) => s + x.qty * x.unitPrice, 0) - (invoice.discount || 0);
  const total = Math.round(totalDue * 1.1 * 100) / 100;
  if (i !== 11) await call('POST', `/api/invoices/${invoice.id}/payments`, { amount: i === 12 ? Math.round(total / 2) : total, method: i % 2 ? 'Card' : 'Cash', date: day(start + len).slice(0, 10) });
  i++;
}

// Currently out (one overdue), and upcoming reservations
const out1 = await call('POST', '/api/rentals', { carId: cars[0].id, customerId: customers[1].id, startDate: day(-2), endDate: day(3), deposit: 150, extras: [gps] });
await call('POST', `/api/rentals/${out1.id}/checkout`, { fuelOut: 'Full' });
const out2 = await call('POST', '/api/rentals', { carId: cars[3].id, customerId: customers[2].id, startDate: day(-4), endDate: day(-1, 18), deposit: 100 });
await call('POST', `/api/rentals/${out2.id}/checkout`, { fuelOut: '3/4' });
const out3 = await call('POST', '/api/rentals', { carId: cars[5].id, customerId: customers[4].id, startDate: day(-1), endDate: day(0, 17), deposit: 500 });
await call('POST', `/api/rentals/${out3.id}/checkout`, { fuelOut: 'Full' });
await call('POST', '/api/rentals', { carId: cars[1].id, customerId: customers[3].id, startDate: day(0, 15), endDate: day(4, 15), deposit: 100 });
await call('POST', '/api/rentals', { carId: cars[4].id, customerId: customers[0].id, startDate: day(2), endDate: day(9), deposit: 500, extras: [gps, seat] });
await call('POST', '/api/rentals', { carId: cars[2].id, customerId: customers[5].id, startDate: day(5), endDate: day(35), rateMode: 'monthly', monthlyRate: 1200, discount: 100, deposit: 500 });

// Maintenance
const maint = [
  [1, 'Oil change', -130, 'completed', 45, 'QuickLube'], [2, 'Tires', -95, 'completed', 420, 'TyrePro'], [4, 'General service', -70, 'completed', 180, 'Main dealer'],
  [6, 'Brakes', -40, 'completed', 260, 'City Garage'], [0, 'Oil change', -20, 'completed', 50, 'QuickLube'], [3, 'Body repair', -8, 'completed', 350, 'City Garage'],
  [6, 'Mechanical repair', 0, 'in_progress', 600, 'City Garage'], [1, 'General service', 6, 'scheduled', 0, 'Main dealer'],
];
for (const [c, type, d, status, cost, vendor] of maint) {
  await call('POST', '/api/maintenance', { carId: cars[c].id, type, date: date(d), status, cost, vendor, description: `${type} – routine` });
}

// Expenses
const exps = [
  ['Insurance', 2400, -160, null], ['Registration', 350, -150, 2], ['Rent', 1500, -150], ['Rent', 1500, -120], ['Rent', 1500, -90], ['Rent', 1500, -60], ['Rent', 1500, -30], ['Rent', 1500, -1],
  ['Salaries', 3200, -150], ['Salaries', 3200, -120], ['Salaries', 3200, -90], ['Salaries', 3200, -60], ['Salaries', 3200, -30], ['Salaries', 3200, -1],
  ['Cleaning', 120, -50, 0], ['Fuel', 60, -33, 5], ['Traffic fines', 90, -20, 4], ['Marketing', 400, -15], ['Utilities', 180, -5], ['Parking', 40, -3, 1],
];
for (const [category, amount, d, c] of exps) {
  await call('POST', '/api/expenses', { category, amount, date: date(d), carId: c == null ? '' : cars[c].id, description: category, paymentMethod: 'Bank transfer' });
}
const garage = await call('POST', '/api/vendors', { name: 'City Garage', category: 'Garage', contact: 'Nabil', phone: '71 111 070', address: 'Industrial road' });
const insurer = await call('POST', '/api/vendors', { name: 'Cedar Insurance', category: 'Insurance', phone: '71 111 071' });
await call('POST', '/api/payables', { person: 'Nabil', vendorId: garage.id, reason: 'Brake job on ABC-104', amount: 260, date: date(-12), dueDate: date(5) });
const salary = await call('POST', '/api/payables', { person: 'Layla Haddad', phone: '71 111 080', reason: 'Driver salary', amount: 800, date: date(-2), dueDate: date(3) });
await call('POST', `/api/payables/${salary.id}/payments`, { amount: 300, date: date(-1), method: 'Cash', note: 'Advance' });
await call('POST', '/api/payables', { person: 'Cedar Insurance', vendorId: insurer.id, reason: 'Fleet policy installment', amount: 2400, date: date(-20), dueDate: date(-2) });
console.log('Demo data created.');
