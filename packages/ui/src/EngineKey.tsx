// The engine's own key, which devices check, is gone or can't be read: what a screen that needs it
// says, and Make a new key, which asks first. One that can't be read is asked for once more by Try
// again, the main button, and Make a new key stands under its sentence (#5752). The person at this
// computer has one made here, and on a computer they reach over SSH; for one added with a setup code
// the sentence names it, and says to make it there.
import type {
  BackgroundEngineAnswer,
  BotHome,
  ConnectionState,
  EngineKeyRenewal,
  HostInfo,
  KeyMissing,
} from "@clawtrate/core";
import { KEY_GONE, KEY_UNREADABLE } from "@clawtrate/engine/key-words";
import { useEffect, useRef, useState, type RefObject } from "react";
import { backgroundShown, drawnOf } from "./background-engine.ts";
import { Dialog } from "./bots/Dialog.tsx";
import { useBridge, useClawtrateState } from "./bridge.tsx";
import { OtherWays } from "./OtherComputer.tsx";
import { keyByHand } from "./setup/machine-words.ts";

/** Each page that says these words makes the code itself, once there is a key. */
const THERE = "make a new key there, in Settings › Computers. Then make a new code here.";

export const KEY_WORDS = {
  here: { gone: KEY_GONE, unreadable: KEY_UNREADABLE },
  /** On a computer reached over SSH, beside Make a new key. */
  overSsh: {
    gone: (name: string) =>
      `${name} lost the key your devices check. To add a device, make a new key. Devices that check the old key must then be connected again.`,
    unreadable: (name: string) =>
      `Clawtrate can't read the key your devices check on ${name}. Restart ${name} first. If that doesn't help, make a new key. Every device then has to be added again.`,
  },
  /** On one added with a setup code, with `keyByHand` behind Other ways. */
  there: {
    gone: (name: string) =>
      `${name} lost the key your devices check. To add a device, ${THERE} Devices that check the old key must then be connected again.`,
    unreadable: (name: string) =>
      `Clawtrate can't read the key your devices check on ${name}. Restart ${name} first. If that doesn't help, ${THERE} Every device then has to be added again.`,
  },
  make: "Make a new key",
  title: "Make a new key?",
  line: "Devices that check the old key stop connecting. Each needs a new setup code.",
  titleThere: (name: string) => `Make a new key on ${name}?`,
  lineThere:
    "Every other device that knows the old key has to be connected again. Clawtrate connects this one by itself.",
  failedThere: (name: string) => `Couldn't make a new key on ${name}. Press Try again.`,
  byHandThere: (name: string) =>
    `Run this in Terminal on ${name}. If it can't make a new key, it says why.`,
  making: "Making a new key…",
  failed: "Couldn't make a new key. Press Try again.",
  byHand: "Clawtrate can't move the old key. Its file or folder may be locked.",
  byHandWay: (here: string) => `Run this in Terminal on ${here}, then press Try again.`,
  /** On this Mac's background engine, whose folder is the default one. */
  oldKey:
    "Clawtrate isn't allowed to move the old key. An administrator of this Mac has to move the folder “lan” out of the folder “.clawtrate-engine” in your home folder. Then press Try again.",
  tryAgain: "Try again",
  /** Before the sentence of a key that still can't be read after Try again. */
  again: "Tried again, with the same result.",
  cancel: "Cancel",
} as const;

/** Whether the bots are on this computer's own engine, with the desktop app as its owner. */
export const ownsEngine = (
  info: Pick<HostInfo, "kind"> | null | undefined,
  connection: ConnectionState,
): boolean =>
  info?.kind === "desktop" &&
  connection.engine === true &&
  connection.status === "connected" &&
  connection.scopes.includes("owner") &&
  !connection.otherComputer?.current;

/** Whether Make a new key works here: on the app's own engine, or this Mac's background engine. */
export const makesKeyHere = (
  info: Pick<HostInfo, "kind"> | null | undefined,
  connection: ConnectionState,
  botHomes: readonly BotHome[] | undefined,
): boolean => ownsEngine(info, connection) || backgroundShown(connection, botHomes);

type KeyAsk = "asking" | "busy" | "failed" | "replaced" | { command: string } | { line: string };

/** What an answer that made no key leaves the question at. */
const notMade = (answer: EngineKeyRenewal | BackgroundEngineAnswer): KeyAsk => {
  if (answer.kind === "by-hand") return { command: answer.command };
  if (answer.kind === "old-key") return { line: KEY_WORDS.oldKey };
  return "message" in answer ? { line: answer.message } : "failed";
};

/** A computer reached over SSH, and how its engine is asked for a new key. */
export type KeyThere = {
  name: string;
  /** What it came to; null closes the question: the computer's page says the rest. */
  renew: () => Promise<
    { kind: "made" | "failed" } | { kind: "replaced" } | { line: string } | null
  >;
};

/**
 * Make a new key's question, for the engine whose bots are in use: the app's own, or this Mac's
 * background engine; or for the computer `there`. `onMade` once there is one, for what needed it to
 * be tried again. `after`: what has the keyboard once it closes, where the button that opened it
 * goes.
 */
export function MakeNewKey({
  here,
  there,
  onMade,
  onClose,
  after,
}: {
  here: string;
  there?: KeyThere;
  onMade?: () => void;
  onClose: () => void;
  after?: RefObject<HTMLElement | null>;
}) {
  const bridge = useBridge();
  const { connection, botHomes } = useClawtrateState();
  const [state, setState] = useState<KeyAsk>("asking");
  // Once it was closed, a key made meanwhile goes on with nothing.
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => void (open.current = false);
  }, []);
  const make = () => {
    if (state === "busy") return;
    setState("busy");
    const { backgroundEngine: engine } = connection;
    const asked: Promise<
      EngineKeyRenewal | BackgroundEngineAnswer | Awaited<ReturnType<KeyThere["renew"]>>
    > = there
      ? there.renew()
      : engine !== undefined && backgroundShown(connection, botHomes)
        ? bridge.invoke({ type: "backgroundEngineNewKey", drawn: drawnOf(engine) })
        : bridge.invoke({ type: "engineKeyRenew" });
    asked.then(
      (answer) => {
        if (!open.current) return;
        if (answer === null) return onClose();
        if ("line" in answer) return setState(answer);
        if (answer.kind === "replaced") return setState("replaced");
        if (answer.kind !== "made" && answer.kind !== "done") return setState(notMade(answer));
        onClose();
        onMade?.();
      },
      () => setState("failed"),
    );
  };
  return (
    <Dialog
      kind="confirm"
      labelledBy="new-key-title"
      describedBy="new-key-line"
      onClose={onClose}
      fallbackFocus={after}
      testId="new-key"
      role="alertdialog"
    >
      <MakeNewKeyBody
        here={here}
        there={there?.name}
        state={state}
        onCancel={onClose}
        onMake={make}
      />
    </Dialog>
  );
}

/** The question's content; after a failure, what happened, Try again, and the command behind Other ways. */
export function MakeNewKeyBody({
  here,
  there,
  state,
  onCancel,
  onMake,
}: {
  here: string;
  /** The name of the computer it is made on, where that isn't this one. */
  there?: string | undefined;
  state: KeyAsk;
  onCancel: () => void;
  onMake: () => void;
}) {
  if (state === "replaced") {
    return (
      <div className="b-confirm">
        <h2 id="new-key-title" tabIndex={-1}>
          Did you reinstall Clawtrate on {here}?
        </h2>
        <p id="new-key-line" role="alert">
          Another installation answered. If you recognize it, close this question and press Connect
          again. Otherwise, don’t connect.
        </p>
        <div className="b-actions">
          <button type="button" className="button" data-b-focus onClick={onCancel}>
            Close
          </button>
        </div>
      </div>
    );
  }
  const byHand = typeof state === "object" && "command" in state ? state.command : null;
  const others =
    byHand !== null
      ? { line: KEY_WORDS.byHandWay(here), code: byHand }
      : state === "failed" && there !== undefined
        ? { line: KEY_WORDS.byHandThere(there), code: keyByHand(there).code }
        : null;
  const stop =
    state === "failed"
      ? there === undefined
        ? KEY_WORDS.failed
        : KEY_WORDS.failedThere(there)
      : typeof state !== "object"
        ? null
        : "line" in state
          ? state.line
          : KEY_WORDS.byHand;
  return (
    <div className="b-confirm">
      <h2 id="new-key-title" tabIndex={-1}>
        {there === undefined ? KEY_WORDS.title : KEY_WORDS.titleThere(there)}
      </h2>
      <p id="new-key-line">{there === undefined ? KEY_WORDS.line : KEY_WORDS.lineThere}</p>
      {stop !== null && (
        <p className="phone-stop" role="alert" data-testid="new-key-stop">
          {stop}
        </p>
      )}
      {others && <OtherWays others={others} />}
      <div className="b-actions">
        <button type="button" className="button" data-b-focus onClick={onCancel}>
          {KEY_WORDS.cancel}
        </button>
        <button
          type="button"
          className="button"
          data-variant="primary"
          aria-disabled={state === "busy" || undefined}
          onClick={onMake}
        >
          {state === "busy"
            ? KEY_WORDS.making
            : state === "asking"
              ? KEY_WORDS.make
              : KEY_WORDS.tryAgain}
        </button>
      </div>
    </div>
  );
}

/** Why the key stops a screen; `again` once Try again found it as unreadable as before. */
export type KeyStop = KeyMissing & { again?: true };

/** Whether what stopped a screen is a key that is there and can't be read. */
export const keyUnreadable = (stop: unknown): stop is KeyStop & { why: "unreadable" } => {
  const { kind, why } = (stop ?? {}) as Partial<KeyMissing>;
  return kind === "no-key" && why === "unreadable";
};

/** `answer`, to an ask made while the screen said `before`: marked when the key still can't be read. */
export const askedAgain = <T extends object>(before: unknown, answer: T): T & { again?: true } =>
  keyUnreadable(before) && keyUnreadable(answer) ? { ...answer, again: true } : answer;

/** A problem that is the engine's key, on this computer: its sentence. */
export const keyLine = ({ why, again }: KeyStop): string =>
  again ? `${KEY_WORDS.again} ${KEY_WORDS.here[why]}` : KEY_WORDS.here[why];
