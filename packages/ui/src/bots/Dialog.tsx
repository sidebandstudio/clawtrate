// The dialog of bots.md section 2: New bot, Settings and confirmations. A
// native modal <dialog>: what is behind it is inert and Tab stays inside.
// Escape closes it, unless something inside it (a menu) handled Escape
// first; focus returns to the control that opened it, or to the chat once that control is gone.

import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
  type ReactNode,
} from "react";
import { focusChat } from "../chat-focus.ts";
import { noteTop, onTopSince, OnTopSince, opened } from "./on-top.ts";

/**
 * Set while the dialogs inside wait out of sight: each stays as it was, closed, and opens again
 * where it was once they no longer wait. The shell sets it on the first run while Settings is
 * shown, so Settings comes first and the first run is never dismissed by it.
 */
export const DialogsWait = createContext(false);

/** Whether the dialogs inside open from Settings: a sheet there has its title at the left. */
export const FromSettings = createContext(false);

/**
 * Only the dialog in use shows: one it opened over stays open, as it was, out of sight, until it is
 * the last again (bots.css; a page stays in sight behind the sheets over it).
 */
function markUnder() {
  for (const dialog of opened) {
    if (dialog === opened.at(-1)) delete dialog.dataset.under;
    else dialog.dataset.under = "";
  }
  noteTop();
}

function show(dialog: HTMLDialogElement) {
  if (!dialog.open) dialog.showModal();
  if (!opened.includes(dialog)) opened.push(dialog);
  markUnder();
  if (dialog.tabIndex === -1 && dialog.hasAttribute("tabindex")) return dialog.focus();
  if (dialog.getClientRects().length > 0) return focusInside(dialog);
  // Opened in a pane that is shown just after it, as a Settings page is where one pane shows at a
  // time: nothing in it can take focus until that is drawn.
  requestAnimationFrame(() => {
    if (dialog.open && dialog === opened.at(-1)) focusInside(dialog);
  });
}

/** Before it closes, so the one under it can take the keyboard back. */
function leave(dialog: HTMLDialogElement) {
  const at = opened.indexOf(dialog);
  if (at !== -1) opened.splice(at, 1);
  markUnder();
}

export function Dialog({
  kind,
  fallbackFocus,
  labelledBy,
  describedBy,
  onClose,
  children,
  testId,
  role,
  focusSelf,
}: {
  fallbackFocus?: RefObject<HTMLElement | null> | undefined;
  kind: "create" | "picture" | "settings" | "confirm" | "delete" | "copy" | "page";
  labelledBy: string;
  describedBy?: string | undefined;
  onClose: () => void;
  children: ReactNode;
  testId?: string;
  role?: "alertdialog" | undefined;
  /** It opens by itself: the keyboard starts on the dialog, so no key answers it. */
  focusSelf?: true;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  // The control that opened it, as it was when the dialog first rendered.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const [since] = useState(() => () => onTopSince(ref.current));
  const fromSettings = useContext(FromSettings);
  const waits = useContext(DialogsWait);
  const waitsNow = useRef(waits);
  useEffect(() => {
    const dialog = ref.current;
    const fallback = fallbackFocus?.current;
    if (!dialog) return;
    if (!waitsNow.current && kind !== "page") show(dialog);
    const giveBack = () => {
      // Its control going dropped focus to the page. Anywhere else, something put it there since
      // (#531): it stays.
      const now = document.activeElement;
      if (now !== null && now !== document.body) return;
      // Behind a dialog still open, the browser does not let it take focus: nothing happens.
      if (opener?.isConnected && !opener.closest("[inert]")) opener.focus();
      else if (fallback?.isConnected) fallback.focus();
      // It went while the dialog was open, as Work's controls do when Work closes.
      else if (opener) focusChat();
    };
    return () => {
      if (dialog.open) dialog.close();
      // Now, before any effect that finds the keyboard on the page puts it somewhere itself; and
      // on the next frame, for a control that can't take it yet.
      giveBack();
      requestAnimationFrame(giveBack);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- As above.
  }, [opener, fallbackFocus]);
  // As it goes from the page, not after it: nothing is drawn between it and the one under it. A
  // page has the whole window: what is under it isn't drawn for a moment first (#6639).
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog && kind === "page" && !waitsNow.current) show(dialog);
    return () => {
      if (dialog) leave(dialog);
    };
    // Its kind stays what it was opened as.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Out of sight while it waits, and back where it was after; on its first render the effect above
  // has done what is needed.
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || waitsNow.current === waits) return;
    waitsNow.current = waits;
    if (waits) {
      leave(dialog);
      if (dialog.open) dialog.close();
    } else if (!dialog.open) show(dialog);
  }, [waits]);
  return (
    <dialog
      ref={ref}
      className="b-dialog"
      data-kind={kind}
      data-from={fromSettings ? "settings" : undefined}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      role={role}
      tabIndex={focusSelf && -1}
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
      <OnTopSince.Provider value={since}>{children}</OnTopSince.Provider>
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
  plain,
  cancel = "Cancel",
  focusSelf,
}: {
  title: string;
  text: ReactNode;
  details?: string;
  action: string;
  /** Its press, for an answer that must not be the second one of a double press. */
  onAction: (event: MouseEvent<HTMLButtonElement>) => void;
  onCancel: () => void;
  busy?: boolean;
  fallbackFocus?: RefObject<HTMLElement | null>;
  /** The action takes nothing away: its button isn't red. */
  plain?: true | undefined;
  cancel?: string;
  /** As the dialog's: it opens by itself. */
  focusSelf?: true;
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
      {...(focusSelf && { focusSelf })}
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
            {cancel}
          </button>
          <button
            type="button"
            className="button"
            data-tone={plain ? undefined : "danger"}
            data-variant={plain && "primary"}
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
