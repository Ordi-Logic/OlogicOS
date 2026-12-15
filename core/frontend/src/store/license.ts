import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../auth/session';

export type Edition = 'community' | 'pro' | 'enterprise';
export type LicenseState = 'community' | 'active' | 'grace_period' | 'expired';

export interface LicenseStatus {
  edition: Edition;
  licensedTier: Edition | null;
  state: LicenseState;
  licensedTo: string | null;
  licenseId: string | null;
  issuedAt: string | null;
  expiresAt: string | null;
  supportUntil: string | null;
  daysRemaining: number | null;
  graceDaysRemaining: number | null;
  graceEndsAt: string | null;
  maxInstances: number; // -1 = illimité
  currentInstances: number;
  features: string[];
  availableFeatures: string[];
}

export const LICENSE_QK = ['license'];
export const useLicense = () => useQuery({ queryKey: LICENSE_QK, queryFn: () => apiFetch<LicenseStatus>('/api/system/license'), staleTime: 30_000 });
