import { useEffect, type ReactNode } from 'react';

/** Modale minimale (rôle dialog, Échap ferme) — le SDK n'exporte pas `Modal`. */
export default function Dialog({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-50 flex items-center justify-center bg-hud-bg/70 p-4">
      <div className={`max-h-full w-full overflow-auto rounded-md border border-hud-accent bg-hud-surface p-4 shadow-hud-glow ${wide ? 'max-w-xl' : 'max-w-md'}`}>
        <h3 className="mb-3 text-hud-primary">{title}</h3>
        {children}
      </div>
    </div>
  );
}
