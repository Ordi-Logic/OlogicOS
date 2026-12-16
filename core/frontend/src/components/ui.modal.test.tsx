import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import '../i18n';
import { Modal } from './ui';

test("Modal est rendue dans <body>, hors de la fenêtre qui l'ouvre", () => {
  const { container } = render(<div style={{ overflow: 'hidden' }}><Modal title="T" onClose={() => {}}>contenu</Modal></div>);
  const dialog = screen.getByRole('dialog');
  expect(container.contains(dialog)).toBe(false);
  expect(dialog.parentElement?.parentElement).toBe(document.body);
});
