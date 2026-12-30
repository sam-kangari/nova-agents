// Dialogs, the confirm box, the context menu and the short messages.
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import type { Agent } from "../../shared/types.ts";
import { focusKey } from "./focus.ts";
import { Icon, Mark } from "./icons.tsx";
import type { IconName } from "./icons.tsx";
import { replaceAlert } from "./task-lock.ts";

export interface AlertSpec {
  title: string;
  text: string;
  list?: ReactNode;
  actions: { label: string; cls?: string; focus?: boolean; run?: () => void }[];
  /** Called when it is closed with Escape or replaced by another question. */
  onCancel?: () => void;
  /** Keeps the question on top until answered, so nothing can replace or hide it. */
  locked?: boolean;
}

export type MenuItem =
  | { sep: true }
  | { head: string }
  | { label: string; icon?: IconName; mark?: string; checked?: boolean; off?: boolean; run: () => void };

interface MenuSpec {
  items: MenuItem[];
  x: number;
  y: number;
  returnKey: string;
  label: string;
  agents: readonly Agent[];
}

export interface ToastOptions {
  bad?: boolean;
  /** What it is about. A tick otherwise, and a warning sign when bad. */
  icon?: IconName;
  action?: { label: string; run: () => void };
}

interface Overlays {
  toast(text: string, options?: ToastOptions): void;
  confirm(spec: AlertSpec | null): void;
  menu(spec: MenuSpec | null): void;
}

interface Toast extends ToastOptions {
  id: number;
  text: string;
}

interface Stack {
  push(id: string): void;
  pop(id: string): void;
  top: string;
  toast: Toast | null;
  dismiss(): void;
}

const OverlayContext = createContext<Overlays | null>(null);
const StackContext = createContext<Stack | null>(null);

export const useOverlays = (): Overlays => useContext(OverlayContext)!;

export function OverlayProvider({ children, resetKey }: { children: ReactNode; resetKey?: string | null }) {
  const [dialogs, setDialogs] = useState<string[]>([]);
  const [toast, setToast] = useState<Toast | null>(null);
  const [alert, setAlert] = useState<(AlertSpec & { id: number }) | null>(null);
  const [menu, setMenu] = useState<MenuSpec | null>(null);
  const alertRef = useRef<(AlertSpec & { id: number }) | null>(null);
  const lastReset = useRef(resetKey);
  const count = useRef(0);

  const api = useMemo<Overlays>(() => ({
    toast: (text, options) => setToast({ ...options, text, id: ++count.current }),
    confirm(spec) {
      const next = spec ? { ...spec, id: ++count.current } : null;
      const { active, cancelled } = replaceAlert(alertRef.current, next);
      if (active !== alertRef.current) {
        alertRef.current = active;
        setAlert(active);
        if (active) setMenu(null);
      }
      cancelled?.onCancel?.();
    },
    menu(spec) {
      if (spec && alertRef.current?.locked) return;
      setMenu(spec);
    },
  }), []);

  useEffect(() => {
    if (lastReset.current === resetKey) return;
    lastReset.current = resetKey;
    setToast(null);
    setMenu(null);
    const { active, cancelled } = replaceAlert(alertRef.current, null);
    if (active !== alertRef.current) {
      alertRef.current = active;
      setAlert(active);
    }
    cancelled?.onCancel?.();
  }, [resetKey]);

  const closeAlert = useCallback((id: number) => {
    if (alertRef.current?.id !== id) return;
    alertRef.current = null;
    setAlert(null);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.bad ? 12000 : toast.action ? 7000 : 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  const push = useCallback((id: string) => setDialogs((list) => [...list.filter((other) => other !== id), id]), []);
  const pop = useCallback((id: string) => setDialogs((list) => list.filter((other) => other !== id)), []);
  const dismiss = useCallback(() => setToast(null), []);
  const stack: Stack = { push, pop, top: dialogs.at(-1) ?? "root", toast, dismiss };

  return (
    <OverlayContext.Provider value={api}>
      <StackContext.Provider value={stack}>
        {children}
        {menu && <Menu spec={menu} onClose={() => setMenu(null)} />}
        {alert && <Alert key={alert.id} spec={alert} onClose={() => closeAlert(alert.id)} />}
        <ToastOutlet host="root" />
      </StackContext.Provider>
    </OverlayContext.Provider>
  );
}

/** A modal dialog makes the rest of the page inert, so messages show inside the top one. */
function ToastOutlet({ host }: { host: string }) {
  const stack = useContext(StackContext)!;
  const toast = stack.top === host ? stack.toast : null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toast && (
        <div className={`toast${toast.bad ? " bad" : ""}`} key={toast.id} role={toast.bad ? "alert" : undefined}>
          <Icon name={toast.icon ?? (toast.bad ? "warning" : "check")} motion="once" />
          <span className="wrap">{toast.text}</span>
          {toast.action && (
            <button type="button" className="link" onClick={() => { stack.dismiss(); toast.action!.run(); }}>
              {toast.action.label}
            </button>
          )}
          {toast.bad && (
            <button type="button" className="btn quiet icon" aria-label="Dismiss" onClick={stack.dismiss}>
              <Icon name="close" size={13} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface ModalProps {
  className: string;
  labelledBy: string;
  describedBy?: string;
  /** Escape, or the backdrop when `closeOnBackdrop`. */
  onClose: () => void;
  closeOnBackdrop?: boolean;
  /** CSS selector of what gets focus when it opens. */
  initialFocus?: string;
  children: ReactNode;
}

export function Modal(props: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const mounted = useRef(false);
  const id = useId();
  const { push, pop } = useContext(StackContext)!;

  useLayoutEffect(() => {
    const dialog = ref.current!;
    mounted.current = true;
    dialog.showModal();
    if (props.initialFocus) dialog.querySelector<HTMLElement>(props.initialFocus)?.focus({ preventScroll: true });
    push(id);
    return () => {
      mounted.current = false;
      pop(id);
      dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={props.className}
      aria-labelledby={props.labelledBy}
      aria-describedby={props.describedBy}
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
      onClose={() => {
        // The browser can close a dialog on a second Escape without asking.
        if (mounted.current && ref.current && !ref.current.open) props.onClose();
      }}
      onMouseDown={(event) => {
        if (props.closeOnBackdrop && event.target === ref.current && event.nativeEvent.offsetX < 0) props.onClose();
      }}
    >
      {props.children}
      <ToastOutlet host={id} />
    </dialog>
  );
}

function Alert({ spec, onClose }: { spec: AlertSpec; onClose: () => void }) {
  const answered = useRef(false);
  const finish = (run?: () => void) => {
    if (answered.current) return;
    answered.current = true;
    onClose();
    run?.();
  };
  let focused = spec.actions.findIndex((a) => a.focus);
  if (focused < 0) focused = Math.max(0, spec.actions.findIndex((a) => !a.run));
  return (
    <Modal
      className="alert"
      labelledBy="alert-title"
      describedBy="alert-text"
      initialFocus={`[data-key="alert-${focused}"]`}
      onClose={() => finish(spec.onCancel)}
    >
      <div className="dialog-head">
        <h2 id="alert-title" className="grow">{spec.title}</h2>
      </div>
      <div className="dialog-body alert-body">
        <p id="alert-text" className="wrap">{spec.text}</p>
        {spec.list}
      </div>
      <div className="dialog-foot">
        {spec.actions.map((action, i) => (
          <button type="button" key={action.label} className={`btn ${action.cls ?? ""}`} data-key={`alert-${i}`}
            onClick={() => finish(action.run)}>
            {action.label}
          </button>
        ))}
      </div>
    </Modal>
  );
}

function Menu({ spec, onClose }: { spec: MenuSpec; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = () => {
    onClose();
    focusKey(spec.returnKey);
  };

  useLayoutEffect(() => {
    const menu = ref.current!;
    const box = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(spec.x, innerWidth - box.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(spec.y, innerHeight - box.height - 8))}px`;
    menu.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }, [spec]);

  useEffect(() => {
    const outside = (event: Event) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener("mousedown", outside);
    addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("mousedown", outside);
      removeEventListener("resize", onClose);
    };
  }, []);

  const keys = (event: KeyboardEvent) => {
    const items = [...ref.current!.querySelectorAll<HTMLElement>("button:not(:disabled)")];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = ({ ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 } as Record<string, number>)[event.key];
    if (next !== undefined) {
      event.preventDefault();
      items[(next + items.length) % items.length]?.focus();
    } else if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      close();
    }
    event.stopPropagation();
  };

  return (
    <div ref={ref} className="menu" role="menu" aria-label={spec.label} onKeyDown={keys} onContextMenu={(e) => e.preventDefault()}>
      {spec.items.map((item, i) => {
        if ("sep" in item) return <hr key={i} />;
        if ("head" in item) return <div key={i} className="head" role="presentation">{item.head}</div>;
        const checkable = item.checked !== undefined;
        return (
          <button type="button" key={i} role={checkable ? "menuitemradio" : "menuitem"} tabIndex={-1}
            disabled={item.off} aria-checked={checkable ? item.checked : undefined}
            onClick={() => { close(); item.run(); }}>
            <span className="menu-icon">
              {item.checked ? <Icon name="check" size={14} />
                : item.mark ? <Mark id={item.mark} agents={spec.agents} size={14} />
                : item.icon ? <Icon name={item.icon} size={14} /> : null}
            </span>
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
