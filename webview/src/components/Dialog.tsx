import { useEffect, useRef, useState } from 'react';
import type { Dialog } from '../../../shared/messages';

/**
 * Shows the newest open popup over the current screen; Escape answers with its dismiss choice. A
 * popup's tick box is sent back with the choice.
 */
export function DialogLayer({ dialogs, onAnswer }: { dialogs: Dialog[]; onAnswer(id: string, choice: string, checked?: boolean): void }) {
  const dialog = dialogs[dialogs.length - 1];
  const box = useRef<HTMLDivElement>(null);
  const [checked, setChecked] = useState(false);
  useEffect(() => setChecked(dialog?.checkbox?.checked ?? false), [dialog]);
  useEffect(() => {
    if (!dialog) return;
    // Focus the main choice; with none, the first button that doesn't delete anything (so Enter never deletes). A popup
    // that's longer than the window still opens at its top, where it says what it's about.
    const buttons = [...(box.current?.querySelectorAll<HTMLButtonElement>('.dialog-buttons button') ?? [])];
    (buttons.find((b) => b.classList.contains('primary')) ?? buttons.find((b) => !b.classList.contains('danger')) ?? buttons[0])?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !e.repeat && onAnswer(dialog.id, dialog.dismiss);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialog, onAnswer]);
  if (!dialog) return null;
  return (
    <div className="dialog-backdrop">
      <div className={`dialog${dialog.alert ? ' alert' : ''}`} role={dialog.alert ? 'alertdialog' : 'dialog'} aria-modal="true" aria-labelledby="dialog-title" aria-describedby={dialog.body ? 'dialog-body' : undefined} ref={box}>
        <h2 id="dialog-title">
          {dialog.alert && <span aria-hidden="true">⚠ </span>}
          {dialog.title}
        </h2>
        {dialog.body && <p id="dialog-body">{dialog.body}</p>}
        {!!dialog.items?.length && (
          <ul className="dialog-items">
            {dialog.items.map((item, i) => (
              <li key={i}>
                <strong>{item.title}</strong>
                {item.detail && <span className="muted"> {item.detail}</span>}
              </li>
            ))}
          </ul>
        )}
        {dialog.note && <p className="dialog-note">{dialog.note}</p>}
        {dialog.checkbox && (
          <label className="check dialog-check">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> {dialog.checkbox.label}
          </label>
        )}
        {dialog.details && (
          <details className="dialog-details">
            <summary>Show details</summary>
            <pre>{dialog.details}</pre>
          </details>
        )}
        <div className="dialog-buttons">
          {dialog.choices.map((c) => (
            <button key={c.id} className={c.primary ? 'primary' : c.danger ? 'danger' : c.minor ? 'link minor' : 'secondary'} onClick={() => onAnswer(dialog.id, c.id, dialog.checkbox ? checked : undefined)}>
              {c.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
