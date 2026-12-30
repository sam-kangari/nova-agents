// Shown instead of an empty window when a screen cannot be drawn.
import { Component } from "react";
import type { ReactNode } from "react";
import { Icon } from "./icons.tsx";

export class ErrorScreen extends Component<{ children: ReactNode }, { message: string | null }> {
  override state: { message: string | null } = { message: null };

  static getDerivedStateFromError(error: unknown) {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  override render() {
    if (this.state.message === null) return this.props.children;
    return (
      <div className="loading drag" role="alert">
        <div className="stack error-screen">
          <span className="empty-emblem"><Icon name="warning" size={26} /></span>
          <h1>This screen could not be shown</h1>
          <p className="wrap">The team and the architect are not affected. Load the window again to go on.</p>
          <p className="wrap mono">{this.state.message}</p>
          <button className="btn primary" autoFocus onClick={() => location.reload()}>
            <Icon name="retry" size={14} />Load again
          </button>
        </div>
      </div>
    );
  }
}
