import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useIsActive } from '../sdk/activity';
import type { WinState } from '../store/windows';
import { Window } from './Window';

const win: WinState = { id: 'w1', appId: 'a', windowType: 'app' as WinState['windowType'], x: 0, y: 0, w: 400, h: 300, z: 1, minimized: false, maximized: false, desktopId: null, sticky: false };
function Probe() { return <p data-testid="probe">{useIsActive() ? 'active' : 'idle'}</p>; }
const view = (w: WinState) => <Window win={w} title="t" icon="cpu"><Probe /></Window>;

describe('activité d’une fenêtre', () => {
  it('une fenêtre réduite est inactive, puis redevient active', () => {
    const r = render(view(win));
    expect(screen.getByTestId('probe')).toHaveTextContent('active');
    r.rerender(view({ ...win, minimized: true }));
    expect(screen.getByTestId('probe')).toHaveTextContent('idle');
    r.rerender(view(win));
    expect(screen.getByTestId('probe')).toHaveTextContent('active');
  });
});
