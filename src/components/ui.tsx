import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ComponentProps, type ReactNode, type SelectHTMLAttributes } from 'react';
import { create } from 'zustand';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { triggerFeedback } from '../core/feedback';

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(' ');
}

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'soft';

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  icon,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg'; icon?: ReactNode }) {
  const v: Record<Variant, string> = {
    primary: 'bg-primary text-primary-fg border border-transparent shadow-xs hover:brightness-105 hover:shadow-sm',
    secondary: 'bg-surface text-fg border border-line hover:bg-surface2 hover:border-line',
    ghost: 'bg-transparent text-fg border border-transparent hover:bg-surface2',
    danger: 'bg-bad text-white border border-transparent shadow-xs hover:brightness-105',
    soft: 'bg-primary-soft text-primary border border-transparent font-medium hover:brightness-97',
  };
  const s = { sm: 'h-8.5 px-3 text-sm gap-1.5', md: 'h-9.5 px-4 text-sm gap-2', lg: 'h-11 px-5 text-base gap-2' }[size];
  const hasHidden = typeof className === 'string' && /(?:^|\s)hidden(?:\s|$)/.test(className);
  return (
    <button
      type="button"
      className={cx(
        !hasHidden && 'inline-flex',
        'items-center justify-center rounded-theme font-medium transition-all duration-150 select-none whitespace-nowrap',
        'active:brightness-95 disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-primary',
        v[variant],
        s,
        className,
      )}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
}

export function IconButton({ className, title, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
  const hasHidden = typeof className === 'string' && /(?:^|\s)hidden(?:\s|$)/.test(className);
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      className={cx(
        !hasHidden && 'inline-flex',
        'h-8 w-8 shrink-0 items-center justify-center rounded-theme text-muted hover:bg-surface2 hover:text-fg transition-colors duration-150 active:opacity-75',
        'disabled:opacity-40 disabled:pointer-events-none',
        className,
      )}
      {...rest}
    />
  );
}

/** 轻量分区容器：柔和微边框与微弱层级阴影，强制 min-w-0 防横向溢出 */
export function Card({ className, children, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cx('min-w-0 max-w-full rounded-theme border border-line/70 bg-surface shadow-[0_1px_2px_rgba(15,23,42,0.03)]', className)} {...rest}>
      {children}
    </div>
  );
}

export function Badge({ children, tone = 'default', className }: { children: ReactNode; tone?: 'default' | 'primary' | 'ok' | 'bad' | 'warn'; className?: string }) {
  const t = {
    default: 'bg-surface2 text-muted',
    primary: 'bg-primary-soft text-primary',
    ok: 'bg-ok-soft text-ok',
    bad: 'bg-bad-soft text-bad',
    warn: 'bg-warn-soft text-warn',
  }[tone];
  return <span className={cx('inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium tabular-nums', t, className)}>{children}</span>;
}

const fieldCls =
  'w-full rounded-theme border border-line bg-surface px-3.5 text-[15px] sm:text-sm text-fg placeholder:text-muted transition-colors focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary';

export function Input({ className, ...rest }: ComponentProps<'input'>) {
  return <input className={cx(fieldCls, 'h-10.5 sm:h-9', className)} {...rest} />;
}

/** 数值输入框：聚焦编辑时允许清空为 ""（不再出现 0 删不掉的问题），失焦后自动规范并钳制在 [min, max] */
export function NumberInput({
  value,
  onValueChange,
  min = 0,
  max,
  integer = true,
  emptyValue = 0,
  className,
  ...rest
}: Omit<ComponentProps<'input'>, 'type' | 'value' | 'onChange' | 'min' | 'max'> & {
  value: number;
  onValueChange: (v: number) => void;
  min?: number;
  max?: number;
  integer?: boolean;
  emptyValue?: number;
}) {
  const [raw, setRaw] = useState(String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setRaw(String(value));
  }, [value, focused]);

  const clamp = (n: number) => {
    let v = integer ? Math.floor(n) : n;
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    return v;
  };

  return (
    <input
      type="text"
      inputMode={integer ? 'numeric' : 'decimal'}
      value={raw}
      className={cx(fieldCls, 'h-10.5 sm:h-9', className)}
      onFocus={(e) => {
        setFocused(true);
        rest.onFocus?.(e);
      }}
      onChange={(e) => {
        const s = e.target.value;
        if (s === '') {
          setRaw('');
          onValueChange(clamp(emptyValue));
          return;
        }
        const re = integer ? /^\d*$/ : /^\d*\.?\d*$/;
        if (!re.test(s)) return;
        setRaw(s);
        const n = Number(s);
        if (Number.isFinite(n)) onValueChange(clamp(n));
      }}
      onBlur={(e) => {
        setFocused(false);
        const trimmed = raw.trim();
        const parsed = trimmed === '' ? emptyValue : Number(trimmed);
        const finalVal = Number.isFinite(parsed) ? clamp(parsed) : clamp(emptyValue);
        setRaw(String(finalVal));
        if (finalVal !== value) onValueChange(finalVal);
        rest.onBlur?.(e);
      }}
      {...rest}
    />
  );
}

export function Textarea({ className, ...rest }: ComponentProps<'textarea'>) {
  return <textarea className={cx(fieldCls, 'py-2.5 leading-relaxed', className)} {...rest} />;
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cx(fieldCls, 'h-10.5 pr-8 sm:h-9', className)} {...rest}>
      {children}
    </select>
  );
}

export function Field({ label, hint, children, className }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cx('block space-y-1.5', className)}>
      <span className="text-xs font-medium text-muted sm:text-sm sm:text-fg">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted">{hint}</span>}
    </label>
  );
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-4 py-2">
      <span className="min-w-0">
        <span className="block text-sm font-medium text-fg">{label}</span>
        {hint && <span className="mt-0.5 block text-xs text-muted">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => {
          triggerFeedback('tap');
          onChange(!checked);
        }}
        className={cx('relative h-6 w-11 shrink-0 rounded-full transition-colors duration-150 sm:h-5 sm:w-9', checked ? 'bg-primary' : 'bg-line')}
      >
        <span
          className={cx(
            'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-xs transition-all duration-150 sm:h-4 sm:w-4',
            checked ? 'left-[22px] sm:left-[18px]' : 'left-0.5',
          )}
        />
      </button>
    </label>
  );
}

/** 全局弹窗栈：嵌套弹窗时仅最顶层响应 Esc 与安卓/浏览器返回键，且不会多退一级页面 */
interface ModalEntry {
  id: symbol;
  token: string;
  onClose: () => void;
  hasHistory: boolean;
}
const modalStack: ModalEntry[] = [];
let modalSeq = 0;
let ignorePopCount = 0;

export function hasOpenModal(): boolean {
  return modalStack.length > 0;
}

export function shouldIgnorePopState(): boolean {
  if (ignorePopCount > 0) {
    ignorePopCount--;
    return true;
  }
  return false;
}

export function useModalLayer(open: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const token = `m_${++modalSeq}`;
    let hasHistory = false;
    try {
      window.history.pushState({ ...(window.history.state ?? {}), __qsModalId: token }, '');
      hasHistory = true;
    } catch {
      // 某些受限环境不支持 pushState 时静默降级
    }
    const entry: ModalEntry = { id: Symbol('modal'), token, onClose: () => onCloseRef.current(), hasHistory };
    modalStack.push(entry);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && modalStack[modalStack.length - 1]?.id === entry.id) {
        e.preventDefault();
        e.stopPropagation();
        entry.onClose();
      }
    };
    const onPop = () => {
      if (modalStack[modalStack.length - 1]?.id === entry.id) {
        entry.hasHistory = false;
        entry.onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('popstate', onPop);
      const idx = modalStack.findIndex((x) => x.id === entry.id);
      if (idx >= 0) modalStack.splice(idx, 1);
      // 仅当栈顶历史记录仍是本弹窗压入的占位项时才回退，避免关闭弹窗同时跳转新页面时把新页面误弹掉
      const curToken = (window.history.state as { __qsModalId?: string } | null)?.__qsModalId;
      if (entry.hasHistory && curToken === entry.token) {
        entry.hasHistory = false;
        ignorePopCount++;
        try {
          window.history.back();
        } catch {
          ignorePopCount = Math.max(0, ignorePopCount - 1);
        }
      }
    };
  }, [open]);
}

/** 双端自适应弹窗：桌面端居中，移动端默认底部抽屉；placement='top' 用于短输入弹窗，避免软键盘遮挡 */
export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  width = 560,
  placement = 'sheet',
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  placement?: 'sheet' | 'top';
}) {
  const [kbOffset, setKbOffset] = useState(0);
  useModalLayer(open, onClose);

  useEffect(() => {
    if (!open || typeof window === 'undefined' || !window.visualViewport) return;
    const vv = window.visualViewport;
    const sync = () => {
      const hidden = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      setKbOffset(hidden > 60 ? hidden : 0);
    };
    sync();
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
      setKbOffset(0);
    };
  }, [open]);

  if (!open) return null;
  const isTop = placement === 'top';
  return (
    <div
      className={cx(
        'fixed inset-0 z-50 flex justify-center bg-black/45 backdrop-blur-[1.5px] sm:items-center sm:p-6',
        isTop ? 'items-start px-5 pt-[12dvh] sm:pt-6' : 'items-end',
      )}
      style={!isTop && kbOffset > 0 ? { paddingBottom: kbOffset } : undefined}
      onMouseDown={onClose}
    >
      <div
        className={cx(
          'animate-modal-in flex w-full flex-col bg-surface shadow-xl sm:max-h-[84dvh] sm:rounded-theme sm:border sm:border-line',
          isTop
            ? 'max-h-[75dvh] rounded-2xl border border-line'
            : 'pb-safe max-h-[86dvh] rounded-t-2xl border-t border-line',
        )}
        style={{ maxWidth: width }}
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        {!isTop && (
          <div className="flex justify-center pt-2.5 sm:hidden">
            <span className="h-1 w-9 rounded-full bg-line" />
          </div>
        )}
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="text-base font-semibold">{title}</h2>
          <IconButton title="关闭 (Esc)" onClick={onClose}>
            <X size={18} />
          </IconButton>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3.5">{footer}</div>}
      </div>
    </div>
  );
}

export function EmptyState({ icon, title, desc, action }: { icon?: ReactNode; title: string; desc?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
      {icon && <div className="text-muted/80">{icon}</div>}
      <div className="text-base font-semibold">{title}</div>
      {desc && <div className="max-w-md text-sm text-muted">{desc}</div>}
      {action}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line bg-surface2 px-1.5 py-0.5 font-mono text-[11px] text-muted">{children}</kbd>;
}

// ───────────────────────── Toast ─────────────────────────

interface ToastItem {
  id: number;
  text: string;
  tone: 'default' | 'ok' | 'bad';
}
const useToastStore = create<{ items: ToastItem[]; push: (t: Omit<ToastItem, 'id'>) => void; remove: (id: number) => void }>((set) => ({
  items: [],
  push: (t) => {
    const id = Date.now() + Math.random();
    set((s) => {
      const deduped = s.items.filter((i) => i.text !== t.text);
      return { items: [...deduped.slice(-1), { ...t, id }] };
    });
    setTimeout(() => set((s) => ({ items: s.items.filter((i) => i.id !== id) })), 2800);
  },
  remove: (id) => set((s) => ({ items: s.items.filter((i) => i.id !== id) })),
}));

export const toast = (text: string, tone: ToastItem['tone'] = 'default') => useToastStore.getState().push({ text, tone });

export function Toaster() {
  const items = useToastStore((s) => s.items);
  const remove = useToastStore((s) => s.remove);
  return (
    <div aria-live="polite" className="no-print pointer-events-none fixed inset-x-5 bottom-20 z-[60] flex flex-col items-center gap-2 md:inset-x-auto md:bottom-6 md:left-1/2 md:-translate-x-1/2">
      {items.map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => remove(t.id)}
          className={cx(
            'animate-toast-in pointer-events-auto inline-flex max-w-full items-center gap-2 rounded-2xl px-4 py-2.5 text-left text-sm font-medium shadow-lg',
            t.tone === 'ok' && 'bg-ok text-white',
            t.tone === 'bad' && 'bg-bad text-white',
            t.tone === 'default' && 'bg-fg text-bg',
          )}
        >
          {t.tone === 'ok' ? <CheckCircle2 size={16} className="shrink-0" /> : t.tone === 'bad' ? <AlertCircle size={16} className="shrink-0" /> : <Info size={15} className="shrink-0 opacity-80" />}
          <span className="break-words">{t.text}</span>
        </button>
      ))}
    </div>
  );
}

// ───────────────────────── Confirm / Prompt ─────────────────────────

interface DialogReq {
  kind: 'confirm' | 'prompt';
  title: string;
  message?: ReactNode;
  defaultValue?: string;
  danger?: boolean;
  okText?: string;
  resolve: (v: string | boolean | null) => void;
}
const useDialogStore = create<{ req: DialogReq | null; set: (r: DialogReq | null) => void }>((set, get) => ({
  req: null,
  set: (req) => {
    const prev = get().req;
    if (prev && req && prev !== req) {
      prev.resolve(prev.kind === 'prompt' ? null : false);
    }
    set({ req });
  },
}));

export function confirmDialog(title: string, message?: ReactNode, opts: { danger?: boolean; okText?: string } = {}): Promise<boolean> {
  return new Promise((resolve) => useDialogStore.getState().set({ kind: 'confirm', title, message, ...opts, resolve: (v) => resolve(v === true) }));
}

export function promptDialog(title: string, defaultValue = '', message?: ReactNode): Promise<string | null> {
  return new Promise((resolve) =>
    useDialogStore.getState().set({ kind: 'prompt', title, message, defaultValue, resolve: (v) => resolve(typeof v === 'string' ? v : null) }),
  );
}

export function DialogHost() {
  const { req, set } = useDialogStore();
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (req?.kind !== 'prompt') return;
    setValue(req.defaultValue ?? '');
    const t = window.setTimeout(() => inputRef.current?.select(), 30);
    return () => window.clearTimeout(t);
  }, [req]);
  if (!req) return null;
  const close = (v: string | boolean | null) => {
    req.resolve(v);
    set(null);
  };
  const ok = () => (req.kind === 'prompt' ? (value.trim() ? close(value.trim()) : undefined) : close(true));
  return (
    <Modal
      open
      onClose={() => close(req.kind === 'prompt' ? null : false)}
      title={req.title}
      width={440}
      placement="top"
      footer={
        <>
          <Button onClick={() => close(req.kind === 'prompt' ? null : false)}>取消</Button>
          <Button variant={req.danger ? 'danger' : 'primary'} autoFocus={req.kind === 'confirm' && !req.danger} onClick={ok}>
            {req.okText ?? '确定'}
          </Button>
        </>
      }
    >
      {req.message && <div className="mb-3 text-sm text-muted">{req.message}</div>}
      {req.kind === 'prompt' && (
        <Input
          ref={inputRef}
          value={value}
          autoFocus
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') ok();
          }}
        />
      )}
    </Modal>
  );
}
