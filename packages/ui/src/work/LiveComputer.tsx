// The chat's row while its bot uses the Mac (#7267): a small live picture and its status, in the
// running line's place. A press opens the full view. There is no frame without a picture.

import type { Bot, Run } from "@clawtrate/core";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { HideIcon, ScreenIcon } from "../icons.tsx";
import {
  computerWord,
  LIVE_COMPUTER_WORDS as W,
  sayStopped,
  showsNothing,
  STOPPED_MS,
  useHiddenMac,
  type ComputerSession,
  type ComputerWord,
} from "./live-computer.ts";
import { belongsToRun, useMacRun, useMacWatch } from "./mac-watch.ts";
import "./mac-computer.css";
import "./live-computer.css";

/** A word stands at least this long, so quick actions don't flicker. */
const WORD_MS = 1000;
/** How long the bot is at other work before the picture leaves. */
export const OTHER_WORK_MS = 10_000;

const isQuick = (word: ComputerWord) => word === "Looking" || word === "Working";

/**
 * Looking and Working take turns no faster than they can be read; any other word is said at once.
 * With no word the last one stays.
 */
function useReadable(next: ComputerWord | null): ComputerWord {
  const [shown, setShown] = useState(next);
  const word = next ?? shown ?? "Working";
  const since = useRef(0);
  const quick = shown !== null && isQuick(word) && isQuick(shown);
  useEffect(() => {
    since.current = performance.now();
  }, [shown]);
  useEffect(() => {
    if (next === null || word === shown) return;
    const wait = quick ? Math.max(0, since.current + WORD_MS - performance.now()) : 0;
    const timer = setTimeout(() => setShown(word), wait);
    return () => clearTimeout(timer);
  }, [next, word, shown, quick]);
  return quick ? shown : word;
}

/** Whether the bot has been at `other` work long enough. A chat opened meanwhile starts there. */
function useAway(other: string | null): boolean {
  const [away, setAway] = useState(other);
  useEffect(() => {
    if (other === null || other === away) return;
    const timer = setTimeout(() => setAway(other), OTHER_WORK_MS);
    return () => clearTimeout(timer);
  }, [other, away]);
  return other !== null && other === away;
}

/** Whether the row can be seen where the chat is scrolled to: a picture nobody sees isn't asked for. */
function useInSight(active: boolean) {
  const mark = useRef<HTMLDivElement>(null);
  const [inSight, setInSight] = useState(false);
  useLayoutEffect(() => {
    const element = mark.current;
    if (!active || !element) return setInSight(false);
    if (typeof IntersectionObserver === "undefined") return setInSight(true);
    const observer = new IntersectionObserver((entries) =>
      setInSight(entries.at(-1)?.isIntersecting === true),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [active]);
  return [mark, inSight] as const;
}

type RowProps = {
  bot: Bot;
  /** The Mac, as the app names it: "this Mac". */
  mac: string;
  /** This chat on this engine, for what is hidden in it. */
  chat: string;
  /** This chat on this connection (`macKey`), for the pictures that are its own. */
  of: string;
  /** The open run, or the one that has just ended. */
  run: Pick<Run, "id" | "state">;
  /** The bot's session on the Mac, null while there is none to show. */
  session: ComputerSession | null;
  /** The chat is up to date: only then does no session mean that the bot is done with the Mac. */
  current: boolean;
  /** The run's own line, which the row stands in for. */
  line: ReactNode;
  /** The line says or opens to something the row doesn't. */
  keepsLine: boolean;
  announce?: ((text: string) => void) | undefined;
};

export function LiveComputer({
  bot,
  mac,
  chat,
  of,
  run,
  session,
  current,
  line,
  keepsLine,
  announce,
}: RowProps) {
  const [hidden, setHidden] = useHiddenMac(chat);
  const ended =
    run.state === "completed" ||
    run.state === "stopped" ||
    run.state === "failed" ||
    run.state === "cancelled";
  const stopped = run.state === "stopped";
  const stopping = run.state === "stopping";
  useMacRun(
    session || (!current && (run.state === "running" || run.state === "waiting")) ? run.id : null,
  );
  // What the row last showed of the Mac, and whether the end of the bot's use of it has been shown.
  const [had, setHad] = useState<"picture" | "word" | null>(null);
  const [over, setOver] = useState(false);
  const left = useAway(session?.other ?? null);
  const [root, inSight] = useInSight(session !== null && !hidden);
  const moved = useRef(false);
  const saysStopped = had !== null && stopped && !over;
  const { view, open, press } = useMacWatch(
    session && inSight && !hidden && !(left && session.word === null) ? "chat" : null,
    of,
  );
  // Only what was asked for in this session is its picture: the Computer tab may still hold the last
  // one of the run before.
  const going = session !== null;
  const [since, setSince] = useState(Infinity);
  useLayoutEffect(() => {
    setSince(going ? performance.now() : Infinity);
    if (going) setHad(null);
  }, [going]);
  const away = left && session?.word === null && !open;
  const seen = session && inSight && !hidden && !away && view && view.asked >= since ? view : null;
  const picture = seen?.status === "frame" && belongsToRun(seen, run.id) ? seen : null;
  const nothing = showsNothing(seen);
  const said = session && computerWord(session, seen);
  // Scrolled out of sight the row keeps its place without the picture, so the chat doesn't move, and
  // until the first one that is asked for once it is back.
  const form = hidden || away ? null : !seen ? had : picture ? "picture" : nothing ? "word" : null;
  const drawn = form !== null;
  // Before its first picture nothing is known of what the bot does there.
  const word = useReadable(drawn && said ? said.word : null);

  // The picture goes immediately. Only a row that was shown says Stopped.
  if (session && form !== had) setHad(form);
  if (session && over) setOver(false);
  useLayoutEffect(() => {
    if (!saysStopped) return;
    sayStopped(run.id);
    const timer = setTimeout(() => setOver(true), STOPPED_MS);
    return () => {
      clearTimeout(timer);
      sayStopped(null);
    };
  }, [saysStopped, run.id]);

  // What a screen reader hears. Looking and Working are only in the row's name.
  const yours = !!view?.control && !view.occupied;
  const saying = useRef<{ using: boolean; paused: boolean; reason: ComputerWord | null }>({
    using: false,
    paused: false,
    reason: null,
  });
  const status = said?.word;
  useEffect(() => {
    // How the run ends is said by the run itself.
    if (!announce || ended || stopping) return;
    const was = saying.current;
    if (!session) {
      if (!was.using) return;
      announce(W.done(bot.name, mac));
      saying.current = { using: false, paused: false, reason: null };
      return;
    }
    // Nothing new is said of a Mac this row doesn't see now.
    const sees = drawn && seen !== null;
    const paused = sees && status === "Paused";
    // The run's own words already say that it waits for an answer.
    const reason =
      sees && status && !isQuick(status) && !paused && status !== "Waiting" ? status : null;
    if (sees && !was.using) announce(W.using(bot.name, mac));
    if (paused && !was.paused) announce(yours ? W.yours : W.others(bot.name, mac));
    else if (reason && reason !== was.reason) announce(`${reason}.`);
    else if (!paused && was.paused && sees) announce(W.back(bot.name));
    saying.current = { using: was.using || sees, paused: sees ? paused : was.paused, reason };
  }, [announce, ended, stopping, drawn, status, seen, session, yours, bot.name, mac]);

  // Hide and Show the picture take each other's place: focus goes along.
  useEffect(() => {
    if (!moved.current) return;
    const next = root.current?.querySelector<HTMLElement>(".live-mac-open, .live-mac-show");
    if (!next) return;
    moved.current = false;
    // The picture can take a moment to be back. A person who has gone on keeps their place.
    if (document.activeElement === document.body) next.focus({ preventScroll: true });
  });
  const hide = (next: boolean) => {
    moved.current = true;
    setHidden(next);
  };

  if (saysStopped)
    return (
      <div className="live-mac-word" data-testid="live-mac-stopped">
        <Word word="Stopped" />
      </div>
    );
  if (ended && had) return null;
  if (!session) return line;
  if (hidden)
    return (
      <div className="live-mac-hidden" ref={root}>
        {line}
        <button
          type="button"
          className="icon-button live-mac-show"
          aria-label={W.show}
          title={W.show}
          onClick={() => hide(false)}
        >
          <ScreenIcon />
        </button>
      </div>
    );
  // Observe the picture's place alone. The actions below it may fill the window on their own.
  if (away || !drawn) return <div ref={root}>{line}</div>;
  const opens = {
    type: "button" as const,
    "aria-label": W.row(bot.name, mac, word),
    onClick: (event: { currentTarget: HTMLElement }) => press(event.currentTarget, "chat"),
  };
  const tone = said?.needsYou
    ? "warn"
    : isQuick(word)
      ? "live"
      : word === "Mac in use"
        ? "muted"
        : undefined;
  return (
    <>
      <div ref={root}>
        {form === "picture" ? (
          <div className="live-mac" data-testid="live-mac" data-tone={tone}>
            <button {...opens} className="live-mac-open">
              <Picture jpeg={picture?.jpeg} />
              <Word word={word} />
            </button>
            <button
              type="button"
              className="icon-button live-mac-hide"
              aria-label={W.hide}
              title={W.hide}
              onClick={() => hide(true)}
            >
              <HideIcon />
            </button>
          </div>
        ) : (
          <button {...opens} className="live-mac-word live-mac-open" data-tone={tone}>
            <Word word={word} />
          </button>
        )}
      </div>
      {keepsLine && line}
    </>
  );
}

/** The button around it says whose Mac it is. */
const Picture = ({ jpeg }: { jpeg: string | undefined }) => (
  <span className="mac-thumbnail">
    {jpeg && <img alt="" draggable={false} src={`data:image/jpeg;base64,${jpeg}`} />}
  </span>
);

const Word = ({ word }: { word: ComputerWord }) => (
  <span className="live-mac-state">
    <span key={word}>{word}</span>
  </span>
);
