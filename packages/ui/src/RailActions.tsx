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
import type { ShownStamp } from "./stamp.ts";
import { rowTime } from "./format.ts";
import { stillMotion } from "./rail-motion.ts";
import { CheckIcon, ChevronIcon, RestoreIcon } from "./icons.tsx";
import { revealInTaskBlock } from "./task-block-scroll.ts";
import { couldnt, NOTICE_MS, SETTLED_WORDS } from "./task-menu.ts";

export { isActive, neighbour } from "./task-menu.ts";

// The dialog -----------------------------------------------------------------------

export type DialogSpec = {
  /** The bot this dialog acts on: if it leaves the gateway's list, the dialog closes. */
  botId?: string;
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
    } catch (failure) {
      setBusy(false);
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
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
            onClick={() => void confirm()}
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
  onCommit: (label: string) => Promise<void>;
  /** `renamed` is false when the old name was kept. */
  onDone: (renamed: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(task.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const settled = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const commit = async () => {
    if (busy || settled.current) return;
    const label = value.trim();
    if (!label || label === task.title) {
      settled.current = true;
      onDone(false);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCommit(label);
      settled.current = true;
      onDone(true);
    } catch (failure) {
      setBusy(false);
      setError(failure instanceof Error ? failure.message : String(failure));
      ref.current?.focus();
    }
  };

  return (
    <div className="task-rename" data-testid="task-rename">
      <input
        ref={ref}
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
          if (event.key === "Enter") {
            event.preventDefault();
            void commit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            settled.current = true;
            onDone(false);
          }
          // The rail's arrow keys belong to the rows, not the field.
          event.stopPropagation();
        }}
        onBlur={() => {
          if (!error) void commit();
        }}
      />
      {error && (
        <p className="task-rename-error" id={`rename-error-${task.key}`} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// The Settled group ----------------------------------------------------------------

/** The Settled group's one move between the block's foot and its place after the tasks. */
const SETTLED_MOVE = "settled-move";

/**
 * A bot's settled tasks (F-277: its archived ones), read from the engine when the group opens
 * and again when the bot's task list changes; nothing of them is kept. A row reopens its task
 * when pressed; its menu, from a right-click or the keyboard, has Reopen and Delete.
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
  const [list, setList] = useState<(ArchivedList & { shown: ShownStamp }) | null>(null);
  const asked = useRef(drawnOn);
  useLayoutEffect(() => {
    asked.current = drawnOn;
  });
  const target = drawnOn.target;
  const [error, setError] = useState<string | null>(null);
  const keys = tasks.map((task) => task.key).join("\n");
  const goneKeys = [...gone].map(([key, at]) => `${key} ${at}`).join("\n");
  // What the switches let the group list: a change reads it again (F-519, F-563).
  const state = useClawtrateState();
  const shownKinds = `${state.showChannelChats === true}:${state.showOtherToolSessions === true}`;

  useEffect(() => {
    if (!open) return;
    let live = true;
    const shown = asked.current;
    bridge.invoke({ type: "listArchived", botId: bot.id }).then(
      (next) => {
        if (!live) return;
        setList({ ...next, shown });
        setError(null);
      },
      (failure: unknown) =>
        live && setError(failure instanceof Error ? failure.message : String(failure)),
    );
    return () => {
      live = false;
    };
  }, [open, bridge, bot.id, bot.archivedTasks, keys, goneKeys, shownKinds, target]);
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
    const group = groupRef.current;
    if (!group) return;
    // Rows that arrive while the group still rises to its place are brought into view once it is
    // there: measured mid-way, the block would scroll to where the group is not.
    const rising = group.getAnimations().find((animation) => animation.id === SETTLED_MOVE);
    if (rising)
      void rising.finished.then(
        () => revealInTaskBlock(group),
        () => {},
      );
    else revealInTaskBlock(group);
  }, [open, list]);

  // Over a short list, the group opens from the block's foot by rising to its place after the
  // tasks, and closes by going back down, each as one move on transform alone. Pressed again
  // mid-way, it turns round from where it is drawn. Under reduced motion it is there at once. Over
  // a list that overflows it opens below what shows, and the block brings it into view, and closes
  // to the foot at once, as before.
  const movesFrom = useRef<number | null>(null);
  /** Whether the list overflowed its block as the group was pressed, closed or open. */
  const overflowed = useRef(false);
  const toggle = () => {
    const group = groupRef.current;
    const block = group?.closest<HTMLElement>(".rail-tasks");
    overflowed.current = !!block && block.scrollHeight > block.clientHeight + 1;
    movesFrom.current = group && !stillMotion() ? group.getBoundingClientRect().top : null;
    onToggle();
  };
  useLayoutEffect(() => {
    const from = movesFrom.current;
    movesFrom.current = null;
    const group = groupRef.current;
    if (!group) return;
    for (const animation of group.getAnimations())
      if (animation.id === SETTLED_MOVE) animation.cancel();
    if (from === null) return;
    const by = from - group.getBoundingClientRect().top;
    const block = group.closest<HTMLElement>(".rail-tasks");
    const overflows = !!block && block.scrollHeight > block.clientHeight + 1;
    // Opening rises from the foot of a list that fit; closing goes down, onto a list that fits. Over
    // a list that overflowed, its rows already loaded, the block's reveal has moved it: no move.
    if (open ? by < 0.5 || overflowed.current : by > -0.5 || overflows) return;
    group.animate([{ transform: `translateY(${by}px)` }, { transform: "none" }], {
      id: SETTLED_MOVE,
      duration: 240,
      easing: "cubic-bezier(.18,.83,.2,1)",
    });
  }, [open]);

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
        onClick={toggle}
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
              </li>
            ))
          )}
          {shown?.more && <li className="archived-note">{SETTLED_WORDS.more}</li>}
        </ul>
      )}
    </li>
  );
}

// The actions ----------------------------------------------------------------------

/** The rail's notice for one action: a refusal, or what an action did beyond its name, with a way back. */
export type RailNotice = {
  text: string;
  tone: "danger" | "info";
  action?: { label: string; onSelect: () => void };
};

/** Run one action and report how it went: a refusal is announced and shown in the rail's notice. */
export function useActionRunner(announce: (text: string) => void) {
  const [notice, setNotice] = useState<RailNotice | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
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
  return { notice, dismiss: () => setNotice(null), run, tell, show };
}
