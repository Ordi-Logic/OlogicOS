import type { User } from '../types';

const initials = (u: Pick<User, 'displayName' | 'firstName' | 'lastName' | 'email'>) => {
  const f = u.firstName?.trim(); const l = u.lastName?.trim();
  if (f || l) return `${f?.[0] ?? ''}${l?.[0] ?? ''}`.toUpperCase();
  const words = (u.displayName ?? u.email).trim().split(/[\s@._-]+/).filter(Boolean);
  return (words[0]?.[0] ?? '?').concat(words.length > 1 ? words[1][0] : '').toUpperCase();
};

/** Photo de profil (data-URL) ou initiales ; purement décoratif (le nom est toujours affiché à côté). */
export function Avatar({ user, size = 32 }: { user: Pick<User, 'displayName' | 'firstName' | 'lastName' | 'email' | 'avatar'>; size?: number }) {
  const style = { width: size, height: size, fontSize: Math.round(size * 0.4) };
  return user.avatar
    ? <img src={user.avatar} alt="" aria-hidden="true" style={style} className="shrink-0 rounded-full border border-hud-border object-cover" />
    : <span aria-hidden="true" style={style} className="grid shrink-0 place-items-center rounded-full border border-hud-border bg-hud-accent/20 font-semibold text-hud-primary">{initials(user)}</span>;
}
