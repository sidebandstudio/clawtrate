// A bot on another computer asks for a change to this app's computers (#3873): the app asks the
// person itself, from its own facts (`ClawtrateState.computerAsks`), and makes the change only on
// their yes in this app (`answerComputerAsk`). One question at a time, whichever computer is shown.
import type { RemovalStop } from "./ssh-machines.ts";

/** What the person is asked. `from`: the computer whose bot asks, by its name in this app. */
export type ComputerAsk = {
  id: string;
  from: string;
  askedAt: number;
  expiresAt: number;
  /** It came soon after one that wasn't allowed: it has a row in "Needs you" and doesn't open by itself. */
  quiet?: true;
  /** The person pressed its notification: it opens. */
  chosen?: true;
  /** The computer to add or remove, by its name in this app. */
  name: string;
} & (
  | {
      what: "add";
      /** Where `ssh` goes for it. */
      address: string;
    }
  | {
      what: "remove";
      /** `ssh`: Clawtrate is taken off it. `code`: it only leaves the list. */
      kind: "ssh" | "code";
      /** Its own name, where the person called it something else. */
      ownName?: string;
      /** The app shows its bots now. */
      shown?: true;
      /** The bot that asks works there. */
      asker?: true;
    }
);

/**
 * Why a change the person allowed didn't work, for this app's own line alone: the computer whose bot
 * asked hears only that it didn't. `busy`: another change to the computers was running. `changed`:
 * what the person was asked about isn't what it would do any more.
 */
export type ComputerNotDone = { name: string } & (
  | { what: "add"; why: ComputerAddStop | "busy" | "changed" }
  /** It needs the person. `installed`: Clawtrate was put there before it stopped. */
  | { what: "add"; why: "needs-person"; installed?: true }
  | { what: "remove"; kind: "ssh" | "code"; why: RemovalStop | "busy" | "changed" }
);
/** The step an add stopped at. `time`: it took too long; `app`: it failed in the app itself. */
export type ComputerAddStop =
  | "reach"
  | "look"
  | "install"
  | "keep-running"
  | "connect"
  | "time"
  | "app";

/** The question that waits, and the last change the person allowed that didn't work. */
export type ComputerAsks = {
  ask?: ComputerAsk;
  notDone?: ComputerNotDone & { id: string };
};

/** What a yes or a no came to. `gone`: that question isn't waiting any more. */
export type ComputerAskAnswer = { kind: "answered" | "gone" | "failed" };
