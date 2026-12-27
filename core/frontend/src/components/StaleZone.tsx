import { createContext, useCallback, useContext, useEffect, useId, useState, type ReactNode } from 'react';
import { StaleBadge } from './StaleBadge';

type Report = (key: string, updatedAt: number | null) => void;
const ReportContext = createContext<Report | null>(null);
const OldestContext = createContext<number | null>(null);

/** Zone (fenêtre, widget) qui rassemble les données périmées de son contenu ; affichées par `StaleIndicator`. */
export function StaleZone({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<Record<string, number>>({});
  const report = useCallback<Report>((key, updatedAt) => setEntries((cur) => {
    if ((cur[key] ?? null) === updatedAt) return cur;
    const next = { ...cur };
    if (updatedAt === null) delete next[key]; else next[key] = updatedAt;
    return next;
  }), []);
  const times = Object.values(entries);
  return (
    <ReportContext.Provider value={report}>
      <OldestContext.Provider value={times.length ? Math.min(...times) : null}>{children}</OldestContext.Provider>
    </ReportContext.Provider>
  );
}

export function StaleIndicator() {
  const updatedAt = useContext(OldestContext);
  return <StaleBadge stale={updatedAt !== null} updatedAt={updatedAt} />;
}

/** Signale à la zone hôte qu'une donnée affichée n'a pas pu être actualisée. Sans zone, ne fait rien. */
export function useReportStale(stale: boolean, updatedAt: number | null): void {
  const report = useContext(ReportContext);
  const key = useId();
  const value = stale ? updatedAt : null;
  useEffect(() => {
    if (!report || value === null) return undefined;
    report(key, value);
    return () => report(key, null);
  }, [report, key, value]);
}
