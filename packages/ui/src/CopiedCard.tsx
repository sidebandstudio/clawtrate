// An engine that was copied to this Mac from another one (#7319), as the app asks about it: one card
// above the chats, which stay readable under it, and in one pane above the list of bots. It takes the
// place of the strip there. After a yes it says once that the phones stayed with the other Mac, and
// after a no the same card lets the person change their mind.
import { connectionEnded, type ClawtrateState, type ConnectionState } from "@clawtrate/core";
import { useId, useState, useSyncExternalStore, type ReactNode } from "react";
import { useBridge } from "./bridge.tsx";
import { machineName } from "./format.ts";
import { storage } from "./kept-drafts.ts";
import { ThisMacPhoneSheet } from "./ThisMacPhone.tsx";

export const COPIED_WORDS = {
  title: (on: string) => `Clawtrate was copied to ${on}. Should your bots work here now?`,
  /** For an engine this app reaches from elsewhere: "here" would be this computer. */
  titleThere: (on: string) => `Clawtrate was copied to ${on}. Should your bots work there now?`,
  line: "If your bots still run on your other Mac, they go on until you pause them there.",
  here: "Work here",
  there: "Work there",
  not: (on: string) => `Not on ${on}`,
  failed: "Couldn't save your answer. Try again.",
  /** On Send, while the question is above. */
  hold: "Choose above first.",
  phones: "Your phones are still connected to your other Mac.",
  phonesLine: "Add them here with a new code.",
  addPhone: "Add a phone",
  close: "Close",
  off: (on: string) => `Your bots don't work on ${on}`,
  copied: "Copied from another Mac",
  /** On Routines, so no routine there looks as if it ran. */
  noneYet: (on: string) => `Nothing runs on ${on} yet.`,
  none: (on: string) => `Nothing runs on ${on}.`,
  offHold: (on: string) => `These bots don't work on ${on}.`,
} as const;
const W = COPIED_WORDS;

/** The words where the bots of `connection` live: on this computer, or on another one. */
const placeOf = (connection: ConnectionState) => {
  const on = machineName(connection);
  const isThere = connection.otherComputer?.current === true;
  return { on, title: isThere ? W.titleThere(on) : W.title(on), yes: isThere ? W.there : W.here };
};

/** The page's own note of which engine's line about the phones was closed. */
const CLOSED = "clawtrate.copied-phones-closed";
const readers = new Set<() => void>();
let closedNow: string | null = null;
const closed = () => {
  try {
    return storage().getItem(CLOSED) ?? closedNow;
  } catch {
    return closedNow;
  }
};
function closePhones(engineId: string): void {
  closedNow = engineId;
  try {
    storage().setItem(CLOSED, engineId);
  } catch {
    // No room: closed until the app is started again.
  }
  for (const read of readers) read();
}
const watch = (read: () => void) => {
  readers.add(read);
  return () => void readers.delete(read);
};

type State = Pick<ClawtrateState, "connection" | "engineCopied">;

/** Which card is above the chats now: none while the engine can't be asked. */
export function useCopied({
  connection,
  engineCopied,
}: State): "asks" | "paused" | "phones" | null {
  const isClosed = useSyncExternalStore(watch, closed, closed) === connection.gatewayId;
  if (engineCopied === undefined || connection.status !== "connected") return null;
  if (!connection.canManage || connectionEnded(connection)) return null;
  if (engineCopied.state === "asking") return "asks";
  if (engineCopied.state === "not-here") return "paused";
  return engineCopied.phones && !isClosed ? "phones" : null;
}

/** Why Send waits on a copied engine whose bots don't work there; null anywhere else. */
export const copiedHold = ({ connection, engineCopied }: State): string | null =>
  engineCopied?.state === undefined
    ? null
    : engineCopied.state === "asking" && connection.canManage
      ? W.hold
      : W.offHold(machineName(connection));

/** What Routines says of a copied engine whose bots don't work there; null anywhere else. */
export const copiedRoutines = ({ connection, engineCopied }: State): string | null =>
  engineCopied?.state === undefined
    ? null
    : (engineCopied.state === "asking" ? W.noneYet : W.none)(machineName(connection));

/** The answer's press: one at a time, and why it didn't go through. */
function useAnswer(connection: ConnectionState) {
  const bridge = useBridge();
  const [going, setGoing] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const answer = (here: boolean) => {
    if (going !== null) return;
    setGoing(here);
    setFailed(false);
    // Keep the answer on the connection that showed the question.
    const { gatewayId, target, hello } = connection;
    const stamp = { gatewayId, target, hello };
    bridge
      .invoke({ type: "answerCopied", here, stamp })
      .catch(() => setFailed(true))
      .finally(() => setGoing(null));
  };
  return { going, failed, answer };
}

function Card({
  title,
  line,
  failed = false,
  testId,
  children,
}: {
  title: string;
  line: string;
  failed?: boolean;
  testId: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="copied-card facts settings-card" aria-labelledby={id} data-testid={testId}>
      <div className="settings-card-row">
        <span className="settings-card-text">
          <span className="settings-card-title other-wrap" id={id}>
            {title}
          </span>
          <small>{line}</small>
        </span>
      </div>
      <div className="settings-card-row other-actions">{children}</div>
      {failed && (
        <div className="form-error">
          <p role="alert">{W.failed}</p>
        </div>
      )}
    </section>
  );
}

/** The card `shown` (`useCopied`), in the chat's pane or above the list of bots. */
export function CopiedCard({
  shown,
  connection,
}: {
  shown: "asks" | "paused" | "phones";
  connection: ConnectionState;
}) {
  const { going, failed, answer } = useAnswer(connection);
  const [adding, setAdding] = useState(false);
  const { gatewayId } = connection;
  if (shown === "phones")
    return (
      <Card title={W.phones} line={W.phonesLine} testId="copied-phones">
        <button
          type="button"
          className="button"
          onClick={() => gatewayId && closePhones(gatewayId)}
        >
          {W.close}
        </button>
        <button
          type="button"
          className="button"
          data-variant="primary"
          onClick={() => setAdding(true)}
        >
          {W.addPhone}
        </button>
        {adding && (
          <ThisMacPhoneSheet
            connection={connection}
            initial="recorded"
            forPhone
            onClose={() => setAdding(false)}
          />
        )}
      </Card>
    );
  const { on, title, yes } = placeOf(connection);
  const busy = going !== null || undefined;
  return (
    <Card
      title={shown === "paused" ? W.off(on) : title}
      line={W.line}
      failed={failed}
      testId={shown === "paused" ? "copied-paused" : "copied-asks"}
    >
      {shown === "asks" && (
        <button type="button" className="button" aria-disabled={busy} onClick={() => answer(false)}>
          {W.not(on)}
        </button>
      )}
      <button
        type="button"
        className="button"
        data-variant="primary"
        aria-disabled={busy}
        onClick={() => answer(true)}
      >
        {yes}
      </button>
    </Card>
  );
}

/** Where the question is out of sight, Settings and Routines offer the same answer. */
export function CopiedRow({ connection, line }: { connection: ConnectionState; line?: string }) {
  const { going, failed, answer } = useAnswer(connection);
  const { on, yes } = placeOf(connection);
  const canAnswer =
    connection.canManage && connection.status === "connected" && !connectionEnded(connection);
  return (
    <>
      <div
        className={line ? "r-hint copied-routines" : "settings-card-row"}
        data-testid={line ? "routines-copied" : "copied-off"}
      >
        {line ? (
          <span>{line}</span>
        ) : (
          <span className="settings-card-text">
            <span className="settings-card-title other-wrap">{W.off(on)}</span>
            <small>{W.copied}</small>
          </span>
        )}
        {canAnswer && (
          <button
            type="button"
            className="button"
            data-variant={line ? undefined : "primary"}
            data-size={line ? "sm" : undefined}
            aria-disabled={going !== null || undefined}
            onClick={() => answer(true)}
          >
            {yes}
          </button>
        )}
      </div>
      {failed && (
        <div className="form-error">
          <p role="alert">{W.failed}</p>
        </div>
      )}
    </>
  );
}
