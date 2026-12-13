import { beforeEach, describe, expect, it } from 'vitest';
import i18n, { addModuleLocale, setLanguage, tm, detectLocale } from './index';
import fr from './locales/fr.json';
import en from './locales/en.json';

const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' && v ? keys(v, `${p}${k}.`) : [`${p}${k}`]));

describe('i18n', () => {
  beforeEach(async () => { localStorage.clear(); await setLanguage('fr'); });

  it('les fichiers FR et EN ont exactement les mêmes clés', () => {
    expect(keys(fr).sort()).toEqual(keys(en).sort());
  });

  it('aucune valeur vide', () => {
    for (const k of [...keys(fr)]) expect(i18n.t(k), k).not.toBe('');
  });

  it('bascule instantanée FR ↔ EN, mémorisée', async () => {
    expect(i18n.t('auth.submit')).toBe('Se connecter');
    await setLanguage('en');
    expect(i18n.t('auth.submit')).toBe('Sign in');
    expect(localStorage.getItem('ologicos.lang')).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(detectLocale()).toBe('en');
  });

  it('traductions de module fusionnées sous mod:<id>, sans collision avec le cœur', async () => {
    addModuleLocale('demo', 'fr', { widget: { title: 'Démo' }, auth: { submit: 'PIRATE' } });
    addModuleLocale('demo', 'en', { widget: { title: 'Demo' } });
    expect(i18n.t('widget.title', { ns: 'mod:demo' })).toBe('Démo');
    expect(i18n.t('auth.submit')).toBe('Se connecter'); // le cœur n'est pas écrasé par un module
    await setLanguage('en');
    expect(i18n.t('widget.title', { ns: 'mod:demo' })).toBe('Demo');
  });

  it('tm : clé du module, sinon texte de repli', () => {
    addModuleLocale('demo2', 'fr', { module: { name: 'Mon module' } });
    expect(tm('demo2', 'module.name')).toBe('Mon module');
    expect(tm('demo2', 'cle.inconnue', 'Repli')).toBe('Repli');
    expect(tm('demo2', undefined, 'x')).toBe('x');
  });

  it('pluriels', () => {
    expect(i18n.t('instances.count', { count: 1 })).toBe('1 instance');
    expect(i18n.t('instances.count', { count: 3 })).toBe('3 instances');
  });
});
