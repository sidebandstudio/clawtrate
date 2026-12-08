// The engine the "on the engine:" checks run the app on: `pnpm mobile:check` starts it for them
// instead of a development gateway. The real engine in a home of its own, its bots' agent
// scripted, and an owner's secret made for this run alone.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { ScriptedAgent } from "../../../packages/agents/src/index.ts";
import type { BridgeSession } from "@clawtrate/core";
import {
  createEngineClient,
  createEngineSession,
  type EngineClient,
  type EngineSocket,
} from "../../../packages/engine-client/src/index.ts";
import { startEngine } from "../../../packages/engine/src/index.ts";
import { pairLink } from "../../../packages/engine/src/serve.ts";

/** The name the test engine gives its computer, as the phone shows it. */
export const ENGINE_COMPUTER = "Garden Mac";
/** What a bot says to the first message of a chat. */
export const ENGINE_REPLY = "The beds are watered.";
/** What it starts to say to the second, before it waits until it is stopped. */
export const ENGINE_WORKING = "Checking the next bed";

const WAIT_MS = 15 * 60_000;
/** How long the owner's client may take to be let in. */
const WELCOME_MS = 30_000;
const clock = {
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref()),
};

export async function serveEngine() {
  const home = mkdtempSync(join(tmpdir(), "clawtrate-ios-engine-"));
  const credential = randomBytes(32).toString("base64url");
  const agent = new ScriptedAgent({
    clock,
    turns: [
      [{ type: "say", pieces: ["The beds", " are watered."] }],
      [
        { type: "say", pieces: [ENGINE_WORKING] },
        { type: "pause", ms: WAIT_MS },
      ],
    ],
  });
  try {
    const engine = await startEngine({
      home: join(home, "engine"),
      ownerSecret: credential,
      agents: new Map([["codex", agent]]),
      env: {},
      computer: { host: ENGINE_COMPUTER, os: "macOS 27.0", arch: "arm64" },
    });
    return {
      url: `ws://127.0.0.1:${engine.port}/ws`,
      credential,
      close: async () => {
        await engine.close();
        rmSync(home, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
}

/** Runs `work` as the engine's owner, once let in, and lets go after. */
async function asOwner<T>(
  url: string,
  credential: string,
  work: (client: EngineClient, session: BridgeSession) => Promise<T>,
): Promise<T> {
  const client = createEngineClient({
    credential,
    open: (address) => new WebSocket(address) as unknown as EngineSocket,
  });
  const session = createEngineSession(client);
  try {
    await client.connect({ url });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        stop();
        reject(
          new Error(`The engine at ${url} didn't let its owner in within ${WELCOME_MS / 1000} s.`),
        );
      }, WELCOME_MS);
      const check = () => {
        const { status, error } = client.state.connection;
        if (status !== "connected" && status !== "error") return;
        clearTimeout(timer);
        stop();
        if (status === "connected") resolve();
        else reject(new Error(`The engine refused its owner: ${error?.message ?? "no reason"}`));
      };
      const stop = client.store.subscribe(check);
      check();
    });
    return await work(client, session);
  } finally {
    session.dispose();
    client.stop();
  }
}

/** Makes a bot for each name on the engine, as its owner, and resolves with their ids in order. */
export function engineBots(url: string, credential: string, names: readonly string[]) {
  return asOwner(url, credential, async (client, session) => {
    const ids: string[] = [];
    for (const name of names) {
      const { gatewayId, target } = client.state.connection;
      const { botId } = await session.apply({
        type: "createBot",
        name,
        avatar: null,
        account: null,
        provider: "codex",
        model: "",
        effort: null,
        job: `${name} looks after the garden.`,
        stamp: { gatewayId, target },
      });
      ids.push(botId);
    }
    return ids;
  });
}

/** The link the computer's Clawtrate shows for a new code, made as the owner makes one. */
export function engineLink(url: string, credential: string): Promise<string> {
  const host = new URL(url).host;
  return asOwner(url, credential, async (client) => {
    const { code } = (await client.call("device.code.create", { host })) as { code: string };
    return pairLink(host, code);
  });
}

/** Removes every device the engine let in, as its owner does on the computer. */
export function revokeDevices(url: string, credential: string): Promise<number> {
  return asOwner(url, credential, async (client) => {
    const devices = (await client.read("devices.list", {})) as { id: string }[];
    for (const { id } of devices) await client.call("device.revoke", { deviceId: id });
    return devices.length;
  });
}
