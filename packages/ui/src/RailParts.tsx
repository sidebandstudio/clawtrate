import type { Bot } from "@clawtrate/core";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type SVGProps } from "react";
import { BackIcon, ChevronIcon, CloseIcon, PlusIcon, SearchIcon } from "./icons.tsx";

/** "All N bots" is offered from this many bots on. */
export const ALL_BOTS_FROM = 5;

function Icon({ children, className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={className ? `icon ${className}` : "icon"}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

/** Four squares: every bot. */
export const GridIcon = (props: SVGProps<SVGSVGElement>) => (
  <Icon {...props}>
    <rect x="2.25" y="2.25" width="4.5" height="4.5" rx="1.2" />
    <rect x="9.25" y="2.25" width="4.5" height="4.5" rx="1.2" />
    <rect x="2.25" y="9.25" width="4.5" height="4.5" rx="1.2" />
    <rect x="9.25" y="9.25" width="4.5" height="4.5" rx="1.2" />
  </Icon>
);

/** A house: a bot's main conversation. */
export const MainIcon = (props: SVGProps<SVGSVGElement>) => (
  <Icon {...props}>
    <path d="m2.5 7.2 4.6-4.1a1.3 1.3 0 0 1 1.8 0l4.6 4.1v5.3a1.25 1.25 0 0 1-1.25 1.25H10V9.7H6v4.05H3.75A1.25 1.25 0 0 1 2.5 12.5Z" />
  </Icon>
);

/** A page and a pen: a new task. */
export const ComposeIcon = (props: SVGProps<SVGSVGElement>) => (
  <Icon {...props}>
    <path d="M8 2.75H5a2.25 2.25 0 0 0-2.25 2.25v6A2.25 2.25 0 0 0 5 13.25h6A2.25 2.25 0 0 0 13.25 11V8" />
    <path d="m6.75 7.4 4.9-4.9a1.4 1.4 0 0 1 2 2L8.75 9.4l-2.5.6Z" />
  </Icon>
);

/**
 * Keep the rows in place when search becomes a filter. Only a nonempty filter hides the chats.
 */
export function useAllBots(off: boolean) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  // The rail of pictures, Settings and the bot search each close it.
  const [wasOff, setWasOff] = useState(off);
  if (off !== wasOff) {
    setWasOff(off);
    if (off) {
      setOpen(false);
      setTerm("");
    }
  }
  const needle = open ? term.trim().toLowerCase() : "";
  return {
    open: open && !off,
    term,
    needle,
    setTerm,
    show: () => {
      setTerm("");
      setOpen(true);
    },
    close: () => {
      setOpen(false);
      setTerm("");
    },
    /** Whether the filter lets a bot through: its name or its role. */
    accepts: (bot: Bot) =>
      !needle || `${bot.name} ${bot.theme ?? ""}`.toLowerCase().includes(needle),
  };
}

export type AllBots = ReturnType<typeof useAllBots>;

/** The filter that stands in for search while every bot is shown. */
export function BotFilter({
  allBots,
  onFirst,
}: {
  allBots: AllBots;
  /** Enter opens the first bot shown, Down goes to it. */
  onFirst: (open: boolean) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    // Focus follows the press that showed every bot, except on touch, where it would open a keyboard.
    if (!globalThis.matchMedia?.("(pointer: coarse)").matches)
      field.current?.focus({ preventScroll: true });
  }, []);
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (allBots.term) allBots.setTerm("");
      else allBots.close();
    } else if (event.key === "Enter" || event.key === "ArrowDown") {
      event.preventDefault();
      onFirst(event.key === "Enter");
    }
  };
  return (
    <div className="rail-filter">
      <SearchIcon />
      <input
        ref={field}
        type="search"
        value={allBots.term}
        placeholder="Filter by name or role"
        aria-label="Filter bots"
        autoComplete="off"
        spellCheck={false}
        onKeyDown={onKey}
        onChange={(event) => allBots.setTerm(event.currentTarget.value)}
      />
      {allBots.term && (
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Clear bot filter"
          onClick={() => {
            allBots.setTerm("");
            field.current?.focus();
          }}
        >
          <CloseIcon />
        </button>
      )}
    </div>
  );
}

/** The row under the bot list that shows every bot. */
export function AllBotsRow({ total, allBots }: { total: number; allBots: AllBots }) {
  return (
    <li className="rail-all-row">
      <button
        type="button"
        className={allBots.open ? "rail-all-back" : "rail-all-bots"}
        aria-label={allBots.open ? "Back to tasks" : `Show all ${total} bots`}
        onClick={allBots.open ? allBots.close : allBots.show}
      >
        {allBots.open ? <BackIcon /> : <GridIcon />}
        <span>{allBots.open ? "Back to tasks" : `All ${total} bots`}</span>
        {!allBots.open && <ChevronIcon />}
      </button>
    </li>
  );
}

export function NewTaskButton({
  bot,
  machine,
  onNew,
}: {
  bot: Bot;
  machine?: string | undefined;
  onNew: () => void;
}) {
  const label = `New task with ${bot.name}${machine ? `, ${machine}` : ""}`;
  return (
    <button
      type="button"
      className="icon-button rail-new-task"
      data-variant="quiet"
      data-testid="new-task-row"
      aria-label={label}
      title={label}
      // One gesture, one task: a double-click's second click and a held key's repeats
      // belong to the same activation, whenever the first create was answered.
      onClick={(event) => {
        if (event.detail > 1) return;
        onNew();
      }}
      onKeyDown={(event) => {
        if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
      }}
      // Nor does its second press take focus back from the new task's composer.
      onMouseDown={(event) => {
        if (event.detail > 1) event.preventDefault();
      }}
    >
      <PlusIcon />
    </button>
  );
}
