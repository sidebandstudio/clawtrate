// What the rail does to tasks and to its arrangement (visual-language.md,
// section 7; parity F-054 to F-060, F-277, F-278, F-424, F-014, F-016, F-022):
// new, rename in place, pin, mark unread or read, settle into the bot's
// Settled group (the engine's archive), reopen (its restore), delete, and the
// dialogs that confirm or name.
// Every action is the engine's (`task-actions.ts`), asked only when the person
// chooses it; on a read-only connection the rail offers none of them.

import type { ArchivedList, ArchivedTask, Bot, Task } from "@clawtrate/core";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useBridge, useClawtrateState } from "./bridge.tsx";
import { focusNextFrame, focusUnmoved } from "./chat-focus.ts";
import type { ShownStamp } from "./stamp.ts";
import { rowTime } from "./format.ts";
import { CheckIcon, ChevronIcon, CloseIcon, RestoreIcon } from "./icons.tsx";
import { couldnt, RAIL_NOTICE_MS, SETTLED_WORDS } from "./task-menu.ts";
import { useUndoOffer } from "./undo-shortcut.ts";
import { useWindowInFront } from "./window-front.ts";
import { shortcutKeys } from "./shortcut-keys.ts";

export { isActive, neighbour } from "./task-menu.ts";

// The dialog -----------------------------------------------------------------------

export type DialogSpec = {
  /** The bot this dialog acts on: if it leaves the gateway's list, the dialog closes. */
  botId?: string;
  /** A bot created under the same id can be a different bot. */
  sameBot?(bot: Bot): boolean;
  title: string;
  body: ReactNode;
  /** The confirming action. */
  confirm: { label: string; tone?: "danger" };
  /**
   * A name to type (a new section). `initial` fills it, selected; `optional`
   * lets it be confirmed empty; `hint` is said under it.
   */
  field?: {
    label: string;
    placeholder?: string;
    maxLength: number;
    initial?: string;
    optional?: boolean;
    hint?: string;
  };
  /** Runs the action; a refusal stays in the dialog as its error. */
  onConfirm: (value: string) => Promise<void>;
  /** Where focus goes when the dialog closes without acting. */
  returnTo: HTMLElement | null;
  /** The action leaves its row in place, as cancelling does. */
  returnOnConfirm?: true;
  /** The question comes again, as its answer was refused: the keyboard starts on Cancel once more. */
  again?: boolean;
};

/**
 * A modal dialog over the shell: role `dialog`, focus kept inside, Escape and
 * Cancel close it and give focus back. A confirmation opens with focus on
 * Cancel, so Enter alone never deletes; one with a field opens on the field.
 * While its action runs, the buttons wait and say so.
 */
export function RailDialog({
  spec,
  onClose,
}: {
  spec: DialogSpec;
  onClose: (acted: boolean) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const [value, setValue] = useState(spec.field?.initial ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    const field = dialog?.querySelector<HTMLInputElement>(".rail-dialog-field input");
    (field ?? dialog?.querySelector<HTMLElement>('[data-role="cancel"]'))?.focus();
    field?.select();
  }, []);
  useEffect(() => {
    if (spec.again && error !== null && !busy)
      ref.current?.querySelector<HTMLElement>('[data-role="cancel"]')?.focus();
  }, [spec.again, error, busy]);

  const cancel = () => {
    if (busy) return;
    onClose(false);
    if (spec.returnTo?.isConnected) spec.returnTo.focus();
  };

  const confirm = async () => {
    if (busy) return;
    if (spec.field && !spec.field.optional && !value.trim()) {
      setError(`${spec.field.label} is empty.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await spec.onConfirm(value);
      onClose(true);
      const active = document.activeElement;
      if (
        spec.returnOnConfirm &&
        ref.current &&
        (active === document.body || ref.current.contains(active))
      )
        spec.returnTo?.focus();
    } catch (failure) {
      setBusy(false);
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    // Enter or Escape that ends a text composition belongs to the input method.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
      return;
    }
    // One held since the last answer is no answer to what the dialog says now.
    if (event.key === "Enter" && event.repeat) {
      event.preventDefault();
      return;
    }
    if (event.key === "Enter" && (event.target as HTMLElement).tagName === "INPUT") {
      event.preventDefault();
      void confirm();
      return;
    }
    if (event.key !== "Tab" || !ref.current) return;
    const items = [...ref.current.querySelectorAll<HTMLElement>("button, input")].filter(
      (item) => !item.hasAttribute("disabled"),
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
  };

  // Over the whole app, as Settings is, not only over the rail it was opened from.
  return createPortal(
    <div className="settings-layer rail-dialog-layer">
      <button
        type="button"
        className="settings-scrim"
        aria-label="Cancel"
        tabIndex={-1}
        onClick={cancel}
      />
      <section
        ref={ref}
        className="settings rail-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rail-dialog-title"
        aria-describedby="rail-dialog-body"
        aria-busy={busy || undefined}
        data-testid="rail-dialog"
        onKeyDown={onKey}
      >
        <h2 id="rail-dialog-title">{spec.title}</h2>
        <div id="rail-dialog-body" className="rail-dialog-body">
          {spec.body}
        </div>
        {spec.field && (
          <label className="rail-dialog-field">
            <span>{spec.field.label}</span>
            <input
              type="text"
              value={value}
              maxLength={spec.field.maxLength}
              placeholder={spec.field.placeholder}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              aria-invalid={error ? true : undefined}
              aria-describedby={spec.field.hint ? "rail-dialog-hint" : undefined}
              onChange={(event) => setValue(event.target.value)}
            />
            {spec.field.hint && (
              <span id="rail-dialog-hint" className="rail-dialog-hint">
                {spec.field.hint}
              </span>
            )}
          </label>
        )}
        {error && (
          <p className="form-error rail-dialog-error" role="alert">
            {error}
          </p>
        )}
        <div className="settings-actions rail-dialog-actions">
          <button
            type="button"
            className="button"
            data-role="cancel"
            disabled={busy}
            onClick={cancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className="button"
            data-variant={spec.confirm.tone === "danger" ? "danger" : "primary"}
            data-role="confirm"
            disabled={busy}
            onClick={(event) => {
              // The second click of a double-click was for what stood there at the first.
              if (event.detail > 1) return;
              void confirm();
            }}
          >
            {busy ? "Working…" : spec.confirm.label}
          </button>
        </div>
      </section>
    </div>,
    document.querySelector(".app") ?? document.body,
  );
}

// Rename in place ------------------------------------------------------------------

/**
 * A task row's title as a field (F-056): Enter or leaving the field renames,
 * Escape keeps the old name. A name the gateway refuses stays in the field
 * with the reason under it.
 */
export function RenameField({
  task,
  onCommit,
  onDone,
}: {
  task: Task;
  onCommit: (label: string, seen: string) => Promise<void>;
  /** `back`: the row takes the keyboard, which nobody moved elsewhere meanwhile. */
  onDone: (back: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  // The name the field opened with: `task.title` can be another by now, given from elsewhere (#7285).
  const [opened] = useState(task.title);
  const [value, setValue] = useState(opened);
  const [seen, setSeen] = useState(opened);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | { renamed: string } | null>(null);
  /** The keyboard is somewhere else, where Return and Escape aren't this field's (#8404). */
  const [away, setAway] = useState(false);
  const settled = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const commit = async (leaving = false) => {
    if (busy || settled.current) return;
    const label = value.trim();
    if (!label || label === opened.trim() || label === task.title) {
      settled.current = true;
      onDone(!leaving);
      return;
    }
    if (seen !== task.title) {
      setSeen(task.title);
      setError({ renamed: task.title });
      // Only while nothing else has it: a click may be on its way to the message box (#7422).
      focusNextFrame(() => ref.current);
      return;
    }
    const unmoved = focusUnmoved();
    setBusy(true);
    setError(null);
    try {
      await onCommit(label, seen);
      settled.current = true;
      onDone(unmoved());
    } catch (failure) {
      setBusy(false);
      setError(failure instanceof Error ? failure.message : String(failure));
      if (unmoved()) ref.current?.focus();
    }
  };

  const line =
    error === null || typeof error === "string"
      ? error
      : `The name changed to “${error.renamed}”. ${
          away
            ? shortcutKeys("Click here and press Return to use your name, or Escape to cancel.")
            : shortcutKeys("Press Return to use your name or Escape to cancel.")
        }`;

  return (
    <div className="task-rename" data-testid="task-rename">
      <input
        ref={ref}
        id={`rename-${task.key}`}
        type="text"
        value={value}
        maxLength={512}
        aria-label={`Rename ${task.title}`}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `rename-error-${task.key}` : undefined}
        aria-busy={busy || undefined}
        readOnly={busy}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          // The rail's arrow keys belong to the rows, not the field.
          event.stopPropagation();
          // Enter or Escape that ends a text composition belongs to the input method.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            if (!event.repeat) void commit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            settled.current = true;
            onDone(true);
          }
        }}
        onFocus={() => setAway(false)}
        onBlur={() => {
          setAway(true);
          if (!error) void commit(true);
        }}
      />
      {error && (
        <p className="task-rename-error" id={`rename-error-${task.key}`} role="alert">
          {/* A click on the line is one in the field. */}
          <label htmlFor={`rename-${task.key}`}>{line}</label>
        </p>
      )}
    </div>
  );
}

// The Settled group ----------------------------------------------------------------

/** The settled tasks read, in how many pages, and where. */
type ArchivedRead = ArchivedList & { pages: number; shown: ShownStamp };

/**
 * A bot's settled tasks (F-277: its archived ones), read from the engine when the group opens
 * and again when the bot's task list changes; nothing of them is kept. A row reopens its task
 * when pressed; its menu, from a right-click or the keyboard, has Reopen and Delete. "Show … more"
 * reads the page after the last row; a read again reads as many pages as are shown.
 */
export function ArchivedGroup({
  bot,
  tasks,
  gone,
  open,
  onToggle,
  onMenu,
  onReopen,
  shown: drawnOn,
  now,
}: {
  bot: Bot;
  /** The bot's listed tasks, so an archive or a restore reads the group again. */
  tasks: Task[];
  /** Tasks this viewer deleted or restored from the group: gone at once, before it reads again. */
  gone: ReadonlyMap<string, number | null>;
  open: boolean;
  onToggle: () => void;
  /** A row reopens its task. */
  onReopen: (task: ArchivedTask) => void;
  /** A row's menu gets the stamp of the read the row came from (`ShownStamp`). */
  onMenu: (
    task: ArchivedTask,
    trigger: HTMLElement,
    x: number,
    y: number,
    shown: ShownStamp,
  ) => void;
  /** Where the rail is drawn now: each read keeps it, and a new target reads again. */
  shown: ShownStamp;
  now: number;
}) {
  const bridge = useBridge();
  // Where the rows shown were read: a row read on one connection acts there and nowhere else.
  const [list, setList] = useState<ArchivedRead | null>(null);
  const asked = useRef(drawnOn);
  useLayoutEffect(() => {
    asked.current = drawnOn;
  });
  const target = drawnOn.target;
  const [error, setError] = useState<string | null>(null);
  // "Show … more" pressed and not answered yet, and why the last one failed.
  const [adding, setAdding] = useState(false);
  const [notAdded, setNotAdded] = useState<string | null>(null);
  /** The pages to show: a read goes on until it has them, also one asked for meanwhile. */
  const wanted = useRef(1);
  const reading = useRef<object | null>(null);
  const older = useRef<HTMLButtonElement>(null);
  /** The row the keyboard goes to once it is drawn. */
  const focusAt = useRef<string | null>(null);
  /** The rows shown are older than a read of them all that failed: the next press reads them all. */
  const behind = useRef(false);
  // In no order of their own: a new message moves a task up, which settles none.
  const keys = tasks
    .map((task) => task.key)
    .sort()
    .join("\n");
  const goneKeys = [...gone].map(([key, at]) => `${key} ${at}`).join("\n");
  // What the switches let the group list: a change reads it again (F-519, F-563).
  const state = useClawtrateState();
  const shownKinds = `${state.showChannelChats === true}:${state.showOtherToolSessions === true}`;

  /** Reads the pages after `from`, or all of them again, in place of any read under way. */
  const read = async (from: ArchivedRead | null) => {
    const mine = (reading.current = {});
    let next = from ?? { tasks: [], more: true, pages: 0, shown: asked.current };
    try {
      while (next.more && next.pages < wanted.current) {
        const last = next.tasks.at(-1);
        const after = last && { archivedAt: last.archivedAt ?? 0, key: last.key };
        const page = await bridge.invoke({
          type: "listArchived",
          botId: bot.id,
          ...(after && { after }),
        });
        if (reading.current !== mine) return;
        const pages: number = next.pages + 1;
        next = { ...next, tasks: [...next.tasks, ...page.tasks], more: page.more, pages };
      }
      focusAt.current = list && keyboardAfter(list, next);
      behind.current = false;
      setList(next);
      setError(null);
      setNotAdded(null);
    } catch (failure) {
      if (reading.current !== mine) return;
      const why = failure instanceof Error ? failure.message : String(failure);
      // Rows read where the rail is still drawn stay, also when it was all of them that failed.
      const stay = list !== null && list.shown.target === asked.current.target;
      if (stay) wanted.current = list.pages;
      behind.current ||= from === null;
      setError(stay ? null : why);
      setNotAdded(stay ? why : null);
    }
    reading.current = null;
    setAdding(false);
  };
  /**
   * The row the keyboard goes to as `next` takes the place of `had`: the first new one after a
   * press of the button, and the one nearest when the row or the button it is on goes away.
   */
  const keyboardAfter = (had: ArchivedRead, next: ArchivedRead): string | null => {
    const on = groupRef.current && document.activeElement;
    if (!on || !groupRef.current?.contains(on)) return null;
    const listed = (key: string | undefined) => next.tasks.some((task) => task.key === key);
    let at = -1;
    if (on !== older.current)
      at = had.tasks.findIndex(
        ({ key }) => key === (on as HTMLElement).dataset.key && !listed(key),
      );
    else if (next.pages > had.pages) {
      const before = new Set(had.tasks.map((task) => task.key));
      at = next.tasks.findLastIndex((task) => before.has(task.key)) + 1;
    } else if (!next.more) at = next.tasks.length;
    return at < 0 ? null : ((next.tasks[at] ?? next.tasks.at(-1))?.key ?? null);
  };
  const readAgain = useRef(read);
  useLayoutEffect(() => {
    readAgain.current = read;
  });
  useEffect(() => {
    if (!open) return;
    void readAgain.current(null);
    return () => {
      reading.current = null;
    };
  }, [open, bridge, bot.id, bot.archivedTasks, keys, goneKeys, shownKinds, target]);
  const addOlder = () => {
    if (list === null) return;
    wanted.current = list.pages + 1;
    setAdding(true);
    setNotAdded(null);
    // A read under way goes on to the page wanted now, and a second press asks for the same one.
    if (reading.current === null) void read(behind.current ? null : list);
  };
  useLayoutEffect(() => {
    if (focusAt.current === null) return;
    const rows = groupRef.current?.querySelectorAll<HTMLElement>("[data-key]") ?? [];
    [...rows].find((row) => row.dataset.key === focusAt.current)?.focus();
    focusAt.current = null;
  }, [list]);
  // Hidden only while the gateway still lists that same archive of the task.
  const shown = list && {
    ...list,
    tasks: list.tasks.filter(
      (task) => !gone.has(task.key) || gone.get(task.key) !== task.archivedAt,
    ),
  };

  const menuAt = (task: ArchivedTask) => (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const fromKeyboard = event.detail === 0;
    onMenu(
      task,
      event.currentTarget,
      fromKeyboard ? rect.left + 40 : event.clientX,
      fromKeyboard ? rect.bottom - 6 : event.clientY,
      list?.shown ?? drawnOn,
    );
  };

  // Opened, the group comes into view with its rows whole, at once (no scroll motion), once per
  // opening.
  const groupRef = useRef<HTMLLIElement>(null);
  const revealed = useRef(false);
  useLayoutEffect(() => {
    if (!open) {
      revealed.current = false;
      return;
    }
    if (revealed.current || list === null) return;
    revealed.current = true;
    groupRef.current?.scrollIntoView({ block: "nearest" });
  }, [open, list]);

  // How many the bot has settled: the engine's count, and while the group is open, its rows.
  const listed = open && shown !== null;
  const count = listed ? shown.tasks.length : (bot.archivedTasks ?? 0);

  return (
    <li className="archived-group" data-testid="archived-group" ref={groupRef}>
      <button
        type="button"
        className="task task-more archived-toggle"
        aria-expanded={open}
        aria-description={count > 0 ? SETTLED_WORDS.count(count) : undefined}
        onClick={onToggle}
      >
        <ChevronIcon />
        <span className="task-title">{SETTLED_WORDS.group}</span>
        {count > 0 && (
          <span className="settled-count" aria-hidden="true">
            {listed && shown.more ? `${count}+` : count}
          </span>
        )}
      </button>
      {open && (
        <ul className="task-list archived-list" aria-label={SETTLED_WORDS.list(bot.name)}>
          {error ? (
            <li className="archived-note" role="alert">
              {SETTLED_WORDS.failed(error)}
            </li>
          ) : shown === null ? (
            <li className="archived-note" aria-busy="true">
              {SETTLED_WORDS.loading}
            </li>
          ) : shown.tasks.length === 0 ? (
            <li className="archived-note">{SETTLED_WORDS.none}</li>
          ) : (
            shown.tasks.map((task) => (
              <li key={task.key}>
                {task.cantChange ? (
                  // With a team, one this person can't reopen: only listed.
                  <div
                    className="task archived-task"
                    data-testid="archived-task"
                    data-key={task.key}
                    data-kept=""
                    tabIndex={-1}
                  >
                    <CheckIcon className="settled-mark" />
                    <span className="task-title">{task.title}</span>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="task archived-task"
                    data-testid="archived-task"
                    data-key={task.key}
                    aria-label={SETTLED_WORDS.row(task.title)}
                    aria-description={
                      task.archivedAt === null
                        ? undefined
                        : SETTLED_WORDS.at(rowTime(task.archivedAt, now))
                    }
                    onClick={() => onReopen(task)}
                    onContextMenu={menuAt(task)}
                  >
                    <CheckIcon className="settled-mark" />
                    <span className="task-title">{task.title}</span>
                    <RestoreIcon className="settled-reopen" />
                  </button>
                )}
              </li>
            ))
          )}
          {notAdded !== null && !error && (
            <li className="archived-note" role="alert">
              {SETTLED_WORDS.failed(notAdded)}
            </li>
          )}
          {shown?.more && !error && (
            <li>
              <button
                ref={older}
                type="button"
                className="task task-more show-all"
                data-testid="archived-older"
                aria-busy={adding}
                // Not disabled, which would drop the keyboard while it reads.
                aria-disabled={adding || undefined}
                onClick={addOlder}
              >
                <ChevronIcon />
                <span className="task-title">
                  {adding
                    ? SETTLED_WORDS.loading
                    : SETTLED_WORDS.older((bot.archivedTasks ?? 0) - shown.tasks.length)}
                </span>
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

// The actions ----------------------------------------------------------------------

/** The rail's notice for one action: a refusal, or what an action did beyond its name, with a way back. */
/**
 * A notice's button. `undo`: it puts back what was just done, and Cmd/Ctrl+Z runs it (#3355).
 * `disabled`: shown but not usable, and Cmd/Ctrl+Z doesn't run it.
 */
type NoticeAction = {
  label: string;
  onSelect: () => void;
  undo?: boolean;
  disabled?: boolean;
  /** The notice stays: its press only asks. */
  keeps?: true;
};

export type RailNotice = {
  text: string;
  /** Drawn in place of `text`. */
  shown?: ReactNode;
  tone: "danger" | "info";
  action?: NoticeAction;
  second?: NoticeAction;
  /** It stays until it is dismissed. */
  stays?: true;
  /** The engine it is about: shown only while the window is on it. None: on any. */
  on?: string;
  /** Whether it is still so: it goes once it isn't. None: always. */
  still?: () => boolean;
};

/** What can take the keyboard, for the control that follows a notice. */
const FOCUSABLE =
  "a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex='-1'])";

/** The first control after an element, in the page's order, that is drawn and not covered. */
function controlAfter(element: HTMLElement): HTMLElement | null {
  for (const each of document.querySelectorAll<HTMLElement>(FOCUSABLE))
    if (
      !element.contains(each) &&
      element.compareDocumentPosition(each) & Node.DOCUMENT_POSITION_FOLLOWING &&
      each.getClientRects().length > 0 &&
      !each.closest("[inert]")
    )
      return each;
  return null;
}

export function RailNoticeLine({
  notice,
  dismiss,
  studio = false,
  quiet = false,
  onHold,
}: {
  notice: RailNotice;
  dismiss(): void;
  studio?: boolean;
  /** Said by someone else, so the line isn't a live region of its own. An alert still is. */
  quiet?: boolean;
  /** Told whether the pointer is over the notice or the keyboard is in it, which holds its time. */
  onHold?: (held: boolean) => void;
}) {
  // Held while the pointer is over it or the keyboard is in it, told as it happens.
  const by = useRef({ pointer: false, keyboard: false });
  const [held, setHeld] = useState(false);
  const holdBy = (part: "pointer" | "keyboard", on: boolean) => {
    by.current[part] = on;
    const now = by.current.pointer || by.current.keyboard;
    setHeld(now);
    onHold?.(now);
  };
  // Gone while held (Dismiss pressed under the pointer): nothing holds the next notice.
  useEffect(() => () => onHold?.(false), [onHold]);
  const line = useRef<HTMLDivElement>(null);
  // A press that takes the notice away with the keyboard in it gives the keyboard to the control
  // after it (Routines, in the rail), unless the press put it somewhere itself.
  const leave = (press: () => void) => {
    const at = line.current;
    const next = at?.contains(document.activeElement) ? controlAfter(at) : null;
    press();
    if (next)
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if ((now === null || now === document.body) && next.isConnected) next.focus();
      });
  };
  // Its Undo, which Cmd/Ctrl+Z runs while the notice is shown, as a press of it does (#3355).
  const undo = [notice.action, notice.second].find((action) => action?.undo && !action.disabled);
  useUndoOffer(
    undo
      ? () =>
          leave(() => {
            undo.onSelect();
            dismiss();
          })
      : null,
    undo?.onSelect,
    line,
  );
  return (
    <div
      ref={line}
      className="rail-notice"
      role={notice.tone === "danger" ? "alert" : quiet ? undefined : "status"}
      data-tone={notice.tone === "info" ? "info" : undefined}
      data-studio={studio || undefined}
      data-held={held || undefined}
      data-testid="rail-notice"
      onPointerEnter={() => holdBy("pointer", true)}
      onPointerLeave={() => holdBy("pointer", false)}
      onFocus={() => holdBy("keyboard", true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          holdBy("keyboard", false);
      }}
    >
      <span>{notice.shown ?? notice.text}</span>
      {[notice.action, notice.second].map(
        (action) =>
          action && (
            <button
              key={action.label}
              type="button"
              className="button"
              data-size="sm"
              disabled={action.disabled}
              onClick={() =>
                leave(() => {
                  action.onSelect();
                  if (!action.keeps) dismiss();
                })
              }
            >
              {action.label}
            </button>
          ),
      )}
      <button
        type="button"
        className="icon-button"
        data-variant="quiet"
        aria-label="Dismiss notice"
        onClick={() => leave(dismiss)}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

/** Run one action and report how it went: a refusal is announced and shown in the rail's notice. */
export function useActionRunner(announce: (text: string) => void) {
  const [notice, setNotice] = useState<RailNotice | null>(null);
  // Hovered or focused, the notice stays; let go, its whole time starts again.
  const [held, hold] = useState(false);
  // Undo can show a confirmation in the same slot. Only close the notice
  // the person acted on, even when its timer fires after it was replaced.
  const dismiss = useCallback(() => {
    setNotice((current) => (current === notice ? null : current));
  }, [notice]);
  // It waits while its window isn't in front, and starts its whole time again on return.
  const front = useWindowInFront();
  useEffect(() => {
    if (!notice || notice.stays || held || !front) return;
    const ms = notice.action || notice.second ? RAIL_NOTICE_MS.action : RAIL_NOTICE_MS.alone;
    const timer = setTimeout(dismiss, ms);
    return () => clearTimeout(timer);
  }, [notice, dismiss, held, front]);
  const run = useCallback(
    async <T,>(what: string, action: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await action();
      } catch (failure) {
        const text = couldnt(what, failure);
        setNotice({ text, tone: "danger" });
        announce(text);
        return undefined;
      }
    },
    [announce],
  );
  /** Say what an action did beyond its name, in the action's notice. */
  const tell = useCallback(
    (next: RailNotice) => {
      setNotice(next);
      announce(next.text);
    },
    [announce],
  );
  /** Show a notice that is its own announcement: an ordinary one is a status, said once. */
  const show = useCallback((next: RailNotice) => setNotice(next), []);
  return { notice, dismiss, run, tell, show, hold };
}
