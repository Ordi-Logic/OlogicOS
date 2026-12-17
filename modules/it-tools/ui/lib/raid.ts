import { ToolError } from './cidr';

export const LEVELS = ['raid0', 'raid1', 'raid5', 'raid6', 'raid10', 'raidz1', 'raidz2', 'raidz3'] as const;
export type Level = (typeof LEVELS)[number];

const RULES: Record<Level, { min: number; even?: boolean; data: (n: number) => number; tolerance: (n: number) => number }> = {
  raid0: { min: 2, data: (n) => n, tolerance: () => 0 },
  raid1: { min: 2, data: () => 1, tolerance: (n) => n - 1 },
  raid5: { min: 3, data: (n) => n - 1, tolerance: () => 1 },
  raid6: { min: 4, data: (n) => n - 2, tolerance: () => 2 },
  raid10: { min: 4, even: true, data: (n) => n / 2, tolerance: () => 1 },
  raidz1: { min: 3, data: (n) => n - 1, tolerance: () => 1 },
  raidz2: { min: 4, data: (n) => n - 2, tolerance: () => 2 },
  raidz3: { min: 5, data: (n) => n - 3, tolerance: () => 3 },
};

/** Capacités en To pour une grappe (un seul vdev en ZFS) de disques identiques. `tolerance` = pannes garanties sans perte. */
export function raid(level: Level, disks: number, sizeTb: number) {
  const r = RULES[level];
  if (!Number.isInteger(disks) || disks < 1 || disks > 1024 || !Number.isFinite(sizeTb) || sizeTb <= 0) throw new ToolError('invalidNumber');
  if (disks < r.min) throw new ToolError('raidMinDisks', String(r.min));
  if (r.even && disks % 2) throw new ToolError('raidEvenDisks');
  const raw = disks * sizeTb;
  const usable = r.data(disks) * sizeTb;
  return { raw, usable, redundancy: raw - usable, efficiency: (usable / raw) * 100, tolerance: r.tolerance(disks) };
}
