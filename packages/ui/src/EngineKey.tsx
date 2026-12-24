// The engine's own key, which devices check, is gone or can't be read: what a screen that needs it
// says, and Make a new key, which asks first. Only the person at this computer has one made here;
// for another computer the sentence names it, and how a new one is made there.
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
import { backgroundShown, drawnOf, ENGINE_PROGRAM } from "./background-engine.ts";
import { Dialog } from "./bots/Dialog.tsx";
import { useBridge, useClawtrateState } from "./bridge.tsx";
import { CommandLine } from "./ConnectScreen.tsx";

/** Each page that says these words makes the code itself, once there is a key. */
const THERE = `make a new key there, in Clawtrate or with ${ENGINE_PROGRAM} pair --new-key in Terminal. Then make a new code here.`;
/** This Mac's own app stays connected: it knows its engine without the key. */
const IN_TERMINAL =
  "make a new key in Terminal, then make a new code here. Phones and other computers that check the old key must then be connected again.";

export const KEY_WORDS = {
  here: { gone: KEY_GONE, unreadable: KEY_UNREADABLE },
  there: {
    gone: (name: string) =>
      `${name} lost the key your devices check. To add a device, ${THERE} Devices that check the old key must then be connected again.`,
    unreadable: (name: string) =>
      `Clawtrate can't read the key your devices check on ${name}. Restart ${name} first. If that doesn't help, ${THERE} Every device then has to be added again.`,
  },
  /** This Mac's background engine: the app isn't its owner, so only Terminal makes its key again. */
  background: (program: string) => ({
    gone: () => `This Mac lost the key your devices check. To add a device, ${IN_TERMINAL}`,
    unreadable: () =>
      `Clawtrate can't read the key your devices check on this Mac. Restart this Mac first. If that doesn't help, ${IN_TERMINAL}`,
    command: `${program} pair --new-key`,
  }),
  make: "Make a new key",
  title: "Make a new key?",
  line: "Devices that check the old key stop connecting. Each needs a new setup code.",
  making: "Making a new key…",
  failed: "Couldn't make a new key. Press Try again.",
  byHand: (here: string) =>
    `Clawtrate can't move the old key. Run this in Terminal on ${here}, then press Try again.`,
  /** On this Mac's background engine, whose folder is the default one. */
  oldKey:
    "Clawtrate isn't allowed to move the old key. An administrator of this Mac has to move the folder “lan” out of the folder “.clawtrate-engine” in your home folder. Then press Try again.",
  copy: "Copy command",
  tryAgain: "Try again",
  cancel: "Cancel",
} as const;

/**
 * What a screen says of a key gone or unreadable, given the computer's name, and the command that
 * makes a new one: a screen shows it under the sentence, in a box with its copy button.
 */
export type KeyWords = Record<KeyMissing["why"], (name: string) => string> & { command?: string };

/** The words for the computer the bots in use are on, where this app isn't its engine's owner. */
export const keyWordsOf = (
  connection: ConnectionState,
  botHomes: readonly BotHome[] | undefined,
): KeyWords => {
  if (!backgroundShown(connection, botHomes)) return KEY_WORDS.there;
  const engine = connection.backgroundEngine;
  const launcher = engine?.state === "open" && engine.launcher === true;
  return KEY_WORDS.background(launcher ? ENGINE_PROGRAM : "clawtrate-engine");
};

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

type KeyAsk = "asking" | "busy" | "failed" | { command: string } | { line: string };

/** What an answer that made no key leaves the question at. */
const notMade = (answer: EngineKeyRenewal | BackgroundEngineAnswer): KeyAsk => {
  if (answer.kind === "by-hand") return { command: answer.command };
  if (answer.kind === "old-key") return { line: KEY_WORDS.oldKey };
  return "message" in answer ? { line: answer.message } : "failed";
};

/**
 * Make a new key's question, for the engine whose bots are in use: the app's own, or this Mac's
 * background engine. `onMade` once there is one, for what needed it to be tried again. `after`: what
 * has the keyboard once it closes, where the button that opened it goes.
 */
export function MakeNewKey({
  here,
  onMade,
  onClose,
  after,
}: {
  here: string;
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
    const asked: Promise<EngineKeyRenewal | BackgroundEngineAnswer> =
      engine !== undefined && backgroundShown(connection, botHomes)
        ? bridge.invoke({ type: "backgroundEngineNewKey", drawn: drawnOf(engine) })
        : bridge.invoke({ type: "engineKeyRenew" });
    asked.then(
      (answer) => {
        if (!open.current) return;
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
      <MakeNewKeyBody here={here} state={state} onCancel={onClose} onMake={make} />
    </Dialog>
  );
}

/** The question's content; after a failure, what happened, the command for one by hand, and Try again. */
export function MakeNewKeyBody({
  here,
  state,
  onCancel,
  onMake,
}: {
  here: string;
  state: KeyAsk;
  onCancel: () => void;
  onMake: () => void;
}) {
  const byHand = typeof state === "object" && "command" in state ? state.command : null;
  const stop =
    state === "failed"
      ? KEY_WORDS.failed
      : typeof state !== "object"
        ? null
        : "line" in state
          ? state.line
          : KEY_WORDS.byHand(here);
  return (
    <div className="b-confirm">
      <h2 id="new-key-title" tabIndex={-1}>
        {KEY_WORDS.title}
      </h2>
      <p id="new-key-line">{KEY_WORDS.line}</p>
      {stop !== null && (
        <p className="phone-stop" role="alert" data-testid="new-key-stop">
          {stop}
        </p>
      )}
      {byHand !== null && <CommandLine command={byHand} label={KEY_WORDS.copy} />}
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

/** A problem that is the engine's key, on this computer: its sentence. */
export const keyLine = ({ why }: KeyMissing): string => KEY_WORDS.here[why];
