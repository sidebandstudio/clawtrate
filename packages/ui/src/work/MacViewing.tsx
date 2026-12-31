// The full view of the bot's Mac, and the one place that reads its picture: for the chat's row, for
// the Computer tab's and for itself (`mac-watch.ts`). It opens out of the row that was pressed.

import { randomId, type MacInput, type MacView } from "@clawtrate/core";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { atStart } from "../format.ts";
import { BackIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { useRecordingSettings } from "../recording-settings.ts";
import {
  belongsToRun,
  macAsked,
  macKey,
  macViewer,
  useMacKept,
  useMacShown,
  type MacTarget,
  type ShownView,
} from "./mac-watch.ts";
import { MacDesktop } from "./MacDesktop.tsx";
import { fly, type Flight } from "./picture-flight.ts";
import { stateOf } from "./mac-state.ts";
import "./mac-computer.css";

/** After a small picture, when the next is asked for: the chat alone needs about one a second. */
const TAB_MS = 650;
const CHAT_MS = 900;
/** How long a picture stands for the Mac with no newer one: it may be locked by then. */
export const STANDS_MS = 3000;

const keyOf = (target: MacTarget | null) => target && macKey(target.stamp, target.taskKey);

/**
 * The Mac the open chat's bot can use, null where this device may not look, and whether the chat
 * and the Computer tab can be seen: a picture nobody sees isn't asked for.
 */
export function MacViewing({
  target,
  chatSeen,
  tabSeen,
}: {
  target: MacTarget | null;
  chatSeen: boolean;
  tabSeen: boolean;
}) {
  const kept = useMacKept();
  const [drawn, setDrawn] = useState(target);
  const other = keyOf(drawn) !== keyOf(target);
  // A person typing on another Mac as its connection drops goes on typing: its view stays, without a
  // picture and taking nothing, until they close it.
  if (drawn !== target && !(kept && other)) setDrawn(target);
  if (!drawn) return null;
  return (
    // Another connection or chat is another view: nothing of the one before stands in for it.
    <MacViewer
      key={keyOf(drawn)}
      target={drawn}
      lost={kept && other}
      chatSeen={chatSeen}
      tabSeen={tabSeen}
    />
  );
}

/** In place of the picture while macOS keeps the screen from Clawtrate: what it needs, and where. */
function NeedsRecording({
  name,
  open,
}: {
  name: string;
  open: (() => void | Promise<void>) | undefined;
}) {
  const pane = useRecordingSettings();
  return (
    <div className="mac-needs">
      <div role="status">
        <h2>Clawtrate needs Screen Recording on {name}</h2>
        <p>
          {open
            ? "This lets Clawtrate see the screen."
            : `Turn on Screen Recording for Clawtrate on ${name}.`}{" "}
          Clicking and typing need Accessibility too.
        </p>
        {pane.message && <p>{pane.message}</p>}
      </div>
      {open && (
        <button
          type="button"
          className="button"
          data-variant="primary"
          aria-disabled={pane.busy || undefined}
          onClick={() => void pane.open(open)}
        >
          Turn on
        </button>
      )}
    </div>
  );
}

/** What the picture shows, and what becomes of it (#7267). */
export const viewWords = ({ name, mode, botName }: Pick<MacTarget, "name" | "mode" | "botName">) =>
  `${
    mode === "local"
      ? `This is ${name}’s main display, without Clawtrate’s own windows.`
      : `This is everything on ${name}’s main display.`
  } Clawtrate doesn’t save this picture. ${botName}’s own screenshots go to its agent program, which may keep them.`;

/** The picture is kept only here, for as long as a row or the full view shows it. */
function MacViewer({
  target: place,
  lost,
  chatSeen,
  tabSeen,
}: {
  target: MacTarget;
  /** Its connection or its chat is no longer the one shown. */
  lost: boolean;
  chatSeen: boolean;
  tabSeen: boolean;
}) {
  const { name, mode, taskKey, stamp } = place;
  const bridge = useBridge();
  const paired = mode === "paired";
  const of = macKey(stamp, taskKey);
  const { chat, tab, run, kept, ...shown } = useMacShown();
  // The run whose chat the full view was opened from. Once it no longer has the Mac, what the Mac
  // shows is another bot's or nobody's, and never shown here again.
  const [ofRun, setOfRun] = useState<string | null>(null);
  const [over, setOver] = useState<"over" | "held" | "locked" | null>(null);
  const ends = over !== null || (ofRun !== null && ofRun !== run);
  // On this Mac itself the person keeps control until they give it back, and can do so here.
  const givesBack = !lost && over === "held";
  // It only stays so that no key goes astray: no picture, no control and no question, in the same
  // drawing that says so.
  const dead = lost || (ends && !givesBack);
  const last = shown.view?.of === of ? shown.view : null;
  const view = givesBack
    ? ({ status: "failed", working: false, control: true, of, asked: 0 } satisfies ShownView)
    : dead || (ofRun !== null && last?.status === "frame" && !belongsToRun(last, ofRun))
      ? null
      : last;
  const setView = useCallback(
    (next: ShownView | null | ((old: ShownView | null) => ShownView | null)) => {
      const { view } = macViewer.now();
      macViewer.put({
        view: typeof next === "function" ? next(view?.of === of ? view : null) : next,
      });
    },
    [of],
  );
  const [windowId, setWindowId] = useState<string | null>(null);
  const expanded = windowId !== null;
  // On screen from the press until the picture is back in its row.
  const [onScreen, setOnScreen] = useState(false);
  const inChat = chatSeen && chat > 0;
  const wanted =
    !dead && !givesBack && ((inChat && run !== null) || (tabSeen && tab > 0) || onScreen);
  // The chat's own question names its run. What the Computer tab shows doesn't end with one.
  const runId = expanded ? ofRun : tabSeen && tab > 0 ? null : run;
  const pace = useRef(TAB_MS);
  useLayoutEffect(() => {
    pace.current = tab > 0 ? TAB_MS : CHAT_MS;
  }, [tab]);
  const remote =
    paired && windowId && !dead
      ? { key: taskKey, view: windowId, ...(ofRun !== null && { runId: ofRun }) }
      : undefined;
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [ownWindow, setOwnWindow] = useState(false);
  const [missedKey, setMissedKey] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  const revision = useRef(0);
  const pending = useRef<symbol | null>(null);
  const claimed = useRef<string | null>(null);
  const sending = useRef(false);
  const refresh = useRef<(() => void) | undefined>(undefined);
  const { gatewayId, target, hello } = stamp;
  useEffect(() => () => macViewer.put({ view: null, open: false, kept: false }), []);
  useEffect(() => {
    if (!wanted) {
      setView(null);
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    let gone = false;
    let reading = false;
    const leave = () => {
      if (pending.current) {
        pending.current = null;
        setBusy(false);
      }
      if (!windowId || claimed.current !== windowId) return;
      claimed.current = null;
      void bridge
        .invoke({
          type: "controlMac",
          take: false,
          remote: { key: taskKey, view: windowId, ...(runId !== null && { runId }) },
          stamp: { gatewayId, target, hello },
        })
        .catch(() => {});
    };
    async function read() {
      if (gone || document.hidden || reading || pending.current) return;
      reading = true;
      // One question at a time: the small picture's may still be out as the full one is wanted. What
      // was wanted before this one has gone by then, so the newest wish is next.
      for (let out = macAsked.now(hello); out; out = macAsked.now(hello)) await out;
      if (gone || document.hidden || pending.current) {
        reading = false;
        return;
      }
      const before = revision.current;
      const requested = performance.now();
      let frame: MacView | undefined;
      try {
        frame = await macAsked.ask(
          hello,
          bridge.invoke({
            type: "viewMac",
            key: taskKey,
            full: expanded,
            ...(paired && windowId && { view: windowId }),
            ...(runId !== null && { runId }),
            stamp: { gatewayId, target, hello },
          }),
        );
      } catch {
        // A frame from the previous connection must never stand in for this one.
      }
      reading = false;
      if (gone || document.hidden) return;
      // A lock invalidates even a read overtaken by a key or handoff. Never retain the
      // previous pixels or input token. A local pause can still be handed back.
      if (frame?.status === "locked") {
        setFull(false);
        if (paired) leave();
        if (expanded && runId !== null && paired) {
          setOver("locked");
          setView(null);
          return;
        }
        setView({
          status: "locked",
          working: false,
          control: !paired && frame.control,
          of,
          asked: requested,
        });
        timer = setTimeout(() => void read(), 1000);
        return;
      }
      if (
        runId !== null &&
        frame &&
        ((frame.status === "frame" && !belongsToRun(frame, runId)) ||
          (frame.status === "failed" && !frame.working))
      ) {
        setFull(false);
        if (expanded) {
          const held = !paired && (pending.current || macViewer.now().view?.control);
          setOver(held ? "held" : "over");
          setView(null);
          return;
        }
        // No compatible picture for this chat. A new run, connection or independent
        // Computer tab starts its own read. Do not poll an older engine for unseen JPEGs.
        setView(null);
        if (frame.status === "frame") return;
        timer = setTimeout(() => void read(), 1000);
        return;
      }
      if (pending.current) return;
      if (frame?.status === "frame" && performance.now() - requested >= STANDS_MS)
        frame = undefined;
      if (before === revision.current) {
        setFull(expanded && frame?.status === "frame");
        if (frame) {
          if (frame.taken) {
            claimed.current = null;
            setMissedKey(false);
            setFailed(false);
          }
          const until = requested + (frame.validForMs ?? 0);
          setView({ ...frame, of, asked: requested, until });
        } else
          setView((old) => ({
            status: "failed",
            working: false,
            control: old?.control ?? false,
            of,
            asked: requested,
          }));
      }
      timer = setTimeout(
        () => void read(),
        before !== revision.current
          ? 0
          : frame?.status === "frame"
            ? expanded
              ? 180
              : pace.current
            : 1000,
      );
    }
    const visibility = () => {
      clearTimeout(timer);
      if (document.hidden) {
        revision.current++;
        leave();
        setFull(false);
        setView(null);
      } else void read();
    };
    document.addEventListener("visibilitychange", visibility);
    refresh.current = () => {
      clearTimeout(timer);
      void read();
    };
    void read();
    return () => {
      gone = true;
      refresh.current = undefined;
      leave();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [
    bridge,
    taskKey,
    gatewayId,
    target,
    hello,
    expanded,
    windowId,
    paired,
    wanted,
    runId,
    of,
    setView,
  ]);
  // The Mac may have locked while a read or a handoff is waiting. The last picture expires
  // from the time we asked for it, even if control changed hands in the meantime.
  useEffect(() => {
    if (last?.status !== "frame") return;
    const timer = setTimeout(
      () =>
        setView((old) => {
          if (old !== last || old?.status !== "frame") return old;
          const { jpeg: _, frameId: _id, ...rest } = old;
          return { ...rest, status: "failed" };
        }),
      Math.max(0, last.asked + STANDS_MS - performance.now()),
    );
    return () => clearTimeout(timer);
  }, [last, setView]);
  const canTake =
    ofRun === null
      ? view?.status !== "locked" && (!paired || full)
      : full && !!view && belongsToRun(view, ofRun);
  const control = async (take: boolean) => {
    if (take && !canTake) return;
    if (dead || pending.current || !view || (view.control && !view.occupied) === take) return;
    // A picture requested before this press may still report the previous handoff.
    // Read again only after this request settles, unless the view has already left.
    revision.current++;
    const request = Symbol();
    pending.current = request;
    setBusy(true);
    setFailed(false);
    setOwnWindow(false);
    setMissedKey(false);
    if (remote && take) {
      claimed.current = remote.view;
      // Protect typing even if the run ends while Take control is on its way.
      macViewer.put({ kept: true });
    }
    try {
      const held = await bridge.invoke({
        type: "controlMac",
        take,
        stamp,
        ...(remote && { remote }),
        ...(take && !paired && ofRun !== null && { chat: { key: taskKey, runId: ofRun } }),
      });
      if (pending.current !== request) return;
      if (!held) claimed.current = null;
      if (!take) macViewer.put({ kept: false });
      if (givesBack) return modal.current?.close();
      setView((old) => {
        if (!old) return old;
        const next = { ...old, control: held };
        delete next.occupied;
        delete next.taken;
        delete next.frameId;
        return next;
      });
    } catch {
      if (pending.current === request) setFailed(true);
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(false);
        refresh.current?.();
      }
    }
  };
  const send = async (frameId: string, input: MacInput) => {
    if (!remote || !modal.current?.open || claimed.current !== remote.view) return;
    const key = input.action === "type" || input.action === "key";
    if (busy || sending.current) {
      if (key) setMissedKey(true);
      return;
    }
    const before = revision.current;
    const current = () => before === revision.current && claimed.current === remote.view;
    sending.current = true;
    try {
      const sent = await bridge.invoke({ type: "inputMac", remote, frameId, input, stamp });
      if (!current()) return;
      setOwnWindow(sent === "own-window");
      // A successful answer belongs to this press. A later key may already have been missed.
      if (key && sent === false) setMissedKey(true);
    } catch {
      // Never replay a key against a different picture.
      if (key && current()) setMissedKey(true);
    } finally {
      sending.current = false;
      if (claimed.current === remote.view) {
        revision.current++;
        refresh.current?.();
      }
    }
  };
  // The way between the row and the full view.
  const from = useRef<HTMLElement | null>(null);
  const flight = useRef<Flight | null>(null);
  const leaving = useRef(false);
  const takeOff = (end: "row" | "view") => {
    if (!modal.current || !from.current) return;
    const next: Flight | null = fly(modal.current, from.current, end, (at) => {
      // The view may have closed by itself, and opened again, before this one arrived.
      if (flight.current !== next) return;
      flight.current = null;
      if (at === "row") modal.current?.close();
    });
    flight.current = next;
  };
  const look = () => {
    setFull(false);
    setFailed(false);
    setOwnWindow(false);
    setMissedKey(false);
    setWindowId(randomId());
  };
  /** Control goes back at once; the picture then goes back to its row. */
  const close = () => {
    if (!modal.current?.open || leaving.current) return;
    leaving.current = true;
    setWindowId(null);
    if (paired)
      // Only the full view had control here. Another device keeps what it has.
      setView((old) => {
        if (!old) return old;
        const { frameId: _, until: _until, taken: _taken, ...rest } = old;
        return { ...rest, control: old.occupied === true };
      });
    if (flight.current) return flight.current.turn();
    takeOff("view");
    if (!flight.current) modal.current.close();
  };
  const opened = useRef(false);
  useEffect(() => {
    macViewer.onPress((row, place) => {
      if (!modal.current || modal.current.open) return;
      const run = place === "chat" ? macViewer.now().run : null;
      if (place === "chat" && !run) return;
      leaving.current = false;
      from.current = row;
      setOver(null);
      setOfRun(run);
      opened.current = true;
      modal.current.showModal();
      setOnScreen(true);
      macViewer.put({ open: true, kept: false });
      look();
    });
    return () => macViewer.onPress(null);
  }, []);
  useLayoutEffect(() => {
    if (!onScreen || !windowId || !opened.current) return;
    opened.current = false;
    takeOff("row");
  }, [onScreen, windowId]);
  const mine = last?.control === true && !last.occupied;
  useEffect(() => {
    if (paired && onScreen && mine) macViewer.put({ kept: true });
  }, [paired, onScreen, mine]);
  // A full view opened from the chat ends with the run's use of the Mac. Once the person took control
  // of another Mac it stays until they close it: what they are typing must never land in the chat.
  useEffect(() => {
    if (!ends || over !== null || !modal.current?.open) return;
    setOver(mode === "local" && (mine || busy) ? "held" : "over");
  }, [ends, over, mode, busy, mine]);
  // The picture had the keyboard and is gone. No button takes it: the next space would press that.
  const display = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (kept && modal.current?.open && document.activeElement === document.body)
      display.current?.focus({ preventScroll: true });
  });
  const permissions = mode === "local" ? bridge.macPermissions : undefined;
  const state =
    over === "locked"
      ? "Locked"
      : dead
        ? "Unavailable"
        : mode === "watch" && view?.status === "frame"
          ? "Live"
          : stateOf(view);
  const about = useId();
  const desktop =
    view?.status === "frame" ? (
      <img
        alt={mode === "watch" ? `Desktop of ${name}` : "Mac desktop"}
        draggable={false}
        src={`data:image/jpeg;base64,${view.jpeg}`}
      />
    ) : null;
  return (
    <dialog
      className="mac-view computer-dark"
      aria-label={atStart(name)}
      ref={modal}
      onKeyDown={(event) => event.stopPropagation()}
      onClose={() => {
        // The browser can deliver the previous close after the row has opened a new view.
        if (modal.current?.open) return;
        leaving.current = false;
        flight.current = null;
        setWindowId(null);
        setOnScreen(false);
        setOfRun(null);
        setOver(null);
        macViewer.put({ open: false, kept: false });
        if (mode === "watch") setView(null);
      }}
      onCancel={(event) => {
        event.stopPropagation();
        event.preventDefault();
        close();
      }}
    >
      <span className="mac-view-back" aria-hidden="true" />
      <div className="mac-view-bar">
        <button type="button" className="icon-button" aria-label="Back" onClick={close}>
          <BackIcon aria-hidden="true" />
        </button>
        {mode === "watch" ? (
          <span className="screen-caption">
            <span className="screen-name" title={name}>
              {name}
            </span>
            <span>View only</span>
          </span>
        ) : (
          <>
            {paired && (
              <span className="screen-name" title={name}>
                {name}
              </span>
            )}
            <div role="group" aria-label="Control">
              <button
                type="button"
                aria-pressed={view?.control === false || !!view?.occupied}
                disabled={busy || !view}
                onClick={() => void control(false)}
              >
                Watching
              </button>
              <button
                type="button"
                aria-pressed={view?.control === true && !view.occupied}
                disabled={busy || !view || !canTake}
                onClick={() => void control(true)}
              >
                Take control
              </button>
            </div>
            <InfoTip id={about} about="this picture" describes={false} />
          </>
        )}
      </div>
      {mode !== "watch" && <InfoCard id={about}>{viewWords(place)}</InfoCard>}
      <div className="mac-display" ref={display} tabIndex={-1}>
        {onScreen && (
          <div
            className="mac-picture"
            // On its way back to the row, a press on it opens it again.
            onClick={() => {
              if (!leaving.current || !flight.current) return;
              leaving.current = false;
              flight.current.turn();
              look();
            }}
          >
            {remote && view?.status === "frame" ? (
              <MacDesktop
                jpeg={view.jpeg}
                frameId={view.control && !view.occupied ? view.frameId : undefined}
                until={view.until ?? 0}
                send={(frameId, input) => void send(frameId, input)}
                missedKey={() => setMissedKey(true)}
              />
            ) : view?.status === "recording" ? (
              <NeedsRecording
                name={name}
                open={permissions && (() => permissions.open("recording"))}
              />
            ) : (
              (desktop ?? <span role="status">{state}</span>)
            )}
          </div>
        )}
      </div>
      {view?.taken ? (
        <span role="alert">Another device took control.</span>
      ) : (
        (failed || ownWindow || missedKey) && (
          <span role="alert">
            {failed
              ? "Couldn’t change control."
              : ownWindow
                ? "Clawtrate can’t be used through the screen. Use it on this device."
                : "A key may not have reached the Mac. Check what you typed."}
          </span>
        )
      )}
    </dialog>
  );
}
