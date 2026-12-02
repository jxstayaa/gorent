// A printable statement of one week or month for a staff member: what he collected from customers
// (by customer) and what he paid from his own pocket (by type and category).

import { useEffect } from 'preact/hooks';
import { byId, settings } from '../store.js';
import { Modal, Link, Badge } from './ui.jsx';
import { fmtDate, fmtDateTime, money } from '../util.js';
import { periodStatement, missingDetails, collectionFlags } from '../../shared/staff.js';

const KIND_LABEL = { maintenance: 'Maintenance', expense: 'Expenses', agency: 'Agency papers' };

export function printStaffReport() {
  document.body.classList.add('printing-staff');
  const done = () => {
    document.body.classList.remove('printing-staff');
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  window.print();
}

/**
 * `all` = every row of the person: { collected, paid } (unfiltered).
 * `show` formats a {USD, LBP} total and `showOne` a single amount, in the page's currency mode.
 */
export function StaffPeriodReport({ person, title, from, to, all, show, showOne, rateNote, onClose }) {
  useEffect(() => () => document.body.classList.remove('printing-staff'), []);
  const st = periodStatement(all, from, to);
  const plate = (id) => byId('cars', id)?.plate || '';
  const customer = (id) => byId('customers', id)?.name || 'No customer';
  const n = (rows, one, many) => `${rows.length} ${rows.length === 1 ? one : many}`;
  const company = settings.value.company?.name || '';

  return (
    <Modal title={`${person} · ${title}`} onClose={onClose} size="xl"
      footer={<><span class="muted sm">{rateNote}</span><span class="grow" /><button class="btn" onClick={printStaffReport}>Print / PDF</button><button class="btn primary" onClick={onClose}>Close</button></>}>
      <div class="staff-report">
        <div class="sr-head">
          <div><strong>{person}</strong> · collected and paid<div class="muted sm">{company}</div></div>
          <div class="r">{fmtDate(from)} – {fmtDate(to)}{rateNote && <div class="muted sm">{rateNote}</div>}</div>
        </div>

        <table class="sr-sum"><tbody>
          <tr><td>Collected from customers <span class="muted sm">({n(st.rows.collected, 'payment', 'payments')})</span></td><td class="r"><strong>{show(st.totals.collected)}</strong></td></tr>
          <tr><td>Paid from his own pocket <span class="muted sm">({n(st.rows.paid, 'item', 'items')})</span></td><td class="r"><strong>{show(st.totals.paid)}</strong></td></tr>
        </tbody></table>

        <h3>What he collected · {show(st.totals.collected)}</h3>
        {st.byCustomer.length ? (
          <table class="sr-table">
            <thead><tr><th>Collected at</th><th>Rental / invoice</th><th>Car</th><th>Method</th><th>Entered</th><th class="r">Amount</th></tr></thead>
            {st.byCustomer.map((g) => (
              <tbody>
                <tr class="sr-group"><td colSpan="5">{g.customerId ? <Link href={`/customers/${g.customerId}`}>{customer(g.customerId)}</Link> : customer(null)} <span class="muted sm">· {n(g.rows, 'payment', 'payments')}</span></td><td class="r">{show(g.total)}</td></tr>
                {g.rows.map((r) => {
                  const flags = collectionFlags(r);
                  return (
                    <tr>
                      <td class="nowrap">{fmtDateTime(r.collectedAt)}</td>
                      <td>{r.rentalId ? <Link href={`/rentals/${r.rentalId}`}>{r.rentalNumber}</Link> : '—'} <span class="muted sm">{r.invoiceNumber}</span></td>
                      <td>{plate(r.carId) || '—'}</td>
                      <td>{r.method || '—'}{r.reference && <span class="muted sm"> · {r.reference}</span>}</td>
                      <td class="nowrap">{fmtDateTime(r.enteredAt)}{r.enteredBy && <span class="muted sm"> · {r.enteredBy}</span>}{!!flags.length && <div><Badge status="partial">{flags.join(', ')}</Badge></div>}</td>
                      <td class="r nowrap">{money(r.amount)}</td>
                    </tr>
                  );
                })}
              </tbody>
            ))}
          </table>
        ) : <p class="muted">Nothing collected in this period.</p>}

        <h3>What he paid from his pocket · {show(st.totals.paid)}</h3>
        {st.byCategory.length ? (
          <table class="sr-table">
            <thead><tr><th>Date</th><th>What</th><th>Car</th><th>Vendor / receipt</th><th class="r">Amount</th></tr></thead>
            {st.byCategory.map((g) => (
              <tbody>
                <tr class="sr-group"><td colSpan="4">{KIND_LABEL[g.kind]}{g.category && ` · ${g.category}`} <span class="muted sm">· {n(g.rows, 'item', 'items')}</span></td><td class="r">{show(g.total)}</td></tr>
                {g.rows.map((r) => {
                  const missing = missingDetails(r);
                  return (
                    <tr>
                      <td class="nowrap">{fmtDate(r.date)}</td>
                      <td>{r.what || '—'}{r.mileage ? <span class="muted sm"> · {Math.round(r.mileage)} km</span> : null}</td>
                      <td>{r.kind === 'agency' ? '' : plate(r.carId) || 'General'}</td>
                      <td>{r.vendor || (r.kind === 'agency' ? '' : '—')}{r.reference && <span class="muted sm"> · {r.reference}</span>}{!!missing.length && <div><Badge status="partial">{missing.join(', ')}</Badge></div>}</td>
                      <td class="r nowrap">{showOne(r.amount, r.currency)}</td>
                    </tr>
                  );
                })}
              </tbody>
            ))}
          </table>
        ) : <p class="muted">Nothing paid in this period.</p>}
      </div>
    </Modal>
  );
}
