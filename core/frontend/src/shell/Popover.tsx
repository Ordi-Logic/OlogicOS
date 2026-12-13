import { useEffect, useRef, type ReactNode } from 'react';

/** Panneau flottant fermé par clic extérieur ou Échap. */
export function Popover({ open, onClose, children, align = 'right', className = '' }: { open: boolean; onClose: () => void; children: ReactNode; align?: 'left' | 'right'; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!ref.current?.parentElement?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div ref={ref} className={`hud-glass-strong animate-hud-in absolute top-full z-[8000] mt-2 rounded-lg border border-hud-border p-2 shadow-hud-glow ${align === 'right' ? 'right-0' : 'left-0'} ${className}`}>
      {children}
    </div>
  );
}
