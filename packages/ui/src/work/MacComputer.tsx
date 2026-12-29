import { randomId, type HelloStamp, type MacInput, type MacView } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { useRecordingSettings } from "../recording-settings.ts";
import { StateDot } from "../bots/parts.tsx";
import type { WorkPlace } from "../bots/works-on-words.ts";
import { atStart } from "../format.ts";
import { BackIcon, ScreenIcon } from "../icons.tsx";
import { MacDesktop } from "./MacDesktop.tsx";
import "./mac-computer.css";

function stateOf(view: MacView | null) {
  if (!view) return "Connecting";
  if (view.status === "locked") return "Locked";
  if (view.status === "display") return "No display";
  if (view.control) return "Paused";
  if (view.status === "recording") return "Needs Screen Recording";
  if (view.status === "failed") return "Unavailable";
  return view.working ? "Working" : "Idle";
}

/** The Computer tab's first row: the computer the bot works on, and whether it's connected. */
export function ComputerPlace({ place }: { place: WorkPlace }) {
  return (
    <div className="facts computer-place" data-testid="computer-place">
      <div className="settings-card-row">
        <span className="settings-card-text">
          <span className="settings-card-title" title={place.name}>
            {place.name}
          </span>
          {place.seen && <small>{place.seen}</small>}
        </span>
        <StateDot tone={place.connected ? "ok" : "danger"} word={place.state} />
      </div>
    </div>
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
          Turn on Clawtrate in System Settings{open ? "" : " there"}. This only lets it see the
          screen. Clicking and typing need Accessibility too.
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
          Open System Settings
        </button>
      )}
    </div>
  );
}

/** The preview is kept only here, for as long as this tab of this task is visible. */
export function MacComputer({
  name,
  mode,
  taskKey,
  stamp,
}: {
  name: string;
  mode: "local" | "paired" | "watch";
  taskKey: string;
  stamp: HelloStamp;
}) {
  const bridge = useBridge();
  const paired = mode === "paired";
  const [view, setView] = useState<(MacView & { until?: number }) | null>(null);
  const [windowId, setWindowId] = useState<string | null>(null);
  const expanded = windowId !== null;
  const remote = paired && windowId ? { key: taskKey, view: windowId } : undefined;
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [ownWindow, setOwnWindow] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  const revision = useRef(0);
  const pending = useRef<symbol | null>(null);
  const claimed = useRef<string | null>(null);
  const sending = useRef(false);
  const refresh = useRef<(() => void) | undefined>(undefined);
  const { gatewayId, target, hello } = stamp;
  useEffect(() => {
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
          remote: { key: taskKey, view: windowId },
          stamp: { gatewayId, target, hello },
        })
        .catch(() => {});
    };
    async function read() {
      if (gone || document.hidden || reading || pending.current) return;
      reading = true;
      const before = revision.current;
      const requested = performance.now();
      let frame: MacView | undefined;
      try {
        frame = await bridge.invoke({
          type: "viewMac",
          key: taskKey,
          full: expanded,
          ...(paired && windowId && { view: windowId }),
          stamp: { gatewayId, target, hello },
        });
      } catch {
        // A frame from the previous connection must never stand in for this one.
      }
      reading = false;
      if (gone || document.hidden || pending.current) return;
      if (before === revision.current) {
        setFull(expanded && frame?.status === "frame");
        if (frame) {
          if (frame.taken) {
            claimed.current = null;
            setFailed(false);
          }
          setView({ ...frame, until: requested + (frame.validForMs ?? 0) });
        } else
          setView((old) => ({ status: "failed", working: false, control: old?.control ?? false }));
      }
      timer = setTimeout(
        () => void read(),
        before !== revision.current ? 0 : frame?.status === "frame" ? (expanded ? 180 : 650) : 1000,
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
  }, [bridge, taskKey, gatewayId, target, hello, expanded, windowId, paired]);
  const control = async (take: boolean) => {
    if (pending.current || !view || (view.control && !view.occupied) === take) return;
    // A picture requested before this press may still report the previous handoff.
    // Read again only after this request settles, unless the view has already left.
    revision.current++;
    const request = Symbol();
    pending.current = request;
    setBusy(true);
    setFailed(false);
    setOwnWindow(false);
    if (remote && take) claimed.current = remote.view;
    try {
      const held = await bridge.invoke({
        type: "controlMac",
        take,
        stamp,
        ...(remote && { remote }),
      });
      if (pending.current !== request) return;
      if (!held) claimed.current = null;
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
    if (
      !remote ||
      !modal.current?.open ||
      claimed.current !== remote.view ||
      busy ||
      sending.current
    )
      return;
    sending.current = true;
    try {
      const sent = await bridge.invoke({ type: "inputMac", remote, frameId, input, stamp });
      setOwnWindow(sent === "own-window" && claimed.current === remote.view);
    } catch {
      // Drop a missed gesture. Never send it again on a different picture.
    } finally {
      sending.current = false;
      if (claimed.current === remote.view) {
        revision.current++;
        refresh.current?.();
      }
    }
  };
  const permissions = mode === "local" ? bridge.macPermissions : undefined;
  const state = mode === "watch" && view?.status === "frame" ? "Live" : stateOf(view);
  const desktop =
    view?.status === "frame" ? (
      <img
        alt={mode === "watch" ? `Desktop of ${name}` : "Mac desktop"}
        draggable={false}
        src={`data:image/jpeg;base64,${view.jpeg}`}
      />
    ) : null;
  return (
    <>
      <button
        type="button"
        className="mac-row"
        aria-label={`Open ${name}, ${state}`}
        onClick={() => {
          modal.current?.showModal();
          setFull(false);
          setFailed(false);
          setOwnWindow(false);
          setWindowId(randomId());
        }}
      >
        <span className="mac-thumbnail">{desktop ?? <ScreenIcon aria-hidden="true" />}</span>
        {mode === "watch" && (
          <span className="screen-name" title={name}>
            {name}
          </span>
        )}
        <span role="status" data-working={state === "Working" || state === "Live"}>
          {state}
        </span>
      </button>
      <dialog
        className="mac-view computer-dark"
        aria-label={atStart(name)}
        ref={modal}
        onKeyDown={(event) => event.stopPropagation()}
        onClose={() => {
          setWindowId(null);
          if (mode !== "local") setView(null);
        }}
        onCancel={(event) => event.stopPropagation()}
      >
        <header>
          <button
            type="button"
            className="icon-button"
            aria-label="Back"
            onClick={() => modal.current?.close()}
          >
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
                disabled={busy || !view || (paired && !full)}
                onClick={() => void control(true)}
              >
                Take control
              </button>
            </div>
          )}
        </header>
        <div className="mac-display">
          {expanded &&
            (remote && view?.status === "frame" ? (
              <MacDesktop
                jpeg={view.jpeg}
                frameId={view.control && !view.occupied ? view.frameId : undefined}
                until={view.until ?? 0}
                send={(frameId, input) => void send(frameId, input)}
              />
            ) : view?.status === "recording" ? (
              <NeedsRecording
                name={name}
                open={permissions && (() => permissions.open("recording"))}
              />
            ) : (
              (desktop ?? <span role="status">{state}</span>)
            ))}
        </div>
        {view?.taken ? (
          <span role="alert">Another device took control.</span>
        ) : (
          (failed || ownWindow) && (
            <span role="alert">
              {failed
                ? "Couldn’t change control."
                : "Clawtrate can’t be used through the screen. Use it on this device."}
            </span>
          )
        )}
      </dialog>
    </>
  );
}
