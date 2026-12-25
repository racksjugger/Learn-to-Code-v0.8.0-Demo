import { useEffect, useState } from 'react';
import { formatDuration, formatTime, formatTokens, type BuildStatus } from '../../../shared/messages';
import { Progress } from '../Progress';
import { send } from '../vscode';

const EVIDENCE_LABELS = { captions: 'captions', speech: 'speech', screen: 'screen' } as const;

/**
 * Progress while a lesson is built: the stage checklist, the model, live tokens, Claude usage,
 * the attempts table when a minimum is set, an elapsed clock with the time left, Cancel and "Use best so far".
 */
export function Building({ status }: { status: BuildStatus }) {
  const now = useNow();
  const current = status.stages.findIndex((s) => s.id === status.stage);
  const finished = status.percent >= 100;
  const elapsed = Math.max(0, Math.floor((now - status.startedAt) / 1000));
  const left = status.etaAt ? Math.max(0, Math.round((status.etaAt - now) / 1000)) : undefined;
  return (
    <main className="building narrow">
      <h1>Building your lesson</h1>
      <ol className="stages">
        {status.stages.map((s, i) => {
          const state = finished || i < current ? 'done' : i === current ? 'active' : 'pending';
          return (
            <li key={s.id} className={state}>
              <span className="stage-icon" aria-hidden="true">
                {state === 'done' ? '✓' : state === 'active' ? <span className="spinner" /> : '○'}
              </span>
              {s.label}
              <span className="sr-only">{state === 'done' ? ' (done)' : state === 'active' ? ' (in progress)' : ''}</span>
            </li>
          );
        })}
      </ol>
      <Progress percent={status.percent} label="Lesson building progress" />
      <div className="status-row">
        <p className="status" aria-live="polite">
          {status.message}
        </p>
        <span className="muted clock">
          {formatTime(elapsed)}
          {left !== undefined && ` · about ${left < 60 ? `${Math.max(5, Math.ceil(left / 5) * 5)} s` : formatDuration(left)} left`}
        </span>
      </div>
      <dl className="build-facts">
        {status.model && (
          <>
            <dt>Model</dt>
            <dd>{status.model}</dd>
          </>
        )}
        <dt>Tokens</dt>
        <dd>
          {formatTokens(status.tokens.in)} in · {formatTokens(status.tokens.out)} out
        </dd>
        {status.usage && (
          <>
            <dt>Claude usage</dt>
            <dd className={status.usage.percent >= 90 ? 'warn' : undefined}>
              {status.usage.percent}% of your {status.usage.window === 'five_hour' ? '5-hour' : 'weekly'} limit
              {status.usage.resetsAt ? ` (resets ${resetTime(status.usage.resetsAt)})` : ''}
            </dd>
          </>
        )}
      </dl>
      {status.minimum !== undefined && status.attempts.length > 0 && (
        <section className="attempts" aria-label="Attempts">
          <table>
            <thead>
              <tr>
                <th>#</th>
                {status.attempts.some((a) => a.project) && <th>Project</th>}
                <th>Used</th>
                <th>Score</th>
                <th>Time</th>
              </tr>
            </thead>
            <tbody>
              {status.attempts.map((a, i) => (
                <tr key={i}>
                  <td>{i + 1}</td>
                  {status.attempts.some((x) => x.project) && <td>{a.project}</td>}
                  <td>{a.kind === 'repair' ? 'repair pass' : a.evidence.map((e) => EVIDENCE_LABELS[e]).join(' + ')}</td>
                  <td>{a.score === undefined ? '…' : `${a.score}%`}</td>
                  <td>{formatDuration(a.seconds)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {status.best !== undefined && (
            <p>
              Best so far: <strong>{status.best}%</strong> (your minimum: {status.minimum}%)
            </p>
          )}
        </section>
      )}
      <div className="row left">
        <button className="secondary" onClick={() => send({ type: 'cancel' })}>
          Cancel
        </button>
        {status.best !== undefined && status.minimum !== undefined && status.best < status.minimum && (
          <button className="secondary" onClick={() => send({ type: 'useBest' })}>
            Use best so far ({status.best}%)
          </button>
        )}
      </div>
    </main>
  );
}

/** Formats a reset time (epoch seconds) like "3:40 AM", adding the day if it isn't today. */
export function resetTime(epochSec: number): string {
  const d = new Date(epochSec * 1000);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

/** Returns the current time, updating every second. */
function useNow(): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
