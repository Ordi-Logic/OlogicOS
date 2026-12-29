import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../i18n';
import i18n from '../../i18n';
import LicenseSection from './LicenseSection';
import * as session from '../../auth/session';
import type { LicenseStatus } from '../../store/license';

const base: LicenseStatus = { edition: 'community', licensedTier: null, state: 'community', licensedTo: null, licenseId: null, issuedAt: null, expiresAt: null, supportUntil: null,
  daysRemaining: null, graceDaysRemaining: null, graceEndsAt: null, maxInstances: 5, currentInstances: 3, features: [], availableFeatures: ['report-builder', 'incident-escalation', 'auto-updater', 'integrations-pro'] };
const pro: LicenseStatus = { ...base, edition: 'pro', licensedTier: 'pro', state: 'active', licensedTo: 'Clinique Saint-Charles', licenseId: 'abc', maxInstances: 25, currentInstances: 12, features: ['report-builder'], expiresAt: '2030-01-01T00:00:00Z', daysRemaining: 400 };

const show = (st: LicenseStatus) => {
  vi.spyOn(session, 'apiFetch').mockResolvedValue(st);
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><LicenseSection /></QueryClientProvider>);
};

describe('Licence & Édition', () => {
  beforeEach(async () => { vi.restoreAllMocks(); await i18n.changeLanguage('fr'); });

  it('Pro : badge, titulaire, jauge 12 / 25, fonctionnalités cochées/grisées', async () => {
    show(pro);
    expect((await screen.findByTestId('license-badge')).textContent).toBe('OlogicOS Pro');
    expect(screen.getByText('Clinique Saint-Charles')).toBeTruthy();
    expect(screen.getByTestId('license-usage').textContent).toBe('12 / 25 instances actives');
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('12');
    expect(screen.getByTestId('feature-report-builder').dataset.enabled).toBe('true');
    expect(screen.getByTestId('feature-auto-updater').dataset.enabled).toBe('false');
  });

  it('Enterprise illimité ; période de grâce → bandeau ambre ; expirée → bandeau d\'erreur', async () => {
    const { unmount } = show({ ...pro, edition: 'enterprise', maxInstances: -1 });
    expect((await screen.findByTestId('license-usage')).textContent).toContain('Illimité');
    unmount();
    const g = show({ ...pro, state: 'grace_period', graceDaysRemaining: 9, graceEndsAt: '2030-01-10T00:00:00Z' });
    expect((await screen.findByTestId('license-grace')).textContent).toContain('9');
    g.unmount();
    show({ ...base, state: 'expired', licensedTo: 'X', expiresAt: '2020-01-01T00:00:00Z' });
    expect(await screen.findByTestId('license-expired')).toBeTruthy();
  });

  it('activation : erreur de signature traduite (FR puis EN), bouton désactivé sans clé', async () => {
    show(base);
    const btn = await screen.findByRole('button', { name: 'Activer la licence' });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    vi.spyOn(session, 'apiFetch').mockRejectedValue(new session.ApiError(400, 'INVALID_LICENSE_SIGNATURE'));
    fireEvent.change(screen.getByTestId('license-key'), { target: { value: 'OLOGIC-V1.a.b' } });
    fireEvent.click(btn);
    expect((await screen.findByRole('alert')).textContent).toContain('Signature invalide');
    await i18n.changeLanguage('en');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Invalid signature'));
  });

  it('identifiant de l\'instance et état du dernier envoi', async () => {
    const { unmount } = show({ ...base, instanceId: 'uuid-1', checkin: { enabled: true, lastCheckinAt: '2026-01-01T00:00:00Z', lastResult: 'HTTP_503' } });
    expect((await screen.findByTestId('instance-id')).textContent).toBe('uuid-1');
    expect(screen.getByTestId('license-checkin').textContent).toContain('HTTP_503');
    unmount();
    show({ ...base, instanceId: 'uuid-1', checkin: { enabled: false, lastCheckinAt: null, lastResult: null } });
    expect((await screen.findByTestId('license-checkin')).textContent).toBe('Annonce en ligne désactivée.');
  });
});
