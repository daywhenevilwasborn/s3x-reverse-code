import {
  forwardRef,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';
import { ru } from '../i18n/ru';
import { cx } from '../lib/cx';
import { ModuleSigil } from '../lib/module-context';
import { useLiveControl } from '../lib/use-live-control';
import { Sigil } from './glyphs';

/* ---------------------------------- buttons ---------------------------------- */

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'ghost' | 'danger';
  small?: boolean;
  shortcut?: string;
  busy?: boolean;
}

export function Button({ variant = 'default', small, shortcut, busy, className, children, disabled, type = 'button', ...rest }: ButtonProps) {
  const ref = useRef<HTMLButtonElement>(null);
  // live chrome (Settings → «Кнопки, чипы, переключатели»): the primary button is the sheet's big thorned one and
  // lights up under the cursor; the others are the thin one, a ghost button only faintly there until hovered
  useLiveControl(ref, variant === 'primary' ? 'btn' : 'btn-thin', {
    on: false,
    rest: variant === 'ghost' ? 0.45 : 1,
    disabled: disabled || busy,
    hoverOn: variant === 'primary',
  });
  return (
    <button ref={ref} type={type} className={cx('btn', variant !== 'default' && `btn--${variant}`, small && 'btn--small', className)} disabled={disabled || busy} {...rest}>
      {children}
      {shortcut && <span className="btn__key">{shortcut}</span>}
    </button>
  );
}

/**
 * «Ещё ▾»: the rare actions of a screen behind one button, so its title row keeps only what is used every day (18.11).
 * Closes on a pick, on Escape and on a click outside. A busy action shows on the button itself.
 */
export function MoreMenu({ label = ru.common.moreMenu, items }: { label?: string; items: ({ label: ReactNode; onClick: () => void; busy?: boolean } | null | false)[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const shown = items.filter((i): i is { label: ReactNode; onClick: () => void; busy?: boolean } => !!i);
  useEscape(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  const busy = shown.some((i) => i.busy);
  return (
    <div className="more" ref={ref}>
      <Button aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {label}
        {busy ? ' …' : ' ▾'}
      </Button>
      {open && (
        <div className="more__list" role="menu">
          {shown.map((item, i) => (
            <Button
              key={i}
              role="menuitem"
              busy={item.busy}
              onClick={() => {
                setOpen(false);
                item.onClick();
              }}
            >
              {item.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Destructive action in two clicks: the first one arms it for a few seconds. */
export function ConfirmButton({ onConfirm, children, small = true }: { onConfirm: () => void; children: ReactNode; small?: boolean }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <Button
      variant="danger"
      small={small}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else setArmed(true);
      }}
    >
      {armed ? `${children}?` : children}
    </Button>
  );
}

/* ----------------------------------- fields ---------------------------------- */

export function Field({ label, hint, error, children, className }: { label?: ReactNode; hint?: ReactNode; error?: string | undefined; children: ReactNode; className?: string }) {
  return (
    <label className={cx('field', className)}>
      {label && <span className="field__label">{label}</span>}
      {children}
      {error ? <span className="field__error">&gt; {error}</span> : hint ? <span className="field__hint">{hint}</span> : null}
    </label>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { mono?: boolean; invalid?: boolean }>(function Input(
  { className, mono, invalid, ...rest },
  ref,
) {
  return <input ref={ref} className={cx('input', mono && 'input--mono', className)} aria-invalid={invalid || undefined} spellCheck={false} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { mono?: boolean; invalid?: boolean }>(function Textarea(
  { className, mono, invalid, ...rest },
  ref,
) {
  return <textarea ref={ref} className={cx('textarea', mono && 'textarea--mono', className)} aria-invalid={invalid || undefined} spellCheck={false} {...rest} />;
});

// the dropdown is the app's own (pickers.tsx): the native one opened a list drawn by Windows
export { ColorInput, DateInput, Select, TimeInput, type Option } from './pickers';

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (value: boolean) => void; label: ReactNode; disabled?: boolean }) {
  const row = useRef<HTMLLabelElement>(null);
  const box = useRef<HTMLSpanElement>(null);
  // live: the knob slides and drags the light behind it; the whole row (label included) is under the cursor
  useLiveControl(box, 'toggle', { on: checked, rest: 1, disabled }, row);
  return (
    <label className="toggle" ref={row}>
      <span className="toggle__box" ref={box}>
        <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      </span>
      <span>{label}</span>
    </label>
  );
}

/** Number input that keeps the raw text while typing and reports numbers (or null when empty). */
export function NumberInput({
  value,
  onChange,
  min,
  max,
  step,
  invalid,
  placeholder,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  invalid?: boolean;
  placeholder?: string;
}) {
  const [text, setText] = useState(value === null ? '' : String(value));
  useEffect(() => {
    if (Number(text.replace(',', '.')) !== value) setText(value === null ? '' : String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <Input
      mono
      inputMode="decimal"
      value={text}
      invalid={invalid ?? false}
      placeholder={placeholder}
      onChange={(e) => {
        const raw = e.target.value;
        setText(raw);
        if (raw.trim() === '') return onChange(null);
        const n = Number(raw.replace(',', '.'));
        if (Number.isFinite(n)) onChange(n);
      }}
      {...(min !== undefined ? { min } : {})}
      {...(max !== undefined ? { max } : {})}
      {...(step !== undefined ? { step } : {})}
    />
  );
}

/* ------------------------------ chips, tabs, badges ----------------------------- */

export function Chip({ active, onClick, children, count }: { active?: boolean; onClick?: () => void; children: ReactNode; count?: number }) {
  const ref = useRef<HTMLButtonElement>(null);
  // live: like a menu section, the plate shows under the cursor and the active chip is lit glass
  useLiveControl(ref, 'chip', { on: !!active, rest: 0 });
  return (
    <button ref={ref} type="button" className={cx('chip', active && 'chip--active')} onClick={onClick}>
      {children}
      {count !== undefined && <span className="chip__count">{count}</span>}
    </button>
  );
}

/**
 * Tabs. In the chrome skin the open tab's light is one piece of lit glass (.tabs__glow) that flows along the tube to
 * the tab you pick (Lelouch, 26.11: a switch is animated, as the menu's sections are); its place is measured here and
 * the motion is css (chrome.css). Outside the chrome skin the light is not shown.
 */
export function Tabs<T extends string>({ tabs, value, onChange, className }: { tabs: readonly { id: T; label: string; count?: number }[]; value: T; onChange: (id: T) => void; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const prev = useRef(-1);
  const placeRef = useRef<(still: boolean) => void>(() => undefined);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const place = (placeRef.current = (still: boolean) => {
      const items = [...el.querySelectorAll<HTMLElement>(':scope > .tab')];
      const i = items.findIndex((t) => t.classList.contains('tab--active'));
      if (i < 0) {
        el.dataset['glow'] = 'off';
        return;
      }
      const cs = getComputedStyle(el);
      const v = (name: string) => parseFloat(cs.getPropertyValue(name)) || 0;
      const t = items[i]!;
      const left = t.offsetLeft + (i === 0 ? v('--tg-first') : v('--tg-seam-l')) - v('--tg-m');
      const right = el.clientWidth - (t.offsetLeft + t.offsetWidth - (i === items.length - 1 ? v('--tg-last') : v('--tg-seam-r'))) - v('--tg-m');
      el.dataset['dir'] = prev.current < 0 || i >= prev.current ? 'right' : 'left';
      if (still) el.dataset['still'] = '';
      else delete el.dataset['still'];
      el.style.setProperty('--gl', `${left}px`);
      el.style.setProperty('--gr', `${right}px`);
      delete el.dataset['glow'];
      prev.current = i;
    });
    place(prev.current < 0);
  }, [value, tabs]);
  // a resize (a count changed, the window narrowed) moves the light without the flow; the observer's first report on
  // observe is not a resize, and calling it on every switch would stop the flow there
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let w = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === w) return;
      w = el.clientWidth;
      placeRef.current(true);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className={cx('tabs', className)} role="tablist" ref={box}>
      <span className="tabs__glow" aria-hidden="true">
        <span key={value} className="tabs__stars" />
      </span>
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={t.id === value} title={t.label} className={cx('tab', t.id === value && 'tab--active')} onClick={() => onChange(t.id)}>
          <span className="tab__label">{t.label}</span>
          {t.count !== undefined && <span className="tab__count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Badge({ tone = 'default', children, title }: { tone?: 'default' | 'ok' | 'warn' | 'accent'; children: ReactNode; title?: string }) {
  return (
    <span className={cx('badge', tone !== 'default' && `badge--${tone}`)} title={title}>
      {children}
    </span>
  );
}

export const Kbd = ({ children }: { children: ReactNode }) => <span className="kbd">{children}</span>;

/* ------------------------------- log-style output ------------------------------ */

export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;

export function LogLine({ time, children, tone = 'default', onClick }: { time?: string; children: ReactNode; tone?: 'default' | 'warn' | 'muted'; onClick?: () => void }) {
  return (
    <div className={cx('logline', tone !== 'default' && `logline--${tone}`)} onClick={onClick} role={onClick ? 'button' : undefined}>
      {time !== undefined && <span className="logline__time">{time}</span>}
      <span className="logline__text">{children}</span>
    </div>
  );
}

export function Meter({ label, value, max }: { label: string; value: number; max: number }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 100;
  return (
    <div className={cx('meter', value >= max && 'meter--full')}>
      <span className="meter__label">{label}</span>
      <span className="meter__track">
        <span className="meter__fill" style={{ width: `${pct}%` }} />
      </span>
      <span className="meter__value">
        {value}/{max}
      </span>
    </div>
  );
}

export function Panel({ title, actions, children, bodyClass }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; bodyClass?: string }) {
  return (
    <section className="panel">
      {(title || actions) && (
        <div className="panel__head">
          {title && <span className="panel__title">{title}</span>}
          {actions && <span style={{ marginLeft: 'auto' }} className="row">{actions}</span>}
        </div>
      )}
      <div className={cx('panel__body', bodyClass)}>{children}</div>
    </section>
  );
}

/* ---------------------------------- overlays ---------------------------------- */

function useEscape(active: boolean, onClose: () => void): void {
  const ref = useRef(onClose);
  ref.current = onClose;
  useEffect(() => {
    if (!active) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        ref.current();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [active]);
}

export function Drawer({ open, title, meta, onClose, children, footer }: { open: boolean; title: ReactNode; meta?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEscape(open, onClose);
  if (!open) return null;
  return (
    <aside className="drawer" aria-label={typeof title === 'string' ? title : undefined}>
      <div className="drawer__head">
        <span className="drawer__title">{title}</span>
        {meta && <span className="screen__meta">{meta}</span>}
        <Button variant="ghost" small style={{ marginLeft: 'auto' }} onClick={onClose} title={ru.common.close}>
          ✕
        </Button>
      </div>
      <div className="drawer__body">{children}</div>
      {footer && <div className="drawer__foot">{footer}</div>}
    </aside>
  );
}

export function Modal({ open, title, onClose, children, footer, wide }: { open: boolean; title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEscape(open, onClose);
  if (!open) return null;
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={cx('modal', wide && 'modal--wide')} role="dialog" aria-modal="true">
        <div className="modal__head">
          <span className="modal__title">{title}</span>
          <Button variant="ghost" small style={{ marginLeft: 'auto' }} onClick={onClose} title={ru.common.close}>
            ✕
          </Button>
        </div>
        <div className="modal__body">{children}</div>
        {footer && <div className="modal__foot">{footer}</div>}
      </div>
    </div>
  );
}

/* ----------------------------------- screen ----------------------------------- */

export function ScreenHeader({ title, meta, actions }: { title: ReactNode; meta?: ReactNode; actions?: ReactNode }) {
  const sigil = useContext(ModuleSigil);
  return (
    <header className="screen__header">
      {sigil && <Sigil name={sigil} size={15} className="screen__sigil" />}
      <h1 className="screen__title">{title}</h1>
      {meta && <span className="screen__meta">{meta}</span>}
      {actions && <div className="screen__actions">{actions}</div>}
    </header>
  );
}
