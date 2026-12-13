import { Component, type ReactNode } from 'react';

interface Props { fallback: (error: Error, reset: () => void) => ReactNode; children: ReactNode; resetKey?: unknown }

/** Un module qui plante ne doit jamais emporter le shell : chaque widget/fenêtre est isolé. */
export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error('[module]', error); }
  componentDidUpdate(prev: Props) { if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null }); }
  render() { return this.state.error ? this.props.fallback(this.state.error, () => this.setState({ error: null })) : this.props.children; }
}
