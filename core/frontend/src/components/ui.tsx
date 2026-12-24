import { useIsPocket } from '../shell/pocket/context';
import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Icon } from './Icon';
import type { InstanceStatus } from '../types';

/**
 * Panneau en verre dépoli avec équerres HUD.
 * `collapsible` : le titre devient un bouton qui replie/déplie le contenu (replié par défaut si `defaultOpen={false}`) ;
 * le contenu reste monté (état et sondages conservés), seulement masqué.
 */
export function HudPanel({ title, actions, children, className = '', collapsible = false, defaultOpen = true }: { title?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string; collapsible?: boolean; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const shown = !collapsible || open;
  return (
    <section className={`hud-glass hud-corners flex min-h-0 flex-col rounded-lg border border-hud-border shadow-hud-glow ${className}`}>
      {(title || actions) && (
        <header className={`flex items-center justify-between gap-2 px-3 py-2 ${shown ? 'border-b border-hud-border' : ''}`}>
          <h2 className="hud-label !text-hud-primary truncate">
            {collapsible ? (
              <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex max-w-full items-center gap-2 uppercase">
                <span aria-hidden="true" className={`inline-block text-[0.6rem] transition-transform ${open ? 'rotate-90' : ''}`}>▶</span>
                <span className="truncate">{title}</span>
              </button>
            ) : title}
          </h2>
          <div className="flex items-center gap-1">{actions}</div>
        </header>
      )}
      <div className={`min-h-0 flex-1 overflow-auto p-3 ${shown ? '' : 'hidden'}`}>{children}</div>
    </section>
  );
}

const STATUS_COLOR: Record<InstanceStatus, string> = { ok: 'bg-hud-ok', degraded: 'bg-hud-warn', down: 'bg-hud-danger', unknown: 'bg-hud-muted' };

/** Pastille d'état (couleur + texte pour ne pas dépendre de la couleur seule). */
export function StatusDot({ status, label = true }: { status: InstanceStatus; label?: boolean }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-1.5" data-status={status}>
      <span className={`inline-block h-2.5 w-2.5 rounded-full ${STATUS_COLOR[status] ?? STATUS_COLOR.unknown} ${status === 'down' ? 'hud-pulse' : ''}`} aria-hidden="true" />
      {label ? <span className="text-xs">{t(`status.${status}`)}</span> : <span className="sr-only">{t(`status.${status}`)}</span>}
    </span>
  );
}

type Variant = 'primary' | 'ghost' | 'danger';
const VARIANT: Record<Variant, string> = {
  primary: 'bg-hud-accent text-hud-accent-contrast hover:brightness-110 border-transparent',
  ghost: 'bg-transparent text-hud-text hover:bg-hud-accent/15 border-hud-border',
  danger: 'bg-hud-danger/90 text-white hover:brightness-110 border-transparent',
};

export function Button({ variant = 'ghost', className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      {...rest}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${VARIANT[variant]} ${className}`}
    />
  );
}

export function IconButton({ icon, label, className = '', ...rest }: { icon: string; label: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" aria-label={label} title={label} {...rest} className={`grid h-7 w-7 place-items-center rounded-md text-hud-muted transition hover:bg-hud-accent/20 hover:text-hud-primary disabled:opacity-40 ${className}`}>
      <Icon name={icon} size={15} />
    </button>
  );
}

/** Recale le décalage `pos` pour que la modale (rectangle `r`, translation comprise) reste dans le viewport ; le haut prime sur le bas. */
export function clampModalPos(pos: { x: number; y: number }, r: { left: number; top: number; right: number; bottom: number }, vw: number, vh: number) {
  const fix = (lo: number, hi: number, max: number) => {
    const shift = hi > max ? max - hi : 0;
    return lo + shift < 0 ? -lo : shift;
  };
  return { x: pos.x + fix(r.left, r.right, vw), y: pos.y + fix(r.top, r.bottom, vh) };
}

/** Modales ouvertes, dans l'ordre d'ouverture : Échap ne ferme que la dernière. */
const modalStack: object[] = [];

/** Modale accessible : Échap et clic sur le fond ferment ; le focus initial va au premier champ. */
export function Modal({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const pocket = useIsPocket();
  const { t } = useTranslation();
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('input,select,textarea,button:not([data-close])')?.focus();
    const self = {};
    modalStack.push(self);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && modalStack[modalStack.length - 1] === self) { e.stopImmediatePropagation(); closeRef.current(); } };
    document.addEventListener('keydown', onKey, true);
    return () => { modalStack.splice(modalStack.indexOf(self), 1); document.removeEventListener('keydown', onKey, true); prev?.focus?.(); };
  }, []);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const refit = () => setPos((p) => {
      const n = clampModalPos(p, el.getBoundingClientRect(), window.innerWidth, window.innerHeight);
      return n.x === p.x && n.y === p.y ? p : n;
    });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(refit) : null;
    ro?.observe(el);
    window.addEventListener('resize', refit);
    return () => { ro?.disconnect(); window.removeEventListener('resize', refit); };
  }, []);
  const startDrag = (e: ReactPointerEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const sx = e.clientX - pos.x, sy = e.clientY - pos.y;
    const r0 = ref.current?.getBoundingClientRect() ?? { left: 0, right: 0, top: 0, bottom: 0 };
    const pos0 = pos;
    const move = (ev: PointerEvent) => {
      const next = { x: ev.clientX - sx, y: ev.clientY - sy };
      const dx = next.x - pos0.x, dy = next.y - pos0.y;
      setPos(clampModalPos(next, { left: r0.left + dx, right: r0.right + dx, top: r0.top + dy, bottom: r0.bottom + dy }, window.innerWidth, window.innerHeight));
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  // Portail vers <body> : dans une fenêtre du bureau, `backdrop-filter` ferait de la fenêtre le bloc conteneur du `fixed`.
  return createPortal(
    <div className={`${pocket ? 'pocket-modal ' : ''}fixed inset-0 z-[9000] flex items-start justify-center overflow-hidden bg-black/55 px-4 pb-4 pt-[5vh]`} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={id} style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }}
        className={`hud-glass-strong hud-corners animate-hud-in flex max-h-[calc(100dvh-2rem)] w-full flex-col rounded-lg border border-hud-border shadow-hud-glow ${wide ? 'max-w-2xl' : 'max-w-md'}`}>
        <header onPointerDown={startDrag} className="flex shrink-0 cursor-grab touch-none select-none items-center justify-between border-b border-hud-border px-4 py-3 active:cursor-grabbing">
          <h2 id={id} className="text-sm font-semibold tracking-wide text-hud-primary">{title}</h2>
          <IconButton icon="x" label={t('common.close')} onClick={onClose} data-close />
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-4">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

export const inputClass = 'w-full rounded-md border border-hud-border bg-hud-bg/40 px-2.5 py-1.5 text-sm text-hud-text placeholder:text-hud-muted focus:border-hud-accent';
