// In place of the bots, on a device that joined a shared engine with its owner's own code and that
// the owner hasn't marked as theirs yet: the engine lets it in and shows it nothing. The page says
// so, shows the code the mark needs and where it is typed, as "Mark this Mac as yours" does in
// Settings (`OwnMark.tsx`), and has the way out. The engine closes the connection of a device it
// marked, and says at the next one what the device may do: the bots come by themselves.
import {
  connectionEnded,
  noDeviceMarkWords,
  waitsForMark,
  type ClawtrateState,
  type OwnMark as Mark,
  type OwnMarkCode,
  type OwnMarkEnd,
} from "@clawtrate/core";
import { shownComputer } from "@clawtrate/engine/computer-name";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { useAnnouncer } from "../bots/parts.tsx";
import { CheckIcon } from "../icons.tsx";
import { useFocusOnShow } from "../OtherComputer.tsx";
import { botListStamp } from "../stamp.ts";
import { MACHINES_WORDS } from "./machine-words.ts";
import {
  calledOf,
  fromOf,
  hereIn,
  machinesOf,
  removable,
  RemoveSheet,
  type Machine,
} from "./MachinesSection.tsx";
import { CodePanel } from "./OwnMark.tsx";
import { OWN_MARK_WORDS as W } from "./own-mark-words.ts";
import { PAIRED_WORDS } from "./paired-device-words.ts";

type State = Pick<ClawtrateState, "connection" | "discovery">;

/** The connection is over, or its engine is of another version: each has a screen of its own. */
const over = (connection: State["connection"]): boolean =>
  connection.error?.code === "PROTOCOL_MISMATCH" ||
  connection.error?.code === "DEVICE_SESSION_ENDED" ||
  connectionEnded(connection);

/**
 * Whether the page is shown: while the device waits, and once it was marked until its bots were
 * read, so nothing says meanwhile that there are none.
 */
export function useUnclaimed(state: State): boolean {
  const { connection, discovery } = state;
  const [on, setOn] = useState<string | null>(null);
  const waits = waitsForMark(connection) && !over(connection);
  const here = `${connection.clientId ?? ""}\n${connection.gatewayId ?? ""}\n${connection.target}`;
  const opening = on === here && !over(connection) && botListStamp(connection, discovery) === null;
  const next = waits || opening ? here : null;
  if (next !== on) setOn(next);
  return next !== null;
}

/** What the page has under its words: the code, how its request ended, or why there is none. */
type Shown =
  | { kind: "asking" }
  | { kind: "code"; code: Extract<OwnMarkCode, { kind: "made" }> }
  | { kind: "marked" }
  | { kind: "ended"; end: Exclude<OwnMarkEnd, "marked"> }
  | { kind: "none"; mark: Mark };

type Code = Extract<Shown, { kind: "code" }>["code"];

/** Where the owner's app is open there, it takes the code: that way alone is said. */
const inApp = ({ app, ...code }: Code): Code => (app ? { ...code, by: "app" } : code);

/** Why there is no code, by what the engine says of this device's mark. */
const noCode = (mark: Mark, there: string, noDeviceMark = false): string => {
  if (mark.kind === "unconfirmable") return W.unconfirmable(there);
  if (mark.kind === "not-administrator") return W.notAdministrator(there);
  if (mark.kind !== "none" || mark.unread) return W.codeFailed(there);
  return noDeviceMark ? noDeviceMarkWords(there) : W.nowhere(there);
};

/**
 * What the way out removes. One reached over SSH is only taken from this app, its session ended:
 * Clawtrate and its bots aren't this device's to remove there. The host takes the one in use.
 */
const leaves = (machine: Machine): Machine => {
  if (machine.kind !== "ssh") return machine;
  const { homeId: _one, ...rest } = machine;
  return { ...rest, kind: "code" };
};

/** Asks for the code and follows how its request ends, on each connection while the page is shown. */
export function useMarkCode(connection: State["connection"], on: boolean) {
  const bridge = useBridge();
  const [shown, setShown] = useState<Shown>({ kind: "asking" });
  const [making, setMaking] = useState(false);
  const live = connection.status === "connected";
  const connectedOn =
    on && live && connection.scopes.length === 0
      ? `${connection.gatewayId} ${connection.target} ${connection.hello}`
      : null;
  // On another connection, nothing of the last one's code stays.
  const [askedOn, setAskedOn] = useState<string | null>(null);
  if (on ? connectedOn !== null && connectedOn !== askedOn : askedOn !== null) {
    setAskedOn(connectedOn);
    setShown({ kind: "asking" });
  }

  // The latest code asked for: an answer about an earlier one does nothing.
  const asked = useRef(0);
  const ask = useCallback(async () => {
    const mine = ++asked.current;
    const late = () => mine !== asked.current;
    setMaking(true);
    const made = await bridge
      .invoke({ type: "ownMarkCode" })
      .catch((): OwnMarkCode => ({ kind: "failed" }));
    if (late()) return;
    if (made.kind === "failed") {
      const mark = await bridge
        .invoke({ type: "ownMark" })
        .catch((): Mark => ({ kind: "none", unread: true }));
      if (late()) return;
      setMaking(false);
      setShown(mark.kind === "mine" ? { kind: "marked" } : { kind: "none", mark });
      return;
    }
    setMaking(false);
    setShown({ kind: "code", code: made });
    const end = await bridge
      .invoke({ type: "ownMarkEnd", id: made.id })
      .catch((): OwnMarkEnd => "lost");
    if (!late()) setShown(end === "marked" ? { kind: "marked" } : { kind: "ended", end });
  }, [bridge]);
  // A code by itself on each connection. One that ended is asked for with its button alone: another
  // window's, or Settings', may have taken its place.
  useEffect(() => {
    if (connectedOn !== null) void ask();
  }, [connectedOn, ask]);
  useLayoutEffect(
    () => () => {
      asked.current++;
    },
    [on],
  );
  return { shown, making, ask };
}

export function UnclaimedCover({
  code: { shown, making, ask },
}: {
  code: ReturnType<typeof useMarkCode>;
}) {
  const bridge = useBridge();
  const { connection, botHomes, botHomeId } = useClawtrateState();
  const [announcer, announce] = useAnnouncer();
  const { title } = useFocusOnShow(true, announce);
  const [leaving, setLeaving] = useState<Machine | null>(null);
  const platform = bridge.info.setup?.platform;
  const here = hereIn(connection, platform, botHomes);
  const machine = machinesOf(connection, [], platform, botHomes).find((each) => each.current);
  const there =
    machine === undefined || machine.thisMac || machine.kind === "here" ? here : machine.name;
  // This Mac's own background engine: its code goes by the network name, as Terminal asks for it.
  const network = (here === there && shownComputer(connection.gatewayName ?? "")) || undefined;
  const live = connection.status === "connected";
  const waits = connection.scopes.length === 0;

  // The button that was pressed is gone with what it was under: the keyboard goes to the title.
  const pressed = useRef(false);
  useEffect(() => {
    if (!pressed.current || making) return;
    pressed.current = false;
    if ((document.activeElement ?? document.body) === document.body) title.current?.focus();
  }, [making, title]);
  const press = () => {
    if (making) return;
    pressed.current = true;
    void ask();
  };

  // Connected with something it may do: it was marked, whatever was heard of it.
  const now: Shown = live && !waits ? { kind: "marked" } : shown;
  const gone = now.kind === "ended" && now.end === "gone";
  return (
    <div className="other-screen" data-testid="unclaimed-screen">
      <div className="other-screen-card unclaimed">
        <div className="loading-words">
          <h2 ref={title as RefObject<HTMLHeadingElement | null>} tabIndex={-1}>
            {W.joined(here, there)}
          </h2>
          {now.kind !== "marked" && <p>{W.waits}</p>}
        </div>
        <div
          className="settings-card other-sheet phone-sheet unclaimed-card"
          data-testid="unclaimed-code"
          aria-live="polite"
        >
          {now.kind === "asking" ? (
            <p className="phone-sheet-line">{W.making}</p>
          ) : now.kind === "code" ? (
            <CodePanel
              key={now.code.id}
              code={inApp(now.code)}
              here={network ?? here}
              there={network ?? there}
              homeId={machine?.homeId ?? botHomeId}
            />
          ) : now.kind === "marked" ? (
            <div className="phone-sheet-joined">
              <span className="phone-sheet-mark" aria-hidden="true">
                <CheckIcon />
              </span>
              <p className="phone-sheet-scan">{W.marked(here, there)}</p>
            </div>
          ) : (
            <>
              <p className="phone-sheet-line">
                {!live && !gone
                  ? W.dropped(there)
                  : now.kind === "ended"
                    ? W.ended(now.end, here, there)
                    : noCode(now.mark, there, connection.noDeviceMark)}
              </p>
              {live && !gone && (
                <div className="b-actions phone-sheet-foot">
                  <button
                    type="button"
                    className="button"
                    data-variant="primary"
                    aria-disabled={making || undefined}
                    onClick={press}
                  >
                    {making ? W.making : now.kind === "ended" ? W.newCode : PAIRED_WORDS.tryAgain}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
        {now.kind !== "marked" && machine !== undefined && removable(machine, connection) && (
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => setLeaving(leaves(machine))}
          >
            {MACHINES_WORDS.removeCode(calledOf(machine, here), fromOf(machine, here))}
          </button>
        )}
        {announcer}
      </div>
      {leaving !== null && (
        <RemoveSheet
          machine={leaving}
          here={here}
          removal={null}
          onRemoved={() => setLeaving(null)}
          onGone={() => setLeaving(null)}
          onClose={() => setLeaving(null)}
        />
      )}
    </div>
  );
}
