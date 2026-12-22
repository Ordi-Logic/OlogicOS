import { useMutation } from '@tanstack/react-query';
import { apiFetch, replaceSession, useAuth } from '../../auth/session';
import type { User } from '../../types';

export type ProfilePatch = Partial<Pick<User, 'username' | 'firstName' | 'lastName' | 'displayName' | 'mobile' | 'phone' | 'jobTitle' | 'organization' | 'avatar' | 'timezone' | 'dateFormat' | 'timeFormat' | 'notifications' | 'email' | 'sshPublicKeys'>> & { currentPassword?: string; newPassword?: string };
interface Result { user: User; accessToken?: string }

/** Enregistre le profil. Changement de courriel/mot de passe : le serveur renvoie un nouveau jeton (autres sessions révoquées). */
export function useSaveProfile() {
  return useMutation({
    mutationFn: (patch: ProfilePatch) => apiFetch<Result>('/api/auth/profile', { method: 'PATCH', json: patch }),
    onSuccess: (r) => { if (r.accessToken) replaceSession(r.accessToken, r.user); else useAuth.getState().setUser(r.user); },
  });
}
