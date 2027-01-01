// What every Node host starts on: the engine, in this process or in a process of its own, and
// this checkout's run folder for a development instance.

import type {
  BridgePolicy,
  BridgeSession,
  GatewayStamp,
  HostInfo,
  WorkFilePlace,
} from "@clawtrate/core";
import type { googleHost } from "./google.ts";
import type { AgentAdapter } from "@clawtrate/agents";
import type { ImportFrom } from "@clawtrate/engine";
import type {
  EngineClient,
  HostClient,
  StartRecovery,
  workFileForSave,
} from "@clawtrate/engine-client";
import { join } from "node:path";
import { validateInstanceName } from "./instance.ts";

export { selectInstance } from "./instance.ts";
export { startEngineRuntime as startHostRuntime } from "./engine-runtime.ts";

/** This checkout's run folder for an instance, where a development engine keeps its home. */
export function devRunDir(repoRoot: string, instance: string | null = null): string {
  const root = join(repoRoot, ".run");
  return instance === null ? root : join(root, "instances", validateInstanceName(instance));
}

export type EngineRuntimeOptions = {
  kind: HostInfo["kind"];
  displayName: string;
  /** The version the app runs (`app.getVersion()` in the desktop app), as the host info says it. */
  version: string;
  /**
   * Runs the engine in this process, or connects to one the host started in a process of its own
   * and that already listens.
   */
  engine:
    | {
        /** The engine's folder. Required: there is no default. */
        home: string;
        /** The adapter for each agent kind a bot can run on. */
        agents: ReadonlyMap<string, AgentAdapter>;
        /** The whole environment the agents' programs get: nothing else of this process reaches them. */
        env: Readonly<Record<string, string>>;
        /** Where bots are brought over from; without it, the engine doesn't look anywhere. */
        importFrom?: ImportFrom;
      }
    | {
        /** Only the utility process shipped with the app. */
        bundledEngine?: true;
        /** The loopback port it listens on. */
        port: number;
        /** The owner's secret the host gave this start of it. */
        ownerSecret: string;
        /** The id it said it has: a welcome from any other engine is refused. */
        engineId: string;
        /** The engine it was copied from, for one that came from another Mac. */
        copiedFrom?: string;
        /** The client's socket to it closed: the client dials nothing more by itself. */
        dropped(): void;
        /** A window's Try again: the host brings the client back, starting the engine if it is down. */
        retry?(): void;
      };
};

/** A runtime on the engine: its client, and a session of the engine for each viewer. */
export type EngineHostRuntime = {
  /**
   * On this Mac's background engine (`this-mac.ts`): the engine it is for, once known, the device
   * this app is there, and what this Mac is called, before that engine has answered too. Absent on
   * the app's own engine, whose owner the client is.
   */
  joined?: { readonly engineId: string | null; device(): string | null; computer(): string };
  google?: ReturnType<typeof googleHost>;
  /** For an engine that was copied from another Mac with the app: the id of the first one. */
  copiedFrom?: string;
  client: HostClient & Pick<EngineClient, "handlingEvent">;
  info: HostInfo;
  policy: BridgePolicy;
  /**
   * `recovery`: the window's starts of bringing bots over whose answer never came, which the host
   * keeps for its outermost record of the window; a runtime given none makes the window's own.
   */
  session(policy: BridgePolicy, recovery?: StartRecovery): BridgeSession;
  /**
   * A file a bot handed over in a task the client follows, for a save: its name as the
   * conversation shows it, its size as the engine gave it and its bytes a piece at a time, read
   * only from the engine `stamp` names (`handedForSave`).
   */
  handedFile(
    stamp: GatewayStamp,
    taskId: string,
    fileId: string,
  ): { name: string; size: number; pieces(): AsyncGenerator<Uint8Array> };
  /** The same for a file of a bot's folder, as it is there now (`workFileForSave`). */
  workFile(stamp: GatewayStamp, file: WorkFilePlace): ReturnType<typeof workFileForSave>;
  /**
   * The engine listens again, after its process restarted: the client goes there now, with the
   * secret of its new start, and is let in only by that engine. Rejects when another engine
   * answers, the engine refuses it, or the socket goes first (it closes, or the engine stays
   * silent): the client is let go for the first two, and at start; brought back to its engine, a
   * socket that went first leaves it waiting, with what it holds, as a drop does.
   */
  reattach(engine: { port: number; ownerSecret: string; engineId: string }): Promise<void>;
  /**
   * The engine is down: the client lets go and dials nothing until `reattach`. `diskFull`: for want
   * of room (`ConnectionState.diskFull`).
   */
  detach(diskFull?: boolean): void;
  /** Stops the client, and closes the engine when it runs in this process. */
  stop(): Promise<void>;
};
