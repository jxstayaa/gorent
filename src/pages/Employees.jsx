import { useState } from 'preact/hooks';
import { api } from '../api.js';
import { data, act, isAdmin } from '../store.js';
import { PageHeader, Card, Empty, FormModal, Field, useForm, Link } from '../components/ui.jsx';
import { fmtDate } from '../util.js';
import { staffPayments, staffCollections, paymentTotals } from '../../shared/staff.js';
import { bothCurrencies } from './Staff.jsx';

/** Add or edit an employee (admins only). */
function EmployeeForm({ item, onClose }) {
  const f = useForm(item ? { name: item.name, phone: item.phone || '', notes: item.notes || '' } : { name: '', phone: '', notes: '' });
  const save = async () => {
    const ok = await act(() => (item ? api.put(`/api/employees/${item.id}`, f.v) : api.post('/api/employees', f.v)), item ? 'Employee saved' : 'Employee added');
    if (ok) onClose();
  };
  return (
    <FormModal title={item ? `Edit ${item.name}` : 'Add employee'} onClose={onClose} onSubmit={save} submitLabel={item ? 'Save' : 'Add employee'}>
      <div class="grid g2">
        <Field label="Name *" hint={item ? 'Cannot be changed once they have payments recorded' : 'Shown under “Paid by” and “Collected by”'}><input required autofocus {...f.bind('name')} /></Field>
        <Field label="Phone"><input {...f.bind('phone')} /></Field>
        <Field label="Notes" span="2"><input {...f.bind('notes')} /></Field>
      </div>
    </FormModal>
  );
}

/** Everyone who collects from customers and pays from their own pocket, with what is still open for each. */
export function Employees() {
  const [edit, setEdit] = useState(null);
  const d = data.value;
  const rows = (d.employees || []).map((e) => {
    const paid = staffPayments(e.name, d).paid.filter((r) => !r.settledId);
    const collected = staffCollections(e.name, d).filter((r) => !r.settledId);
    const last = (d.staffSettlements || []).filter((st) => st.person === e.name).sort((a, b) => b.closedAt.localeCompare(a.closedAt))[0];
    return { e, paid: paymentTotals(paid), collected: paymentTotals(collected), last };
  });
  const remove = (e) => confirm(`Remove ${e.name}?`) && act(() => api.del(`/api/employees/${e.id}`), `${e.name} removed`);
  return (
    <>
      <PageHeader title="Employees" sub="People who collect money from customers and pay for the company from their own pocket. Open = since their account was last closed.">
        {isAdmin.value && <button class="btn primary" onClick={() => setEdit({})}>+ Add employee</button>}
      </PageHeader>
      <Card flush>
        {rows.length ? (
          <div class="table-wrap"><table>
            <thead><tr><th>Name</th><th>Phone</th><th class="r">Collected (open)</th><th class="r">Paid from pocket (open)</th><th>Last closed</th><th /></tr></thead>
            <tbody>{rows.map(({ e, paid, collected, last }) => (
              <tr>
                <td><Link href={`/employees/${encodeURIComponent(e.name)}`}><strong>{e.name}</strong></Link>{e.notes && <div class="muted sm">{e.notes}</div>}</td>
                <td>{e.phone || <span class="muted">—</span>}</td>
                <td class="r nowrap">{bothCurrencies(collected.total)}<div class="muted sm">{collected.count} payment{collected.count === 1 ? '' : 's'}</div></td>
                <td class="r nowrap">{bothCurrencies(paid.total)}<div class="muted sm">{paid.count} item{paid.count === 1 ? '' : 's'}</div></td>
                <td class="nowrap">{last ? fmtDate(last.closedAt) : <span class="muted">Never</span>}</td>
                <td class="r nowrap">
                  <Link class="btn sm" href={`/employees/${encodeURIComponent(e.name)}`}>Open</Link>
                  {isAdmin.value && <button class="btn sm ghost" onClick={() => setEdit(e)}>Edit</button>}
                  {isAdmin.value && <button class="btn sm ghost danger" onClick={() => remove(e)}>Remove</button>}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <Empty>No employees yet.{isAdmin.value ? ' Use “+ Add employee” to add one.' : ' An admin can add them.'}</Empty>}
      </Card>
      {edit && <EmployeeForm item={edit.id ? edit : null} onClose={() => setEdit(null)} />}
    </>
  );
}
