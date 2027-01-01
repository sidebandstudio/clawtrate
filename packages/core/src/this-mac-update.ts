import type { UpdateInstallRefusal, UpdateRoom } from "./desktop-updates.ts";

/** What one press on this Mac brings: the app with the engine inside it, and a separate engine. */
export interface ThisMacReady {
  /** The same for the same versions, also after a try that failed. */
  id: string;
  /** For a headline: the app's, or the separate engine's where only that has one. */
  version: string;
  /** Null when only the separate engine has an update. The app then stays open. */
  app: string | null;
  /** The separate engine's new version. Null: there is none, or it doesn't come along. */
  engine: string | null;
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
   * being added. `engine-bots`: the separate engine waits for its own bots, and with `out` it has
   * the update already, which nothing calls back.
   */
  | { kind: "waiting"; for: "bots" | "other" | "engine-bots"; out?: true }
  | { kind: "engine"; version: string; restarting: boolean; long: boolean }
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
      /** The separate engine refused twice and still has its old version. */
      engineLeft: boolean;
    }
  | {
      kind: "failed";
      at: "check" | "download" | "engine" | "restart" | "after-restart";
      version: string;
      /**
       * The updater's or the engine's own code or detail, or `interrupted`, `old-version`,
       * `no-answer`, `rolled-back` or `unconfirmed`.
       */
      reason: string;
      /** With `no-room`: what has to be free and what is, or how many bytes more, as far as known. */
      room?: UpdateRoom;
      missing?: number;
      /** The separate engine's new version, where it has it though the app didn't get there. */
      engineUpdated: string | null;
      /** Whether another press can help. */
      again: boolean;
      /**
       * Two restarts in a row didn't bring this version in: the download page is the way on
       * (`openDownloadPage`). It stays, `seen` or not, until a version is in or a newer one is found.
       */
      byHand?: true;
    };

/** This Mac's update as the host recorded it. The page adds nothing to it. */
export interface ThisMacUpdate {
  revision: number;
  /** `engine`: a separate one on this Mac, null where the app's own is the only one. */
  running: { app: string | null; engine: string | null };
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

/** The app and the engine of this Mac, updated with one press. */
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
  /** Clawtrate's own download page in the browser. The host knows its address. */
  openDownloadPage(): Promise<void>;
}
