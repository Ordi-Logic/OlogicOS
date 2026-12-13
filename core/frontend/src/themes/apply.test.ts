import { beforeEach, describe, expect, it } from 'vitest';
import { applyTheme, contrastOn, resolveBase, HEX } from './apply';

describe('thèmes', () => {
  beforeEach(() => { document.documentElement.removeAttribute('data-theme'); document.documentElement.removeAttribute('style'); localStorage.clear(); });

  it('applique thème et base sur <html>, mémorise pour le prochain chargement', () => {
    applyTheme({ theme: 'ologicos-light', customTheme: null });
    expect(document.documentElement.dataset.theme).toBe('ologicos-light');
    expect(document.documentElement.dataset.base).toBe('light');
    expect(JSON.parse(localStorage.getItem('ologicos.theme')!)).toMatchObject({ theme: 'ologicos-light', base: 'light' });
  });

  it('thème personnalisé : accent + contraste ; retiré en quittant le thème', () => {
    applyTheme({ theme: 'custom', customTheme: { base: 'light', accent: '#ffee00' } });
    const s = document.documentElement.style;
    expect(document.documentElement.dataset.base).toBe('light');
    expect(s.getPropertyValue('--custom-accent')).toBe('#ffee00');
    expect(s.getPropertyValue('--custom-contrast')).toBe('#031018'); // accent clair → texte sombre
    applyTheme({ theme: 'ologicos-dark', customTheme: { base: 'light', accent: '#ffee00' } });
    expect(s.getPropertyValue('--custom-accent')).toBe('');
    expect(document.documentElement.dataset.base).toBe('dark');
  });

  it('une couleur invalide n\'est jamais injectée dans le style (pas d\'injection CSS)', () => {
    applyTheme({ theme: 'custom', customTheme: { base: 'dark', accent: 'red;background:url(x)' } });
    expect(document.documentElement.style.getPropertyValue('--custom-accent')).toBe('');
    expect(HEX.test('#12abEF')).toBe(true);
    expect(HEX.test('#12abE')).toBe(false);
  });

  it('contraste : blanc sur accent sombre, noir sur accent clair', () => {
    expect(contrastOn('#000080')).toBe('#ffffff');
    expect(contrastOn('#22d3ee')).toBe('#031018');
    expect(resolveBase({ theme: 'custom', customTheme: null })).toBe('dark');
  });
});
