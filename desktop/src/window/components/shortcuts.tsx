// The "Keyboard shortcuts" sheet, and the one way to ask for it.
import { useEffect, useState } from "react";
import { isTyping, shortcutsForPlatform } from "../lib/shortcuts.ts";
import { Icon } from "./icons.tsx";
import { Modal } from "./overlays.tsx";

/** The app menu sends the same event, so it needs no bridge call. */
const OPEN = "nova:shortcuts";

export const showShortcuts = () => void dispatchEvent(new Event(OPEN));

export function Shortcuts() {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    // The task panel may be open under the sheet; a question or another sheet may not.
    const open = () => {
      if (!document.querySelector("[role=menu], dialog[open]:not(.drawer)")) setShown(true);
    };
    const keys = (event: KeyboardEvent) => {
      if (event.key !== "?" || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      if (event.defaultPrevented || isTyping(event.target)) return;
      event.preventDefault();
      open();
    };
    addEventListener(OPEN, open);
    document.addEventListener("keydown", keys);
    return () => {
      removeEventListener(OPEN, open);
      document.removeEventListener("keydown", keys);
    };
  }, []);

  if (!shown) return null;
  const close = () => setShown(false);
  return (
    <Modal className="sheet shortcuts-sheet" labelledBy="shortcuts-title" initialFocus='[data-key="shortcuts-close"]'
      onClose={close} closeOnBackdrop>
      <div className="dialog-head">
        <h2 id="shortcuts-title" className="grow">Keyboard shortcuts</h2>
        <button type="button" className="btn quiet icon" data-key="shortcuts-close" aria-label="Close" onClick={close}>
          <Icon name="close" />
        </button>
      </div>
      <div className="dialog-body shortcuts" tabIndex={0} role="group" aria-label="All shortcuts">
        {shortcutsForPlatform(document.documentElement.dataset.platform === "darwin" ? "darwin" : "linux").map((group) => (
          <section key={group.title}>
            <h3>{group.title}</h3>
            <dl>
              {group.rows.map((row) => (
                <div key={row.does}>
                  <dt>{row.keys.map((key) => <kbd className="key" key={key}>{key}</kbd>)}</dt>
                  <dd>{row.does}</dd>
                </div>
              ))}
            </dl>
            {group.note && <p className="hint">{group.note}</p>}
          </section>
        ))}
      </div>
    </Modal>
  );
}
