import { describe, expect, it } from 'vitest';
import { createRegistry, loadModuleLocales, registry, type GlobSources } from './index';
import i18n from '../i18n';
import type { Manifest } from '../types';

const manifest = (id: string): Manifest => ({ id, version: '1.0.0', name: id, instanceConfig: { schema: [] } });
const loader = () => Promise.resolve({ default: () => null });

function sources(extra: Partial<GlobSources> = {}): GlobSources {
  return {
    manifests: {
      '/m/ping/module.json': manifest('ping'),
      '/m/_template/module.json': manifest('_template'),
      '/m/wrong/module.json': manifest('autre-id'),
      '/m/headless/module.json': manifest('headless'),
    },
    widgets: { '/m/ping/ui/Widget.tsx': loader, '/m/orphan/ui/Widget.tsx': loader },
    workspaces: { '/m/ping/ui/Workspace.tsx': loader },
    settings: {},
    ...extra,
  };
}

describe('registre des UI de modules', () => {
  it('découvre les modules et rattache widget et workspace', () => {
    const r = createRegistry(sources());
    const ping = r.get('ping')!;
    expect(ping.Widget).toBeDefined();
    expect(ping.Workspace).toBeDefined();
    expect(ping.Settings).toBeUndefined();
  });

  it('ignore _template, les manifestes dont l\'id ≠ dossier, et les UI orphelines', () => {
    const r = createRegistry(sources());
    expect([...r.keys()].sort()).toEqual(['headless', 'ping']);
    expect(r.has('orphan')).toBe(false);
  });

  it('module sans UI : présent, sans composants', () => {
    const h = createRegistry(sources()).get('headless')!;
    expect(h.Widget).toBeUndefined();
    expect(h.Workspace).toBeUndefined();
  });

  it('traductions : seule la langue demandée est fusionnée, pour les modules du registre', async () => {
    const id = [...registry.keys()][0]!;
    i18n.removeResourceBundle('en', `mod:${id}`);
    i18n.removeResourceBundle('fr', `mod:${id}`);
    await loadModuleLocales('en');
    expect(i18n.hasResourceBundle('en', `mod:${id}`)).toBe(true);
    expect(i18n.hasResourceBundle('fr', `mod:${id}`)).toBe(false);
  });

  it('registre réel : aucun module pour l\'instant et _template jamais embarqué', async () => {
    const { registry } = await import('./index');
    expect(registry.has('_template')).toBe(false);
  });
});
