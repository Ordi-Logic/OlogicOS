import { describe, expect, it } from 'vitest';
import { deviceOf, resolveViewportMode } from './useViewportMode';

describe('useViewportMode', () => {
  it('classe les largeurs', () => {
    expect(deviceOf(390)).toBe('mobile');
    expect(deviceOf(767)).toBe('mobile');
    expect(deviceOf(768)).toBe('tablet');
    expect(deviceOf(1023)).toBe('tablet');
    expect(deviceOf(1024)).toBe('desktop');
  });
  it('auto : Pocket uniquement sous 768 px', () => {
    expect(resolveViewportMode(390, 'auto')).toBe('pocket');
    expect(resolveViewportMode(844, 'auto', true)).toBe('pocket'); // téléphone en paysage
    expect(resolveViewportMode(844, 'desktop', true)).toBe('desktop'); // le choix forcé l'emporte
    expect(resolveViewportMode(800, 'auto')).toBe('desktop');
    expect(resolveViewportMode(1440, 'auto')).toBe('desktop');
  });
  it('le mode forcé l\'emporte', () => {
    expect(resolveViewportMode(1440, 'pocket')).toBe('pocket');
    expect(resolveViewportMode(390, 'desktop')).toBe('desktop');
  });
});
