import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ru } from '@renderer/i18n/ru';

interface Props {
  children: ReactNode;
  /** a change of key (the screen) clears the error */
  resetKey: string;
}

/**
 * One broken screen must not take the whole desk down with it: the shell, the side nav and the Eye
 * stay alive, and the failure is shown as a system line instead of a black window.
 */
export class ScreenBoundary extends Component<Props, { error: Error | null; key: string }> {
  override state = { error: null as Error | null, key: this.props.resetKey };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  static getDerivedStateFromProps(props: Props, state: { error: Error | null; key: string }): { error: Error | null; key: string } | null {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null;
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('screen crashed', error, info.componentStack);
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="stack" style={{ padding: 'var(--space-6)' }}>
        <div className="mono">&gt; {ru.common.screenFailed}</div>
        <div className="mono dim">&gt; {error.message.slice(0, 300)}</div>
        <div>
          <button type="button" className="btn" onClick={() => this.setState({ error: null })}>
            {ru.common.retry}
          </button>
        </div>
      </div>
    );
  }
}
