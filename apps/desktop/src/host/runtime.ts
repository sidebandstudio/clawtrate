// The part of every Node host that is the same in Electron and the web host:
// one core client, the device's data directory, and development gateway detection.

import {
  AttachmentStore,
  ClawtrateClient,
  defaultApprovalInstructions,
  type ApprovalInstructions,
  type BridgePolicy,
  type BridgeSession,
  type ClientOptions,
  type GatewayStamp,
  type HostInfo,
  type ThisMacHost,
} from "@clawtrate/core";

/** Where the computer node's own key is kept: a credential key, so secure storage seals it. */
export const THIS_MAC_NODE_KEY = `deviceToken:${encodeURIComponent("this-mac")}:node:key`;
import { createNodeHost, storedKeySigner, type SecretBox } from "@clawtrate/core/node";
import type { AgentAdapter } from "@clawtrate/agents";
import type { ImportFrom } from "@clawtrate/engine";
import type { EngineClient, HostClient } from "@clawtrate/engine-client";
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { provenEndpoint } from "../../../../tools/dev-gateway/src/endpoint.ts";
import {
  isNamedInstancePort,
  runDirFor,
  validateInstanceName,
} from "../../../../tools/dev-gateway/src/instance.ts";
import type { Identify } from "../../../../tools/dev-gateway/src/state-guard.ts";

export { selectInstance } from "../../../../tools/dev-gateway/src/instance.ts";

export type DevGatewayConnection = {
  url: string;
  token: string;
  /** The dev-gateway instance; null is the default instance. */
  instance: string | null;
};

/** This checkout's run folder for an instance, where `pnpm dev-gateway start` writes its files. */
export function devRunDir(repoRoot: string, instance: string | null = null): string {
  return runDirFor(instance, join(repoRoot, "tools/dev-gateway/.run"));
}

/**
 * The selected development instance's connection, only when this checkout
 * started that instance and its gateway is running now: the instance's
 * marker, run id, checkout, port and live gateway process must all agree with
 * this checkout's run and connection files (`provenEndpoint`). Anything stale,
 * incomplete, linked or mismatched gives null.
 */
export function readDevConnection(
  repoRoot: string,
  options: { instance?: string | null; home?: string; identify?: Identify } = {},
): DevGatewayConnection | null {
  // The name is validated before any path is built from it.
  const instance = options.instance == null ? null : validateInstanceName(options.instance);
  let checkout: string;
  try {
    checkout = realpathSync(repoRoot);
  } catch {
    return null;
  }
  const proof = provenEndpoint({
    instance,
    home: options.home ?? homedir(),
    runDir: devRunDir(repoRoot, instance),
    checkout,
    ...(options.identify ? { identify: options.identify } : {}),
  });
  return "refusal" in proof ? null : proof;
}

/**
 * The T3 Code stand-in of the development instance, when it was started with one
 * (`--with-t3-code-sign-in`): only a loopback address on a port of a named instance's own block.
 * Anything else, T3 Code's own port included, is none.
 */
export function devT3CodeAddress(repoRoot: string, instance: string | null): string | undefined {
  if (instance === null) return undefined;
  let text: string;
  try {
    text = readFileSync(join(devRunDir(repoRoot, instance), "t3-code-address"), "utf8").trim();
  } catch {
    return undefined;
  }
  const port = /^http:\/\/127\.0\.0\.1:(\d+)\/mcp$/.exec(text)?.[1];
  return port !== undefined && isNamedInstancePort(Number(port)) ? text : undefined;
}

/** The approve command to show. Only the development gateway gets the dev tooling's command. */
export function approvalInstructionsFor(
  devGateway: DevGatewayConnection | null,
): (gatewayUrl: string, requestId: string) => ApprovalInstructions {
  return (gatewayUrl, requestId) =>
    devGateway && gatewayUrl === devGateway.url
      ? {
          command:
            devGateway.instance === null
              ? "pnpm dev-gateway approve"
              : `pnpm dev-gateway approve --instance ${devGateway.instance}`,
          note: null,
        }
      : defaultApprovalInstructions(gatewayUrl, requestId);
}

export type HostRuntime = {
  client: ClawtrateClient;
  info: HostInfo;
  policy: BridgePolicy;
  /** Where a host with secure storage keeps this device's credentials; absent without it. */
  credentialStatus?: () => Promise<"secure" | "cleanup-pending" | "session" | "locked">;
  /**
   * Whether a pasted setup code can pair this device (F-508): it keeps the paired device's token
   * in secure storage and allows writes, which core checks again before it will pair with a code.
   */
  takesSetupCodes?: boolean;
};

export type EngineRuntimeOptions = {
  kind: HostInfo["kind"];
  displayName: string;
  /** The version the app runs (`app.getVersion()` in the desktop app), as the host info says it. */
  version: string;
  /**
   * Runs the engine in this process instead of connecting to a gateway, or connects to one the
   * host started in a process of its own and that already listens.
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
        /** The loopback port it listens on. */
        port: number;
        /** The owner's secret the host gave this start of it. */
        ownerSecret: string;
        /** The id it said it has: a welcome from any other engine is refused. */
        engineId: string;
        /** The client's socket to it closed: the client dials nothing more by itself. */
        dropped(): void;
        /** A window's Try again: the host brings the client back, starting the engine if it is down. */
        retry?(): void;
      };
};

/** A runtime on the engine: its client, and a session of the engine for each viewer. */
export type EngineHostRuntime = {
  client: HostClient & Pick<EngineClient, "handlingEvent">;
  info: HostInfo;
  policy: BridgePolicy;
  session(policy: BridgePolicy): BridgeSession;
  /**
   * A file a bot handed over in a task the client follows, for a save: its size as the engine gave
   * it and its bytes a piece at a time, read only from the engine `stamp` names (`handedForSave`).
   */
  handedFile(
    stamp: GatewayStamp,
    taskId: string,
    fileId: string,
  ): { size: number; pieces(): AsyncGenerator<Uint8Array> };
  /**
   * The engine listens again, after its process restarted: the client goes there now, with the
   * secret of its new start, and is let in only by that engine. Rejects when another engine
   * answers, the engine refuses it, or the socket goes first (it closes, or the engine stays
   * silent): the client is let go for the first two, and at start; brought back to its engine, a
   * socket that went first leaves it waiting, with what it holds, as a drop does.
   */
  reattach(engine: { port: number; ownerSecret: string; engineId: string }): Promise<void>;
  /** The engine is down: the client lets go and dials nothing until `reattach`. */
  detach(): void;
  /** Stops the client, and closes the engine when it runs in this process. */
  stop(): Promise<void>;
};

export class SavedGatewayRefusedError extends Error {
  constructor(url: string) {
    super(
      `This host only connects to the development gateway, but its data directory remembers ${url}. ` +
        "Use a separate --data-dir for the development gateway, or start with an access token.",
    );
    this.name = "SavedGatewayRefusedError";
  }
}

/**
 * Whether a host asks the gateway's account finder (`found-accounts.ts`), which runs the agent
 * tools of the computer the gateway runs on. A development build's gateways, any of them, run on
 * the developer's own computer: only the packaged app asks by itself, and a development build or
 * the web host asks only when run with CLAWTRATE_DEV_FINDER=1, as the hosted end-to-end check on
 * a discarded runner is.
 */
export function asksAccountFinder(packaged: boolean, env: NodeJS.ProcessEnv): boolean {
  return packaged || env.CLAWTRATE_DEV_FINDER === "1";
}

type GatewayRuntimeOptions = {
  kind: HostInfo["kind"];
  displayName: string;
  /** The version the app runs (`app.getVersion()` in the desktop app), as the host info says it. */
  version: string;
  dataDir: string;
  devGateway: DevGatewayConnection | null;
  /** Connect to the development gateway at startup when nothing else is saved. */
  autoConnectDev?: boolean;
  /**
   * Only ever connect to the development gateway. Saved, typed and retried
   * connections to any other gateway are refused, so token-free hosts cannot
   * resume another gateway.
   */
  devOnly?: boolean;
  /**
   * Proves the development gateway again; usually `readDevConnection` with the
   * same options. Required with a development gateway: its address is opened
   * only while this proof holds, checked by the client before every attempt,
   * including its own retries, so a port another process has taken over after
   * the gateway stopped is never reconnected to.
   */
  recheckDevGateway?: () => DevGatewayConnection | null;
  /**
   * Pin the connection to the read tier: the host asks for `operator.read`
   * alone, never asks for more access, and tells the interface so.
   */
  readOnly?: boolean;
  /** The packaged desktop app (`app.isPackaged`): the only host that asks the finder by itself. */
  packaged?: boolean;
  /** `HostInfo.t3CodeAddress`: where Connect first tries T3 Code. */
  t3CodeAddress?: string | undefined;
  /** A build run from the checkout: T3 Code's own port on this machine is never used, whoever typed it. */
  devBuild?: boolean;
  /** `ClientOptions.catchT3Return`: the browser's return for a gateway on another computer. */
  catchT3Return?: ClientOptions["catchT3Return"];
  /**
   * The system's secure storage for this device's credentials. Without it they stay
   * in the data folder's files, as before, and the host has no full access.
   */
  secretBox?: SecretBox;
  /**
   * Local connect's proved sockets for a gateway saved with a route
   * (`ClientOptions.localConnect`, `provedRouteFor`): a person's packaged Mac app's only.
   */
  localConnect?: ClientOptions["localConnect"];
  /**
   * Reopen the gateway the data folder remembers (the default). A development
   * build, an automated run and the web host's setup look pass false: they
   * never resume a saved gateway, whatever its address.
   */
  resume?: boolean;
  /** This Mac for the bot (`this-mac.ts`): the desktop app on a Mac gives its helper and its pill. */
  thisMac?: Omit<ThisMacHost, "signer" | "version">;
};

export function startHostRuntime(options: EngineRuntimeOptions): Promise<EngineHostRuntime>;
export function startHostRuntime(options: GatewayRuntimeOptions): Promise<HostRuntime>;
export async function startHostRuntime(
  options: GatewayRuntimeOptions | EngineRuntimeOptions,
): Promise<HostRuntime | EngineHostRuntime> {
  // Loaded only here, so a host that never asks for the engine never loads it.
  if ("engine" in options) return (await import("./engine-runtime.ts")).startEngineRuntime(options);
  if (options.devOnly && !options.devGateway) {
    throw new Error(
      "Development-only mode needs the development gateway. Run `pnpm dev-gateway up`.",
    );
  }
  const dev = options.devGateway;
  if (dev && !options.recheckDevGateway) {
    throw new Error("a development gateway needs a way to prove it again before each connection");
  }
  const devGateway = dev ? { url: dev.url, token: dev.token } : null;
  const stillProven = () => {
    const proof = options.recheckDevGateway!();
    return proof !== null && proof.url === dev!.url && proof.token === dev!.token;
  };
  const host = createNodeHost({
    dataDir: options.dataDir,
    client: {
      displayName: options.displayName,
      version: options.version,
      platform: process.platform,
    },
    approvalInstructions: approvalInstructionsFor(options.devGateway),
    ...(options.secretBox ? { secretBox: options.secretBox } : {}),
    log: (level, message) => {
      if (level !== "debug") console[level === "info" ? "log" : level](`[core] ${message}`);
    },
  });
  // The computer node's own key, apart from the operator's, sealed with the device tokens.
  if (options.thisMac)
    host.thisMac = {
      ...options.thisMac,
      signer: storedKeySigner(host.storage, THIS_MAC_NODE_KEY),
      version: options.version,
    };
  // A first pairing asks for full control once wherever this device's credentials are in secure
  // storage and the host allows writes; there is no switch for it (docs/decisions.md, 2026-11-25).
  const full = !!options.secretBox && !options.readOnly;
  const client = new ClawtrateClient(host, {
    allowGatewayUrl: (url) => {
      if (dev && url === dev.url) return stillProven();
      // Other gateways the user chose deliberately, unless this host is development-only.
      return !options.devOnly;
    },
    ...(options.readOnly ? { readOnly: true } : {}),
    findAccounts: asksAccountFinder(options.packaged === true, process.env),
    ...(options.devBuild ? { devBuild: true } : {}),
    ...(options.catchT3Return ? { catchT3Return: options.catchT3Return } : {}),
    ...(options.t3CodeAddress ? { t3CodeAddress: options.t3CodeAddress } : {}),
    ...(options.localConnect ? { localConnect: options.localConnect } : {}),
    // A task's own model and effort, in its Details (F-045). A change waiting for its turn never
    // holds, delays or reorders a message here.
    taskModelSettings: true,
    taskModelHoldsSends: false,
  });
  const devOnly = options.devOnly ? dev : null;
  if (devOnly) {
    const saved = await client.savedSettings();
    if (saved && saved.url !== devOnly.url) throw new SavedGatewayRefusedError(saved.url);
  }
  await client.start({ resume: options.resume !== false });
  // A session-only start never asks for full control, so it shows no consent line.
  const fullControl = full && (await host.credentialStatus?.()) !== "session";
  // As core checks before it pairs with a setup code: secure storage, on a host that writes.
  const takesSetupCodes = full && (await host.secureCredentials?.().catch(() => false)) === true;
  if (options.autoConnectDev && devGateway && client.state.connection.status === "idle") {
    await client.connect(devGateway);
  }
  return {
    client,
    info: {
      kind: options.kind,
      version: options.version,
      deviceName: options.displayName,
      // How a command reaches that instance on its machine, for the commands the app shows.
      devGateway: dev
        ? {
            url: dev.url,
            cli:
              dev.instance === null
                ? "openclaw --dev"
                : `openclaw --profile clawtrate-dev-${dev.instance}`,
          }
        : null,
      ...(options.readOnly ? { readOnly: true } : {}),
      ...(fullControl ? { fullControl: true } : {}),
      ...(options.t3CodeAddress ? { t3CodeAddress: options.t3CodeAddress } : {}),
    },
    // Files viewers add before sending, held in this process until a message takes them.
    policy: {
      devGateway,
      attachments: new AttachmentStore({ newId: randomUUID }),
    },
    ...(host.credentialStatus ? { credentialStatus: host.credentialStatus } : {}),
    takesSetupCodes,
  };
}
