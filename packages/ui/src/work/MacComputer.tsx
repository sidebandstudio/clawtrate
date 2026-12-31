import { StateDot } from "../bots/parts.tsx";
import type { WorkPlace } from "../bots/works-on-words.ts";
import { ScreenIcon } from "../icons.tsx";
import { useMacWatch } from "./mac-watch.ts";
import { stateOf } from "./mac-state.ts";
import "./mac-computer.css";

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

/**
 * The Computer tab's small picture of the Mac, for as long as this tab of this task is visible.
 * `watching`: a virtual screen, which nobody controls here.
 */
export function MacComputer({
  name,
  watching,
  of,
}: {
  name: string;
  watching: boolean;
  /** This chat on this connection (`macKey`). */
  of: string;
}) {
  const { view, press } = useMacWatch("tab", of);
  const state = watching && view?.status === "frame" ? "Live" : stateOf(view);
  return (
    <button
      type="button"
      className="mac-row"
      aria-label={`Open ${name}, ${state}`}
      onClick={(event) => press(event.currentTarget, "tab")}
    >
      <span className="mac-thumbnail">
        {view?.status === "frame" ? (
          <img
            alt={watching ? `Desktop of ${name}` : "Mac desktop"}
            draggable={false}
            src={`data:image/jpeg;base64,${view.jpeg}`}
          />
        ) : (
          <ScreenIcon aria-hidden="true" />
        )}
      </span>
      {watching && (
        <span className="screen-name" title={name}>
          {name}
        </span>
      )}
      <span role="status" data-working={state === "Working" || state === "Live"}>
        {state}
      </span>
    </button>
  );
}
