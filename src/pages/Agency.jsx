import { useState } from 'preact/hooks';
import { api, downloadAuth, token, setToken } from '../api.js';
import { data, act, isAdmin, toast, settings } from '../store.js';
import { PaidByField, PaidByNote } from './Staff.jsx';
import { PageHeader, Card, Badge, Search, Empty, FormModal, Field, Select, useForm, Modal, DateInput, Link } from '../components/ui.jsx';
import { fmtDate, matches, sortBy, daysUntil, moneyAmount, todayStr } from '../util.js';

const CATEGORIES = ['License', 'Insurance', 'Registration', 'Contract', 'Tax', 'Lease', 'Other'];

function readFiles(list) {
  return Promise.all([...list].map((file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, type: file.type || 'application/octet-stream', data: String(reader.result).split(',')[1] || '' });
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  })));
}

function expiryBadge(date) {
  const days = daysUntil(date);
  if (days == null) return null;
  if (days < 0) return <Badge status="overdue">expired</Badge>;
  if (days <= 30) return <Badge status="partial">expires in {days}d</Badge>;
  return null;
}

function sizeLabel(n) {
  if (!n) return '';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function Agency() {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [edit, setEdit] = useState(null);
  const [upload, setUpload] = useState(false);
  const [preview, setPreview] = useState(null);
  const docs = data.value.documents || [];
  const rows = sortBy(docs.filter((doc) => (!cat || doc.category === cat) && matches(doc, q, ['title', 'category', 'notes', 'fileName'])), (doc) => doc.createdAt, -1);
  const expiring = docs.filter((doc) => { const d = daysUntil(doc.expiresOn); return d != null && d <= 30; }).length;

  const openFile = async (doc) => {
    try { await downloadAuth(`/api/documents/${doc.id}/file`, doc.fileName || doc.title); }
    catch (e) { toast(e.message, 'error'); }
  };
  const viewFile = async (doc) => {
    try {
      const res = await fetch(`/api/documents/${doc.id}/file`, { headers: token.value ? { Authorization: `Bearer ${token.value}` } : {} });
      if (res.status === 401) { setToken(''); throw new Error('Please sign in'); }
      if (!res.ok) throw new Error('Could not open the document');
      const blob = await res.blob();
      if (preview?.url) URL.revokeObjectURL(preview.url);
      setPreview({ title: doc.title, url: URL.createObjectURL(blob), mime: blob.type || doc.mime || '', name: doc.fileName || '' });
    } catch (e) { toast(e.message, 'error'); }
  };
  const closePreview = () => {
    if (preview?.url) URL.revokeObjectURL(preview.url);
    setPreview(null);
  };

  return (
    <>
      <PageHeader title="Agency" sub="Licenses, insurance, contracts and other papers for the office">
        <button class="btn primary" onClick={() => setUpload(true)}>+ Add document</button>
      </PageHeader>
      <div class="stats">
        <div class="stat"><span class="stat-label">On file</span><strong class="stat-value">{docs.length}</strong><span class="stat-sub">PDF and images, up to 8 MB each</span></div>
        <div class="stat"><span class="stat-label">Price paid</span><strong class="stat-value">{[docs.some((d) => d.currency !== 'LBP' && +d.cost) && moneyAmount(docs.filter((d) => d.currency !== 'LBP').reduce((s, d) => s + (+d.cost || 0), 0), 'USD'), docs.some((d) => d.currency === 'LBP' && +d.cost) && moneyAmount(docs.filter((d) => d.currency === 'LBP').reduce((s, d) => s + (+d.cost || 0), 0), 'LBP')].filter(Boolean).join(' · ') || moneyAmount(0, 'USD')}</strong><span class="stat-sub">Included with expenses</span></div>
        <div class={`stat ${expiring ? 'neg' : ''}`}><span class="stat-label">Need attention</span><strong class="stat-value">{expiring}</strong><span class="stat-sub">Expired or due within 30 days</span></div>
      </div>
      <div class="toolbar">
        <Select options={CATEGORIES} placeholder="All types" value={cat} onChange={(e) => setCat(e.currentTarget.value)} />
        <span class="grow" />
        <Search value={q} onInput={setQ} placeholder="Title, notes…" />
      </div>
      <Card flush>
        {rows.length ? (
          <div class="table-wrap"><table>
            <thead><tr><th>Document</th><th>Type</th><th>Expires</th><th class="r">Price paid</th><th>Added</th><th></th></tr></thead>
            <tbody>{rows.map((doc) => (
              <tr class="clickable" onClick={(e) => !e.target.closest('a') && setEdit(doc)}>
                <td>
                  <strong>{doc.title}</strong>
                  <div class="muted sm">{doc.fileName}{doc.size ? ` · ${sizeLabel(doc.size)}` : ''}{doc.notes ? ` · ${doc.notes}` : ''}</div>
                </td>
                <td>{doc.category || 'Other'}</td>
                <td>{fmtDate(doc.expiresOn)} {expiryBadge(doc.expiresOn)}</td>
                <td class="r">{+doc.cost ? moneyAmount(doc.cost, doc.currency) : '—'}<PaidByNote row={doc} /></td>
                <td>{fmtDate(doc.createdAt)}<div class="muted sm">{doc.createdBy}</div></td>
                <td class="r nowrap">
                  <button class="btn sm" onClick={(e) => { e.stopPropagation(); viewFile(doc); }}>View</button>
                  <button class="btn sm" onClick={(e) => { e.stopPropagation(); openFile(doc); }}>Download</button>
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <Empty>No documents yet. Upload a license, insurance policy or contract to keep it with the office records.</Empty>}
      </Card>
      {upload && <UploadForm onClose={() => setUpload(false)} />}
      {edit && <EditForm doc={edit} onClose={() => setEdit(null)} onDownload={() => openFile(edit)} onView={() => viewFile(edit)} />}
      {preview && <Preview doc={preview} onClose={closePreview} />}
    </>
  );
}

function PriceFields({ f }) {
  return (
    <>
      <Field label="Price paid" hint="What the office paid for this paper. It is added to expenses.">
        <div class="money-line">
          <input type="number" min="0" step={f.v.currency === 'LBP' ? '1' : '0.01'} {...f.bind('cost')} />
          <Select aria-label="Price currency" options={[{ value: 'USD', label: 'US$' }, { value: 'LBP', label: 'L.L' }]} {...f.bind('currency')} />
        </div>
      </Field>
      <Field label="Paid on"><DateInput {...f.bind('costDate')} /></Field>
      <PaidByField f={f} />
    </>
  );
}

function UploadForm({ onClose }) {
  const f = useForm({ category: 'License', title: '', notes: '', expiresOn: '', cost: '', currency: 'USD', costDate: todayStr(), paidBy: '' });
  const [files, setFiles] = useState([]);
  const [over, setOver] = useState(false);
  const add = (list) => setFiles((cur) => [...cur, ...list].slice(0, 12));
  const save = async () => {
    if (!files.length) return toast('Choose at least one file', 'error');
    const encoded = await readFiles(files);
    const ok = await act(async () => {
      let last;
      for (const file of encoded) {
        last = await api.post('/api/documents', {
          title: files.length === 1 && f.v.title.trim() ? f.v.title.trim() : file.name.replace(/\.[^.]+$/, ''),
          category: f.v.category, notes: f.v.notes, expiresOn: f.v.expiresOn,
          cost: files.length === 1 ? f.v.cost : '', currency: f.v.currency, costDate: f.v.costDate, paidBy: files.length === 1 ? f.v.paidBy : '', file,
        });
      }
      return last;
    }, files.length === 1 ? 'Document saved' : `${files.length} documents saved`);
    if (ok) onClose();
  };
  return (
    <FormModal title="Add document" onClose={onClose} onSubmit={save} submitLabel={files.length > 1 ? `Upload ${files.length} files` : 'Add document'}>
      <div class="grid g2">
        <Field label="Type"><Select options={CATEGORIES} {...f.bind('category')} /></Field>
        <Field label="Expires"><DateInput {...f.bind('expiresOn')} /></Field>
        <PriceFields f={f} />
        <Field label="Title" span="2" hint="Used when you upload a single file. Several files keep their own names, and the price is left for you to set on each one."><input {...f.bind('title')} placeholder="Trade license 2026" /></Field>
        <Field label="Notes" span="2"><textarea rows="2" {...f.bind('notes')} /></Field>
      </div>
      <label class={`drop ${over ? 'over' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}>
        <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" multiple onChange={(e) => { add(e.currentTarget.files); e.currentTarget.value = ''; }} />
        <strong>Drop files here, or click to browse</strong>
        <span class="muted sm">PDF, JPG, PNG or WebP · 8 MB each</span>
      </label>
      {!!files.length && (
        <ul class="file-list">
          {files.map((file, i) => (
            <li>
              <span>{file.name}</span>
              <button type="button" class="icon-btn" aria-label="Remove" onClick={() => setFiles(files.filter((_, j) => j !== i))}>✕</button>
            </li>
          ))}
        </ul>
      )}
    </FormModal>
  );
}

function canPreview(mime, name) {
  const kind = `${mime} ${name}`.toLowerCase();
  return kind.includes('pdf') || kind.includes('image') || /\.(pdf|png|jpe?g|webp)$/.test(kind);
}

function Preview({ doc, onClose }) {
  const image = /^image\//.test(doc.mime) || /\.(png|jpe?g|webp)$/i.test(doc.name);
  return (
    <Modal title={doc.title} onClose={onClose} size="xl" footer={<button class="btn" onClick={onClose}>Close</button>}>
      {image
        ? <img class="doc-image" src={doc.url} alt={doc.title} />
        : canPreview(doc.mime, doc.name)
          ? <iframe class="doc-frame" src={doc.url} title={doc.title} />
          : <p>This file cannot be shown here. Use Download to open it.</p>}
    </Modal>
  );
}

function EditForm({ doc, onClose, onDownload, onView }) {
  const live = (data.value.documents || []).find((d) => d.id === doc.id) || doc;
  const f = useForm({ title: live.title, category: live.category || 'Other', notes: live.notes || '', expiresOn: live.expiresOn || '', cost: live.cost ?? '', currency: live.currency || 'USD', costDate: live.costDate || '', paidBy: live.paidBy || '' });
  const save = async () => {
    if (await act(() => api.put(`/api/documents/${live.id}`, f.v), 'Document updated')) onClose();
  };
  const remove = async () => {
    if (confirm(`Delete ${live.title}?`) && (await act(() => api.del(`/api/documents/${live.id}`), 'Document deleted'))) onClose();
  };
  return (
    <FormModal title="Document details" onClose={onClose} onSubmit={save} submitLabel="Save"
      extraButtons={<>
        <button type="button" class="btn" onClick={onView}>View</button>
        <button type="button" class="btn" onClick={onDownload}>Download</button>
        {isAdmin.value && <button type="button" class="btn ghost danger" onClick={remove}>Delete</button>}
      </>}>
      <p class="muted sm">{live.fileName} · {sizeLabel(live.size)} · added by {live.createdBy}</p>
      <div class="grid g2">
        <Field label="Title *" span="2"><input required {...f.bind('title')} /></Field>
        <Field label="Type"><Select options={CATEGORIES} {...f.bind('category')} /></Field>
        <Field label="Expires"><DateInput {...f.bind('expiresOn')} /></Field>
        <PriceFields f={f} />
        <Field label="Notes" span="2"><textarea rows="3" {...f.bind('notes')} /></Field>
      </div>
    </FormModal>
  );
}
