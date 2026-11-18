import {
  forwardRef,
  useContext,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { ru } from '../i18n/ru';
import { cx } from '../lib/cx';
import { ModuleSigil } from '../lib/module-context';
import { Sigil } from './glyphs';

/* ---------------------------------- buttons ---------------------------------- */

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'ghost' | 'danger';
  small?: boolean;
  shortcut?: string;
  busy?: boolean;
}

export function Button({ variant = 'default', small, shortcut, busy, className, children, disabled, type = 'button', ...rest }: ButtonProps) {
  return (
    <button type={type} className={cx('btn', variant !== 'default' && `btn--${variant}`, small && 'btn--small', className)} disabled={disabled || busy} {...rest}>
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

export interface Option<T extends string> {
  value: T;
  label: string;
}

export function Select<T extends string>({
  value,
  options,
  onChange,
  className,
  ...rest
}: { value: T; options: readonly Option<T>[]; onChange: (value: T) => void } & Omit<SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange'>) {
  return (
    <select className={cx('select', className)} value={value} onChange={(e) => onChange(e.target.value as T)} {...rest}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (value: boolean) => void; label: ReactNode; disabled?: boolean }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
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
  return (
    <button type="button" className={cx('chip', active && 'chip--active')} onClick={onClick}>
      {children}
      {count !== undefined && <span className="chip__count">{count}</span>}
    </button>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: readonly { id: T; label: string; count?: number }[]; value: T; onChange: (id: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={t.id === value} className={cx('tab', t.id === value && 'tab--active')} onClick={() => onChange(t.id)}>
          {t.label}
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
