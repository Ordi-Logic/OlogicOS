import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import '../i18n';
import { Modal, clampModalPos } from './ui';

test("Modal est rendue dans <body>, hors de la fenêtre qui l'ouvre", () => {
  const { container } = render(<div style={{ overflow: 'hidden' }}><Modal title="T" onClose={() => {}}>contenu</Modal></div>);
  const dialog = screen.getByRole('dialog');
  expect(container.contains(dialog)).toBe(false);
  expect(dialog.parentElement?.parentElement).toBe(document.body);
});

test('clampModalPos garde la modale dans le viewport, haut prioritaire', () => {
  const p = { x: 0, y: 0 };
  expect(clampModalPos(p, { left: 10, right: 110, top: -50, bottom: 950 }, 800, 600)).toEqual({ x: 0, y: 50 });
  expect(clampModalPos(p, { left: 10, right: 110, top: 100, bottom: 700 }, 800, 600)).toEqual({ x: 0, y: -100 });
  expect(clampModalPos(p, { left: -20, right: 80, top: 0, bottom: 100 }, 800, 600)).toEqual({ x: 20, y: 0 });
});
