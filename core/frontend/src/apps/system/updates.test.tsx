import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../i18n';
import i18n from '../../i18n';
import UpdatesSection from './UpdatesSection';
import { useAuth } from '../../auth/session';
import { useUpdateProgress } from '../../store/updater';

const status = (over = {}) => ({
  currentVersion: '0.2.0', enabled: true, deploymentMode: 'standalone', githubRepo: 'Ordi-Logic/OlogicOS', checkedAt: '2026-12-14T10:00:00Z', lastError: null, running: null, dockerWebhook: null, autoEligible: false, updateAvailable: true,
  latest: { tagName: 'v0.3.0', version: '0.3.0', name: 'v0.3.0', publishedAt: '2026-12-13T10:00:00Z', body: '## Nouveautés\n- Super fonction <script>alert(1)</script>', htmlUrl: 'https://github.com/o/r/releases/v0.3.0', prerelease: false, kind: 'minor' },
  ...over,
});
const settings = { settings: { updater: { enabled: true, githubRepo: 'Ordi-Logic/OlogicOS', githubToken: '********', releaseChannel: 'stable', checkIntervalHours: 6, updateMode: 'manual', maintenanceWindow: { enabled: true, startHour: 2, endHour: 5 }, backupBeforeUpdate: true } }, overrides: {}, defaults: {}, rev: 1, updatedAt: null };

function mockApi(st = status(), calls: { url: string; init?: RequestInit }[] = []) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const u = String(url);
    const body = u.includes('/updater/status') ? st : u.includes('/updater/history') ? [{ id: 'h1', from: '0.1.0', to: '0.2.0', mode: 'auto', trigger: 'standalone', startedAt: '2026-12-01T02:10:00Z', finishedAt: '2026-12-01T02:14:00Z', durationMs: 240000, status: 'rolled_back', step: 'rolled_back', logs: [] }] : u.includes('/updater/apply') ? { historyId: 'h2' } : u.includes('/api/system/settings') ? settings : {};
    return new Response(JSON.stringify(body), { status: u.includes('/apply') ? 202 : 200 });
  }));
  return calls;
}
const wrap = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><UpdatesSection /></QueryClientProvider>);

describe('Section « Mises à jour & Versions »', () => {
  beforeEach(async () => {
    vi.restoreAllMocks(); await i18n.changeLanguage('fr'); useUpdateProgress.getState().clear();
    useAuth.setState({ user: { id: 'u1', email: 'a@x.io', role: 'admin', locale: 'fr', theme: 'ologicos-dark', customTheme: null, desktopLayout: [] }, status: 'authed' });
  });

  it('affiche versions, changelog Markdown sans HTML brut, politique avec jeton masqué et historique', async () => {
    mockApi(); wrap();
    await waitFor(() => expect(screen.getByTestId('latest-version')).toHaveTextContent('v0.3.0'));
    expect(screen.getByTestId('current-version')).toHaveTextContent('v0.2.0');
    expect(screen.getByText('Super fonction', { exact: false })).toBeInTheDocument();
    expect(document.querySelector('script')).toBeNull(); // HTML brut ignoré
    await waitFor(() => expect((screen.getByLabelText(/Jeton d'accès GitHub/) as HTMLInputElement).value).toBe('********'));
    await waitFor(() => expect(screen.getByText('Restaurée')).toBeInTheDocument());
  });

  it('installation : modale de confirmation avec changelog, puis POST /apply avec le tag', async () => {
    const calls = mockApi(); wrap();
    fireEvent.click(await screen.findByRole('button', { name: /Installer la mise à jour v0\.3\.0/ }));
    const dlg = await screen.findByRole('dialog');
    expect(dlg).toHaveTextContent('v0.2.0'); expect(dlg).toHaveTextContent('Super fonction');
    fireEvent.click(screen.getByRole('button', { name: 'Installer v0.3.0' }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/updater/apply'))).toBeTruthy());
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith('/updater/apply'))!.init!.body))).toEqual({ targetTag: 'v0.3.0' });
  });

  it('version majeure : avertissement visible ; mode Docker sans webhook : installation désactivée', async () => {
    mockApi(status({ latest: { ...status().latest, kind: 'major', version: '1.0.0', tagName: 'v1.0.0' } })); const r = wrap();
    fireEvent.click(await screen.findByRole('button', { name: /Installer la mise à jour v1\.0\.0/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/majeure/i);
    r.unmount();
    mockApi(status({ deploymentMode: 'docker', dockerWebhook: false })); wrap();
    expect(await screen.findByRole('button', { name: /Installer la mise à jour/ })).toBeDisabled();
  });

  it('progression en direct : étapes et console alimentées par system.update.progress', async () => {
    mockApi(status({ running: { historyId: 'h2', step: 'building', percent: 65, from: '0.2.0', to: '0.3.0' } })); wrap();
    expect(await screen.findByRole('progressbar')).toHaveAttribute('aria-valuenow', '65');
    useUpdateProgress.getState().set({ historyId: 'h2', step: 'rolled_back', percent: 0, status: 'rolled_back', message: 'HEALTHCHECK', from: '0.2.0', to: '0.3.0' });
    await waitFor(() => expect(screen.getAllByText('Restauré (rollback)').length).toBeGreaterThan(0));
  });

  it('bilingue : les mêmes clés existent en anglais', async () => {
    await i18n.changeLanguage('en'); mockApi(); wrap();
    expect(await screen.findByRole('button', { name: /Install update v0\.3\.0/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check now' })).toBeInTheDocument();
  });
});
