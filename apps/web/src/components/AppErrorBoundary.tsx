import { Component, type ReactNode } from 'react';

import { reportError } from '@/lib/sentry';

import { ErrorScreen } from './ErrorScreen';

interface State {
  failed: boolean;
  eventId: string | undefined;
}

/** Catches a crash anywhere in the app, reports it and shows the error screen. */
export class AppErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { failed: false, eventId: undefined };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    this.setState({ eventId: reportError(error) });
  }

  override render() {
    return this.state.failed ? <ErrorScreen eventId={this.state.eventId} /> : this.props.children;
  }
}
