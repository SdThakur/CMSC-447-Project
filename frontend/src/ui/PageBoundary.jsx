import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from './Button';
import { EmptyState } from './Feedback';

/** True when a lazily loaded page's file could not be downloaded, usually
 *  because a new version was deployed and the old file names are gone. */
export function isChunkLoadError(error) {
  const text = `${error?.name || ''} ${error?.message || error || ''}`;
  return /ChunkLoadError|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i.test(text);
}

/**
 * Catches an error in one page so the rest of the app (menu, header, other
 * pages) keeps working. "Try again" re-renders the page; a change of
 * resetKey (another page was opened) clears the error by itself.
 */
export class PageBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
    this.retry = this.retry.bind(this);
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error(`[${this.props.name || 'Page'}] stopped with an error:`, error, info?.componentStack);
  }

  componentDidUpdate(prevProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  retry() {
    this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    const name = this.props.name || 'This page';
    const outdated = isChunkLoadError(error);
    const body = outdated
      ? 'A newer version of PunchList is available. Reload to get it; changes saved on this device are kept.'
      : 'It hit an error and stopped. Try again, or reload the page; changes saved on this device are kept.';

    return (
      <div className={this.props.fullScreen ? 'page-boundary page-boundary--full' : 'page-boundary'} role="alert">
        <EmptyState
          icon={AlertTriangle}
          title={outdated ? `${name} needs a reload` : `${name} didn’t load`}
          action={(
            <div className="page-boundary__actions">
              {!outdated && !this.props.fullScreen && (
                <Button variant="primary" onClick={this.retry}>Try again</Button>
              )}
              <Button
                variant={outdated || this.props.fullScreen ? 'primary' : 'secondary'}
                icon={<RefreshCw size={16} aria-hidden="true" />}
                onClick={() => window.location.reload()}
              >
                Reload page
              </Button>
            </div>
          )}
        >
          <p>{body}</p>
          {!outdated && error?.message && (
            <details className="page-boundary__details">
              <summary>Error details</summary>
              <code>{error.message}</code>
            </details>
          )}
        </EmptyState>
      </div>
    );
  }
}
