import { useEffect, useRef, useState } from 'preact/hooks';
import { displayDate, parseDate } from '../../shared/dates.js';

const DATE_HINT = 'Enter a valid date as DD/MM/YYYY';

function useDateText(value) {
  const [text, setText] = useState(displayDate(value));
  useEffect(() => { setText(displayDate(value)); }, [value]);
  return [text, setText];
}

function dateError(dateText, { required, min }) {
  if (!dateText) return required ? DATE_HINT : '';
  const date = parseDate(dateText);
  if (!date) return DATE_HINT;
  if (min && date < String(min).slice(0, 10)) return `Must be on or after ${displayDate(min)}`;
  return '';
}

export function DateInput({ value = '', onInput, min, required, 'aria-label': ariaLabel }) {
  const [text, setText] = useDateText(value);
  const input = useRef(null);
  const commit = (dateText) => {
    const message = dateError(dateText, { required, min });
    input.current?.setCustomValidity(message);
    if (message) return;
    onInput?.({ currentTarget: { value: dateText ? parseDate(dateText) : '' } });
  };
  useEffect(() => { input.current?.setCustomValidity(dateError(text, { required, min })); }, [min, required, text]);
  return <input ref={input} aria-label={ariaLabel || 'Date (DD/MM/YYYY)'} placeholder="DD/MM/YYYY" inputMode="numeric" required={required} value={text}
    onInput={(e) => { setText(e.currentTarget.value); commit(e.currentTarget.value); }} />;
}

// Stored values stay ISO. The typed date is always day/month/year, independent of the operating system.
export function DateTimeInput({ value = '', onInput, min, required }) {
  const [text, setText] = useDateText(value);
  const [time, setTime] = useState(value.slice(11, 16) || '09:00');
  const dateInput = useRef(null);
  useEffect(() => { setTime(value.slice(11, 16) || '09:00'); }, [value]);
  const validate = (dateText, clock) => {
    const dateMessage = dateError(dateText, { required, min: null });
    const date = parseDate(dateText);
    const next = date && clock && `${date}T${clock}`;
    const message = dateMessage || (next && min && next < min ? `Must be on or after ${displayDate(min)} ${min.slice(11, 16)}` : '');
    dateInput.current?.setCustomValidity(message);
    return message ? null : next;
  };
  useEffect(() => { validate(text, time); }, [min, text, time]);
  const update = (dateText, clock) => {
    const next = validate(dateText, clock);
    if (next) onInput?.({ currentTarget: { value: next } });
  };
  return <div class="datetime-input">
    <input ref={dateInput} aria-label="Date (DD/MM/YYYY)" placeholder="DD/MM/YYYY" inputMode="numeric" required={required} value={text}
      onInput={(e) => { setText(e.currentTarget.value); update(e.currentTarget.value, time); }} />
    <input aria-label="Time" type="time" required={required} value={time}
      onInput={(e) => { setTime(e.currentTarget.value); update(text, e.currentTarget.value); }} />
  </div>;
}
