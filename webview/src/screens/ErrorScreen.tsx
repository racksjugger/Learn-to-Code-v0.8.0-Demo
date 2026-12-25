import type { ErrorAction } from '../../../shared/messages';
import { send } from '../vscode';

/** Explains why a lesson couldn't be built, with Try again, Use a video file instead and Home as fitting. */
export function ErrorScreen({ title, message, details, actions }: { title?: string; message: string; details?: string; actions: ErrorAction[] }) {
  return (
    <main className="center narrow">
      <h1>{title ?? 'Couldn’t build this lesson'}</h1>
      <p className="error-text" role="alert">
        {message}
      </p>
      {details && (
        <details className="dialog-details">
          <summary>Show details</summary>
          <pre>{details}</pre>
        </details>
      )}
      <div className="row">
        {actions.includes('retry') && <button onClick={() => send({ type: 'retry' })}>Try again</button>}
        {actions.includes('videoFile') && (
          <button className="secondary" onClick={() => send({ type: 'openVideoFile' })}>
            Use a video file instead
          </button>
        )}
        <button className="secondary" onClick={() => send({ type: 'home' })}>
          Home
        </button>
      </div>
    </main>
  );
}
