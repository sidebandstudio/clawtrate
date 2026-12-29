// In place of the bots, on a device that joined a shared engine with its owner's own code and that
// the owner hasn't marked as theirs yet: the engine lets it in and shows it nothing. The page says
// so, asks for the mark as "Mark this Mac as yours" does in Settings (`OwnMark.tsx`), with a code or,
// at a press, the sheet for that computer's password, and has the way out. The engine closes the
// connection of a device it marked, and says at the next one what the device may do: the bots come
// by themselves.
import {
  connectionEnded,
  waitsForMark,
  type ClawtrateState,
  type OwnMark as Mark,
  type OwnMarkAsk,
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
import { CodePanel, MarkSheet, type Sheet } from "./OwnMark.tsx";
import { leavesOtherWays, OWN_MARK_WORDS as W } from "./own-mark-words.ts";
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

/** What the page has under its words: how the mark is asked for, how it ended, or why it can't be. */
type Shown =
  | { kind: "asking" }
  /** The password can be given, in the sheet of a press; `why` that didn't open at the last one. */
  | { kind: "offered"; why?: Exclude<OwnMarkAsk["kind"], "asks"> }
  | { kind: "code"; code: Extract<OwnMarkCode, { kind: "made" }> }
  | { kind: "marked" }
  | { kind: "ended"; end: Exclude<OwnMarkEnd, "marked"> }
  | { kind: "none"; mark: Mark };

type Code = Extract<Shown, { kind: "code" }>["code"];

/** Where the owner's app is open there, it takes the code: that way alone is said. */
const inApp = ({ app, ...code }: Code): Code => (app ? { ...code, by: "app" } : code);

/** Why there is no code, by what the engine says of this device's mark. */
const noCode = (mark: Mark, there: string): string => {
  if (mark.kind === "unconfirmable") return W.unconfirmable(there);
  if (mark.kind === "not-administrator") return W.notAdministrator(there);
  return mark.kind === "none" && !mark.unread ? W.nowhere(there) : W.codeFailed(there);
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
  /** Over the page, once the mark was pressed. */
  const [sheet, setSheet] = useState<Sheet | null>(null);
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
    // The sheet stays: what it asked for is answered over SSH, whatever this connection does.
    if (!on) setSheet(null);
  }

  // The latest code asked for: an answer about an earlier one does nothing.
  const asked = useRef(0);
  const ask = useCallback(
    async (otherWays = false) => {
      const mine = ++asked.current;
      const late = () => mine !== asked.current;
      setMaking(true);
      if (!otherWays) {
        const mark = await bridge.invoke({ type: "ownMark" }).catch((): Mark => ({ kind: "none" }));
        if (late()) return;
        if (mark.kind === "offered" && mark.by === "password") {
          setMaking(false);
          setShown({ kind: "offered" });
          return;
        }
      }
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
    },
    [bridge],
  );
  /** The press that asks for the password: it does once that computer was found to be the one known. */
  const askPassword = useCallback(
    async (homeId: string) => {
      const mine = ++asked.current;
      setMaking(true);
      const answer = await bridge
        .invoke({ type: "ownMarkAsk", homeId })
        .catch((): OwnMarkAsk => ({ kind: "failed" }));
      if (mine !== asked.current) return;
      setMaking(false);
      setShown(
        answer.kind === "asks" || leavesOtherWays(answer.kind)
          ? { kind: "offered" }
          : { kind: "offered", why: answer.kind },
      );
      if (answer.kind === "asks") setSheet({ asks: answer, homeId });
      else if (leavesOtherWays(answer.kind)) setSheet({ tried: answer.kind });
    },
    [bridge],
  );
  /** After a try that failed: what the open sheet says is looked at again. */
  const lookAgain = useCallback(
    async (homeId: string) => {
      const mine = asked.current;
      const answer = await bridge.invoke({ type: "ownMarkAsk", homeId }).catch(() => null);
      if (mine !== asked.current || answer === null || answer.kind === "failed") return;
      const next = answer.kind === "asks" ? { asks: answer, homeId } : { tried: answer.kind };
      setSheet((open) => (open !== null && "asks" in open ? next : open));
    },
    [bridge],
  );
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
  return { shown, setShown, sheet, setSheet, making, ask, askPassword, lookAgain };
}

export function UnclaimedCover({
  code: { shown, setShown, sheet, setSheet, making, ask, askPassword, lookAgain },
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
  const press = (otherWays = false) => {
    if (making) return;
    pressed.current = true;
    void ask(otherWays);
  };
  const homeId = machine?.homeId ?? botHomeId;

  // Connected with something it may do: it was marked, whatever was heard of it.
  // Under an open sheet the page stays as it was: the engine closes the connection once it marked.
  const lost = shown.kind === "offered" && !live && sheet === null;
  const now: Shown =
    live && !waits ? { kind: "marked" } : lost ? { kind: "ended", end: "lost" } : shown;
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
              homeId={homeId}
            />
          ) : now.kind === "offered" && homeId !== undefined ? (
            <>
              {now.why !== undefined && !making && (
                <p className="phone-sheet-line">{W.tried(now.why, here, there)}</p>
              )}
              <div className="b-actions phone-sheet-foot">
                <button
                  type="button"
                  className="button"
                  data-variant="primary"
                  aria-disabled={making || undefined}
                  onClick={() => {
                    if (!making) void askPassword(homeId);
                  }}
                >
                  {making ? W.checking : W.makeCode}
                </button>
              </div>
            </>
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
                    : now.kind === "none"
                      ? noCode(now.mark, there)
                      : W.nowhere(there)}
              </p>
              {live && !gone && (
                <div className="b-actions phone-sheet-foot">
                  <button
                    type="button"
                    className="button"
                    data-variant="primary"
                    aria-disabled={making || undefined}
                    onClick={() => press()}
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
      {sheet !== null && (
        <MarkSheet
          sheet={sheet}
          here={here}
          there={there}
          network={network}
          homeId={homeId}
          fallbackFocus={title}
          live={live}
          making={making}
          failed={null}
          onMarked={() => {
            setSheet(null);
            setShown({ kind: "marked" });
          }}
          onTried={(tried) => setSheet((open) => (open === null ? null : { tried }))}
          onFailed={(id) => void lookAgain(id)}
          // The code then shows on the page, as where it is asked for by itself.
          onNewCode={() => {
            setSheet(null);
            press(true);
          }}
          onClose={() => setSheet(null)}
        />
      )}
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
