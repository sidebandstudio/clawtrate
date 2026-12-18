import type { HelloStamp, MacView } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { atStart } from "../format.ts";
import { BackIcon, ScreenIcon } from "../icons.tsx";
import "./mac-computer.css";

function stateOf(view: MacView | null) {
  if (!view) return "Connecting";
  if (view.status === "locked") return "Locked";
  if (view.status === "display") return "No display";
  if (view.control) return "Paused";
  if (view.status === "recording") return "No access";
  if (view.status === "failed") return "Unavailable";
  return view.working ? "Working" : "Idle";
}

/** The preview is kept only here, for as long as this tab of this task is visible. */
export function MacComputer({
  name,
  taskKey,
  stamp,
}: {
  name: string;
  taskKey: string;
  stamp: HelloStamp;
}) {
  const bridge = useBridge();
  const [view, setView] = useState<MacView | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  const revision = useRef(0);
  const { gatewayId, target, hello } = stamp;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let gone = false;
    let reading = false;
    async function read() {
      if (gone || document.hidden || reading) return;
      reading = true;
      const before = revision.current;
      let frame: MacView | undefined;
      try {
        frame = await bridge.invoke({
          type: "viewMac",
          key: taskKey,
          full: expanded,
          stamp: { gatewayId, target, hello },
        });
      } catch {
        // A frame from the previous connection must never stand in for this one.
      }
      reading = false;
      if (gone || document.hidden) return;
      if (before === revision.current) {
        if (frame) setView(frame);
        else
          setView((old) => ({ status: "failed", working: false, control: old?.control ?? false }));
      }
      timer = setTimeout(
        () => void read(),
        frame?.status === "frame" ? (expanded ? 180 : 650) : 1000,
      );
    }
    const visibility = () => {
      clearTimeout(timer);
      if (document.hidden) {
        revision.current++;
        setView(null);
      } else void read();
    };
    document.addEventListener("visibilitychange", visibility);
    void read();
    return () => {
      gone = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [bridge, taskKey, gatewayId, target, hello, expanded]);
  const control = async (take: boolean) => {
    if (busy || !view || view.control === take) return;
    setBusy(true);
    setFailed(false);
    try {
      const held = await bridge.invoke({ type: "controlMac", take, stamp });
      revision.current++;
      setView((old) => old && { ...old, control: held });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const state = stateOf(view);
  const desktop =
    view?.status === "frame" ? (
      <img alt="Mac desktop" draggable={false} src={`data:image/jpeg;base64,${view.jpeg}`} />
    ) : null;
  return (
    <>
      <button
        type="button"
        className="mac-row"
        aria-label={`Open ${name}, ${state}`}
        onClick={() => {
          modal.current?.showModal();
          setExpanded(true);
        }}
      >
        <span className="mac-thumbnail">{desktop ?? <ScreenIcon aria-hidden="true" />}</span>
        <span role="status" data-working={state === "Working"}>
          {state}
        </span>
      </button>
      <dialog
        className="mac-view computer-dark"
        aria-label={atStart(name)}
        ref={modal}
        onKeyDown={(event) => event.stopPropagation()}
        onClose={() => setExpanded(false)}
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
          <div role="group" aria-label="Control">
            <button
              type="button"
              aria-pressed={view?.control === false}
              disabled={busy || !view}
              onClick={() => void control(false)}
            >
              Watching
            </button>
            <button
              type="button"
              aria-pressed={view?.control === true}
              disabled={busy || !view}
              onClick={() => void control(true)}
            >
              Take control
            </button>
          </div>
        </header>
        <div className="mac-display">
          {expanded && (desktop ?? <span role="status">{state}</span>)}
        </div>
        {failed && <span role="alert">Couldn’t change control.</span>}
      </dialog>
    </>
  );
}
