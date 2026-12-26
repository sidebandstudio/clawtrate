// A Google sign-in, and taking a Google account away, on the desktop host. The sign-in opens the
// browser on this computer and its return is a credential, so these are answered here and not by
// a window's session: only for the app's own page while it is still there (`caller`), only on
// this computer's own engine, the connection the window drew (`stamp`), and always as a value with
// a kind. Nothing is thrown out of the IPC handler, and no address, code, key or Google's words
// reach the window.

import { randomUUID } from "node:crypto";
import {
  gatewayStamp,
  sameStamp,
  type BridgeCommand,
  type BridgeResultFor,
  type ClawtrateState,
  type GoogleRemoval,
  type GoogleRemovalQuestion,
  type GoogleSignIn,
  type GoogleSignInAsk,
  type GoogleSignInCancel,
  type HelloStamp,
} from "@clawtrate/core";
import type { DisconnectQuestion, googleHost } from "../host/google.ts";

export type GoogleCommand = Extract<
  BridgeCommand,
  { type: "googleSignIn" | "googleSignInCancel" | "googleRemovalAsk" | "googleRemovalAnswer" }
>;

export const isGoogleCommand = (command: BridgeCommand): command is GoogleCommand =>
  command.type === "googleSignIn" ||
  command.type === "googleSignInCancel" ||
  command.type === "googleRemovalAsk" ||
  command.type === "googleRemovalAnswer";

/** What the commands are held to. */
export interface GoogleSide {
  /** The Google operations on this computer's own engine; null on a host without them. */
  host(): ReturnType<typeof googleHost> | null;
  /** This computer's own engine's state, as its owner's client has it; null when there is none. */
  own(): ClawtrateState | null;
  /** The state the window draws now: another computer's while it shows one. */
  shown(): ClawtrateState | null;
}

/** The engine's request for what a sign-in asks: always on this computer, never handed over. */
function request(ask: GoogleSignInAsk) {
  switch (ask.kind) {
    case "connect":
      return { kind: "connection.connect", groups: ask.groups } as const;
    case "reconnect":
      return {
        kind: "connection.reconnect",
        connectionId: ask.connectionId,
        groups: ask.groups,
      } as const;
    default:
      return {
        kind: "connection.scope.add",
        connectionId: ask.connectionId,
        group: ask.group,
      } as const;
  }
}

/** Two stamps of one connection: the same engine, target and welcome. */
const drawnOnStamp = (a: HelloStamp, b: HelloStamp) => sameStamp(a, b) && a.hello === b.hello;

/** The connection a window drew is this one. */
const drawnOn = (stamp: HelloStamp, connection: ClawtrateState["connection"]) =>
  drawnOnStamp(stamp, { ...gatewayStamp(connection), hello: connection.hello });

/**
 * The four commands, on `side`. `check` ends what is under way once it no longer holds: the page
 * that asked closed or changed, the window shows another computer, or the engine's connection is
 * another. The host calls it on each of those.
 */
export function googleCommands(side: GoogleSide) {
  /** The one sign-in under way, for the app. */
  let signingIn: {
    stamp: HelloStamp;
    caller: () => boolean;
    stop: AbortController;
    /** The engine's connection went and ended it: nobody cancelled. */
    dropped: boolean;
  } | null = null;
  /** The one question open, good once, for the page that asked it. */
  let question: {
    id: string;
    stamp: HelloStamp;
    caller: () => boolean;
    answer: (yes: boolean) => void;
    outcome: Promise<{ kind: GoogleRemoval["kind"] }>;
  } | null = null;

  /** This computer's own engine is still connected, with its owner there, on that connection. */
  const connected = (stamp: HelloStamp) => {
    const own = side.own();
    return (
      own !== null &&
      own.connection.status === "connected" &&
      own.connection.google !== undefined &&
      drawnOn(stamp, own.connection)
    );
  };
  /**
   * Still the app's own page, on this computer's own engine as its owner there, connected, and the
   * very connection the window drew and draws now.
   */
  const held = (stamp: HelloStamp, caller: () => boolean) => {
    const shown = side.shown();
    return caller() && connected(stamp) && shown !== null && drawnOn(stamp, shown.connection);
  };
  /**
   * The engine the window drew, but its connection was replaced since, or isn't back yet: a press
   * on the one drawn next can be taken.
   */
  const moved = (stamp: HelloStamp) => {
    const states = [side.own(), side.shown()];
    return (
      states.every((state) => state?.connection.gatewayId === stamp.gatewayId) &&
      !states.every(
        (state) => state?.connection.status === "connected" && drawnOn(stamp, state.connection),
      )
    );
  };
  /** The question open is forgotten: no answer is taken for it, and its removal ends as a no. */
  const forget = () => {
    const open = question;
    question = null;
    open?.answer(false);
  };
  const listed = (connectionId: string) =>
    side.own()?.connections?.accounts.some((account) => account.id === connectionId) === true;

  async function signIn(
    { stamp, ask }: Extract<GoogleCommand, { type: "googleSignIn" }>,
    caller: () => boolean,
  ): Promise<GoogleSignIn> {
    const host = side.host();
    // One at a time: a second press is refused, never queued.
    if (host === null || signingIn !== null || !caller()) return { kind: "failed" };
    if (!held(stamp, caller)) return { kind: moved(stamp) ? "moved" : "failed" };
    if (ask.kind !== "connect" && !listed(ask.connectionId))
      // A connection just made has its accounts a moment after it.
      return { kind: side.own()?.connections ? "failed" : "moved" };
    const mine = { stamp, caller, stop: new AbortController(), dropped: false };
    signingIn = mine;
    try {
      const result = await host.signIn(request(ask), { remote: false }, mine.stop.signal);
      // The host says `cancelled` for every stop: this one was the engine's connection going.
      if (result.kind === "cancelled" && mine.dropped) return { kind: "failed" };
      // Only the kind, and with an account its id and where the engine's list stands now, whatever
      // else a result could carry. The engine sends its list before this answer, so that list has
      // the account as this sign-in left it. On a slow connection an earlier list can still be on
      // its way: a change made on that one is refused, never made on what the person didn't see.
      // Without one the connection went: nobody can say.
      if (!("connectionId" in result)) return { kind: result.kind };
      const reviewed = side.own()?.connections?.reviewed;
      return reviewed === undefined
        ? { kind: "unknown" }
        : { kind: result.kind, connectionId: result.connectionId, reviewed };
    } catch {
      return { kind: "failed" };
    } finally {
      if (signingIn === mine) signingIn = null;
    }
  }

  function cancel(
    { stamp }: Extract<GoogleCommand, { type: "googleSignInCancel" }>,
    caller: () => boolean,
  ): GoogleSignInCancel {
    const open = signingIn;
    if (open === null || !caller() || !open.caller() || !drawnOnStamp(open.stamp, stamp))
      return { kind: "failed" };
    open.stop.abort();
    return { kind: "ending" };
  }

  async function ask(
    { stamp, connectionId, action, reviewed }: Extract<GoogleCommand, { type: "googleRemovalAsk" }>,
    caller: () => boolean,
  ): Promise<GoogleRemovalQuestion> {
    // A new question forgets the one before, whatever comes of this one.
    forget();
    const host = side.host();
    if (
      host === null ||
      !held(stamp, caller) ||
      side.own()?.connection.google?.disconnect !== true ||
      !listed(connectionId)
    )
      return { kind: "failed" };
    const asked = Promise.withResolvers<DisconnectQuestion | null>();
    const answered = Promise.withResolvers<boolean>();
    const confirm = (shown: DisconnectQuestion) => {
      asked.resolve(shown);
      return answered.promise;
    };
    const outcome: Promise<{ kind: GoogleRemoval["kind"] }> =
      action === "disconnect"
        ? host.disconnect(connectionId, reviewed, confirm)
        : host.forget(connectionId, reviewed, confirm);
    // Ended before the engine asked: no question to show.
    outcome.then(
      () => asked.resolve(null),
      () => asked.resolve(null),
    );
    const mine = { id: randomUUID(), stamp, caller, answer: answered.resolve, outcome };
    question = mine;
    const shown = await asked.promise;
    if (shown === null || question !== mine || !held(stamp, caller)) {
      if (question === mine) forget();
      return { kind: "failed" };
    }
    return {
      kind: "ask",
      id: mine.id,
      waiting: shown.waiting,
      ...(shown.email && { email: { bot: shown.email.bot, subject: shown.email.subject } }),
    };
  }

  async function answer(
    { id, yes }: Extract<GoogleCommand, { type: "googleRemovalAnswer" }>,
    caller: () => boolean,
  ): Promise<GoogleRemoval> {
    const open = question;
    if (open === null || open.id !== id || !held(open.stamp, open.caller) || !caller())
      return { kind: "failed" };
    // Good once.
    question = null;
    open.answer(yes);
    try {
      return { kind: (await open.outcome).kind };
    } catch (error) {
      // The removal went and its answer didn't come: it may have been made or not.
      return {
        kind: yes && (error as Error | null)?.name === "OutcomeUnknownError" ? "unknown" : "failed",
      };
    }
  }

  return {
    /** One of them, from the page `caller` is still true for. */
    async answer<C extends GoogleCommand>(
      command: C,
      caller: () => boolean,
    ): Promise<BridgeResultFor<C>> {
      type Answer = BridgeResultFor<C>;
      try {
        switch (command.type) {
          case "googleSignIn":
            return (await signIn(command, caller)) as Answer;
          case "googleSignInCancel":
            return cancel(command, caller) as Answer;
          case "googleRemovalAsk":
            return (await ask(command, caller)) as Answer;
          default:
            return (await answer(
              command as Extract<GoogleCommand, { type: "googleRemovalAnswer" }>,
              caller,
            )) as Answer;
        }
      } catch {
        return { kind: "failed" } as Answer;
      }
    },
    /** Ends the sign-in under way and forgets the question open, once either no longer holds. */
    check() {
      if (signingIn !== null && !held(signingIn.stamp, signingIn.caller)) {
        // A Cancel, or the page going, came first: that is how it ended.
        if (!signingIn.stop.signal.aborted) signingIn.dropped = !connected(signingIn.stamp);
        signingIn.stop.abort();
      }
      if (question !== null && !held(question.stamp, question.caller)) forget();
    },
  };
}
