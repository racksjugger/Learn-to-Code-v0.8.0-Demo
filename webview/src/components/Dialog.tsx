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
    // Focus the main choice; with none, the first button that doesn't delete anything (so Enter never deletes).
    const buttons = [...(box.current?.querySelectorAll<HTMLButtonElement>('.dialog-buttons button') ?? [])];
    (buttons.find((b) => b.classList.contains('primary')) ?? buttons.find((b) => !b.classList.contains('danger')) ?? buttons[0])?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onAnswer(dialog.id, dialog.dismiss);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialog, onAnswer]);
  if (!dialog) return null;
  return (
    <div className="dialog-backdrop">
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title" ref={box}>
        <h2 id="dialog-title">{dialog.title}</h2>
        {dialog.body && <p>{dialog.body}</p>}
        {!!dialog.items?.length && (
          <ul className="dialog-items">
            {dialog.items.map((item) => (
              <li key={item.title}>
                <strong>{item.title}</strong>
                {item.detail && <span className="muted"> {item.detail}</span>}
              </li>
            ))}
          </ul>
        )}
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
            <button key={c.id} className={c.primary ? 'primary' : c.danger ? 'danger' : 'secondary'} onClick={() => onAnswer(dialog.id, c.id, dialog.checkbox ? checked : undefined)}>
              {c.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
