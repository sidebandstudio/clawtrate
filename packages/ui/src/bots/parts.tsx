// Pieces the account screens share (docs/design/bots.md, section 2): notes,
// results, the waiting line, commands and codes with their copy buttons, the
// model and effort selects, the bar that says admin was granted, and the announcer.

import { MAX_BOT_JOB_CHARS, NEEDS_A_JOB, type ConnectionState } from "@clawtrate/core";
import { JOB_EXAMPLE, JOB_PROMPT, jobGiven } from "./setup-ask.ts";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { spokenAfter } from "../announcer.ts";
import { CopyFace, useCopied } from "../copied.tsx";
import { Menu, type MenuEntry } from "../Menu.tsx";
import { isTyped, typedOn, type Typed } from "../type-ahead.ts";
import { CheckIcon, ChevronIcon, ClockIcon, CloseIcon, CopyIcon, WarnIcon } from "../icons.tsx";
import { CopyValue } from "../AccessBar.tsx";
import { CommandText } from "../CommandText.tsx";

/**
 * A state that can be well or unwell (rule 12): a dot and words, at a row's right end. The dot
 * takes the state's tone; amber only where something needs the person (rule 13).
 */
export function StateDot({
  tone,
  word,
  testId,
}: {
  tone: "ok" | "warn" | "danger" | null;
  word: string;
  testId?: string;
}) {
  return (
    <span className="settings-card-state" data-testid={testId}>
      <span className="settings-card-dot" data-tone={tone ?? undefined} aria-hidden="true" />
      {word}
    </span>
  );
}

/** A sentence on a soft fill: neutral, something to act on, or a failure. */
export function Note({
  tone,
  icon,
  children,
  testId,
}: {
  tone?: "warn" | "danger" | undefined;
  icon?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <div className="b-note" data-tone={tone} data-testid={testId}>
      {icon ?? (tone ? <WarnIcon /> : <ClockIcon />)}
      <div>{children}</div>
    </div>
  );
}

/** How a stage ended: the empty mark with a state in it, a title and a sentence. */
export function Result({
  tone,
  mark,
  title,
  children,
  focus = true,
}: {
  tone: "ok" | "warn" | "danger" | "";
  mark: "check" | "clock" | "warning" | "x";
  title: string;
  children?: ReactNode;
  /** The title takes focus when the stage shows; not where a field after it should. */
  focus?: boolean;
}) {
  const icon =
    mark === "check" ? (
      <CheckIcon />
    ) : mark === "clock" ? (
      <ClockIcon />
    ) : mark === "x" ? (
      <CloseIcon />
    ) : (
      <WarnIcon />
    );
  return (
    <div className="b-result">
      <span className="empty-mark" data-tone={tone || undefined}>
        {icon}
      </span>
      <h3 tabIndex={-1} data-b-focus={focus ? "" : undefined}>
        {title}
      </h3>
      {children && <p>{children}</p>}
    </div>
  );
}

/** The pairing screen's waiting line, flush left: a live region with the pulsing dot. */
export function Wait({ children }: { children: ReactNode }) {
  return (
    <p className="b-wait" role="status">
      <span className="status-dot" data-status="connecting" />
      {children}
    </p>
  );
}

/** A command to run on the gateway's machine. It breaks between words (`CommandText`). */
export function CommandBlock({
  command,
  label,
  onCopied,
}: {
  command: string;
  label: string;
  onCopied?: () => void;
}) {
  const [manual, setManual] = useState(false);
  const { copied, press, copy: copyNow } = useCopied();
  const codeRef = useRef<HTMLElement>(null);
  const copy = async () => {
    const result = await copyNow(command);
    if (result === "manual" && codeRef.current) {
      const range = document.createRange();
      range.selectNodeContents(codeRef.current);
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    setManual(result === "manual");
    onCopied?.();
  };
  return (
    <>
      <div className="command command-line" data-testid="command">
        <code ref={codeRef}>
          <CommandText command={command} />
        </code>
        <button
          type="button"
          className="icon-button copy"
          data-variant="quiet"
          aria-label={label}
          title={copied ? "Copied" : label}
          data-copied={copied || undefined}
          onClick={() => void copy()}
        >
          <CopyFace copied={copied}>
            <CopyIcon />
          </CopyFace>
        </button>
      </div>
      <p className="visually-hidden" role="status">
        {/* Said again on every copy: words that didn't change wouldn't be, so each other copy's
            end in a no-break space, which nothing reads. */}
        {copied
          ? `Copied command${press % 2 === 0 ? "\u00a0" : ""}`
          : manual
            ? "The command is selected. Copy it with your keyboard."
            : ""}
      </p>
    </>
  );
}

/** A code to type on the provider's page: large, mono, read in parts. */
export function CodeBlock({ code }: { code: string }) {
  return (
    <div className="b-code" role="group" aria-label={`Code ${code.replace(/-/g, " ")}`}>
      <code>{code}</code>
      <CopyValue value={code} label="Copy code" />
    </div>
  );
}

type Choice = {
  value: string;
  label: string;
  /** It stays in the list, greyed, and can't be chosen: its note says why. */
  disabled?: boolean;
  note?: string;
  /** The language its label is in, where it isn't the app's. */
  lang?: string;
  /** Choices one after another with the same group stand under its name. */
  group?: string;
};

/** A row of a select's menu that does something other than choose. */
export type SelectRow = {
  label: string;
  note?: string;
  disabled?: boolean;
  /**
   * The menu closes before it runs, and the keyboard goes back to the select, or on to what the
   * row opens.
   */
  close?: "back" | "on";
  /** It shows a second section in place: focus moves to that section's first choice. */
  expands?: boolean;
  /** One line of text under the row, such as what its action found. */
  line?: string;
  /** More text, one step away: a small item on the line, named `label`, shows it under it. */
  more?: { label: string; lines: string[] };
  onSelect: () => void;
};

/** A second section of a select's menu, under a rule: one line, then its choices and rows. */
export type SelectSection = { line: string; choices: Choice[]; rows: SelectRow[] };

/** The tallest a select's menu grows before it scrolls. */
const MENU_MAX_HEIGHT = 360;
/** The height of one row of a select's menu, with its padding. */
const MENU_ROW = 36;

/** A select: a label over its value and a chevron, opening a `.menu` of choices under it. */
export function Select({
  label,
  value,
  choices,
  rows = [],
  section,
  onChoose,
  onKeep,
  disabled,
  testId,
  labelShown = true,
  describedBy,
  none,
  roomy = false,
  field = {},
  overPage = false,
}: {
  label: string;
  value: string;
  choices: Choice[];
  /** Rows after the choices. */
  rows?: SelectRow[];
  /** A second section after them. */
  section?: SelectSection;
  /** Another choice than the one it has. */
  onChoose: (value: string) => void;
  /** The choice it has already, chosen again. */
  onKeep?: () => void;
  disabled?: boolean;
  testId?: string;
  /** False where a heading above already says it: the label is then only the select's name. */
  labelShown?: boolean;
  /** The id of a line on screen that says more of it, read after its name. */
  describedBy?: string;
  /** What the select shows when its value is none of its choices; else the value itself. */
  none?: string;
  /** Its choices' notes stand on lines of their own, each half a row more. */
  roomy?: boolean;
  /** Its place in a form: the id its label names, its own class, and the form's marks on it. */
  field?: Pick<ComponentProps<"button">, "id" | "className" | "aria-invalid"> & {
    [mark: `data-${string}`]: string | boolean | undefined;
  };
  /** In a place that cuts off what reaches past it, such as a card in a chat: see `Menu`. */
  overPage?: boolean;
}) {
  const button = useRef<HTMLButtonElement>(null);
  // A press on its label puts the keyboard in it, as in any field, and opens nothing.
  useEffect(() => {
    const press = (event: MouseEvent) => {
      event.preventDefault();
      button.current?.focus();
    };
    const labels = [...(button.current?.labels ?? [])];
    for (const each of labels) each.addEventListener("click", press);
    return () => {
      for (const each of labels) each.removeEventListener("click", press);
    };
  }, [field.id]);
  // Where the menu opens: the select's own box, taken when it opens.
  const [anchor, setAnchor] = useState<{
    rect: DOMRect;
    element: HTMLButtonElement;
    typed: Typed | null;
  } | null>(null);
  // Nothing to choose, or not allowed: an open menu closes, and none opens (#406). The rows after
  // the choices ("View more", a typed id) and the second section count as something to choose.
  const unavailable =
    Boolean(disabled) ||
    choices.length + rows.length + (section?.choices.length ?? 0) + (section?.rows.length ?? 0) ===
      0;
  if (unavailable && anchor !== null) setAnchor(null);
  const open = !unavailable && anchor !== null;
  // A row that shows the second section was chosen in this opening of the menu.
  const [expanding, setExpanding] = useState(false);
  // The row whose more text shows, for the line it is under: a new line closes it.
  const [moreFor, setMoreFor] = useState<string | null>(null);
  const moreKey = (each: SelectRow) => `${each.label}\n${each.line ?? ""}`;
  const panelId = useId();
  const opened = anchor?.element;
  // The menu stays by the field when the page scrolls under it or the window's size changes, and
  // closes when the field scrolls out of sight.
  useEffect(() => {
    if (!opened) return;
    const place = (event: Event) => {
      const scrolled = event.target instanceof Element ? event.target : null;
      if (scrolled?.closest('[role="menu"]')) return;
      const rect = opened.getBoundingClientRect();
      const seen = scrolled?.contains(opened) ? scrolled.getBoundingClientRect() : null;
      if (seen && (rect.bottom <= seen.top || rect.top >= seen.bottom)) {
        setAnchor(null);
        opened.focus({ preventScroll: true });
      } else setAnchor((was) => was && { ...was, rect });
    };
    const view = document.defaultView;
    document.addEventListener("scroll", place, true);
    view?.addEventListener("resize", place);
    return () => {
      document.removeEventListener("scroll", place, true);
      view?.removeEventListener("resize", place);
    };
  }, [opened]);
  const close = useCallback(
    (refocus: boolean) => {
      const element = anchor?.element;
      setAnchor(null);
      if (refocus) element?.focus();
    },
    [anchor],
  );
  // Its form became one to read only: an open menu closes too.
  useEffect(() => {
    if (opened?.matches?.(":disabled")) close(false);
  });
  // Turned off for a moment, by a save or a lost connection, it loses the keyboard, and so does its
  // open menu. The keyboard is back in the select after, unless anything else had it meanwhile.
  const had = useRef(false);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (!unavailable || !(had.current || wasOpen.current)) return;
    const field = button.current;
    had.current = true;
    const moved = () => {
      had.current = false;
    };
    document.addEventListener("focusin", moved, true);
    return () => {
      document.removeEventListener("focusin", moved, true);
      const at = document.activeElement;
      if (had.current && (!at || at === document.body)) field?.focus({ preventScroll: true });
    };
  }, [unavailable]);
  // After the one above, which asks whether the menu was open until now.
  useEffect(() => {
    wasOpen.current = open;
  }, [open]);
  const openFrom = (element: HTMLButtonElement, typed: Typed | null = null) => {
    if (unavailable) return;
    setExpanding(false);
    setMoreFor(null);
    setAnchor({ rect: element.getBoundingClientRect(), element, typed });
  };
  const radio = (choice: Choice): MenuEntry => ({
    kind: "radio",
    label: choice.label,
    checked: choice.value === value,
    ...(choice.note ? { note: choice.note } : {}),
    ...(choice.disabled ? { disabled: true } : {}),
    ...(choice.lang ? { lang: choice.lang } : {}),
    onSelect: () => {
      if (unavailable) return;
      close(true);
      if (choice.value === value) onKeep?.();
      else onChoose(choice.value);
    },
  });
  const row = (each: SelectRow): MenuEntry => ({
    kind: "item",
    label: each.label,
    ...(each.note ? { note: each.note } : {}),
    ...(each.disabled ? { disabled: true } : {}),
    onSelect: () => {
      if (unavailable) return;
      if (each.close) close(each.close === "back");
      if (each.expands) setExpanding(true);
      each.onSelect();
    },
  });
  const entries: MenuEntry[] = [
    ...choices.flatMap((choice, n): MenuEntry[] =>
      choice.group === undefined || choice.group === choices[n - 1]?.group
        ? [radio(choice)]
        : [
            ...(n > 0 ? [{ kind: "rule" as const }] : []),
            { kind: "label", text: choice.group },
            radio(choice),
          ],
    ),
    ...rows.flatMap((each, n): MenuEntry[] => {
      if (each.line === undefined) return [row(each)];
      const id = `${panelId}-${n}`;
      const open = each.more !== undefined && moreFor === moreKey(each);
      return [
        row(each),
        {
          kind: "line",
          text: each.line,
          ...(each.more
            ? {
                more: {
                  label: each.more.label,
                  open,
                  panel: id,
                  onToggle: () => setMoreFor(open ? null : moreKey(each)),
                },
              }
            : {}),
        },
        ...(open && each.more ? [{ kind: "panel" as const, id, lines: each.more.lines }] : []),
      ];
    }),
  ];
  // Escape closes the more text that shows before the menu.
  const onEscape = () => {
    if (!rows.some((each) => each.more && moreFor === moreKey(each))) return false;
    setMoreFor(null);
    return true;
  };
  // After a row that shows the second section, focus moves to its first choice.
  const focusAt =
    expanding && section && section.choices.length > 0
      ? entries.filter(
          (entry) =>
            entry.kind === "item" ||
            entry.kind === "radio" ||
            (entry.kind === "line" && entry.more !== undefined),
        ).length
      : undefined;
  if (section)
    entries.push(
      { kind: "rule" },
      { kind: "label", text: section.line },
      ...section.choices.map(radio),
      ...section.rows.map(row),
    );
  const now = [...choices, ...(section?.choices ?? [])].find((choice) => choice.value === value);
  const shown = now?.label ?? none ?? value;
  const rect = anchor?.rect ?? null;
  // The menu stays inside the dialog it opens in (or the window): under the select when it fits,
  // else above it where there is more room, and it scrolls past that height.
  const box = anchor?.element.closest("dialog")?.getBoundingClientRect() ?? null;
  // Only an open one asks how large the window is.
  const [wide, tall] = anchor ? [innerWidth, innerHeight] : [0, 0];
  const floor = Math.min(tall, box?.bottom ?? tall) - 8;
  const ceiling = Math.max(0, box?.top ?? 0) + 8;
  // A panel of text takes about a row for each of its lines.
  const rowsTall = entries.reduce(
    (n, entry) => n + (entry.kind === "panel" ? entry.lines.length : 1),
    roomy ? choices.filter((each) => each.note).length / 2 : 0,
  );
  const rowHeight = anchor?.element.closest('[data-input="touch"]') ? 44 : MENU_ROW;
  const wanted = Math.min(MENU_MAX_HEIGHT, 10 + rowHeight * rowsTall);
  const below = rect ? floor - (rect.bottom + 6) : wanted;
  const above = rect ? rect.top - 6 - ceiling : 0;
  const under = below >= wanted || below >= above;
  // A long name can take more lines than its row counts for, so the menu is as tall as they are.
  const height = Math.max(MENU_ROW, Math.min(MENU_MAX_HEIGHT, under ? below : above));
  const right = box?.right ?? wide;
  const left = rect ? Math.max(8, Math.min(rect.left, right - 228)) : 0;
  return (
    <>
      <button
        {...field}
        ref={button}
        type="button"
        className={field.className ? `b-select ${field.className}` : "b-select"}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${label}: ${shown}`}
        aria-describedby={describedBy}
        data-label={labelShown ? undefined : "hidden"}
        disabled={unavailable}
        data-testid={testId}
        onFocus={() => {
          had.current = true;
        }}
        // Turned off, it can lose the keyboard and still have had it last.
        onBlur={(event) => {
          if (!event.currentTarget.disabled) had.current = false;
        }}
        onClick={(event) => (open ? setAnchor(null) : openFrom(event.currentTarget))}
        onKeyDown={(event) => {
          const typed = isTyped(event) ? typedOn(null, event.key, event.timeStamp) : null;
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && !typed) return;
          event.preventDefault();
          openFrom(event.currentTarget, typed);
        }}
      >
        {labelShown && <small>{label}</small>}
        <span lang={now?.lang}>{shown}</span>
        <ChevronIcon />
      </button>
      {open && rect && anchor && (
        <Menu
          label={label}
          entries={entries}
          onClose={(refocus) => {
            close(refocus);
            if (refocus) return;
            // A press on an empty spot leaves the keyboard on the page, or on the panel or dialog
            // around the select: it goes back to the select, never from anything else.
            requestAnimationFrame(() => {
              const field = anchor.element;
              if (document.activeElement?.contains(field) ?? true)
                field.focus({ preventScroll: true });
            });
          }}
          trigger={anchor.element}
          typed={anchor.typed}
          onEscape={onEscape}
          className="b-menu"
          overPage={overPage}
          {...(focusAt !== undefined ? { focusAt } : {})}
          style={{
            position: "fixed",
            left,
            ...(under ? { top: rect.bottom + 6 } : { bottom: tall - rect.top + 6 }),
            minWidth: Math.max(200, rect.width),
            maxWidth: right - left - 8,
            maxHeight: height,
            overflowY: "auto",
          }}
        />
      )}
    </>
  );
}

/** One polite live region and a way to speak into it. */
export function useAnnouncer(): [ReactNode, (text: string, still?: () => boolean) => void] {
  const [text, setText] = useState("");
  const last = useRef("");
  // `still` says whether the words still apply when the frame comes.
  const announce = useCallback((next: string, still?: () => boolean) => {
    setText("");
    requestAnimationFrame(() => {
      if (!(still?.() ?? true)) return;
      last.current = spokenAfter(last.current, next);
      setText(last.current);
    });
  }, []);
  const node = (
    <p className="visually-hidden" role="status" aria-live="polite" data-testid="b-announcer">
      {text}
    </p>
  );
  return [node, announce];
}

/** Whether the request under way asks for admin. */
export function askingAdmin(connection: ConnectionState): boolean {
  return connection.upgrade.scopes.includes("operator.admin");
}

/**
 * "Admin access granted. You can change this now." for 4 seconds after the
 * grant, then the screen's own action takes the bar's place. Only while the
 * connection the grant came on still holds admin: a drop, a revoke or another
 * gateway ends it at once.
 */
export function useGranted(connection: ConnectionState): boolean {
  // The gateway address and device the grant came on, or null.
  const [granted, setGranted] = useState<string | null>(null);
  const [had, setHad] = useState(connection.canManage);
  const on = `${connection.gatewayUrl ?? ""}\n${connection.deviceId ?? ""}`;
  const live = connection.status === "connected" && connection.canManage;
  if (connection.canManage !== had) {
    setHad(connection.canManage);
    if (connection.canManage && askingAdmin(connection) && connection.upgrade.status === "approved")
      setGranted(on);
  }
  if (granted !== null && (!live || granted !== on)) setGranted(null);
  useEffect(() => {
    if (granted === null) return;
    const timer = setTimeout(() => setGranted(null), 4000);
    return () => clearTimeout(timer);
  }, [granted]);
  return granted !== null && live && granted === on;
}

export function GrantedBar() {
  return (
    <section
      className="access-bar"
      role="region"
      aria-label="Access"
      data-status="granted"
      data-testid="admin-bar"
    >
      <div className="access-row">
        <CheckIcon />
        <span className="shelf-text" role="status">
          <b>Admin access granted.</b> You can change this now.
        </span>
      </div>
    </section>
  );
}

/**
 * "What is it for?" (#1444), as New bot asks it: a bot's job, required. Duplicate and Import a bot
 * show it filled with the job read, or empty, and say that it's needed while it's empty.
 */
export function JobField({
  value,
  onChange,
  disabled,
  testId,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  testId: string;
}) {
  const id = useId();
  const empty = !jobGiven(value);
  return (
    <>
      <label className="b-field">
        <span>{JOB_PROMPT}</span>
        <textarea
          className="input b-job"
          rows={2}
          maxLength={MAX_BOT_JOB_CHARS}
          placeholder={JOB_EXAMPLE}
          value={value}
          disabled={disabled}
          data-testid={testId}
          aria-invalid={empty || undefined}
          aria-describedby={empty ? `${id}-error` : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
      {empty && (
        <p className="b-field-error" id={`${id}-error`}>
          {NEEDS_A_JOB}
        </p>
      )}
    </>
  );
}
