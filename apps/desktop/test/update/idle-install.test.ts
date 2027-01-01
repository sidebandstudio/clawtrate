// A downloaded update installs by itself while the Mac is idle (#4317): only when every condition
// holds, by Restart to Update's own path with no dialog, and never twice for a version that failed.
import { ENGINE_AWAY, type Task } from "@clawtrate/core";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  bot,
  engine as scriptedEngine,
  peer,
  until,
} from "../../../../packages/engine-client/test/engine.ts";
import { RUNS_PAUSED_MS } from "../../../../packages/engine/src/start.ts";
import {
  pausedAndRead,
  quitAsker,
  restartQuestion,
  stoppedBotIds,
  updateRestartQuestion,
} from "../../src/main/menu-bar.ts";
import { cameBackClosed, closedForUpdate, opensWindow } from "../../src/main/login-item.ts";
import { asksForPassword } from "../../src/main/mac-install.ts";
import { createSendsGoing } from "../../src/main/sends-going.ts";
import {
  IDLE_INSTALL_AFTER_MS,
  idleInstallHold,
  idleInstallQuit,
  restartHeld,
  type IdleFacts,
  LEFT_WORDS_MS,
} from "../../src/main/update/idle-install.ts";
import type { UpdateInstaller } from "../../src/main/update/install.ts";
import { createUpdatePreferenceStore } from "../../src/main/update/preferences.ts";
import { DesktopUpdateService } from "../../src/main/update/service.ts";
import { bytes, feedFor, feedServer, json, payload, tempDir, type FeedServer } from "./harness.ts";

const NOW = 1_000_000_000;

function task(status: Task["status"], extra: Partial<Task> = {}): Task {
  return { key: "t1", botId: "fern", sessionId: "t1", status, ...extra } as Task;
}

/** This Mac's engine with these tasks and nothing else under way. */
function engine(tasks: Task[] = [], extra: Partial<NonNullable<IdleFacts["engine"]>> = {}) {
  return {
    connection: { status: "connected", gatewayId: "here" },
    bots: [{ id: "fern", name: "Fern" }],
    tasksByBot: { fern: tasks },
    engineAgents: [{ agent: "claude", installing: false, signingIn: false }],
    accounts: { accounts: [] },
    ...extra,
  } as unknown as NonNullable<IdleFacts["engine"]>;
}

/** An approval that holds a run still going. */
const live = {
  requestId: "turn-2:a1",
  kind: "approval" as const,
  prompt: "Run it?",
  createdAt: 1,
  live: true as const,
};

/** Every condition holding: a question left by a run that has ended holds nothing. */
const idle = (): IdleFacts => ({
  away: true,
  idleMs: IDLE_INSTALL_AFTER_MS,
  engine: engine([
    task("waiting", {
      waitingFor: "question",
      asking: { requestId: "turn-1:q1", kind: "question", prompt: "Which?", createdAt: 1 },
    }),
  ]),
  unsent: false,
  sending: false,
  devices: [{ id: "phone", activeAt: NOW - IDLE_INSTALL_AFTER_MS }, { id: "tablet" }],
  asksPassword: false,
  now: NOW,
});

describe("#4317: the decision", () => {
  it("#4317: installs when every condition holds", () => {
    expect(idleInstallHold(idle())).toBeNull();
    expect(idleInstallHold({ ...idle(), engine: null, devices: [] })).toBeNull();
  });

  /** Nothing goes on, but for what `now` says. */
  const held = (now: Partial<Parameters<typeof restartHeld>[0]> = {}) =>
    restartHeld({
      engine: idle().engine,
      unsent: false,
      setupBy: null,
      sending: false,
      inCall: false,
      ...now,
    });

  it("#4124: Connect restarts only while no work goes on, nothing waits to be sent or is on its way, no call is on and no computer is being added", () => {
    expect(held()).toBeNull();
    expect(held({ engine: null })).toBeNull();
    expect(held({ engine: engine([task("running")]) })).toBe("working");
    const signingIn = { engineAgents: [{ agent: "claude", installing: false, signingIn: true }] };
    expect(held({ engine: engine([], signingIn as object) })).toBe("working");
    expect(held({ unsent: true })).toBe("working");
    // A key being typed, also since the day before yesterday: the press is the person's own.
    expect(held({ unsent: NOW - 2 * LEFT_WORDS_MS })).toBe("working");
    expect(held({ setupBy: "window" })).toBe("working");
    // A change no window named, as one a bot asked for.
    expect(held({ engine: null, setupBy: "" })).toBe("working");
    // To a bot on another computer, with no engine of the app's own.
    expect(held({ engine: null, inCall: true })).toBe("working");
  });

  it("#4124: only a message on its way, with nothing else to wait for, is said to be on its way", () => {
    expect(held({ engine: null, sending: true })).toBe("sending");
    expect(held({ sending: true })).toBe("sending");
    for (const other of [
      { engine: engine([task("running")]) },
      { unsent: NOW },
      { unsent: true },
      { setupBy: "window" },
      { inCall: true },
    ])
      expect(held({ sending: true, ...other })).toBe("working");
  });

  it("#4124: the app asks that with what goes on in it, and restarts at once only for a press that says anyway", () => {
    const main = readFileSync(new URL("../../src/main/index.ts", import.meta.url), "utf8");
    const from = main.indexOf("function restartForThisMac(");
    expect(from).toBeGreaterThan(-1);
    const body = main.slice(from, main.indexOf("\n}\n", from)).replace(/\s+/g, " ");
    for (const fact of [
      "engine: thisMac?.state ?? null,",
      "unsent: unsentHere(),",
      "setupBy: engine?.setup.by ?? null,",
      "sending: sendsGoing.any(),",
      "inCall: calling?.going() === true,",
    ])
      expect(body).toContain(fact);
    expect(body).toContain("const held = anyway ? null : restartHeld({");
    expect(body).toContain("if (held !== null) return held; app.relaunch(); quitNow();");
    // Every command of a window goes through the one place that counts its sends.
    expect(main.match(/session\.apply\(/g)).toHaveLength(1);
    expect(main).toContain("sendsGoing.follow(command, session.apply(command))");
  });

  it("#4124: a message counts as on its way from the press until it is answered, refused or lost, and nothing else counts", async () => {
    const sends = createSendsGoing();
    const first = Promise.withResolvers<string>();
    const second = Promise.withResolvers<string>();
    const followed = [
      sends.follow({ type: "sendMessage" }, first.promise),
      sends.follow({ type: "createTask" }, second.promise),
    ];
    void sends.follow({ type: "openSession" }, new Promise(() => {}));
    first.resolve("m1");
    expect(await followed[0]).toBe("m1");
    expect(sends.any()).toBe(true);
    second.reject(new Error(ENGINE_AWAY));
    await expect(followed[1]).rejects.toThrow(ENGINE_AWAY);
    expect(sends.any()).toBe(false);
    // Every other way words leave their field: said on a call, an answer, a new bot, with its first
    // message after it, and one sent again.
    for (const type of [
      "sendSpoken",
      "answerQuestion",
      "createBot",
      "sendSetupMessage",
      "retryMessage",
    ] as const) {
      const sent = sends.follow({ type }, Promise.resolve());
      expect(sends.any(), type).toBe(true);
      await sent;
      expect(sends.any(), type).toBe(false);
    }
  });

  it("#5864: a message on its way holds an update back for ten minutes and no longer, and an answer, which nobody keeps, until it ends", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const sends = createSendsGoing();
    void sends.follow({ type: "sendMessage", kept: true }, new Promise(() => {}));
    vi.advanceTimersByTime(10 * 60_000 - 1);
    expect(idleInstallHold({ ...idle(), sending: sends.any() })).toBe("sending");
    vi.advanceTimersByTime(1);
    expect(idleInstallHold({ ...idle(), sending: sends.any() })).toBeNull();
    const answer = Promise.withResolvers<void>();
    const followed = sends.follow({ type: "answerQuestion" }, answer.promise);
    vi.advanceTimersByTime(60 * 60_000);
    expect(idleInstallHold({ ...idle(), sending: sends.any() })).toBe("sending");
    answer.resolve();
    await followed;
    expect(idleInstallHold({ ...idle(), sending: sends.any() })).toBeNull();
  });

  it("#5864: a message cut off by the app's own end isn't answered while its page keeps its words, and one nobody keeps is", async () => {
    let quits = false;
    const sends = createSendsGoing(() => quits);
    const lost = () => Promise.reject(new Error(ENGINE_AWAY));
    const kept = { kept: true } as const;
    const refused = (command: Parameters<typeof sends.follow>[0]) =>
      expect(sends.follow(command, lost())).rejects.toThrow(ENGINE_AWAY);
    await refused({ type: "sendMessage", ...kept });
    quits = true;
    const told = vi.fn();
    sends.follow({ type: "sendMessage", ...kept }, lost()).then(told, told);
    sends.follow({ type: "createTask", ...kept }, lost()).then(told, told);
    // A page's edits, a message sent again, a secret, a storage with no room.
    await refused({ type: "sendMessage" });
    await refused({ type: "createTask" });
    await refused({ type: "answerQuestion" });
    const answered = sends.follow({ type: "sendMessage", ...kept }, Promise.resolve("m1"));
    expect(await answered).toBe("m1");
    expect(told).not.toHaveBeenCalled();
    expect(sends.any()).toBe(false);
  });

  it("#5864: the answer a page isn't given as the app ends is held until then", async () => {
    setFlagsFromString("--expose-gc");
    const collect = runInNewContext("gc") as () => void;
    const sends = createSendsGoing(() => true);
    const lost = () => Promise.reject(new Error(ENGINE_AWAY));
    const held = sends.follow({ type: "sendMessage", kept: true }, lost()).catch(() => {});
    const answer = new WeakRef(held);
    await new Promise((resolve) => setTimeout(resolve, 5));
    collect();
    expect(answer.deref()).toBeDefined();
    expect(sends.any()).toBe(false);
  });

  it("#4510: the quit for it keeps the app open for a run at work or waiting, and not for one that has ended", () => {
    const quit = (...tasks: Task[]) => idleInstallQuit(engine(tasks), idle());
    expect(quit(task("running"))).toBe("keep");
    expect(quit(task("waiting", { waitingFor: "approval", asking: live }))).toBe("keep");
    expect(idleInstallQuit(idle().engine, idle())).toBeUndefined();
    expect(quit(task("idle"))).toBeUndefined();
    expect(idleInstallQuit(null, idle())).toBeUndefined();
  });

  it("#4525: the final quit holds an active move for another engine, even with no local runs", () => {
    const move = (state: "moving" | "moved" | "stopped") =>
      engine([], { engineWork: { joined: true, move: { id: "m", bots: [], moved: 0, state } } });
    expect(idleInstallQuit(move("moving"), idle())).toBe("keep");
    expect(idleInstallQuit(move("moved"), idle())).toBeUndefined();
    expect(idleInstallQuit(move("stopped"), idle())).toBeUndefined();
    expect(idleInstallQuit(engine([], { engineWork: { joined: true } }), idle())).toBeUndefined();
  });

  /** Another computer as this Mac's engine says it, joined and connected. */
  const computer = (more: { bringing?: true } = {}) => ({
    id: "mini",
    name: "Mini",
    connected: true,
    lastSeenAt: NOW,
    ...more,
  });
  const moveFrom = (state: "moving" | "moved" | "stopped") =>
    engine([], { engineWork: { joined: true, move: { id: "m", bots: [], moved: 0, state } } });

  it.each<[string, NonNullable<IdleFacts["engine"]>, string]>([
    ["a bot's run", engine([task("running")]), "bot-working"],
    [
      "an approval a run still going waits on",
      engine([task("waiting", { waitingFor: "approval", asking: live })]),
      "run-waiting",
    ],
    [
      "a question a run still going waits on",
      engine([task("waiting", { waitingFor: "question", asking: { ...live, kind: "question" } })]),
      "run-waiting",
    ],
    ["a move of bots from this Mac", moveFrom("moving"), "engine-busy"],
    [
      "a move of bots to this Mac",
      engine([], { workMachines: [computer({ bringing: true })] }),
      "engine-busy",
    ],
    ["an import", engine([], { engineImport: { id: "i" } as never }), "engine-busy"],
    [
      "an agent program's sign-in",
      engine([], {
        engineAgents: [{ agent: "claude", installing: false, signingIn: true }] as never,
      }),
      "engine-busy",
    ],
    [
      "a subscription's sign-in",
      engine([], { accounts: { accounts: [{ ownSigningIn: true }] } as never }),
      "engine-busy",
    ],
    [
      "an agent program's install",
      engine([], {
        engineAgents: [{ agent: "claude", installing: true, signingIn: false }] as never,
      }),
      "engine-busy",
    ],
  ])("#4529: %s holds the update at the early looks and at the quit", (_name, busy, hold) => {
    expect(idleInstallHold({ ...idle(), engine: busy })).toBe(hold);
    expect(idleInstallQuit(busy, idle())).toBe("keep");
  });

  it("#4529: a finished move, a stopped move and a computer that has only joined let the update go at every look", () => {
    for (const quiet of [
      moveFrom("moved"),
      moveFrom("stopped"),
      engine([], { engineWork: { joined: true } }),
      // A move to this Mac that ended, or an engine from before the engine said it: the same.
      engine([], { workMachines: [computer()] }),
    ]) {
      expect(idleInstallHold({ ...idle(), engine: quiet })).toBeNull();
      expect(idleInstallQuit(quiet, idle())).toBeUndefined();
    }
  });

  it.each<[string, Partial<IdleFacts>, string]>([
    ["the screen is not locked and no screensaver is on", { away: false }, "awake"],
    [
      "the Mac was used in the last 10 minutes",
      { idleMs: IDLE_INSTALL_AFTER_MS - 1 },
      "recently-used",
    ],
    ["a bot is working", { engine: engine([task("running")]) }, "bot-working"],
    [
      "an approval holds a run that is still going",
      { engine: engine([task("waiting", { waitingFor: "approval", asking: live })]) },
      "run-waiting",
    ],
    ["a file, a passage or a recording isn't sent", { unsent: true }, "unsent"],
    ["words were typed in a field today", { unsent: NOW - LEFT_WORDS_MS + 1 }, "unsent"],
    [
      "a paired device sent something in the last 10 minutes",
      { devices: [{ id: "phone", activeAt: NOW - IDLE_INSTALL_AFTER_MS + 1 }] },
      "device-in-use",
    ],
    ["the paired devices could not be read", { devices: undefined }, "device-in-use"],
    [
      "bots are being brought over",
      { engine: engine([], { engineImport: { id: "i" } as never }) },
      "engine-busy",
    ],
    [
      "bots are moving",
      { engine: engine([], { engineWork: { joined: true, move: { state: "moving" } as never } }) },
      "engine-busy",
    ],
    [
      "an agent program is installing",
      { engine: engine([], { engineAgents: [{ installing: true } as never] }) },
      "engine-busy",
    ],
    [
      "a subscription is signing in",
      { engine: engine([], { accounts: { accounts: [{ ownSigningIn: true }] } as never }) },
      "engine-busy",
    ],
    ["a message is on its way", { sending: true }, "sending"],
    ["the install would ask for a password", { asksPassword: true }, "asks-password"],
  ])("#4317: holds it when %s, alone", (_name, change, hold) => {
    expect(idleInstallHold({ ...idle(), ...change })).toBe(hold);
  });
});

it("#4124: words left in a field for a day keep no old version here", () => {
  expect(idleInstallHold({ ...idle(), unsent: NOW - LEFT_WORDS_MS })).toBeNull();
});

describe("#4317: what the install needs", () => {
  let dir: ReturnType<typeof tempDir>;
  beforeEach(() => {
    dir = tempDir();
  });
  afterEach(() => {
    chmodSync(dir.path, 0o700);
    for (const name of ["Applications", "Applications/Clawtrate.app"])
      if (existsSync(join(dir.path, name))) chmodSync(join(dir.path, name), 0o700);
    dir.remove();
  });

  it("#4317: asks for a password only where this user can't write the app or its folder", () => {
    const folder = join(dir.path, "Applications");
    const app = join(folder, "Clawtrate.app");
    mkdirSync(app, { recursive: true });
    expect(asksForPassword(app)).toBe(false);
    chmodSync(app, 0o500);
    expect(asksForPassword(app)).toBe(true);
    chmodSync(app, 0o700);
    chmodSync(folder, 0o500);
    expect(asksForPassword(app)).toBe(true);
    expect(asksForPassword(join(dir.path, "nowhere.app"))).toBe(true);
  });

  it("#4317: a quit for an update with no window open brings no window back, once", () => {
    const marker = join(dir.path, "closed-for-update");
    // A window was open: none kept, and the new version opens its window.
    expect(cameBackClosed(marker, NOW)).toBeNull();
    closedForUpdate(marker, false, NOW);
    expect(cameBackClosed(marker, NOW + 30_000)).toBe("menu bar");
    // Read once: the person's own launch after it opens the window.
    expect(cameBackClosed(marker, NOW + 60_000)).toBeNull();
    // A launch long after the quit is the person's own.
    closedForUpdate(marker, false, NOW);
    expect(cameBackClosed(marker, NOW + 10 * 60_000)).toBeNull();
    writeFileSync(marker, "not a time");
    expect(cameBackClosed(marker, NOW)).toBeNull();
    expect([opensWindow(true, true), opensWindow(true, false)]).toEqual([false, true]);
  });

  it("#4755: an app in the Dock with no window comes back there from an update", () => {
    const marker = join(dir.path, "closed-for-update");
    closedForUpdate(marker, true, NOW);
    expect(cameBackClosed(marker, NOW + 30_000)).toBe("dock");
  });

  it("#5137: what a version from before the fix kept is no closed window", () => {
    const marker = join(dir.path, "closed-for-update");
    for (const kept of [`${NOW} dock`, String(NOW)]) {
      writeFileSync(marker, kept);
      expect(cameBackClosed(marker, NOW + 30_000)).toBeNull();
      expect(existsSync(marker)).toBe(false);
    }
  });
});

describe("#4317: the update service", () => {
  let server: FeedServer;
  let dir: ReturnType<typeof tempDir>;
  const fixture = payload(4000);
  const started: DesktopUpdateService[] = [];
  beforeEach(async () => {
    server = await feedServer();
    dir = tempDir();
    server.route(
      "/stable",
      json(
        feedFor(
          server.origin,
          "1.1.0",
          { size: fixture.body.length, sha512: fixture.sha512 },
          { track: "stable" },
        ),
      ),
    );
    server.route("/files/app.zip", bytes(fixture.body));
  });
  afterEach(async () => {
    vi.useRealTimers();
    for (const service of started.splice(0)) service.shutdown();
    await new Promise((resolve) => setTimeout(resolve, 50));
    dir.remove();
    await server.close();
  });

  /** A Mac's installer stand-in: macOS takes the update and asks whether to quit now. */
  function macStandIn(failure: "installer-failed" | null = null) {
    const handed: ("defer" | void)[] = [];
    const installer = {
      unavailable: null,
      completesOnQuit: true as const,
      inspect: async () => null,
      launch: vi.fn<UpdateInstaller["launch"]>(async (_file, _signal, hand) => {
        if (failure) return failure;
        handed.push(await hand());
        return null;
      }),
    };
    return { installer, handed };
  }

  const preferences = () => join(dir.path, "preferences.json");
  let password = false;
  beforeEach(() => {
    password = false;
  });
  const start = async (
    installer?: UpdateInstaller,
    platform = "darwin",
    more: Partial<Parameters<typeof DesktopUpdateService.start>[0]> = {},
  ) => {
    const service = await DesktopUpdateService.start({
      packaged: true,
      version: "1.0.0",
      platform,
      arch: "arm64",
      downloadDir: join(dir.path, "updates"),
      releaseDate: null,
      changed: () => {},
      feeds: { stable: server.origin + "/stable", nightly: null },
      loopbackHttpForTests: { port: server.port },
      store: createUpdatePreferenceStore(preferences()),
      ...(installer && { installer }),
      asksPassword: () => password,
      ...more,
    });
    started.push(service);
    return service;
  };

  /** A service with the update downloaded in the background, waiting for Restart to Update. */
  async function waiting(
    installer: UpdateInstaller,
    ...rest: [string?, Parameters<typeof start>[2]?]
  ) {
    const service = await start(installer, ...rest);
    await service.setBackgroundDownload(true);
    await service.checkQuietly();
    await vi.waitFor(() => expect(service.get().install.kind).toBe("restart-available"), {
      timeout: 10_000,
    });
    return service;
  }

  const working = vi.fn((): "keep" | undefined => undefined);
  beforeEach(() => {
    working.mockClear();
    working.mockImplementation(() => undefined);
  });

  it("#4317: the switch is on by default on a Mac, stays as the person sets it, and is a Mac's alone", async () => {
    const service = await start();
    expect(service.get().idleInstall).toBe(true);
    expect((await service.setIdleInstall("no")).outcome).toBe("invalid");
    const off = await service.setIdleInstall(false);
    expect(off).toMatchObject({ outcome: "accepted", snapshot: { idleInstall: false } });
    expect((await start()).get().idleInstall).toBe(false);
    await service.setIdleInstall(true);
    expect((await start()).get().idleInstall).toBe(true);
    const windows = await start(undefined, "win32");
    expect(windows.get()).not.toHaveProperty("idleInstall");
    expect((await windows.setIdleInstall(true)).outcome).toBe("invalid");
  });

  it("#4317: installs a waiting update by itself, by Restart to Update's path with no dialog, and asks again just before", async () => {
    const { installer, handed } = macStandIn();
    const service = await waiting(installer);
    const looks = vi.fn(async () => true);
    await service.installIfIdle(looks, working);
    expect(installer.launch).toHaveBeenCalledTimes(1);
    // At the start, before handing over to macOS and immediately before quitting.
    expect(looks).toHaveBeenCalledTimes(3);
    expect(handed).toEqual([undefined]);
    expect(service.get().state.kind).toBe("handed-to-system");
    expect(service.handedOff).toBe(true);
  });

  it("#4317: checks once a minute while an update waits", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { installer } = macStandIn();
    const service = await waiting(installer);
    const looks = vi.fn(async () => false);
    service.installWhenIdle(looks, working);
    // Only intervals are fake: a real turn of the loop lets each minute's look settle.
    const minute = async () => {
      vi.advanceTimersByTime(60_000);
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    expect(looks).not.toHaveBeenCalled();
    await minute();
    expect(looks).toHaveBeenCalledTimes(1);
    await minute();
    expect(looks).toHaveBeenCalledTimes(2);
    expect(installer.launch).not.toHaveBeenCalled();
    service.shutdown();
    vi.advanceTimersByTime(60_000);
    expect(looks).toHaveBeenCalledTimes(2);
  });

  it("#4317: with the switch or background downloads off, the update waits for Restart to Update", async () => {
    const { installer } = macStandIn();
    const service = await waiting(installer);
    const looks = vi.fn(async () => true);
    await service.setIdleInstall(false);
    await service.installIfIdle(looks, working);
    await service.setIdleInstall(true);
    await service.setBackgroundDownload(false);
    await service.installIfIdle(looks, working);
    expect(looks).not.toHaveBeenCalled();
    expect(installer.launch).not.toHaveBeenCalled();
    expect(service.get()).toMatchObject({
      state: { kind: "verified" },
      install: { kind: "restart-available" },
    });
  });

  it("#4317: a condition that fails just before the handoff leaves Restart to Update as it was", async () => {
    const { installer } = macStandIn();
    const service = await waiting(installer);
    const before = service.get();
    let looked = 0;
    await service.installIfIdle(async () => ++looked === 1, working);
    expect(looked).toBe(2);
    expect(installer.launch).not.toHaveBeenCalled();
    expect(service.get()).toMatchObject({ state: before.state, install: before.install });
    expect(await createUpdatePreferenceStore(preferences()).get("attempt")).toBeNull();
    // Nothing began: a later minute may install it.
    await service.installIfIdle(async () => true, working);
    expect(installer.launch).toHaveBeenCalledTimes(1);
  });

  it("#4317: a look that fails holds the update, and a later minute installs it", async () => {
    const { installer } = macStandIn();
    const service = await waiting(installer);
    await service.installIfIdle(() => Promise.reject(new Error("unread")), working);
    let looked = 0;
    await service.installIfIdle(
      async () => (++looked === 1 ? true : Promise.reject(new Error("unread"))),
      working,
    );
    expect(installer.launch).not.toHaveBeenCalled();
    expect(service.get()).toMatchObject({
      state: { kind: "verified" },
      install: { kind: "restart-available" },
    });
    await service.installIfIdle(async () => true, working);
    expect(installer.launch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the Mac unlocks", { away: false }],
    ["the Mac is used and locked again", { idleMs: 0 }],
    ["a field changes", { unsent: NOW }],
    ["the window reports unsent work", { unsent: true }],
    ["a send starts", { sending: true }],
  ] as const)(
    "#7163: an automatic update waits for the next quit when %s during staging",
    async (_, change) => {
      const { installer, handed } = macStandIn();
      const service = await waiting(installer);
      const facts = idle();
      let looked = 0;
      await service.installIfIdle(
        async () => {
          const ready = idleInstallHold(facts) === null;
          if (++looked === 2) Object.assign(facts, change);
          return ready;
        },
        () => idleInstallQuit(facts.engine, facts),
      );
      expect(handed).toEqual(["defer"]);
      expect(service.get().state.kind).toBe("handed-to-system");
    },
  );

  it("#4317: a run that starts after the handoff keeps the app open, and the update goes in at the next quit", async () => {
    const { installer, handed } = macStandIn();
    const service = await waiting(installer);
    // Asked as the restart begins, and again once macOS has the update: a bot started meanwhile.
    working.mockReturnValueOnce(undefined).mockReturnValueOnce("keep");
    await service.installIfIdle(async () => true, working);
    expect(handed).toEqual(["defer"]);
    expect(service.get().state.kind).toBe("handed-to-system");
  });

  it("#4510: a run that starts waiting for an approval after the last look keeps the app open, and the update goes in at the next quit", async () => {
    const { installer, handed } = macStandIn();
    const service = await waiting(installer);
    const facts = idle();
    let looked = 0;
    await service.installIfIdle(
      async () => {
        const holds = idleInstallHold(facts) === null;
        // The run begins, and waits, once the second look is over.
        if (++looked === 2)
          facts.engine = engine([task("waiting", { waitingFor: "approval", asking: live })]);
        return holds;
      },
      () => idleInstallQuit(facts.engine, facts),
    );
    expect(looked).toBe(2);
    expect(handed).toEqual(["defer"]);
    expect(service.get().state.kind).toBe("handed-to-system");
  });

  it("#4317: a version whose install failed is left for Restart to Update, in this run and the next", async () => {
    const { installer } = macStandIn("installer-failed");
    const service = await waiting(installer);
    await service.installIfIdle(async () => true, working);
    expect(service.get().state).toMatchObject({
      kind: "handoff-failed",
      reason: "installer-failed",
    });
    await service.installIfIdle(async () => true, working);
    expect(installer.launch).toHaveBeenCalledTimes(1);
    // The next run downloads the same version again, and leaves it for the person.
    const again = macStandIn();
    const next = await waiting(again.installer);
    expect(next.get().lastAttempt).toMatchObject({ target: "1.1.0" });
    await next.installIfIdle(async () => true, working);
    expect(again.installer.launch).not.toHaveBeenCalled();
    expect(next.get().install.kind).toBe("restart-available");
  });

  describe("#6079: no run starts while an update goes to its installer", () => {
    /** What the updater did, in order: each pause and its end, the last look and the installer. */
    function noted(failure?: "installer-failed") {
      const { installer } = macStandIn(failure);
      const steps: string[] = [];
      const { launch } = installer;
      installer.launch = vi.fn<UpdateInstaller["launch"]>((...args) => {
        steps.push("installer");
        return launch(...args);
      });
      const pauseRuns = async (on: boolean, startsOnly?: boolean) => {
        if (on) await new Promise((resolve) => setImmediate(resolve));
        steps.push(!on ? "let go" : startsOnly ? "starts only" : "paused");
      };
      const looks = async () => (steps.push("look"), true);
      return { installer, steps, pauseRuns, looks };
    }

    /** Restart to Update's question as the app asks it, each dialog it shows answered `answer`. */
    function restartAsks(
      own: () => ReturnType<typeof engine>,
      answer: "keep" | "stop" | "cancel",
      shown: (message: string) => void,
    ) {
      const askQuit = quitAsker({
        now: () => ({ own: own(), background: null }),
        show({ message }) {
          shown(message);
          return ["keep", "stop", "cancel"].indexOf(answer);
        },
        caughtUp: async () => {},
        quit: () => {},
        stayed: () => {},
      });
      return restartQuestion(own, () => askQuit(true), askQuit.losses);
    }

    it.each(["cancel", "stop"] as const)(
      "#9097: a recording made while Restart to Update gets ready is asked about, and %s has its way",
      async (choice) => {
        // One waits at the press, and the window has asked about it. Another comes in its chat.
        let recording = "named";
        const shown: string[] = [];
        const { installer, handed } = macStandIn();
        const { launch } = installer;
        installer.launch = vi.fn<UpdateInstaller["launch"]>((...args) => {
          recording = "since";
          return launch(...args);
        });
        const service = await waiting(installer);
        const ask = quitAsker({
          now: () => ({
            ...{ own: null, background: null },
            lost: new Map([["recording one", "A recording is waiting in Ada's chat."]]),
          }),
          show({ message }) {
            shown.push(message);
            return choice === "stop" ? 0 : 1;
          },
          caughtUp: async () => {},
          quit: () => {},
          stayed: () => {},
        });
        const { state, revision } = service.get();
        if (state.kind !== "verified") throw new Error(state.kind);
        await service.askRestart(
          state.offerId,
          revision,
          updateRestartQuestion(
            () => recording,
            () => null,
            ask,
            ask.losses,
          ),
        );
        expect(shown).toEqual(["A recording is waiting in Ada's chat. Quit and lose it?"]);
        expect(handed).toEqual([choice === "stop" ? undefined : "defer"]);
      },
    );

    it.each(["cancel", "keep", "stop"] as const)(
      "#7165: a manual restart pauses starts before asking, and %s leaves only a real quit paused",
      async (choice) => {
        const { installer, steps, pauseRuns } = noted();
        const service = await waiting(installer, "darwin", { pauseRuns });
        const { state, revision } = service.get();
        if (state.kind !== "verified") throw new Error(state.kind);
        const own = engine([task("running")]);
        await service.askRestart(
          state.offerId,
          revision,
          restartAsks(
            () => own,
            choice,
            () => void steps.push("asked"),
          ),
        );
        expect(steps.slice(0, 2)).toEqual(["starts only", "asked"]);
        if (choice === "cancel") {
          expect(steps).toEqual(["starts only", "asked", "let go"]);
          expect(service.get().install.kind).toBe("restart-available");
        } else if (choice === "keep") {
          expect(steps).toEqual(["starts only", "asked", "let go", "installer"]);
        } else {
          expect(steps).toEqual([
            "starts only",
            "asked",
            "starts only",
            "installer",
            "starts only",
            "paused",
          ]);
        }
      },
    );

    it.each([
      ["first", "stop"],
      ["last", "stop"],
      ["last", "cancel"],
    ] as const)(
      "#9097: the %s question stands so long that the engine cuts the connection, and a bot that began meanwhile is asked about: %s",
      async (long, answer) => {
        const { installer, handed } = macStandIn();
        let ready = false;
        const { launch } = installer;
        installer.launch = vi.fn<UpdateInstaller["launch"]>((...args) => {
          ready = true;
          return launch(...args);
        });
        const own = (bots: number) =>
          engine([], {
            tasksByBot: Object.fromEntries(
              ["fern", "otto"].slice(0, bots).map((botId) => [botId, [task("running", { botId })]]),
            ),
          });
        let seen = 1;
        let connected = true;
        const released = vi.fn();
        const service = await waiting(installer, "darwin", {
          pauseRuns: async (on, _startsOnly, _holdsAnswers, afterQuestion) => {
            if (!on) return released();
            return pausedAndRead(
              async () => true,
              async () => connected,
              afterQuestion ? 5_000 : 0,
            );
          },
        });
        const { state, revision } = service.get();
        if (state.kind !== "verified") throw new Error(state.kind);
        const shown: number[] = [];
        await service.askRestart(
          state.offerId,
          revision,
          restartQuestion(
            // The last question is about work the first look didn't see.
            () => own(long === "last" && !ready ? 0 : seen),
            () => {
              if (long === "last" && !ready) return;
              shown.push(seen);
              if (shown.length > 1) return answer;
              connected = false;
              // Otto began behind the question. The app hears of it once it is connected again.
              setTimeout(() => {
                seen = 2;
                connected = true;
              }, 600);
              return "stop";
            },
          ),
        );
        expect(shown).toEqual([1, 2]);
        expect(ready).toBe(true);
        expect(handed).toEqual([answer === "stop" ? undefined : "defer"]);
        expect(released).toHaveBeenCalledTimes(answer === "stop" ? 0 : 1);
      },
    );

    it.each([
      ["waits for its connection", "keep"],
      ["waits for its connection", "cancel"],
      ["waits for its connection", "open"],
      ["waits for its connection", "stop"],
      ["is with macOS", "keep"],
      ["is with macOS", "cancel"],
      ["is with macOS", "open"],
    ] as const)(
      "#9097: a quit asked about while the restart %s is not overtaken: %s",
      async (when, answer) => {
        const { installer, handed } = macStandIn();
        const { launch } = installer;
        const own = engine([task("running")]);
        const staged = Promise.withResolvers<void>();
        const quit = vi.fn();
        const stayed = vi.fn();
        const asked: string[] = [];
        const open = Promise.withResolvers<number>();
        let connected = true;
        let again = false;
        const answers = { keep: 0, stop: 1, cancel: 2 };
        const ask = quitAsker({
          now: () => ({ own, background: null }),
          show(_dialog, update) {
            asked.push(update ? "restart" : "quit");
            if (update) {
              connected = again || when === "is with macOS";
              return 1;
            }
            return answer === "open" ? open.promise : Promise.resolve(answers[answer]);
          },
          caughtUp: async () => {},
          quit,
          // The app lets them go there, and as the quit is held.
          stayed: (choice) => (pauses.push("let go"), stayed(choice)),
        });
        const pauses: string[] = [];
        installer.launch = vi.fn<UpdateInstaller["launch"]>(async (...args) => {
          if (when === "is with macOS") pressQuit();
          await staged.promise;
          return launch(...args);
        });
        const pressQuit = () => {
          expect(ask()).toBe("cancel");
          pauses.push("let go");
          setTimeout(staged.resolve, 20);
        };
        const service = await waiting(installer, "darwin", {
          pauseRuns: async (on, _startsOnly, _holdsAnswers, afterQuestion) => {
            if (!on) return void pauses.push("let go");
            return pausedAndRead(
              async () => {
                pauses.push("pause");
                if (!connected && asked.length === 1) setTimeout(pressQuit, 50);
                return true;
              },
              async () => connected,
              afterQuestion ? 20_000 : 0,
              () => afterQuestion === true && ask.overtaken(),
            );
          },
        });
        const question = () =>
          updateRestartQuestion(
            () => null,
            () => own,
            (update) => ask(update),
            ask.losses,
            undefined,
            ask,
          );
        const press = async () => {
          const { state, revision } = service.get();
          if (state.kind !== "verified") throw new Error(state.kind);
          return service.askRestart(state.offerId, revision, question());
        };
        // The wait ends long before its limit.
        const began = performance.now();
        await press();
        expect(performance.now() - began).toBeLessThan(5_000);
        expect(asked).toEqual(["restart", "quit"]);
        expect(quit).toHaveBeenCalledTimes(answer === "stop" ? 1 : 0);
        // Let go for good: no pause follows.
        expect(pauses.lastIndexOf("let go")).toBeGreaterThan(pauses.lastIndexOf("pause"));
        if (when === "is with macOS") {
          expect(handed).toEqual(["defer"]);
          return;
        }
        expect(installer.launch).not.toHaveBeenCalled();
        expect(service.get().install.kind).toBe("restart-available");
        if (answer === "open" || answer === "stop") return;
        // The next press asks about the bot again, and its yes restarts.
        staged.resolve();
        [again, connected, asked.length] = [true, true, 0];
        await press();
        expect(asked).toEqual(["restart"]);
        expect(handed).toEqual([undefined]);
      },
    );

    it("#9097: a quit asked about before the restart's first look changes nothing", async () => {
      const own = engine([task("running")]);
      const ask = quitAsker({
        now: () => ({ own, background: null }),
        show: () => 2,
        caughtUp: async () => {},
        quit: () => {},
        stayed: () => {},
      });
      const question = updateRestartQuestion(
        () => null,
        () => own,
        () => "stop",
        () => [],
        undefined,
        ask,
      );
      expect(ask()).toBe("cancel");
      expect(question()).toBeUndefined();
      expect(question()).toBeUndefined();
      expect(ask()).toBe("cancel");
      expect(question()).toBe("cancel");
      // What was said before that quit doesn't count: the same bot is asked about again.
      const again = vi.fn();
      expect(question(again)).toBeUndefined();
      expect(again).toHaveBeenCalledOnce();
    });

    it("#9097: before the first question a connection that is lost isn't waited for", async () => {
      const { installer } = macStandIn();
      const pauseRuns = vi.fn<NonNullable<Parameters<typeof start>[2]>["pauseRuns"] & {}>(
        async (_on, _startsOnly, _holdsAnswers, afterQuestion) => afterQuestion,
      );
      const service = await waiting(installer, "darwin", { pauseRuns });
      const { state, revision } = service.get();
      if (state.kind !== "verified") throw new Error(state.kind);
      const question = vi.fn(() => undefined);
      await service.askRestart(state.offerId, revision, question);
      expect(pauseRuns.mock.calls[0]).toEqual([true, true, undefined, false]);
      expect(question).not.toHaveBeenCalled();
      expect(service.get().install.kind).toBe("restart-available");
    });

    it("#7165: ready checks the live engine even when the first look showed no work", async () => {
      const { installer, handed } = macStandIn();
      let ready = false;
      const launch = installer.launch;
      installer.launch = vi.fn<UpdateInstaller["launch"]>((...args) => {
        ready = true;
        return launch(...args);
      });
      const work = engine([task("running")]);
      let current = engine([]);
      const shown: string[] = [];
      const phases: string[] = [];
      const service = await waiting(installer, "darwin", {
        pauseRuns: async (on, startsOnly) => {
          phases.push(on ? (startsOnly ? "starts" : "full") : "release");
          if (ready && on) current = work;
        },
      });
      const { state, revision } = service.get();
      if (state.kind !== "verified") throw new Error(state.kind);
      await service.askRestart(
        state.offerId,
        revision,
        restartAsks(
          () => current,
          "cancel",
          (message) => void shown.push(message),
        ),
      );
      expect(handed).toEqual(["defer"]);
      expect(shown).toEqual(["Fern is still working. Quit and stop it?"]);
      expect(phases).toEqual(["starts", "starts", "starts", "release"]);
    });

    it("#7165: a live utility that cannot confirm the pause at native ready defers the quit", async () => {
      const { installer, handed } = macStandIn();
      const pauseRuns = vi.fn(
        async (on: boolean) => !on || installer.launch.mock.calls.length === 0,
      );
      const service = await waiting(installer, "darwin", { pauseRuns });
      await service.installIfIdle(async () => true, working);
      expect(handed).toEqual(["defer"]);
      expect(pauseRuns).toHaveBeenLastCalledWith(false);
    });

    it.each(["keep", "cancel", "stop"] as const)(
      "#7165: when two questions outlast their pauses, the third bot gets a question too (%s)",
      async (last) => {
        const local = await scriptedEngine([
          [{ type: "ask", kind: "approval", id: "a", prompt: "Go?" }],
        ]);
        const me = await peer(local.address);
        const bots: string[] = [];
        for (const name of ["Ada", "Bo", "Cy", "Dee"]) bots.push(await bot(me, name));
        const send = (index: number) =>
          me.apply({
            type: "createTask",
            botId: bots[index]!,
            text: "Hello",
            label: "Work",
          });
        const running = (n: number) =>
          until(me.client, (state) =>
            bots.slice(0, n).every((id) => state.tasksByBot[id]?.some((t) => t.asking?.live)),
          );
        await send(0);
        await running(1);
        const { installer, handed } = macStandIn();
        const shown: string[][] = [];
        const queued = new Set<number>();
        const service = await waiting(installer, "darwin", {
          pauseRuns: async (on, startsOnly) => {
            // The bundled engine kept running while main was in the dialog.
            if (on && !startsOnly) expect([shown.length, last]).toEqual([3, "stop"]);
            if (on) await running(Math.min(3, shown.length + 1));
            local.pauseRuns!(on, startsOnly);
            if (on && shown.length < 3 && bots[shown.length + 1] && !queued.has(shown.length + 1)) {
              queued.add(shown.length + 1);
              await send(shown.length + 1);
            }
          },
        });
        const { state, revision } = service.get();
        if (state.kind !== "verified") throw new Error(state.kind);
        await service.askRestart(
          state.offerId,
          revision,
          restartQuestion(
            () => me.client.state,
            () => {
              shown.push(stoppedBotIds(me.client.state).sort());
              if (shown.length === 3) return last;
              local.clock.advance(RUNS_PAUSED_MS);
              return "stop";
            },
          ),
        );
        expect(shown).toEqual([1, 2, 3].map((n) => bots.slice(0, n).sort()));
        expect(handed).toEqual([last === "stop" ? undefined : "defer"]);
        expect(service.get().state.kind).toBe("handed-to-system");
        if (last !== "stop") await running(4);
        else expect(local.agent.started).toHaveLength(3);
      },
    );

    it.each(["active", "unreadable", "silent"] as const)(
      "#8007: an automatic update stays open if a paired device is %s at the final check",
      async (device) => {
        const { installer, handed } = macStandIn();
        const facts = idle();
        const pauseRuns = vi.fn(async (on: boolean, startsOnly?: boolean) => {
          if (on && !startsOnly) facts.devices = [{ id: "phone", activeAt: NOW }];
        });
        const service = await waiting(installer, "darwin", { pauseRuns });
        const looks = vi.fn(async () => {
          if (idleInstallHold(facts) === null) return true;
          if (device === "silent") return new Promise<boolean>(() => {});
          if (device === "unreadable") throw new Error("Disconnected");
          return false;
        });
        await service.installIfIdle(looks, working);
        expect(looks).toHaveBeenCalledTimes(3);
        expect(handed).toEqual(["defer"]);
        expect(service.get().state.kind).toBe("handed-to-system");
        expect(pauseRuns).toHaveBeenLastCalledWith(false);
      },
    );

    it("#6079: the runs are paused before the last look, and stay so as the app quits for the update", async () => {
      const { installer, steps, pauseRuns, looks } = noted();
      const service = await waiting(installer, "darwin", { pauseRuns });
      await service.installIfIdle(looks, working);
      expect(steps).toEqual([
        "look",
        "starts only",
        "look",
        "installer",
        "starts only",
        "paused",
        "look",
      ]);
    });

    it("#6079: a pressed Restart to Update pauses them too, with an installer that waits for the quit as on Windows, and a second press meanwhile lets none go", async () => {
      const { steps, pauseRuns } = noted();
      const running = Promise.withResolvers<void>();
      const windows: UpdateInstaller = {
        unavailable: null,
        inspect: async () => null,
        launch: async () => {
          steps.push("installer");
          await running.promise;
          return null;
        },
      };
      const quitAfterLaunch = () => void steps.push("quit");
      const service = await start(windows, "darwin", { pauseRuns, quitAfterLaunch });
      const { selectedTrack, revision } = service.get();
      await service.check(selectedTrack, revision);
      const { state } = service.get();
      if (state.kind !== "offered") throw new Error(state.kind);
      await service.download(state.offerId);
      const pressed = service.restart(state.offerId);
      await vi.waitFor(() => expect(steps).toEqual(["paused", "installer"]));
      expect((await service.restart(state.offerId)).outcome).toBe("busy");
      running.resolve();
      await pressed;
      expect(steps).toEqual(["paused", "installer", "quit"]);
    });

    it("#6079: they go on at once when the last look holds the update, the installer fails, or the update waits for the next quit", async () => {
      const held = noted();
      const service = await waiting(held.installer, "darwin", { pauseRuns: held.pauseRuns });
      let looked = 0;
      await service.installIfIdle(async () => ++looked === 1, working);
      expect(held.steps).toEqual(["starts only", "let go"]);
      // A run that went on as the update was handed over keeps the app open.
      working.mockReturnValueOnce(undefined).mockReturnValueOnce("keep");
      await service.installIfIdle(async () => true, working);
      expect(held.steps.slice(2)).toEqual(["starts only", "installer", "starts only", "let go"]);

      const failing = noted("installer-failed");
      const next = await waiting(failing.installer, "darwin", { pauseRuns: failing.pauseRuns });
      expect(next.get().state.kind).toBe("verified");
      await next.restart((next.get().state as { offerId: string }).offerId);
      expect(next.get().state).toMatchObject({
        kind: "handoff-failed",
        reason: "installer-failed",
      });
      expect(failing.steps).toEqual(["starts only", "installer", "let go"]);
    });

    it("#6079: an update refused before the installer pauses nothing", async () => {
      const { installer, steps, pauseRuns, looks } = noted();
      const service = await waiting(installer, "darwin", { pauseRuns });
      installer.inspect = async () => "inspection-failed" as never;
      await service.installIfIdle(looks, working);
      expect(service.get().state.kind).toBe("handoff-failed");
      expect(steps).toEqual(["look"]);
    });
  });

  describe("#5276: a snapshot says whether the update installs by itself", () => {
    const says = (service: DesktopUpdateService) => service.get().installsByItself === true;

    it("#5276: only with both switches on and no password to ask for", async () => {
      const { installer } = macStandIn();
      const service = await waiting(installer);
      expect(says(service)).toBe(true);
      expect((await service.setIdleInstall(false)).snapshot).not.toHaveProperty("installsByItself");
      expect(says((await service.setIdleInstall(true), service))).toBe(true);
      await service.setBackgroundDownload(false);
      expect(says(service)).toBe(false);
      expect(service.get()).not.toHaveProperty("asksPassword");
      password = true;
      await service.setBackgroundDownload(true);
      expect(says(service)).toBe(false);
      // Its switch says why then.
      expect(service.get().asksPassword).toBe(true);
      const looks = vi.fn(async () => true);
      await service.installIfIdle(looks, working);
      expect(looks).not.toHaveBeenCalled();
    });

    it("#5276: not for a version that failed in this run and was downloaded again, nor in the next run", async () => {
      const { installer } = macStandIn("installer-failed");
      const service = await waiting(installer);
      await service.installIfIdle(async () => true, working);
      expect(says(service)).toBe(false);
      const { selectedTrack, revision } = service.get();
      await service.check(selectedTrack, revision);
      const { state } = service.get();
      expect([state.kind, says(service)]).toEqual(["offered", false]);
      if (state.kind === "offered") await service.download(state.offerId);
      await vi.waitFor(() => expect(service.get().install.kind).toBe("restart-available"));
      expect(says(service)).toBe(false);
      await service.installIfIdle(async () => true, working);
      expect(installer.launch).toHaveBeenCalledTimes(1);
      expect(says(await waiting(macStandIn().installer))).toBe(false);
    });

    it("#5276: again after a look that held it just before the handoff", async () => {
      const { installer } = macStandIn();
      const service = await waiting(installer);
      let looked = 0;
      await service.installIfIdle(async () => ++looked === 1, working);
      expect([looked, says(service)]).toEqual([2, true]);
      await service.installIfIdle(async () => true, working);
      expect([service.get().state.kind, says(service)]).toEqual(["handed-to-system", false]);
    });
  });
});
