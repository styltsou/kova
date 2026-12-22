import { Component, type ErrorInfo, type ReactNode } from "react";
import { RotateCw, TriangleAlert } from "lucide-react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * The last line of defence: a render error anywhere below shows a designed screen instead of
 * a blank window. Nothing here touches the filesystem; Try again remounts the app, and Reload
 * window starts over from disk.
 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Kept for the native logs; the screen says only what a person needs.
    console.error("Kova crashed while rendering:", error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;

    return (
      <div
        role="alert"
        className="flex h-full min-h-screen flex-col items-center justify-center bg-background px-6 text-center text-foreground"
      >
        <span className="mb-4 flex size-11 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <TriangleAlert className="size-5" aria-hidden="true" />
        </span>
        <h1 className="text-sm font-medium">Something went wrong</h1>
        <p className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">
          Kova hit an unexpected error. Your photos are untouched on disk.
        </p>
        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-muted"
          >
            <RotateCw className="size-3.5" aria-hidden="true" />
            Try again
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex h-7 items-center rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/85"
          >
            Reload window
          </button>
        </div>
      </div>
    );
  }
}
