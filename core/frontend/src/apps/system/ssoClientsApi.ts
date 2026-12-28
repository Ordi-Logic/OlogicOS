import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../auth/session';

export type SsoClientType = 'confidential' | 'public' | 'forward';
export interface SsoClient {
  id: string; type: SsoClientType; name: string; enabled: boolean; emailVerified: boolean; hasSecret: boolean;
  redirectUris: string[]; postLogoutRedirectUris: string[]; appUrl: string | null;
  allowedUserIds: string[]; allowedGroupIds: string[];
}
export type SsoClientBody = Partial<Omit<SsoClient, 'id' | 'hasSecret'>>;
export interface SsoClientResult { client: SsoClient; secret?: string }

const QK = ['system-sso-clients'];
const BASE = '/api/system/idp/clients';

export const useSsoClients = () => useQuery({ queryKey: QK, queryFn: () => apiFetch<SsoClient[]>(BASE) });
export const useSsoInfo = () => useQuery({ queryKey: ['system-sso-info'], queryFn: () => apiFetch<{ licensed: boolean; issuer: string | null }>('/api/system/idp/info') });

export function useSsoActions() {
  const qc = useQueryClient();
  const opts = { onSuccess: () => qc.invalidateQueries({ queryKey: QK }) };
  return {
    create: useMutation({ mutationFn: (body: SsoClientBody) => apiFetch<SsoClientResult>(BASE, { method: 'POST', json: body }), ...opts }),
    update: useMutation({ mutationFn: ({ id, body }: { id: string; body: SsoClientBody }) => apiFetch<SsoClientResult>(`${BASE}/${id}`, { method: 'PATCH', json: body }), ...opts }),
    regenerate: useMutation({ mutationFn: (id: string) => apiFetch<SsoClientResult>(`${BASE}/${id}/secret`, { method: 'POST', json: {} }), ...opts }),
    remove: useMutation({ mutationFn: (id: string) => apiFetch<{ ok: true }>(`${BASE}/${id}`, { method: 'DELETE' }), ...opts }),
  };
}
