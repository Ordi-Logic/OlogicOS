import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SupportButton } from './SupportButton';

let edition = 'community';
vi.mock('../store/license', () => ({ useLicense: () => ({ data: { edition } }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

describe('SupportButton', () => {
  it('community : lien externe sûr vers Buy Me a Coffee', () => {
    edition = 'community';
    render(<SupportButton />);
    const a = screen.getByTestId('support-coffee');
    expect(a).toHaveAttribute('href', 'https://buymeacoffee.com/ordilogicw');
    expect(a).toHaveAttribute('target', '_blank');
    expect(a.getAttribute('rel')).toContain('noopener');
  });
  it.each(['pro', 'enterprise'])('%s : absent', (e) => {
    edition = e;
    render(<SupportButton />);
    expect(screen.queryByTestId('support-coffee')).toBeNull();
  });
});
