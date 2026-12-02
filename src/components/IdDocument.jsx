import { useState } from 'preact/hooks';
import { api } from '../api.js';
import { toast } from '../store.js';
import { Card, Field } from './ui.jsx';
import { DateInput } from './DateTimeInput.jsx';
import { ID_TYPES, MAX_ID_BYTES, validateIdDocument } from '../../shared/id-document.js';

const LABELS = { name: 'Full name', idNumber: 'ID / passport number', nationality: 'Nationality', dateOfBirth: 'Date of birth', address: 'Address', licenseNumber: 'Driving license number', licenseExpiry: 'License expiry' };
const DATE_FIELDS = ['dateOfBirth', 'licenseExpiry'];

const blobToBase64 = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1]);
  reader.onerror = () => reject(new Error('Unable to read the file'));
  reader.readAsDataURL(blob);
});

/**
 * OCR needs larger text than a phone photo or screenshot of a card usually has. Scale the image so its
 * long side is at least 2000 px (capped at 3000), apply its EXIF orientation, flatten transparency onto
 * white and convert to grayscale. The stored attachment is not changed.
 */
async function prepareForOcr(doc) {
  try {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(doc.data), (c) => c.charCodeAt(0))], { type: doc.type }));
    const long = Math.max(bitmap.width, bitmap.height);
    const scale = Math.min(3000, Math.max(2000, long)) / long;
    const canvas = window.document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const p = pixels.data;
    for (let i = 0; i < p.length; i += 4) p[i] = p[i + 1] = p[i + 2] = Math.round(0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]);
    ctx.putImageData(pixels, 0, 0);
    const encode = (type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));
    let blob = await encode('image/png');
    if (!blob || blob.size > MAX_ID_BYTES) blob = await encode('image/jpeg', 0.92);
    if (!blob || blob.size > MAX_ID_BYTES) return doc;
    return { name: doc.name, type: blob.type, data: await blobToBase64(blob) };
  } catch {
    return doc; // The server can still read the original.
  }
}

export function IdDocument({ form, customer }) {
  const document = form ? form.v.idDocument : customer?.idDocument;
  const [busy, setBusy] = useState(false);
  const [candidates, setCandidates] = useState(null);
  const [text, setText] = useState('');
  const [preview, setPreview] = useState(null);
  const getDocument = async () => document?.data ? document : api.get(`/api/customers/${customer.id}/id-document`);
  const upload = async (e) => {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (!file) return;
    try {
      if (!ID_TYPES.includes(file.type) || file.size > MAX_ID_BYTES) throw new Error('Choose a JPG, PNG, WebP or PDF up to 5 MB');
      const data = await blobToBase64(file);
      form.set('idDocument', validateIdDocument({ name: file.name, type: file.type, data }));
      setCandidates(null); setText(''); setPreview(null);
    } catch (e) { toast(e.message, 'error'); }
  };
  const extract = async () => {
    setBusy(true);
    try {
      const result = await api.post('/api/id/extract', { document: await prepareForOcr(await getDocument()) });
      setCandidates(result.fields); setText(result.text);
      if (!Object.keys(result.fields).length) toast('No customer details could be read. Review the recognized text and enter the details manually.', 'error');
    } catch (e) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  };
  const view = async () => {
    try { setPreview(await getDocument()); } catch (e) { toast(e.message, 'error'); }
  };
  const download = () => {
    const bytes = Uint8Array.from(atob(preview.data), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: preview.type }));
    const a = window.document.createElement('a'); a.href = url; a.download = preview.name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  // The Arabic readings (nameArabic, addressArabic) are shown as hints, not applied to the form.
  const applicable = candidates ? Object.entries(candidates).filter(([key]) => LABELS[key]) : [];
  if (!form && !document) return null;
  return <Card title="ID document">
    {form && <Field label="Attach ID / passport" hint="JPG, PNG, WebP or PDF, up to 5 MB. Image extraction supports printed English and Arabic; review results before applying.">
      <input type="file" accept={ID_TYPES.join(',')} disabled={busy} onChange={upload} />
    </Field>}
    {document && <div class="toolbar">
      <span>{document.name}</span>
      <button type="button" class="btn sm" onClick={view}>View attachment</button>
      {form && document.type !== 'application/pdf' && <button type="button" class="btn sm" disabled={busy} onClick={extract}>{busy ? 'Reading ID…' : 'Extract customer details'}</button>}
      {form && <button type="button" class="btn sm ghost danger" disabled={busy} onClick={() => { form.set('idDocument', null); setCandidates(null); setPreview(null); setText(''); }}>Remove</button>}
    </div>}
    {form && document?.type === 'application/pdf' && <p class="muted sm">For automatic extraction, upload a clear image of the ID page.</p>}
    {preview && <div class="id-preview">
      {preview.type.startsWith('image/') && <img src={`data:${preview.type};base64,${preview.data}`} alt="Customer ID document" />}
      <button type="button" class="btn sm" onClick={download}>Download {preview.name}</button>
      <button type="button" class="btn sm ghost" onClick={() => setPreview(null)}>Hide</button>
    </div>}
    {candidates && <div>
      <p>Review extracted fields. Applying them replaces the corresponding values in the customer form.</p>
      <div class="grid g2">{applicable.map(([key, value]) => <Field label={LABELS[key]} hint={candidates[`${key}Arabic`] && <>Converted from Arabic: <bdi dir="rtl">{candidates[`${key}Arabic`]}</bdi>. Check the spelling.</>}>
        {DATE_FIELDS.includes(key)
          ? <DateInput value={value} onInput={(e) => setCandidates({ ...candidates, [key]: e.currentTarget.value })} />
          : <input value={value} onInput={(e) => setCandidates({ ...candidates, [key]: e.currentTarget.value })} />}
      </Field>)}</div>
      {!!applicable.length && <button type="button" class="btn" onClick={() => { form.setV((v) => ({ ...v, ...Object.fromEntries(applicable.filter(([, value]) => value)) })); setCandidates(null); toast('Extracted fields applied. Review and save the customer.'); }}>Apply reviewed fields</button>}
      <details><summary>Recognized text</summary><pre class="ocr-text">{text || 'No text recognized.'}</pre></details>
    </div>}
  </Card>;
}
