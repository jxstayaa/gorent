import { useEffect, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { createPortal } from 'preact/compat';
import { toasts } from '../store.js';
import { DateInput } from './DateTimeInput.jsx';

export { DateInput };

// ---------------------------------------------------------------- routing (hash based)

const currentHash = () => location.hash.slice(1) || '/';
export const path = signal(currentHash());
addEventListener('hashchange', () => { path.value = currentHash(); window.scrollTo(0, 0); });
export const go = (p) => { location.hash = p; };

export function Link({ href, children, ...rest }) {
  return <a href={'#' + href} {...rest}>{children}</a>;
}

// ---------------------------------------------------------------- forms

/** Small form-state helper: bind('field') wires an input to the form values. */
export function useForm(initial) {
  const [v, setV] = useState(initial);
  const set = (k, val) => setV((s) => ({ ...s, [k]: val }));
  const bind = (k, type) => {
    if (type === 'checkbox') return { checked: !!v[k], onChange: (e) => set(k, e.currentTarget.checked) };
    return { value: v[k] ?? '', onInput: (e) => set(k, e.currentTarget.value) };
  };
  return { v, set, setV, bind };
}

export function Field({ label, hint, children, span }) {
  return (
    <label class={`field ${span ? 'span-' + span : ''}`}>
      <span class="field-label">{label}</span>
      {children}
      {hint && <span class="field-hint">{hint}</span>}
    </label>
  );
}

export function Select({ options, placeholder, ...rest }) {
  return (
    <select {...rest}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => (typeof o === 'string' ? <option value={o}>{o}</option> : <option value={o.value} disabled={o.disabled}>{o.label}</option>))}
    </select>
  );
}

// ---------------------------------------------------------------- layout bits

export function Modal({ title, onClose, children, footer, size }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose?.();
    addEventListener('keydown', onKey);
    document.body.classList.add('modal-open');
    return () => { removeEventListener('keydown', onKey); document.body.classList.remove('modal-open'); };
  }, []);
  return createPortal(
    <div class="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div class={`modal ${size || ''}`} role="dialog" aria-modal="true">
        <header class="modal-head">
          <h2>{title}</h2>
          {onClose && <button class="icon-btn" onClick={onClose} aria-label="Close">✕</button>}
        </header>
        <div class="modal-body">{children}</div>
        {footer && <footer class="modal-foot">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

/** Modal whose body is a form; submits on Enter and shows a busy state. */
export function FormModal({ title, onClose, onSubmit, submitLabel = 'Save', children, size, extraButtons }) {
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try { await onSubmit(); } finally { setBusy(false); }
  };
  return (
    <Modal title={title} onClose={onClose} size={size}>
      <form onSubmit={submit}>
        {children}
        <div class="form-actions">
          {extraButtons}
          <span class="grow" />
          {onClose && <button type="button" class="btn ghost" onClick={onClose}>Cancel</button>}
          <button class="btn primary" disabled={busy}>{busy ? 'Saving…' : submitLabel}</button>
        </div>
      </form>
    </Modal>
  );
}

export function PageHeader({ title, sub, children }) {
  return (
    <div class="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p class="muted">{sub}</p>}
      </div>
      <div class="page-actions">{children}</div>
    </div>
  );
}

export function Card({ title, actions, children, class: cls = '', flush }) {
  // "Payments (3)" shows the number as a small badge
  const m = typeof title === 'string' && title.match(/^(.*\S)\s+\((\d+)\)$/);
  return (
    <section class={`card ${flush ? 'flush' : ''} ${cls}`}>
      {(title || actions) && (
        <header class="card-head">
          <h3>{m ? <>{m[1]}<span class="count">{m[2]}</span></> : title}</h3>
          <div class="card-actions">{actions}</div>
        </header>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, sub, tone, href }) {
  const body = (
    <>
      <span class="stat-label">{label}</span>
      <strong class="stat-value">{value}</strong>
      {sub && <span class="stat-sub">{sub}</span>}
    </>
  );
  return href ? <a class={`stat ${tone || ''}`} href={'#' + href}>{body}</a> : <div class={`stat ${tone || ''}`}>{body}</div>;
}

const TONES = {
  available: 'green', paid: 'green', completed: 'green', active: 'blue', rented: 'blue', in_progress: 'amber',
  reserved: 'violet', scheduled: 'violet', maintenance: 'amber', partial: 'amber', unpaid: 'red', open: 'red', overdue: 'red',
  out_of_service: 'gray', cancelled: 'gray', void: 'gray', admin: 'violet', staff: 'gray', blacklisted: 'red',
};
export const statusLabel = (s) => String(s || '').replace(/_/g, ' ');
export function Badge({ status, children }) {
  return <span class={`badge ${TONES[status] || 'gray'}`}>{children || statusLabel(status)}</span>;
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div class="tabs" role="tablist">
      {tabs.map((t) => (
        <button role="tab" class={value === t.value ? 'active' : ''} onClick={() => onChange(t.value)}>
          {t.label}{t.count != null && <span class="tab-count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Search({ value, onInput, placeholder = 'Search…' }) {
  return <input class="search" type="search" placeholder={placeholder} value={value} onInput={(e) => onInput(e.currentTarget.value)} />;
}

export function Empty({ children = 'Nothing here yet.' }) {
  return <div class="empty">{children}</div>;
}

export function Toasts() {
  return (
    <div class="toasts" aria-live="polite">
      {toasts.value.map((t) => <div class={`toast ${t.type}`}>{t.message}</div>)}
    </div>
  );
}

/** Table where each row navigates somewhere when clicked. */
export function RowLink({ href, children }) {
  return <tr class="clickable" onClick={(e) => { if (!e.target.closest('a,button,input,select')) go(href); }}>{children}</tr>;
}

export function DateRange({ from, to, onChange }) {
  const presets = [
    ['This month', () => { const d = new Date(); return [ymd(new Date(d.getFullYear(), d.getMonth(), 1)), ymd(new Date(d.getFullYear(), d.getMonth() + 1, 0))]; }],
    ['Last month', () => { const d = new Date(); return [ymd(new Date(d.getFullYear(), d.getMonth() - 1, 1)), ymd(new Date(d.getFullYear(), d.getMonth(), 0))]; }],
    ['This year', () => { const y = new Date().getFullYear(); return [`${y}-01-01`, `${y}-12-31`]; }],
    ['All time', () => ['', '']],
  ];
  return (
    <div class="date-range">
      <DateInput value={from} onInput={(e) => onChange(e.currentTarget.value, to)} aria-label="From" />
      <span class="muted">→</span>
      <DateInput value={to} onInput={(e) => onChange(from, e.currentTarget.value)} aria-label="To" />
      <div class="chips">
        {presets.map(([label, fn]) => {
          const [a, b] = fn();
          const active = a === (from || '') && b === (to || '');
          return <button type="button" class={`chip ${active ? 'active' : ''}`} aria-pressed={active} onClick={() => onChange(a, b)}>{label}</button>;
        })}
      </div>
    </div>
  );
}
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function monthRange() {
  const d = new Date();
  return [ymd(new Date(d.getFullYear(), d.getMonth(), 1)), ymd(new Date(d.getFullYear(), d.getMonth() + 1, 0))];
}
