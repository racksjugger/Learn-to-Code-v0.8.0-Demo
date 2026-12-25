import { useState } from 'react';
import { missingSetup, type InstallState, type SetupItem } from '../../../shared/messages';
import { send } from '../vscode';

/**
 * Home's setup check: one line when everything needed is installed, else what's missing and how to get it, with
 * Install all for what it can install.
 */
export function Setup({ items, install }: { items: SetupItem[] | undefined; install?: InstallState }) {
  const [checking, setChecking] = useState<SetupItem[]>(); // the results being replaced
  if (!items) return null;
  const missing = missingSetup(items);
  const canInstall = missing.some((i) => i.steps?.length);
  return (
    <details className="options setup" key={missing.length ? 'missing' : 'ready'} open={missing.length > 0}>
      <summary>{missing.length ? `Setup: ${missing.length} thing${missing.length > 1 ? 's' : ''} to install or fix` : '✓ Setup: ready to build lessons'}</summary>
      {missing.length > 0 && (
        <p className="muted small">
          You need these to build your own lessons. Sample lessons work without them.{' '}
          {canInstall ? 'Click Install all, or paste the commands into PowerShell and click Check again.' : 'Paste the commands into PowerShell, then click Check again.'}
        </p>
      )}
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <span className={item.ok ? 'ok' : item.required ? 'bad' : 'muted'}>{item.ok ? '✓' : item.required ? '✗' : '○'}</span> <strong>{item.name}</strong>{' '}
            <span className="muted">
              ({item.use}){item.ok ? '' : item.required ? ': not ready' : ': optional'}
            </span>
            {!item.ok && <Fix item={item} />}
          </li>
        ))}
      </ul>
      {install?.running && (
        <p className="install-status" role="status">
          Step {Math.min(install.done, install.steps.length - 1) + 1} of {install.steps.length}: {install.steps[Math.min(install.done, install.steps.length - 1)]}. Follow it in
          the terminal.
        </p>
      )}
      {install?.error && !install.running && (
        <p className="install-error" role="alert">
          {install.error}
        </p>
      )}
      <div className="row left">
        {canInstall && (
          <button className="primary" disabled={install?.running} onClick={() => send({ type: 'installAll' })}>
            {install?.running ? 'Installing…' : 'Install all'}
          </button>
        )}
        <button
          className="secondary"
          disabled={checking === items}
          onClick={() => {
            setChecking(items);
            send({ type: 'checkSetup' });
          }}
        >
          {checking === items ? 'Checking…' : 'Check again'}
        </button>
      </div>
    </details>
  );
}

/** How to get a missing program: a note, links, and commands to copy. */
function Fix({ item }: { item: SetupItem }) {
  return (
    <div className="setup-fix">
      {item.note && <p className="small">{item.note}</p>}
      {item.links?.map((l) => (
        <p key={l.url} className="small">
          <a href={l.url}>{l.label}</a>
        </p>
      ))}
      {item.commands.map((c) => (
        <Command key={c} text={c} />
      ))}
    </div>
  );
}

/** A command with a Copy button. */
function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <p className="setup-command">
      <code>{text}</code>{' '}
      <button className="link small" onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))} aria-label={`Copy: ${text}`}>
        {copied ? 'Copied' : 'Copy'}
      </button>
    </p>
  );
}
