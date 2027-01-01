import type { UpdateInstallRefusal, UpdateRoom } from "./desktop-updates.ts";

/** What one press on this Mac brings: the app with the engine inside it. */
export interface ThisMacReady {
  /** The same for the same versions, also after a try that failed. */
  id: string;
  version: string;
  /** The app's file is here and checked. */
  downloaded: boolean;
  /** Why this copy can't install it. */
  blocked: UpdateInstallRefusal | null;
}

export type ThisMacStep =
  | { kind: "idle" }
  /** Another try looks for the file again. */
  | { kind: "checking" }
  | { kind: "downloading"; version: string; received: number; expected: number }
  /**
   * It goes on by itself. `other`: a message on its way, a call, a sign-in, an import or a computer
   * being added.
   */
  | { kind: "waiting"; for: "bots" | "other" }
  /** The restart's question is open in front of the window. */
  | { kind: "asking" }
  | { kind: "restarting"; version: string }
  /** macOS has it and installs it when Clawtrate quits. */
  | { kind: "next-quit"; version: string }
  /** The new app is open. Its engine hasn't answered yet. */
  | { kind: "confirming"; version: string };

export type ThisMacLast =
  | {
      kind: "done";
      from: string;
      version: string;
    }
  | {
      kind: "failed";
      at: "check" | "download" | "restart" | "after-restart";
      version: string;
      /**
       * The updater's own code, or `interrupted`, `old-version`, `no-answer`, `no-room` or
       * `unconfirmed`.
       */
      reason: string;
      /** With `no-room`: what has to be free and what is. */
      room?: UpdateRoom;
      /** Whether another press can help. */
      again: boolean;
    };

/** This Mac's update as the host recorded it. The page adds nothing to it. */
export interface ThisMacUpdate {
  revision: number;
  running: { app: string | null };
  ready: ThisMacReady | null;
  /** The bots a restart would stop now. `asks`: it waits for the person. */
  working: { bot: string; title: string; asks: boolean }[];
  step: ThisMacStep;
  last: ThisMacLast | null;
}

export interface ThisMacUpdateReply {
  /** `started`: also when it was under way. `changed`: another version is ready, nothing began. */
  outcome: "started" | "stopped" | "seen" | "changed" | "refused";
  now: ThisMacUpdate;
}

/** The app of this Mac, updated with one press. */
export interface ThisMacUpdates {
  /** Null while the host has nothing to say. */
  get(): Promise<ThisMacUpdate | null>;
  subscribe(listener: (now: ThisMacUpdate) => void): () => void;
  /** `id` is `ready.id` as it was shown. `now`: without waiting for bots, which it asks about. */
  update(id: string, how?: { now?: boolean }): Promise<ThisMacUpdateReply | null>;
  /** Ends a wait for bots. Nothing else can be stopped. */
  stop(): Promise<ThisMacUpdateReply | null>;
  /** The person saw how the last one ended. */
  seen(): Promise<ThisMacUpdateReply | null>;
}
