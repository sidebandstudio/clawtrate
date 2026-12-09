// The engine the "on the engine:" checks run the app on: `pnpm mobile:check` starts it for them
// instead of a development gateway. The real engine in a home of its own, its bots' agent
// scripted, and an owner's secret made for this run alone.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import {
  ScriptedAgent,
  type AgentLook,
  type AgentModel,
  type AgentSession,
  type OpenSessionInput,
} from "../../../packages/agents/src/index.ts";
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

/** The models the agent's program lists: its default can run fast, the other can't. */
export const ENGINE_MODELS: readonly AgentModel[] = [
  {
    id: "garden-large",
    name: "Garden Large",
    isDefault: true,
    efforts: ["low", "medium", "high"],
    defaultEffort: "medium",
    fast: true,
  },
  { id: "garden-small", name: "Garden Small", isDefault: false, efforts: [], fast: false },
];

/** The job of a bot whose sessions say `ENGINE_LONG_REPLY` and report `ENGINE_SKILLS`. */
export const ENGINE_TALKER = "Looks after every bed, and says so at length.";
/** The last words of its reply, which is several screens long. */
export const ENGINE_LONG_END = "That is the last bed of the garden.";
export const ENGINE_LONG_REPLY = [
  ...Array.from(
    { length: 24 },
    (_, bed) =>
      `Bed ${bed + 1}: the soil was dry, so it had a long drink, and the weeds along its edge came out by the roots.`,
  ),
  ENGINE_LONG_END,
].join("\n\n");
/** What its agent's program offers by name: two skills and a command. */
export const ENGINE_SKILLS = [
  { name: "prune", kind: "skill", description: "Cuts back what has overgrown." },
  { name: "seed", kind: "skill", description: "Sows the next row." },
  { name: "review", kind: "command", description: "Reviews the changes." },
] as const;

/**
 * A scripted agent whose program a look finds signed in, with its models. A session of a bot with
 * the talker's job runs the talker's script instead.
 */
class LookedAgent extends ScriptedAgent {
  readonly #talker = new ScriptedAgent({
    turns: [
      [
        { type: "say", pieces: [ENGINE_LONG_REPLY] },
        { type: "commands", commands: ENGINE_SKILLS },
      ],
    ],
  });

  async look(): Promise<AgentLook> {
    return { found: true, signedIn: true, models: ENGINE_MODELS };
  }

  override openSession(input?: OpenSessionInput): Promise<AgentSession> {
    return input?.instructions.includes(ENGINE_TALKER)
      ? this.#talker.openSession(input)
      : super.openSession(input);
  }
}

const WAIT_MS = 15 * 60_000;
/** How long the owner's client may take to be let in. */
const WELCOME_MS = 30_000;
const clock = {
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref()),
};

export async function serveEngine() {
  const home = mkdtempSync(join(tmpdir(), "clawtrate-ios-engine-"));
  const credential = randomBytes(32).toString("base64url");
  const hour = 3_600_000;
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const agent = new LookedAgent({
    clock,
    turns: [
      [
        { type: "say", pieces: ["The beds", " are watered."] },
        // As a program says its limits once a turn tells it: a five-hour and a weekly window.
        {
          type: "limits",
          limits: {
            windows: [
              { id: "five_hour", usedPercent: 42, resetsAt: at(3 * hour) },
              { id: "seven_day", usedPercent: 18, resetsAt: at(4 * 24 * hour) },
            ],
          },
        },
      ],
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

/**
 * Makes a bot for each name on the engine, as its owner, and resolves with their ids in order.
 * Each looks after the garden, unless `job` says otherwise.
 */
export function engineBots(
  url: string,
  credential: string,
  names: readonly string[],
  job?: string,
) {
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
        job: job ?? `${name} looks after the garden.`,
        stamp: { gatewayId, target },
      });
      ids.push(botId);
    }
    return ids;
  });
}

/** Adds a subscription of the bots' agent, at `home`, as the owner does on the computer. */
export function engineSubscription(url: string, credential: string, name: string, home: string) {
  return asOwner(url, credential, (client) =>
    client.command("subscription.add", { agent: "codex", name, home }),
  );
}

/** Writes one of the bot's instruction files, as the owner does in its settings. */
export function engineInstruction(
  url: string,
  credential: string,
  botId: string,
  name: "AGENTS.md" | "SOUL.md",
  content: string,
) {
  return asOwner(url, credential, async (client, session) => {
    const { gatewayId, target } = client.state.connection;
    const stamp = { gatewayId, target };
    const files = await session.apply({ type: "readBotInstructions", botId, stamp });
    const expectedHash = files.find((file) => file.name === name)?.hash ?? null;
    await session.apply({ type: "writeBotInstruction", botId, name, content, expectedHash, stamp });
  });
}

/** Puts a skill in the bot's own folder, whose text its card then shows. */
export function engineSkill(
  url: string,
  credential: string,
  botId: string,
  name: string,
  text: string,
) {
  return asOwner(url, credential, (client) =>
    client.call("bot.file.write", { botId, name: `skills/${name}/SKILL.md`, text, hash: null }),
  );
}

/** Starts a task for the bot with its first message, as the owner, and resolves with its key. */
export function engineTask(url: string, credential: string, botId: string, text: string) {
  return asOwner(url, credential, async (_client, session) => {
    const { key } = await session.apply({ type: "createTask", botId, text, label: null });
    return key;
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

/** A link to the engine whose code it never made, so it refuses it. */
export const refusedLink = (url: string): string =>
  pairLink(new URL(url).host, "ABCDEFGHIJKLMNOPQRST");

/** Removes every device the engine let in, as its owner does on the computer. */
export function revokeDevices(url: string, credential: string): Promise<number> {
  return asOwner(url, credential, async (client) => {
    const devices = (await client.read("devices.list", {})) as { id: string }[];
    for (const { id } of devices) await client.call("device.revoke", { deviceId: id });
    return devices.length;
  });
}
