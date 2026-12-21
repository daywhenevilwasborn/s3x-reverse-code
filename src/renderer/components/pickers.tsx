import { useEffectEvent, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { cx } from '../lib/cx';
import { swapIn } from '../lib/swap';
import { useChanged } from '../lib/use-changed';
import { uiLocale } from '@renderer/i18n/language';

/**
 * The app's own dropdowns and pickers. The native ones open a list, a calendar or a colour box drawn by
 * Windows, the one thing in REVERSE outside its look. These open a panel of the app's own (in the chrome skin cut from
 * The owner's sheets: the list with thorns and stars, the calendar, the time list and the colour rings with crescent
 * claws) under the field, or over it when there is no room below.
 *
 * Focus stays on the field: arrows move through the list or the days, Enter takes, Esc closes; a click elsewhere or
 * a resize closes too. A scroll outside the panel moves it with its field (focusing a field half out of view scrolls
 * its box: closing on that shut the panel the moment it opened), and closes it once the field is out of sight.
 */

export interface Option<T extends string> {
  value: T;
  label: string;
}

// a press inside a panel keeps the focus on its field (a text field inside the panel still takes it)
const stop = (e: { target: EventTarget; preventDefault(): void }) => {
  if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) e.preventDefault();
};

function Popover({ anchor, onClose, className, children, minWidth = 0 }: { anchor: RefObject<HTMLElement | null>; onClose: () => void; className: string; children: ReactNode; minWidth?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useEffectEvent(onClose);
  const [pos, setPos] = useState<{ left: number; top: number; width: number; maxH: number; up: boolean } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.current?.getBoundingClientRect();
      const el = box.current;
      if (!a || !el) return;
      const width = Math.max(a.width, minWidth);
      const h = el.scrollHeight;
      const below = window.innerHeight - a.bottom - 12;
      const above = a.top - 12;
      const up = h > below && above > below;
      const maxH = Math.max(140, up ? above : below);
      const left = Math.min(Math.max(8, a.left), window.innerWidth - width - 8);
      const top = up ? a.top - Math.min(h, maxH) - 6 : a.bottom + 6;
      setPos({ left, top, width, maxH, up });
    };
    place();
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (box.current?.contains(t) || anchor.current?.contains(t)) return;
      close();
    };
    let frame = 0;
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && box.current?.contains(e.target)) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const a = anchor.current?.getBoundingClientRect();
        if (!a || a.bottom < 0 || a.top > window.innerHeight) close();
        else place();
      });
    };
    const onResize = () => close();
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [anchor, minWidth]);
  const style: CSSProperties = pos ? { left: pos.left, top: pos.top, minWidth: pos.width, maxHeight: pos.maxH } : { left: 0, top: 0, visibility: 'hidden' };
  return createPortal(
    <div ref={box} className={cx('pop', className, pos?.up && 'pop--up')} style={style} onMouseDown={stop}>
      {children}
    </div>,
    document.body,
  );
}

/** Type-ahead: letters typed within 0.7 s look for the next option that starts with them. */
function useTypeahead(labels: readonly string[]) {
  const typed = useRef({ text: '', at: 0 });
  return (key: string, from: number): number => {
    const now = Date.now();
    typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : '') + key.toLowerCase(), at: now };
    const n = labels.length;
    for (let k = 1; k <= n; k++) {
      const i = (from + (typed.current.text.length > 1 ? k - 1 : k)) % n;
      if (labels[i]!.toLowerCase().startsWith(typed.current.text)) return i;
    }
    return from;
  };
}

export function Select<T extends string>({
  value,
  options,
  onChange,
  className,
  disabled,
  style,
  title,
  id,
  'aria-label': ariaLabel,
}: {
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
  className?: string;
  disabled?: boolean;
  style?: CSSProperties;
  title?: string;
  id?: string;
  'aria-label'?: string;
}) {
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const chosen = options.findIndex((o) => o.value === value);
  const seek = useTypeahead(options.map((o) => o.label));
  const show = () => {
    setActive(chosen >= 0 ? chosen : 0);
    setOpen(true);
  };
  const close = (focus = true) => {
    setOpen(false);
    if (focus) btn.current?.focus();
  };
  const pick = (i: number) => {
    const o = options[i];
    if (o && o.value !== value) onChange(o.value);
    close();
  };
  useLayoutEffect(() => {
    if (open && active >= 0) list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);
  const onKey = (e: KeyboardEvent) => {
    const n = options.length;
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        show();
      }
      return;
    }
    const to = (i: number) => {
      e.preventDefault();
      setActive(Math.max(0, Math.min(n - 1, i)));
    };
    if (e.key === 'ArrowDown') to(active + 1);
    else if (e.key === 'ArrowUp') to(active - 1);
    else if (e.key === 'PageDown') to(active + 8);
    else if (e.key === 'PageUp') to(active - 8);
    else if (e.key === 'Home') to(0);
    else if (e.key === 'End') to(n - 1);
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(active);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') close(false);
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) to(seek(e.key, Math.max(0, active)));
  };
  return (
    <>
      <button
        ref={btn}
        type="button"
        id={id}
        className={cx('select', 'select--menu', open && 'is-open', className)}
        style={style}
        disabled={disabled}
        title={title}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${uid}-list` : undefined}
        aria-activedescendant={open && active >= 0 ? `${uid}-${active}` : undefined}
        onClick={() => (open ? close() : show())}
        onKeyDown={onKey}
      >
        <span className="select__label">{options[chosen]?.label ?? ''}</span>
      </button>
      {open && (
        <Popover anchor={btn} onClose={() => close(false)} className="pop--list">
          <div ref={list} id={`${uid}-list`} role="listbox" className="picklist">
            {options.map((o, i) => (
              <div
                key={o.value}
                id={`${uid}-${i}`}
                data-i={i}
                role="option"
                aria-selected={i === chosen}
                className={cx('picklist__row', i === active && 'is-active', i === chosen && 'is-chosen')}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(i)}
              >
                {o.label}
              </div>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
}

// ------------------------------------------------------------------------------------------------ dates and times

const pad = (n: number) => String(n).padStart(2, '0');
export const dayKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function parseDay(v: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v ?? '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const monthOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);
const addMonths = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth() + n, 1);
const today = () => {
  const t = new Date();
  return new Date(t.getFullYear(), t.getMonth(), t.getDate());
};
const WEEK = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];

/** The 42 days shown for a month, Monday first. */
export function monthGrid(month: Date): Date[] {
  const first = monthOf(month);
  const start = addDays(first, -((first.getDay() + 6) % 7));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

export function DateInput({ value, onChange, placeholder = 'дата', className, disabled }: { value: string | null | undefined; onChange: (value: string) => void; placeholder?: string; className?: string; disabled?: boolean }) {
  const btn = useRef<HTMLButtonElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const chosen = parseDay(value);
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => monthOf(chosen ?? today()));
  const [active, setActive] = useState<Date>(() => chosen ?? today());
  // another month comes in from its side, like every switch in the app
  const shown = useRef(month);
  useLayoutEffect(() => {
    const prev = shown.current;
    shown.current = month;
    if (open && prev.getTime() !== month.getTime() && grid.current) swapIn([grid.current], month > prev ? 'forward' : 'back');
  }, [month, open]);
  const show = () => {
    const base = chosen ?? today();
    shown.current = monthOf(base);
    setMonth(monthOf(base));
    setActive(base);
    setOpen(true);
  };
  const close = (focus = true) => {
    setOpen(false);
    if (focus) btn.current?.focus();
  };
  const pick = (d: Date | null) => {
    onChange(d ? dayKey(d) : '');
    close();
  };
  const go = (d: Date) => {
    setActive(d);
    if (d.getMonth() !== month.getMonth() || d.getFullYear() !== month.getFullYear()) setMonth(monthOf(d));
  };
  const onKey = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        show();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && value) onChange('');
      return;
    }
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key in step) {
      e.preventDefault();
      go(addDays(active, step[e.key]!));
    } else if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      const m = addMonths(month, e.key === 'PageUp' ? -1 : 1);
      go(new Date(m.getFullYear(), m.getMonth(), Math.min(active.getDate(), new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate())));
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(active);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') close(false);
  };
  const t = dayKey(today());
  const title = month.toLocaleDateString(uiLocale(), { month: 'long', year: 'numeric' }).replace(/\s*г\.?$/, '');
  const label = chosen ? chosen.toLocaleDateString(uiLocale(), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).replace(/\s*г\.?$/, '') : placeholder;
  return (
    <>
      <button ref={btn} type="button" className={cx('input', 'pickfield', !chosen && 'is-empty', open && 'is-open', className)} disabled={disabled} aria-haspopup="dialog" aria-expanded={open} onClick={() => (open ? close() : show())} onKeyDown={onKey}>
        <span className="pickfield__value">{label}</span>
      </button>
      {open && (
        <Popover anchor={btn} onClose={() => close(false)} className="pop--cal" minWidth={300}>
          <div className="cal" role="dialog" aria-label="Календарь">
            <div className="cal__head">
              <button type="button" className="cal__nav cal__nav--prev" aria-label="предыдущий месяц" onClick={() => setMonth(addMonths(month, -1))} />
              <span className="cal__month">{title}</span>
              <button type="button" className="cal__nav cal__nav--next" aria-label="следующий месяц" onClick={() => setMonth(addMonths(month, 1))} />
            </div>
            <div className="cal__week">
              {WEEK.map((d) => (
                <span key={d}>{d}</span>
              ))}
            </div>
            <div key={dayKey(month)} ref={grid} className="cal__grid" role="grid">
              {monthGrid(month).map((d) => {
                const k = dayKey(d);
                return (
                  <button
                    key={k}
                    type="button"
                    tabIndex={-1}
                    className={cx('cal__day', d.getMonth() !== month.getMonth() && 'is-other', k === t && 'is-today', chosen && k === dayKey(chosen) && 'is-on', k === dayKey(active) && 'is-active')}
                    onMouseEnter={() => setActive(d)}
                    onClick={() => pick(d)}
                  >
                    {d.getDate()}
                  </button>
                );
              })}
            </div>
            <div className="cal__foot">
              <button type="button" className="cal__link" onClick={() => pick(today())}>
                сегодня
              </button>
              {chosen && (
                <button type="button" className="cal__link" onClick={() => pick(null)}>
                  очистить
                </button>
              )}
            </div>
          </div>
        </Popover>
      )}
    </>
  );
}

/** Times of day every `step` minutes; a value off the grid is kept in its place. */
export function timeSteps(step: number, extra?: string | null): string[] {
  const out: string[] = [];
  for (let m = 0; m < 24 * 60; m += step) out.push(`${pad(Math.floor(m / 60))}:${pad(m % 60)}`);
  if (extra && /^\d{2}:\d{2}$/.test(extra) && !out.includes(extra)) out.push(extra);
  return out.sort();
}

export function TimeInput({ value, onChange, placeholder = 'время', step = 15, className, disabled }: { value: string | null | undefined; onChange: (value: string) => void; placeholder?: string; step?: number; className?: string; disabled?: boolean }) {
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const times = timeSteps(step, value);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const nearest = () => {
    if (value && times.includes(value)) return times.indexOf(value);
    const now = new Date();
    const m = now.getHours() * 60 + now.getMinutes();
    return Math.min(times.length - 1, Math.ceil(m / step));
  };
  const show = () => {
    setActive(nearest());
    setOpen(true);
  };
  const close = (focus = true) => {
    setOpen(false);
    if (focus) btn.current?.focus();
  };
  const pick = (v: string) => {
    onChange(v);
    close();
  };
  useLayoutEffect(() => {
    if (open && active >= 0) list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'center' });
  }, [open, active]);
  const onKey = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        show();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && value) onChange('');
      return;
    }
    const to = (i: number) => {
      e.preventDefault();
      setActive(Math.max(0, Math.min(times.length - 1, i)));
    };
    if (e.key === 'ArrowDown') to(active + 1);
    else if (e.key === 'ArrowUp') to(active - 1);
    else if (e.key === 'PageDown') to(active + 4);
    else if (e.key === 'PageUp') to(active - 4);
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (times[active]) pick(times[active]!);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') close(false);
  };
  return (
    <>
      <button ref={btn} type="button" className={cx('input', 'pickfield', 'pickfield--time', !value && 'is-empty', open && 'is-open', className)} disabled={disabled} aria-haspopup="listbox" aria-expanded={open} onClick={() => (open ? close() : show())} onKeyDown={onKey}>
        <span className="pickfield__value">{value || placeholder}</span>
      </button>
      {open && (
        <Popover anchor={btn} onClose={() => close(false)} className="pop--time" minWidth={120}>
          <div ref={list} role="listbox" className="timelist">
            {times.map((v, i) => (
              <div key={v} data-i={i} role="option" aria-selected={v === value} className={cx('timelist__row', i === active && 'is-active', v === value && 'is-chosen')} onMouseEnter={() => setActive(i)} onClick={() => pick(v)}>
                {v}
              </div>
            ))}
          </div>
          {value && (
            <button type="button" className="cal__link timelist__clear" onClick={() => pick('')}>
              очистить
            </button>
          )}
        </Popover>
      )}
    </>
  );
}

// ------------------------------------------------------------------------------------------------ colour

/** The palette offered first: the app's own greys and silvers, then its few colours. */
export const COLOR_PRESETS = ['#000000', '#07090d', '#0c0c0e', '#15181f', '#232733', '#3a3f4b', '#5c6370', '#99a2ad', '#c9cfd6', '#e8ecf1', '#ffffff', '#9060cc', '#a070e2', '#5f9e88', '#b0424a', '#c2585f', '#d4a95a', '#7aa2d6'];
const HEX = /^#[0-9a-f]{6}$/i;

export function ColorInput({ value, onChange, className }: { value: string; onChange: (value: string) => void; className?: string }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(value);
  if (useChanged(value)) setText(value);
  const close = (focus = true) => {
    setOpen(false);
    if (focus) btn.current?.focus();
  };
  const take = (v: string) => {
    if (HEX.test(v)) onChange(v.toLowerCase());
  };
  const colours = HEX.test(value) && !COLOR_PRESETS.includes(value.toLowerCase()) ? [...COLOR_PRESETS, value.toLowerCase()] : COLOR_PRESETS;
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={cx('swatchfield', open && 'is-open', className)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={value}
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(e) => {
          if (open && e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
        }}
      >
        <span className="swatch" style={{ '--c': HEX.test(value) ? value : '#000000' } as CSSProperties} />
      </button>
      {open && (
        <Popover anchor={btn} onClose={() => close(false)} className="pop--color" minWidth={236}>
          <div className="swatches" role="listbox" aria-label="Цвет">
            {colours.map((c) => (
              <button key={c} type="button" role="option" aria-selected={c === value.toLowerCase()} title={c} className={cx('swatch', c === value.toLowerCase() && 'is-on')} style={{ '--c': c } as CSSProperties} onClick={() => take(c)} />
            ))}
          </div>
          <input
            className="input input--mono swatches__hex"
            value={text}
            spellCheck={false}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                take(text.trim());
                close();
              } else if (e.key === 'Escape') {
                e.stopPropagation();
                close();
              }
            }}
            onBlur={() => take(text.trim())}
          />
        </Popover>
      )}
    </>
  );
}
