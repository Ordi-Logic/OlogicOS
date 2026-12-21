import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../auth/session';

export type IdpType = 'ldap' | 'oidc';
export interface GroupMapping { match: string; role?: 'viewer' | 'operator' | 'admin'; groupId?: string }
export interface IdentityProvider {
  id: string; type: IdpType; name: string; enabled: boolean; autoCreate: boolean; allowAdminMapping: boolean;
  defaultRole: 'viewer' | 'operator'; defaultGroupIds: string[]; groupMappings: GroupMapping[];
  config: Record<string, string | boolean | number | undefined>;
  /** Champs secrets définis (valeur toujours masquée). */
  secrets: Record<string, string>;
}
export type IdentityBody = Partial<Omit<IdentityProvider, 'id' | 'secrets'>> & { secret?: string; testUsername?: string };
export interface TestResult { ok: boolean; code?: string; userFound?: boolean; ambiguous?: boolean }

const QK = ['system-identity-providers'];
const BASE = '/api/system/identity-providers';

export const useIdentityProviders = () => useQuery({ queryKey: QK, queryFn: () => apiFetch<IdentityProvider[]>(BASE) });

export function useIdentityActions() {
  const qc = useQueryClient();
  const opts = { onSuccess: () => qc.invalidateQueries({ queryKey: QK }) };
  return {
    create: useMutation({ mutationFn: (body: IdentityBody) => apiFetch<IdentityProvider>(BASE, { method: 'POST', json: body }), ...opts }),
    update: useMutation({ mutationFn: ({ id, body }: { id: string; body: IdentityBody }) => apiFetch<IdentityProvider>(`${BASE}/${id}`, { method: 'PATCH', json: body }), ...opts }),
    remove: useMutation({ mutationFn: (id: string) => apiFetch<{ ok: true }>(`${BASE}/${id}`, { method: 'DELETE' }), ...opts }),
    test: useMutation({ mutationFn: ({ id, body }: { id?: string; body: IdentityBody }) => apiFetch<TestResult>(id ? `${BASE}/${id}/test` : `${BASE}/test`, { method: 'POST', json: body }) }),
  };
}
