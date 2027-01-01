// What every card in one task's transcript shares: the task, the bots, what
// this connection may do, and the bridge's commands. Cards read the engine's
// state through this and keep no copy of it.

import type {
  Bot,
  BridgeCommand,
  BridgeResultFor,
  ConnectionState,
  Run,
  Task,
  Transcript,
} from "@clawtrate/core";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

/** How the reader left a call's ordinary step: open or closed, and whether focus was in it. */
export type StepState = { open: boolean; focused: boolean };

/**
 * A call drawn as an ordinary step hands its state to the T3 Code card it becomes once the engine
 * has its record: the card is open, and has focus, as the step was. Only one of them is drawn at a
 * time. A call is known by its `actionKey`.
 */
export type StepHandover = {
  /** The step's state, as the reader leaves it. */
  note: (key: string, state: StepState) => void;
  /** The state the step had, if it was drawn. */
  stateOf: (key: string) => StepState | undefined;
};

/**
 * The "Thought" line of the reasoning that led to the call a Messaged card is
 * drawn for: the card draws it first in its body, so it is not left in the
 * conversation when the card is closed (conversation.md 7.5).
 */
export const CardThoughtContext = createContext<ReactNode>(null);

export const StepHandoverContext = createContext<StepHandover | null>(null);

export const useStepHandover = () => useContext(StepHandoverContext);

/**
 * Moving to another task, for "Open in <bot>". The shell supplies it. `answer`: the message of that
 * task to open at, known by its id; without one the task opens at its latest.
 */
export type OpenTask = (
  botId: string,
  key: string,
  answer?: { messageId: string } | "compose",
) => void;

export const OpenTaskContext = createContext<OpenTask | null>(null);

export type CardEnv = {
  taskKey: string;
  /** The task's own bot. */
  bot: Bot | undefined;
  bots: Bot[];
  transcript: Transcript;
  connection: ConnectionState;
  /** Another person's chat: its bar says who writes and answers there, so its cards don't. */
  othersChat?: boolean;
  /** Whose chat that is, where the engine says. */
  whose?: Task["whose"];
  /** The machine this chat's queued runs wait for, by name, while it is away. */
  awayMachine?: string | undefined;
  /** When each routine's run that hasn't begun was due, by its run's id, as Routines says it. */
  dues?: ReadonlyMap<string, number>;
  /** The chat's requests still open, by id, where the list of chats says all of them. */
  openRequests?: readonly string[] | null;
  /** Connected, so a command can reach the gateway now. */
  connected: boolean;
  invoke: <C extends BridgeCommand>(command: C) => Promise<BridgeResultFor<C>>;
  send: (command: BridgeCommand) => Promise<void>;
  runOf: (runId: string | null) => Run | undefined;
  /** Every task's transcript this viewer holds, for a recipient's live phrase. */
  transcripts: Record<string, Transcript>;
  openTask: OpenTask | null;
};

export const CardEnvContext = createContext<CardEnv | null>(null);

export function useCardEnv(): CardEnv {
  const env = useContext(CardEnvContext);
  if (!env) throw new Error("cards need a CardEnvContext");
  return env;
}

/** The time, a minute at a time, for "Expires in …". */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
