// The rail's parts around its two lists: the bots on top and the open bot's tasks below them.
// The bot list takes the room there is and scrolls past it; "All N bots", offered when not every
// bot fits, gives it the whole rail, with a filter.

import type { Bot } from "@clawtrate/core";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
  type SVGProps,
} from "react";
import { Avatar } from "./Avatar.tsx";
import { scrollToShow } from "./rail-room.ts";
import { ChevronIcon, CloseIcon, SearchIcon } from "./icons.tsx";

/**
 * Where the list can't be measured (nothing laid out), "All N bots" is offered from this many bots
 * on. Laid out, it is offered when not every bot fits (rail-room.ts).
 */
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
 * "All N bots": open, the bot list takes the rail and the search becomes a filter by name or
 * role; the open bot's tasks step aside until it closes. Nothing of it is kept.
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

/**
 * Keep the open bot's row in the bot list's view when the open bot changes, and say whether it is
 * scrolled out of view (`away`), so the tasks' heading can name the bot and bring it back. `all`:
 * every bot's view is open; closing it on the same open bot leaves the list as it was.
 */
export function useOpenBotInView(
  roster: RefObject<HTMLElement | null>,
  botId: string | null,
  enabled: boolean,
  all: boolean,
): { away: boolean; reveal: () => void } {
  // Said for the bot it was measured for: another bot open starts in view.
  const [away, setAway] = useState<{ bot: string; away: boolean } | null>(null);
  const reveal = (smooth = false) => {
    const scroller = roster.current;
    const row = scroller?.querySelector<HTMLElement>('[data-bot][aria-current="true"]');
    if (!scroller || !row) return;
    const by = scrollToShow(scroller, row);
    if (!by) return;
    const still = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
    scroller.scrollBy({ top: by, behavior: smooth && !still ? "smooth" : "instant" });
  };
  const last = useRef({ bot: botId, all });
  useLayoutEffect(() => {
    const back = last.current.all && last.current.bot === botId;
    last.current = { bot: botId, all };
    if (enabled && !back) reveal();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new open bot scrolls
  }, [botId, enabled]);
  useEffect(() => {
    const root = roster.current;
    if (!enabled || !botId || !root || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry) setAway({ bot: botId, away: entry.intersectionRatio < 0.45 });
      },
      { root, threshold: [0, 0.45, 1] },
    );
    let watching: Element | null = null;
    const follow = () => {
      const row = root.querySelector('[data-bot][aria-current="true"]');
      if (row === watching) return;
      observer.disconnect();
      watching = row;
      if (row) observer.observe(row);
    };
    follow();
    // The row is drawn again when it moves (pinned, hidden, into a section).
    const rows = new MutationObserver(follow);
    rows.observe(root, { childList: true, subtree: true });
    return () => {
      rows.disconnect();
      observer.disconnect();
    };
  }, [roster, botId, enabled]);
  return {
    away: enabled && away !== null && away.bot === botId && away.away,
    reveal: () => reveal(true),
  };
}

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
export function AllBotsRow({ total, onShow }: { total: number; onShow: () => void }) {
  return (
    <li className="rail-all-row">
      <button
        type="button"
        className="rail-all-bots"
        aria-label={`Show all ${total} bots`}
        onClick={onShow}
      >
        <GridIcon />
        <span>All {total} bots</span>
        <ChevronIcon />
      </button>
    </li>
  );
}

/**
 * The open bot's tasks' heading: "Tasks", or, while the bot's row is scrolled out of the list's
 * view, the bot itself, which brings its row back.
 */
export function TasksHead({
  bot,
  away,
  onLocate,
  newTask,
}: {
  bot: Bot;
  away: boolean;
  onLocate: () => void;
  newTask: { hint: string; onNew: () => void } | null;
}) {
  return (
    <div className="rail-head rail-tasks-head">
      {away ? (
        <button
          type="button"
          className="rail-locate"
          aria-label={`Show ${bot.name} in the bot list`}
          title={`Show ${bot.name} in the bot list`}
          onClick={onLocate}
        >
          <Avatar bot={bot} />
          <span>{bot.name}</span>
        </button>
      ) : (
        <h2 title={`${bot.name}'s tasks`}>Tasks</h2>
      )}
      {newTask && (
        <button
          type="button"
          className="rail-new-task"
          data-testid="new-task-row"
          title={`New task for ${bot.name} (${newTask.hint})`}
          // One gesture, one task: a double-click's second click and a held key's repeats
          // belong to the same activation, whenever the first create was answered.
          onClick={(event) => {
            if (event.detail > 1) return;
            newTask.onNew();
          }}
          onKeyDown={(event) => {
            if (event.repeat && (event.key === "Enter" || event.key === " "))
              event.preventDefault();
          }}
          // Nor does its second press take focus back from the new task's composer.
          onMouseDown={(event) => {
            if (event.detail > 1) event.preventDefault();
          }}
        >
          <ComposeIcon />
          <span>New task</span>
        </button>
      )}
    </div>
  );
}
