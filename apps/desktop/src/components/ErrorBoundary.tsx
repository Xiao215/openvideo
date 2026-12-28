import React from "react";
import { AlertTriangle, ChevronDown, ChevronRight, FolderKanban, RotateCcw } from "lucide-react";

interface ErrorBoundaryProps {
  children: React.ReactNode;
  title?: string;
  description?: string;
  compact?: boolean;
  onReset?: () => void;
  onReturnToProjects?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  componentStack: string;
  detailsOpen: boolean;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      componentStack: "",
      detailsOpen: false,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    this.setState({ componentStack: info.componentStack || "" });
    // eslint-disable-next-line no-console
    console.error("[OpenVideo ErrorBoundary]", error, info.componentStack);
  }

  private handleTryAgain = () => {
    this.setState({ hasError: false, error: null, componentStack: "", detailsOpen: false });
    this.props.onReset?.();
  };

  private handleReturnToProjects = () => {
    this.setState({ hasError: false, error: null, componentStack: "", detailsOpen: false });
    this.props.onReturnToProjects?.();
  };

  private handleReload = () => {
    window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const {
      title = "Something went wrong",
      description = "OpenVideo ran into an unexpected render error. Your saved project files remain intact on disk.",
      compact = false,
      onReturnToProjects,
    } = this.props;
    const { error, componentStack, detailsOpen } = this.state;
    const stackText = [error?.stack || error?.message || "Unknown error", componentStack.trim()]
      .filter(Boolean)
      .join("\n\nComponent Stack:\n");

    return (
      <div
        className={`error-boundary-shell${compact ? " compact" : ""}`}
        role="alert"
        data-testid="error-boundary-fallback"
      >
        <div className="error-boundary-card">
          <div className="error-boundary-header">
            <span className="error-boundary-icon" aria-hidden="true">
              <AlertTriangle size={compact ? 16 : 20} />
            </span>
            <div className="error-boundary-heading">
              <h2 className="error-boundary-title">{title}</h2>
              <p className="error-boundary-desc">{description}</p>
            </div>
          </div>

          <div className="error-boundary-actions">
            {compact && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={this.handleTryAgain}
              >
                <RotateCcw size={13} />
                <span>Retry Panel</span>
              </button>
            )}
            <button
              type="button"
              className={`btn${compact ? " btn-sm" : " btn-primary"}`}
              onClick={this.handleReload}
            >
              <RotateCcw size={13} />
              <span>Reload Studio</span>
            </button>
            {onReturnToProjects && (
              <button
                type="button"
                className={`btn${compact ? " btn-sm" : ""}`}
                onClick={this.handleReturnToProjects}
              >
                <FolderKanban size={13} />
                <span>Return to Projects</span>
              </button>
            )}
          </div>

          <div className="error-boundary-details">
            <button
              type="button"
              className="error-boundary-details-toggle"
              onClick={() => this.setState((s) => ({ detailsOpen: !s.detailsOpen }))}
              aria-expanded={detailsOpen}
            >
              {detailsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <span>Error diagnostics</span>
            </button>
            {detailsOpen && (
              <pre className="error-boundary-stack">{stackText}</pre>
            )}
          </div>
        </div>
      </div>
    );
  }
}
