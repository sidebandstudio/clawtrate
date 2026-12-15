// The dialog of bots.md section 2: New bot, Settings and confirmations. A
// native modal <dialog>: what is behind it is inert and Tab stays inside.
// Escape closes it, unless something inside it (a menu) handled Escape
// first; focus returns to the control that opened it.

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type RefObject,
  type ReactNode,
} from "react";

/**
 * Set while the dialogs inside wait out of sight: each stays as it was, closed, and opens again
 * where it was once they no longer wait. The shell sets it on the first run while Settings is
 * shown, so Settings comes first and the first run is never dismissed by it.
 */
export const DialogsWait = createContext(false);

export function Dialog({
  kind,
  fallbackFocus,
  labelledBy,
  describedBy,
  onClose,
  children,
  testId,
  role,
}: {
  fallbackFocus?: RefObject<HTMLElement | null> | undefined;
  kind: "create" | "picture" | "settings" | "confirm" | "delete" | "copy" | "page";
  labelledBy: string;
  describedBy?: string | undefined;
  onClose: () => void;
  children: ReactNode;
  testId?: string;
  role?: "alertdialog" | undefined;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  // The control that opened it, as it was when the dialog first rendered.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const waits = useContext(DialogsWait);
  const waitsNow = useRef(waits);
  useEffect(() => {
    const dialog = ref.current;
    const fallback = fallbackFocus?.current;
    if (!dialog) return;
    if (!waitsNow.current) {
      if (!dialog.open) dialog.showModal();
      focusInside(dialog);
    }
    return () => {
      if (dialog.open) dialog.close();
      requestAnimationFrame(() => {
        // Behind a dialog still open, the browser does not let it take focus: nothing happens.
        if (opener?.isConnected && !opener.closest("[inert]")) opener.focus();
        else if (fallback?.isConnected) fallback.focus();
      });
    };
  }, [opener, fallbackFocus]);
  // Out of sight while it waits, and back where it was after; on its first render the effect above
  // has done what is needed.
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || waitsNow.current === waits) return;
    waitsNow.current = waits;
    if (waits) {
      if (dialog.open) dialog.close();
    } else if (!dialog.open) {
      dialog.showModal();
      focusInside(dialog);
    }
  }, [waits]);
  return (
    <dialog
      ref={ref}
      className="b-dialog"
      data-kind={kind}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      role={role}
      data-testid={testId}
      onBlur={(event) => {
        // Its ring said only that nothing inside could take focus as it opened.
        if (event.target === event.currentTarget) delete event.currentTarget.dataset.ring;
      }}
      onCancel={(event) => {
        // Escape: the dialog closes as the screen decides, not by itself; a dialog inside
        // this one (a confirmation) handles its own.
        event.preventDefault();
        event.stopPropagation();
        if (event.target !== event.currentTarget) return;
        onCloseRef.current();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && event.defaultPrevented) event.stopPropagation();
        if (event.key !== "Tab" || !ref.current) return;
        // Tab stays inside: from the last control to the first, and back.
        const items = [
          ...ref.current.querySelectorAll<HTMLElement>(
            "button, a[href], input, select, textarea, summary, [tabindex]",
          ),
        ].filter(
          (element) =>
            element.tabIndex >= 0 &&
            !(element as HTMLButtonElement).disabled &&
            element.getClientRects().length > 0,
        );
        const first = items[0];
        const last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }}
    >
      {children}
    </dialog>
  );
}

/**
 * Focus inside a dialog as it opens: the first control that asks for it, else the title, else its
 * first control that can take it (the Close button of a sheet whose other buttons wait); each one
 * shown, and not in a dialog inside this one. Only then: a click on its blank space focuses the
 * dialog itself, and moving focus from there would scroll a long list back to its title. When
 * nothing can take focus, the dialog keeps it and shows its ring.
 */
export function focusInside(dialog: HTMLDialogElement) {
  const first = (selector: string) =>
    [...dialog.querySelectorAll<HTMLElement>(selector)].find(
      (element) => element.closest("dialog") === dialog && element.getClientRects().length > 0,
    );
  const target =
    first("[data-b-focus]:not([disabled])") ??
    first("h2[tabindex], h3[tabindex]") ??
    first("button:not([disabled]), a[href], input:not([disabled])");
  if (target) target.focus();
  else dialog.dataset.ring = "";
}

/** A confirmation: a small card, focus on Cancel, the action and Cancel. */
export function Confirm({
  title,
  text,
  details,
  action,
  onAction,
  onCancel,
  busy,
  fallbackFocus,
}: {
  title: string;
  text: ReactNode;
  details?: string;
  action: string;
  onAction: () => void;
  onCancel: () => void;
  busy?: boolean;
  fallbackFocus?: RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog
      fallbackFocus={fallbackFocus}
      kind="confirm"
      labelledBy="b-confirm-title"
      describedBy={details ? "b-confirm-text b-confirm-details" : "b-confirm-text"}
      onClose={onCancel}
      role="alertdialog"
      testId="confirm"
    >
      <div className="b-confirm" data-details={details ? true : undefined}>
        <h2 id="b-confirm-title">{title}</h2>
        <p id="b-confirm-text">{text}</p>
        {details && (
          <p id="b-confirm-details" tabIndex={0}>
            {details}
          </p>
        )}
        <div className="b-actions">
          <button
            type="button"
            className="button"
            data-variant="quiet"
            onClick={onCancel}
            data-b-focus=""
          >
            Cancel
          </button>
          <button
            type="button"
            className="button"
            data-tone="danger"
            disabled={busy}
            onClick={onAction}
          >
            {busy ? `${action}…` : action}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
