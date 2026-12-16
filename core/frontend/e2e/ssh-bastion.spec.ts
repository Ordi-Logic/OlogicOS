// E2E du module REEL ssh-bastion : faux serveur SSH (ssh2) lancé par le test, bureau, vrai xterm dans le navigateur,
// pont Socket.io, diffusion clavier, audit sans secret et outil MCP. Aucun matériel requis.
import net from 'node:net';
import ssh2 from 'ssh2';
import { expect, test } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { openApp, launcherHas } from './helpers';

const { Server, utils } = ssh2;
const BACKEND = 'http://127.0.0.1:3101';
const MCP_KEY = 'e2e-mcp-root-key-0123456789-abc';
const PASS = 'e2e-ssh-secret-pass';

/** Faux serveur SSH : shell qui fait écho des frappes et répond `out:<ligne>` ; exec répond `exec:<commande>`. */
async function startSsh() {
  const keys = utils.generateKeyPairSync('ed25519');
  const state = { lines: [] as string[], shells: 0, closed: 0 };
  const clients = new Set<{ end: () => void }>();
  const server = new Server({ hostKeys: [keys.private] }, (client) => {
    clients.add(client); client.on('close', () => clients.delete(client));
    client.on('error', () => {});
    client.on('authentication', (ctx) => (ctx.method === 'password' && ctx.username === 'bob' && ctx.password === PASS ? ctx.accept() : ctx.reject(['password'])));
    client.on('ready', () => client.on('session', (accept) => {
      const session = accept();
      session.on('pty', (a) => a());
      session.on('window-change', (a) => a?.());
      session.on('shell', (acc) => {
        const st = acc(); state.shells++;
        st.write('fake$ ');
        let line = '';
        st.on('data', (d: Buffer) => {
          for (const ch of d.toString()) {
            if (ch === '\r') { state.lines.push(line); st.write(`\r\nout:${line}\r\nfake$ `); line = ''; } else { line += ch; st.write(ch); }
          }
        });
        let done = false;
        st.on('close', () => { if (!done) { done = true; state.closed++; } });
      });
      session.on('exec', (acc, _rej, info) => { const s = acc(); s.write(`exec:${info.command}\n`); s.exit(0); s.end(); });
    }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as net.AddressInfo).port;
  return { port, state, // Le backend garde sa connexion poolée 60 s : on la coupe pour ne pas attendre.
    close: () => new Promise<void>((r) => { server.close(() => r()); clients.forEach((c) => c.end()); }) };
}

test('ssh-bastion : cible fédérée, terminal réel, snippet, diffusion, audit sans secret, MCP', async ({ page, request }) => {
  const ssh = await startSsh();
  try {
    const login = await request.post(`${BACKEND}/api/auth/login`, { data: { email: 'admin@example.com', password: 'e2e-password-1' } });
    const headers = { authorization: `Bearer ${(await login.json()).accessToken}` };
    const created = await request.post(`${BACKEND}/api/instances`, {
      headers, data: { moduleId: 'ssh-bastion', name: 'srv-e2e', config: { instanceName: 'srv-e2e', group: 'Serveurs', environment: 'prod', osType: 'linux', host: '127.0.0.1', port: ssh.port, username: 'bob', authType: 'password', password: PASS, recordSessionTranscript: true } },
    });
    expect(created.status(), await created.text()).toBe(201);
    const id = (await created.json()).id as string;

    // Les secrets ne sortent jamais du serveur : ni dans les cibles, ni dans l'instance.
    const targets = await request.get(`${BACKEND}/api/modules/ssh-bastion/targets`, { headers });
    expect(targets.status()).toBe(200);
    expect(await targets.text()).toContain('srv-e2e');
    expect(await targets.text()).not.toContain(PASS);
    expect(await (await request.get(`${BACKEND}/api/instances/${id}`, { headers })).text()).not.toContain(PASS);

    await page.goto('/');
    await page.getByLabel('Adresse e-mail').fill('admin@example.com');
    await page.getByLabel('Mot de passe').fill('e2e-password-1');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await launcherHas(page, 'ssh-bastion');
    await openApp(page, 'ssh-bastion');
    const ws = page.getByTestId('ssh-workspace');
    await expect(ws).toBeVisible();

    // Double-clic sur la cible : onglet « production » et vrai terminal xterm connecté.
    await ws.getByTestId('ssh-target').filter({ hasText: 'srv-e2e' }).last().dblclick();
    const tab = ws.getByTestId('ssh-tab').first();
    await expect(tab).toHaveAttribute('data-env', 'prod');
    await expect(tab).toContainText('Production');
    const term = ws.locator('.xterm').first();
    await expect(term).toContainText('fake$');
    await term.click();
    await page.keyboard.type('uname -a');
    await page.keyboard.press('Enter');
    await expect(term).toContainText('out:uname -a');
    expect(ssh.state.lines).toContain('uname -a');

    // Snippet : inséré (sans exécution) dans le terminal actif.
    await ws.getByTestId('ssh-snippet-insert').first().click();
    await expect(term).toContainText('journalctl');
    expect(ssh.state.lines).toHaveLength(1);

    // Second onglet + diffusion : confirmation, bandeau, une frappe atteint les deux sessions.
    await ws.getByTestId('ssh-target').filter({ hasText: 'srv-e2e' }).last().dblclick();
    await expect(ws.getByTestId('ssh-tab')).toHaveCount(2);
    await expect.poll(() => ssh.state.shells).toBe(2);
    await ws.getByTestId('ssh-broadcast').click();
    await ws.getByTestId('ssh-broadcast-confirm').click();
    await expect(ws.getByTestId('ssh-broadcast-banner')).toBeVisible();
    for (const box of await ws.getByRole('checkbox').all()) if (!(await box.isChecked())) await box.check();
    await expect(ws.getByTestId('ssh-broadcast-banner')).toContainText('2 onglet');
    await ws.locator('.xterm').nth(1).click();
    await page.keyboard.type('hello');
    await page.keyboard.press('Enter');
    await expect.poll(() => ssh.state.lines.filter((l) => l.endsWith('hello')).length).toBe(2);
    await ws.getByTestId('ssh-broadcast').click();
    await expect(ws.getByTestId('ssh-broadcast-banner')).toHaveCount(0);

    // Fermeture des onglets : sessions fermées côté serveur, audit consultable, transcript nettoyé et sans secret.
    for (let n = await ws.getByTestId('ssh-tab').count(); n > 0; n--) await ws.getByRole('button', { name: /^Fermer srv-e2e/ }).first().click();
    await expect(ws.getByTestId('ssh-tab')).toHaveCount(0);
    await expect.poll(() => ssh.state.closed).toBe(2);
    await expect.poll(async () => ((await (await request.get(`${BACKEND}/api/modules/ssh-bastion/audit`, { headers })).json()).entries as { endedAt: string | null }[]).filter((e) => e.endedAt).length).toBe(2);
    const entries = (await (await request.get(`${BACKEND}/api/modules/ssh-bastion/audit`, { headers })).json()).entries as { sessionId: string; transcript?: string }[];
    expect(entries.every((e) => e.transcript === undefined)).toBe(true); // la liste n'expose jamais le transcript
    const transcripts = await Promise.all(entries.map(async (e) => (await (await request.get(`${BACKEND}/api/modules/ssh-bastion/audit/${e.sessionId}`, { headers })).json()).transcript as string));
    expect(transcripts.join('\n')).toContain('out:uname -a');
    expect(transcripts.join('\n')).not.toContain(PASS);
    expect(transcripts.join('\n')).not.toMatch(/\x1b/);

    // MCP : outils déclarés, exécution ponctuelle sans secret dans la réponse.
    const c = new Client({ name: 'e2e', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${BACKEND}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${MCP_KEY}` } } }));
    const names = (await c.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('ssh_bastion_')).sort();
    expect(names).toEqual(['ssh_bastion_exec_adhoc', 'ssh_bastion_exec_command', 'ssh_bastion_get_active_sessions', 'ssh_bastion_get_host_key', 'ssh_bastion_list_available_targets']);
    const listed = await c.callTool({ name: 'ssh_bastion_list_available_targets', arguments: { instanceId: id } });
    const targetId = JSON.parse((listed.content as { text: string }[])[0].text).targets[0].id as string;
    const r = await c.callTool({ name: 'ssh_bastion_exec_command', arguments: { instanceId: id, targetId, command: 'whoami' } });
    expect(JSON.stringify(r)).toContain('exec:whoami');
    expect(JSON.stringify(r)).not.toContain(PASS);
    await c.close();
  } finally { await ssh.close(); }
});
