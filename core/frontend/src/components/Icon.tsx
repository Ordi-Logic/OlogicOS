const P: Record<string, string> = {
  box: 'M21 8l-9-5-9 5v8l9 5 9-5V8z M3 8l9 5 9-5 M12 13v8',
  folder: 'M3 6a1 1 0 011-1h5l2 2h9a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1V6z',
  file: 'M6 3h8l4 4v14H6V3z M14 3v4h4',
  refresh: 'M20 11a8 8 0 10-2.3 6.3 M20 4v7h-7',
  upload: 'M12 15V3 M7 8l5-5 5 5 M4 21h16',
  server: 'M5 3h14a2 2 0 012 2v4a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2z M5 13h14a2 2 0 012 2v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4a2 2 0 012-2z M7 7h.01 M7 17h.01',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  smartphone: 'M8 2h8a2 2 0 012 2v16a2 2 0 01-2 2H8a2 2 0 01-2-2V4a2 2 0 012-2z M11 18h2',
  cpu: 'M8 6h8a2 2 0 012 2v8a2 2 0 01-2 2H8a2 2 0 01-2-2V8a2 2 0 012-2z M9 2v4 M15 2v4 M9 18v4 M15 18v4 M2 9h4 M2 15h4 M18 9h4 M18 15h4',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z',
  settings: 'M12 9a3 3 0 100 6 3 3 0 000-6z M10.3 3h3.4l.5 2.4 1.7 1 2.3-.8 1.7 3-1.8 1.6v1.9l1.8 1.6-1.7 3-2.3-.8-1.7 1-.5 2.4h-3.4l-.5-2.4-1.7-1-2.3.8-1.7-3 1.8-1.6v-1.9L4.1 8.6l1.7-3 2.3.8 1.7-1 .5-2.4z',
  sliders: 'M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M1 14h6 M9 8h6 M17 16h6',
  mail: 'M3 5h18v14H3z M3 7l9 6 9-6',
  bell: 'M6 8a6 6 0 0112 0c0 7 3 9 3 9H3s3-2 3-9 M10.3 21a1.9 1.9 0 003.4 0',
  list: 'M8 6h13 M8 12h13 M8 18h13 M3 6h.01 M3 12h.01 M3 18h.01',
  contrast: 'M12 3a9 9 0 100 18 9 9 0 000-18z M12 3v18 M12 3a9 9 0 010 18',
  globe: 'M12 3a9 9 0 100 18 9 9 0 000-18z M3 12h18 M12 3a14 14 0 010 18 M12 3a14 14 0 000 18',
  layers: 'M12 2l10 6-10 6L2 8l10-6z M2 14l10 6 10-6',
  plug: 'M9 2v6 M15 2v6 M6 8h12v4a6 6 0 01-12 0V8z M12 18v4',
  logout: 'M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4 M16 17l5-5-5-5 M21 12H9',
  search: 'M11 4a7 7 0 100 14 7 7 0 000-14z M20 20l-4.2-4.2',
  plus: 'M12 5v14 M5 12h14',
  coffee: 'M4 8h13v6a5 5 0 01-5 5H9a5 5 0 01-5-5V8z M17 10h1.5a2.5 2.5 0 010 5H17 M7 2v3 M11 2v3 M14 2v3',
  x: 'M18 6L6 18 M6 6l12 12',
  minus: 'M5 12h14',
  square: 'M5 5h14v14H5z',
  restore: 'M9 9h11v11H9z M5 15V5h10',
  check: 'M20 6L9 17l-5-5',
  edit: 'M12 20h9 M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4 12.5-12.5z',
  trash: 'M3 6h18 M8 6V4h8v2 M6 6l1 14h10l1-14',
  user: 'M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2 M12 3a4 4 0 100 8 4 4 0 000-8z',
  grid: 'M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z',
  alert: 'M12 3l10 18H2L12 3z M12 10v5 M12 18h.01',
  key: 'M21 2l-2 2 M15.5 7.5l3 3L22 7l-3-3 M11 11a5 5 0 11-7.1 7.1A5 5 0 0111 11z M11 11l4.5-4.5',
  download: 'M12 3v12 M7 10l5 5 5-5 M4 21h16',
  copy: 'M9 9h11v11H9z M5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1',
  radar: 'M12 3a9 9 0 100 18 9 9 0 000-18z M12 7a5 5 0 105 5 M12 12l6-6 M12 12h.01',
  external: 'M14 3h7v7 M21 3l-9 9 M19 14v5a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2h5',
  play: 'M7 4l13 8-13 8V4z',
  pause: 'M8 4v16 M16 4v16',
  chevronLeft: 'M15 5l-7 7 7 7',
  chevronUp: 'M5 15l7-7 7 7',
  chevronDown: 'M5 9l7 7 7-7',
  chevronRight: 'M9 5l7 7-7 7',
  clock: 'M12 3a9 9 0 100 18 9 9 0 000-18z M12 7v5l3 3',
  monitor: 'M4 4h16a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1V5a1 1 0 011-1z M8 21h8 M12 16v5',
  star: 'M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3z',
  help: 'M12 3a9 9 0 100 18 9 9 0 000-18z M9.5 9.5a2.5 2.5 0 014.9.7c0 1.7-2.4 2.3-2.4 3.8 M12 17h.01',
  pin: 'M9 3h6l-1 6 3 3H7l3-3-1-6z M12 12v9',
  more: 'M5 12h.01 M12 12h.01 M19 12h.01',
  database: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6 M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6',
  home: 'M3 11l9-8 9 8 M5 10v10h14V10 M10 20v-6h4v6',
  expand: 'M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5',
  printer: 'M6 9V3h12v6 M6 18H4a1 1 0 01-1-1v-6a2 2 0 012-2h16a2 2 0 012 2v6a1 1 0 01-1 1h-2 M6 14h12v7H6z',
  lock: 'M6 11h12a1 1 0 011 1v8a1 1 0 01-1 1H6a1 1 0 01-1-1v-8a1 1 0 011-1z M8 11V7a4 4 0 018 0v4 M12 15v2',
  wifi: 'M5 12.5a10 10 0 0114 0 M8.5 16a5 5 0 017 0 M12 19.5h.01',
};

export type IconName = keyof typeof P;
export const hasIcon = (name?: string): name is IconName => !!name && name in P;

export function Icon({ name, size = 18, className = '' }: { name?: string; size?: number; className?: string }) {
  const d = (hasIcon(name) ? P[name] : P.box)!;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
