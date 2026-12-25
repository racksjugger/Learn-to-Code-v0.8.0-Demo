import { send } from '../vscode';

const NAMES: Record<string, string> = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' };

/** Shown when a picked model can't be used: the reason, then Use <previous model> and Home. */
export function ModelError({ model, reason, fallback }: { model: string; reason: string; fallback?: string }) {
  return (
    <main className="center narrow">
      <h1>Couldn’t use {NAMES[model] ?? (model || 'that model')}</h1>
      <p className="error-text" role="alert">
        {reason}
      </p>
      <div className="row">
        {fallback && (
          <button className="primary" onClick={() => send({ type: 'useModel', model: fallback })}>
            Use {NAMES[fallback] ?? fallback}
          </button>
        )}
        <button className="secondary" onClick={() => send({ type: 'home' })}>
          Home
        </button>
      </div>
    </main>
  );
}
