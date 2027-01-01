// An engine of its own for the account checks, started in this process as the desktop app starts
// its engine (`startEngine`, with sign-ins allowed), and the app's host on it in one of two ways:
// as the owner, the desktop app on this computer; or paired by a setup code, as an app on another
// computer, whose sign-ins go by code. Its two agents are scripted: each keeps the sessions it
// opened, with the folder each was given (a named subscription's own; none for the default), and
// says one line a turn. Their programs are files on the engine's PATH that nothing runs. Claude
// Code's sign-in by code is a stand-in that prints a made-up address and takes what is written to
// it; Codex's device way answers a made-up page and code. A sign-in on this computer opens nothing:
// where a check allows one (`signInHere`), a stand-in is kept until the check ends it. Nothing here
// is real or reaches outside.
// The engine holds its record alone while it runs: `record` reads it once `close` has stopped it.
// A check can have a turn play a script of its own, by its text (`plays`), such as a call of one
// of the engine's tools over the tool server it gave the session; every other turn says `REPLY`.

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Page } from "@playwright/test";
import { sealedComputerStore, withOtherComputer } from "../apps/desktop/src/host/other-computer.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import {
  CLAUDE_HOME_VARIABLE,
  CLAUDE_SIGN_IN,
  CLAUDE_SIGN_IN_AWAY,
  CODEX_HOME_VARIABLE,
  CODEX_SIGN_IN,
  programOnPath,
  ScriptedAgent,
  SIGN_IN_BROWSER,
  type AgentAdapter,
  type AgentModel,
  type ScriptStep,
} from "../packages/agents/src/index.ts";
import {
  createEngineClient,
  engineLink,
  type EngineClient,
  type EngineSocket,
} from "../packages/engine-client/src/index.ts";
import { startEngine, type AwayChild, type SetUpEnd } from "../packages/engine/src/index.ts";
import type { ComputerHost } from "../packages/engine/src/computer.ts";
import type { T3CodeReach } from "../packages/engine/src/tools/t3code.ts";
import type { StartUpdate } from "../packages/engine/src/update-calls.ts";
import type { ChatServiceConfig } from "../packages/engine/src/chat/service-config.ts";
import type { GoogleOptions } from "../packages/engine/src/connections/accounts.ts";
import { AGENTS } from "../packages/engine/src/wire/frames.ts";
import { freePort } from "../packages/engine/test/ports.ts";
import { lookingAgents } from "./machine-box.ts";

// Made up: no sign-in page, code or account is real.
export const SIGN_IN_ADDRESS = "https://claude.ai/oauth/authorize?code=true&state=made-up-e2e-4c1d";
export const PASTED = "made-up-e2e-pasted-code-7b31#state-9e";
export const DEVICE_PAGE = "https://auth.example.com/codex/device-made-up-e2e";
export const SHORT_CODE = "MADE-UP-E2E-5K2";
/** What every scripted turn says. */
export const REPLY = "Hello from the accounts check.";
/** The computer the engine says it runs on. */
export const COMPUTER = "studio";

const SECRET = "owner-secret-e2e-accounts-made-up-8f2a";
type Agent = "claude" | "codex";

/** A session an agent opened: which agent, and the folder its program was given. */
export type Opened = { agent: string; home: string | undefined };
/** A sign-in the engine asked an agent for: which agent, on which folder, and whether by code. */
export type SignInAsked = { agent: string; home: string | undefined; away: boolean };
/** What a session was opened with: the folder it works in and the text its agent was told. */
export type SessionGiven = { agent: string; cwd: string; instructions: string };
/** A turn as the agent was given it: the person's words and the engine's note ahead of them. */
export type TurnGiven = { agent: string; text: string; context: string | undefined };
/** A sign-in on this computer: what it was started with, and how the check ends it. */
export type SignInHere = {
  command: string;
  args: readonly string[];
  /** The engine ended it, as Stop does. */
  stopped: boolean;
  /** The person signs in to `agent` (or the named subscription it was for) on its page, and its program ends. */
  finish(agent: Agent): void;
  /** The installer of `agent` ends, and its program is on the computer from then on. */
  installed(agent: Agent): void;
};
/**
 * The script a turn plays instead of saying `REPLY`, by its text and the engine's note ahead of it;
 * undefined for the usual one.
 */
export type Play = (text: string, context?: string) => ScriptStep[] | undefined;

/**
 * `models` lets a check list models for each agent. Each agent uses its default otherwise.
 * `google` supplies the engine's stand-in for Google sign-in and Gmail, and `chat` the one for the
 * service behind Slack and Discord, with agents that can be held to only answering. `signInHere` lets a
 * sign-in on this computer start, by a stand-in; without it, one that tries to throws.
 * `namedSignedIn`: whether a named subscription's folder is found signed in before the check signs
 * it in; it is unless false. `notHere`: agents whose program isn't on the computer until an install
 * ends (`SignInHere.installed`); the installer is made up, and nothing runs it. `update` stands in
 * for the program that updates the engine, `mac` for the Mac its bots may use, and
 * `t3Code` for T3 Code there.
 */
export async function startAccountsEngine(
  signedIn: Record<Agent, boolean>,
  {
    models = {},
    google,
    chat,
    signInHere = false,
    namedSignedIn = true,
    notHere = [],
    update,
    mac,
    t3Code,
  }: {
    models?: Partial<Record<Agent, readonly AgentModel[]>>;
    google?: GoogleOptions;
    chat?: ChatServiceConfig;
    signInHere?: boolean;
    namedSignedIn?: boolean;
    notHere?: readonly Agent[];
    update?: StartUpdate;
    mac?: ComputerHost;
    t3Code?: T3CodeReach;
  } = {},
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "accounts-engine-")));
  const home = join(dir, "engine");
  const path = join(dir, "path");
  mkdirSync(path);
  for (const program of ["claude", "codex"]) {
    writeFileSync(join(path, program), "#!/bin/sh\nexit 3\n");
    chmodSync(join(path, program), 0o755);
  }
  const signed = { ...signedIn };
  /** The named subscriptions' folders the check has signed in. */
  const namedIn = new Set<string>();
  const missing = new Set<string>(notHere);
  const opened: Opened[] = [];
  const asked: SignInAsked[] = [];
  const sessions: SessionGiven[] = [];
  const turns: TurnGiven[] = [];
  const plays: Play[] = [];
  /** Each sign-in started on this computer, in order. */
  const here: SignInHere[] = [];
  /** What was written to each of Claude Code's sign-ins by code, in order. */
  const written: string[] = [];
  /** Whether Claude Code's sign-in takes the code it is given, or refuses it. */
  const paste = { takes: true };
  let device: ((end: "completed" | "expired" | "failed") => void) | null = null;

  const adapterFor = (kind: string): AgentAdapter => ({
    kind: "scripted",
    capabilities: () => ({
      ...new ScriptedAgent({ turns: [] }).capabilities(),
      ...(chat && { answersOnly: true as const }),
    }),
    // A named subscription's folder is signed in, unless `namedSignedIn` is false until the check
    // signs it in; the default is as the check says.
    look: async (input) =>
      missing.has(kind)
        ? { found: false }
        : {
            found: true,
            signedIn:
              input.home !== undefined
                ? namedSignedIn || namedIn.has(input.home)
                : signed[kind as Agent] === true,
            ...(models[kind as Agent] ? { models: models[kind as Agent] } : {}),
          },
    async signInLaunch(input) {
      asked.push({ agent: kind, home: input.home, away: input.away === true });
      const command = await programOnPath(kind, input.env);
      if (command === undefined) return undefined;
      // A named subscription's folder, as the agents' own launches give it.
      const variable = kind === "claude" ? CLAUDE_HOME_VARIABLE : CODEX_HOME_VARIABLE;
      const env = { ...input.env, ...(input.home !== undefined && { [variable]: input.home }) };
      if (input.away !== true) {
        const args = kind === "claude" ? CLAUDE_SIGN_IN : CODEX_SIGN_IN;
        return { command, args, cwd: input.cwd, env };
      }
      const away = { ...env, BROWSER: SIGN_IN_BROWSER };
      return { command, args: CLAUDE_SIGN_IN_AWAY, cwd: input.cwd, env: away };
    },
    // Codex signs in from another computer the device way.
    ...(kind === "codex"
      ? {
          async deviceSignIn(input) {
            asked.push({ agent: kind, home: input.home, away: true });
            const ended = new Promise<"completed" | "expired" | "failed">(
              (resolve) => (device = resolve),
            );
            const stop = async () => device?.("failed");
            const exited = ended.then(() => {});
            return { started: { url: DEVICE_PAGE, code: SHORT_CODE, ended, stop, exited } };
          },
        }
      : {}),
    async openSession(input) {
      opened.push({ agent: kind, home: input.home });
      sessions.push({ agent: kind, cwd: input.cwd, instructions: input.instructions });
      const script: ScriptStep[][] = [[{ type: "say" as const, pieces: [REPLY] }]];
      const session = await new ScriptedAgent({ turns: script }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          turns.push({ agent: kind, text: turn.text, context: turn.context });
          // The script this turn plays is the last one ready; a check's own takes its place.
          const played = plays
            .map((play) => play(turn.text, turn.context))
            .find((steps) => steps !== undefined);
          if (played !== undefined) script[script.length - 1] = played;
          script.push([{ type: "say", pieces: [REPLY] }]);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  });

  /** Claude Code's sign-in by code: it prints its address, and ends once a code is written. */
  const startAway = (_launch: unknown, pick: (line: string) => string | undefined): AwayChild => {
    let ended!: (end: SetUpEnd) => void;
    const exited = new Promise<SetUpEnd>((resolve) => (ended = resolve));
    let took = false;
    return {
      exited,
      end: async () => ended({ code: null, signal: "SIGTERM", started: true }),
      address: Promise.resolve(pick(SIGN_IN_ADDRESS)),
      write(text) {
        // Every write is kept, a second one too: the check sees it, though it goes nowhere.
        written.push(text);
        if (took) return false;
        took = true;
        // As the program does: a code it takes signs it in, then it ends.
        if (paste.takes) signed.claude = true;
        queueMicrotask(() => ended({ code: paste.takes ? 0 : 1, signal: null, started: true }));
        return true;
      },
    };
  };

  /** A sign-in on this computer: nothing opens, and it ends when the check or the engine says. */
  const startHere = ({ command, args }: { command: string; args: readonly string[] }) => {
    if (!signInHere) throw new Error("nothing is installed or signed in here");
    // The folder its launch was asked for, just before it starts: a named one's, or none.
    const folder = asked.at(-1)?.home;
    let ended!: (end: SetUpEnd) => void;
    const exited = new Promise<SetUpEnd>((resolve) => (ended = resolve));
    const kept: SignInHere = {
      command,
      args,
      stopped: false,
      finish(agent) {
        if (folder === undefined) signed[agent] = true;
        else namedIn.add(folder);
        ended({ code: 0, signal: null, started: true });
      },
      installed(agent) {
        missing.delete(agent);
        ended({ code: 0, signal: null, started: true });
      },
    };
    here.push(kept);
    return {
      exited,
      end: async () => {
        kept.stopped = true;
        ended({ code: null, signal: "SIGTERM", started: true });
      },
    };
  };

  const stops: (() => Promise<unknown>)[] = [];
  let closed: Promise<void> | null = null;
  const close = () =>
    (closed ??= (async () => {
      for (const each of stops) await each().catch(() => {});
    })());
  const remove = async () => {
    await close();
    rmSync(dir, { recursive: true, force: true });
  };

  try {
    const started = {
      home,
      ownerSecret: SECRET,
      agents: new Map(AGENTS.map((kind) => [kind, adapterFor(kind)])),
      env: { PATH: path },
      // `restart` takes it again: no other test's server is given it meanwhile.
      port: await freePort(),
      ...(google && { google }),
      ...(chat && { chat }),
      ...(update && { update }),
      ...(mac && { computerHost: mac }),
      ...(t3Code && { t3Code }),
      // As a background engine on a Mac: a paired app may allow its use too.
      ...(mac?.installation && { control: { platform: "darwin" as const } }),
      computer: { host: COMPUTER, os: "macOS 26.1", arch: "arm64" },
      setUp: {
        start: startHere,
        startAway,
        platform: "darwin",
        home: join(dir, "person"),
        canRun: () => true,
        // Never fetched from an agent's maker.
        fetch: async () => ({
          ...{ status: 200, location: null, close() {} },
          body: (async function* () {
            yield new TextEncoder().encode("#!/bin/sh\nexit 3\n");
          })(),
        }),
      },
    } satisfies Parameters<typeof startEngine>[0];
    let engine = await startEngine(started);
    stops.push(() => engine.close());
    // The apps opened as the owner: like the desktop's, their host never dials a restarted engine
    // by itself.
    const owned: EngineHostRuntime[] = [];
    // The last shell the owner was sent: its sequence is what the owner has reviewed.
    let shellSequence = 0;
    const open = (url: string) => {
      const socket = new WebSocket(url);
      socket.addEventListener("message", ({ data }) => {
        const frame = JSON.parse(String(data)) as { t?: unknown; sequence?: unknown };
        if (frame.t === "shell" && typeof frame.sequence === "number")
          shellSequence = frame.sequence;
      });
      return socket as unknown as EngineSocket;
    };
    const owner = createEngineClient({ credential: SECRET, open });
    stops.unshift(async () => owner.stop());
    await owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
    // A write goes only on a connection the engine has let in: wait for its welcome.
    for (const deadline = Date.now() + 20_000; owner.state.connection.status !== "connected";) {
      if (Date.now() > deadline) throw new Error("the engine never let its owner in");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const address = { port: engine.port, ownerSecret: SECRET, engineId: engine.engineId };
    /** The owner's host, once `openAsOwner` started it. */
    let ownerHost: EngineHostRuntime | null = null;

    /** Serves the built renderer to `page` from a host on `runtime`, and opens it. */
    const serve = async (page: Page, runtime: Parameters<typeof startWebHost>[0]["runtime"]) => {
      // A page the app opens goes nowhere: what it would have opened is kept.
      await page.addInitScript(() => {
        const kept: string[] = [];
        Object.assign(window, { openedPages: kept });
        window.open = (url?: string | URL) => {
          kept.push(String(url));
          return null;
        };
      });
      const token = createAccessToken();
      const host = startWebHost({
        runtime,
        staticDir: process.env.CLAWTRATE_E2E_STATIC!,
        host: "127.0.0.1",
        port: 0,
        accessToken: token,
      });
      stops.unshift(() => host.close());
      await new Promise((listening) => host.server.once("listening", listening));
      const { port } = host.server.address() as AddressInfo;
      const url = `http://127.0.0.1:${port}/?token=${token}`;
      await page.goto(url);
      return url;
    };

    return {
      home,
      owner: owner as EngineClient,
      /** The sequence of the last shell the owner was sent, as a grant's `reviewed`. */
      shellSequence: () => shellSequence,
      signed,
      /** The named subscriptions' folders found signed in, where `namedSignedIn` is false. */
      namedIn,
      opened,
      asked,
      /** Each session opened, as it was given, in order. */
      sessions,
      /** Each turn started, as it was given, in order. */
      turns,
      /** A check's own scripts, tried in order on each turn's text. */
      plays,
      written,
      paste,
      here,
      /** Ends Codex's device-way sign-in as its program says it ended. */
      endDevice(end: "completed" | "expired" | "failed") {
        if (end === "completed") signed.codex = true;
        device?.(end);
      },
      /** The pages the app opened, in order. */
      openedPages: (page: Page) =>
        page.evaluate(() => (window as unknown as { openedPages: string[] }).openedPages),

      /** The desktop app on this engine, as its owner; the host's startup link. */
      async openAsOwner(page: Page, { ownMac = false } = {}) {
        const runtime = (await startHostRuntime({
          kind: "web",
          displayName: "Clawtrate Web",
          version: "0.2.0",
          engine: { ...address, dropped: () => {} },
        })) as EngineHostRuntime;
        ownerHost = runtime;
        stops.unshift(() => runtime.stop());
        owned.push(runtime);
        return serve(
          page,
          ownMac ? { ...runtime, info: { ...runtime.info, kind: "desktop" as const } } : runtime,
        );
      },
      /** The owner's host, once `openAsOwner` started it. */
      ownerHost: () => ownerHost!,

      /** Where this engine listens, for the owner's host of another check engine to attach to. */
      address,
      /**
       * Drops the owner's host's connection and dials again: this engine, the same one, or the
       * one at `to`, another engine.
       */
      async reconnect(to: typeof address = address) {
        if (!ownerHost) throw new Error("no owner's host to reconnect");
        ownerHost.detach();
        await ownerHost.reattach(to);
      },
      /** Drops the owner's host's connection to this engine, and leaves it down until `redial`. */
      drop() {
        if (!ownerHost) throw new Error("no owner's host to drop");
        (ownerHost.client as EngineClient).pause();
      },
      /**
       * Drops the owner's host's connection to this engine and dials it again, as a client that
       * reconnects by itself does (the app's own engine's): the same engine on the same target,
       * newly connected.
       */
      redial() {
        if (!ownerHost) throw new Error("no owner's host to redial");
        const client = ownerHost.client as EngineClient;
        client.pause();
        client.retry();
      },

      /**
       * An app on another computer, with an engine of its own there, paired with this one by a
       * setup code its owner made, as Connect does with a pasted code. Every frame it sends this
       * engine is kept. `call` asks this engine something as that app's own device.
       */
      async openPaired(page: Page) {
        const frames: string[] = [];
        const local = (await startHostRuntime({
          kind: "web",
          displayName: "Clawtrate Web",
          version: "0.2.0",
          engine: { home: join(dir, "here"), agents: lookingAgents(), env: {} },
        })) as EngineHostRuntime;
        stops.unshift(() => local.stop());
        const computers = await withOtherComputer({
          local,
          store: sealedComputerStore(join(dir, "other"), null),
          open(url) {
            const socket = new WebSocket(url);
            if (url.includes(`:${engine.port}/`)) {
              const send = socket.send.bind(socket);
              socket.send = ((data: string) => {
                frames.push(data);
                send(data);
              }) as typeof socket.send;
            }
            return socket as unknown as EngineSocket;
          },
          deviceName: "Clawtrate e2e",
        });
        stops.unshift(() => computers.stop());
        const { code } = (await owner.call("device.code.create", {})) as { code: string };
        const joined = await computers.connect(engineLink(`127.0.0.1:${engine.port}`, code));
        if (joined.kind !== "connected") throw new Error(`pairing ended ${joined.kind}`);
        const url = await serve(page, computers);
        const call = (kind: string) => computers.devicesOn()!.client.call(kind, {});
        return { url, frames, call };
      },

      close,
      remove,
      /**
       * Stops the engine alone, while the apps on it stay open, and starts it again on the same
       * home and port. The owner's apps are then brought back to it, as the desktop app does when
       * its engine's process listens again.
       */
      async restart() {
        await engine.close();
        engine = await startEngine(started);
        const { port, engineId } = engine;
        for (const runtime of owned)
          await runtime.reattach({ port, ownerSecret: SECRET, engineId });
      },
      /** Rows of the engine's record, read once `close` has stopped it. */
      record(sql: string, ...params: (string | number | null)[]) {
        const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
        try {
          return db
            .prepare(sql)
            .all(...params)
            .map((row) => ({ ...row }));
        } finally {
          db.close();
        }
      },
    };
  } catch (error) {
    await remove();
    throw error;
  }
}
