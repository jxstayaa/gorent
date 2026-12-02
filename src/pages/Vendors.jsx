import { useState } from 'preact/hooks';
import { api } from '../api.js';
import { data, act, isAdmin } from '../store.js';
import { PageHeader, Card, Search, Empty, FormModal, Field, Select, useForm } from '../components/ui.jsx';
import { matches, sortBy } from '../util.js';

export const VENDOR_CATEGORIES = ['Garage', 'Parts', 'Tires', 'Body shop', 'Insurance', 'Fuel', 'Cleaning', 'Dealer', 'Other'];

export function Vendors() {
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState(null);
  const rows = sortBy((data.value.vendors || []).filter((v) => matches(v, q, ['name', 'contact', 'phone', 'email', 'category', 'notes'])), (v) => v.name.toLowerCase());
  return (
    <>
      <PageHeader title="Vendors" sub="Garages, suppliers and anyone else the business buys from">
        <button class="btn primary" onClick={() => setEdit({})}>+ Add vendor</button>
      </PageHeader>
      <div class="stats">
        <div class="stat"><span class="stat-label">Vendors</span><strong class="stat-value">{(data.value.vendors || []).length}</strong></div>
      </div>
      <div class="toolbar"><span class="grow" /><Search value={q} onInput={setQ} placeholder="Name, phone, category…" /></div>
      <Card flush>
        {rows.length ? (
          <div class="table-wrap"><table>
            <thead><tr><th>Name</th><th>Category</th><th>Contact</th></tr></thead>
            <tbody>{rows.map((v) => (
              <tr class="clickable" onClick={() => setEdit(v)}>
                <td><strong>{v.name}</strong>{v.address && <div class="muted sm">{v.address}</div>}</td>
                <td>{v.category || '—'}</td>
                <td>{v.contact || v.phone || '—'}{v.phone && v.contact && <div class="muted sm">{v.phone}</div>}{v.email && <div class="muted sm">{v.email}</div>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <Empty>No vendors yet. Add the garage, the insurer, or a parts shop so bills can be tied to them.</Empty>}
      </Card>
      {edit && <VendorForm item={edit.id ? edit : null} onClose={() => setEdit(null)} />}
    </>
  );
}

function VendorForm({ item, onClose }) {
  const f = useForm(item ? { ...item } : { category: 'Garage' });
  const save = async () => {
    if (await act(() => (item ? api.put(`/api/vendors/${item.id}`, f.v) : api.post('/api/vendors', f.v)), item ? 'Vendor updated' : 'Vendor added')) onClose();
  };
  const remove = async () => {
    if (confirm(`Delete ${item.name}?`) && (await act(() => api.del(`/api/vendors/${item.id}`), 'Vendor deleted'))) onClose();
  };
  return (
    <FormModal title={item ? item.name : 'New vendor'} onClose={onClose} onSubmit={save}
      extraButtons={item && isAdmin.value && <button type="button" class="btn ghost danger" onClick={remove}>Delete</button>}>
      <div class="grid g2">
        <Field label="Name *" span="2"><input required {...f.bind('name')} /></Field>
        <Field label="Category"><Select options={VENDOR_CATEGORIES} {...f.bind('category')} /></Field>
        <Field label="Contact person"><input {...f.bind('contact')} /></Field>
        <Field label="Phone"><input {...f.bind('phone')} /></Field>
        <Field label="Email"><input type="email" {...f.bind('email')} /></Field>
        <Field label="Address" span="2"><input {...f.bind('address')} /></Field>
        <Field label="Notes" span="2"><textarea rows="2" {...f.bind('notes')} /></Field>
      </div>
    </FormModal>
  );
}
