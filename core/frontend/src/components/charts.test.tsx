import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Meter, Sparkline } from './charts';

describe('Meter', () => {
  it('borne la valeur à 0–100 et signale le dépassement de seuil', () => {
    const { rerender } = render(<Meter label="CPU" value={250} warn={90} />);
    expect(screen.getByRole('meter', { name: 'CPU' })).toHaveAttribute('aria-valuenow', '100');
    expect(screen.getByText('250 %')).toHaveClass('text-hud-warn');
    rerender(<Meter label="CPU" value={40} warn={90} />);
    expect(screen.getByText('40 %')).not.toHaveClass('text-hud-warn');
    rerender(<Meter label="CPU" value={null} />);
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '0');
  });
});

describe('Sparkline', () => {
  it('moins de deux points : graphique vide mais accessible', () => {
    const { container } = render(<Sparkline values={[3]} label="Latence" />);
    expect(screen.getByRole('img', { name: 'Latence' })).toBeInTheDocument();
    expect(container.querySelectorAll('path')).toHaveLength(0);
  });
  it('les valeurs nulles interrompent la courbe (pas de ligne fantôme)', () => {
    const { container } = render(<Sparkline values={[1, 2, null, 3, 4]} label="x" />);
    const line = container.querySelectorAll('path')[1]!.getAttribute('d')!;
    expect(line.match(/M/g)).toHaveLength(2);
  });
});
