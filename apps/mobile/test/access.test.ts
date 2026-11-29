// Write access on iPhone (#54): a first pairing at a protected address asks once for the
// interactive tier, any other address pairs to read, and a phone that reads asks for more only on
// a person's tap, through core's `requestAccess`, with each state of the request said in the
// desktop's words. Nothing at the admin tier is ever asked for or done, and no credential shows.

import {
  ClawtrateClient,
  createBridgeSession,
  initialConnectionState,
  initialState,
  type ClawtrateState,
  INTERACTIVE_SCOPES,
  READ_SCOPES,
  type ConnectionState,
  type ScopeUpgradeStatus,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  deferred,
  FakeGateway,
  GatewayError,
  helloOk,
  memoryStorage,
  sleep,
  testHost,
  tokenKey,
  until,
} from "../../../packages/core/test/fake-gateway.ts";
import { agentEvent } from "../../../packages/core/test/client-harness.ts";
import { PHONE_CLIENT } from "../src/client-options.ts";
import { createSecrets, learningStore } from "../src/host/secrets.ts";
import { homeModel, unreadSeenOnPhone } from "../src/lists.ts";
import {
  accessWords,
  phoneAccess,
  shownCommand,
  type PhoneAccess,
} from "../src/presentation/access.ts";
import { pairingScopes, scopeWords } from "../src/presentation/connect-words.ts";
import { pairingNote } from "../src/presentation/gateway-state.ts";

const PROTECTED = "wss://gateway.example";
const PLAIN = "ws://gateway.local:18789";
const SHARED = "shared-gateway-token-5e1a";
const ISSUED = "issued-device-token-77c2";
const ROTATED = "rotated-device-token-90bd";
const FAST = { reconnect: { initialMs: 20, maxMs: 40 } };
const INTERACTIVE = [...INTERACTIVE_SCOPES];

/** Every method a phone with write access sends in the flows below: reads, and sending, stopping and reading a task. */
const PHONE_METHODS = [
  "agents.files.list",
  "agents.list",
  "chat.abort",
  "chat.history",
  "chat.send",
  "cron.status",
  "exec.approval.list",
  "gateway.identity.get",
  "openclaw.approval.list",
  "plugin.approval.list",
  "question.list",
  "session.reactions.list",
  "sessions.messages.subscribe",
  "sessions.patch",
  "sessions.subscribe",
  "tools.effective",
  "usage.status",
  "users.prefs.get",
  "users.self",
];

type ConnectParams = { scopes: string[]; auth?: { deviceToken?: string } };

/** A gateway that pairs on approval and grants what was asked, or `grant` when given. */
function pairingGateway(options: { approved?: boolean; grant?: string[] } = {}) {
  const gateway = new FakeGateway();
  const state = { approved: options.approved ?? false };
  gateway.connectReply = (params) => {
    const { scopes, auth } = params as ConnectParams;
    if (!state.approved && !auth?.deviceToken)
      return {
        ok: false,
        error: {
          code: "NOT_PAIRED",
          message: "device pairing required",
          details: { code: "PAIRING_REQUIRED", requestId: "req-1", requestedScopes: scopes },
        },
      };
    return { ok: true, payload: helloOk(options.grant ?? scopes, auth?.deviceToken ?? ISSUED) };
  };
  return { gateway, approve: () => void (state.approved = true) };
}

/** The app's client: its own options, on a host that keeps its credentials in the Keychain. */
function phone(gateway: FakeGateway, storage = memoryStorage()) {
  const client = new ClawtrateClient(
    { ...testHost(gateway, storage), secureCredentials: async () => true },
    { ...PHONE_CLIENT, ...FAST },
  );
  return { client, session: createBridgeSession(client), storage };
}

const held = (storage: { data: Map<string, string> }, url: string) =>
  (JSON.parse(storage.data.get(tokenKey(url)) ?? "null") as { heldScopes: string[] } | null)
    ?.heldScopes;

/** A phone paired to read by an earlier build of the app, which pinned every connect to read. */
async function pairedToRead(gateway: FakeGateway) {
  const storage = memoryStorage();
  const earlier = new ClawtrateClient(
    { ...testHost(gateway, storage), secureCredentials: async () => true },
    { readOnly: true, ...FAST },
  );
  await earlier.start();
  await earlier.connect({ url: PROTECTED, token: SHARED });
  await until(() => earlier.state.connection.status === "connected");
  earlier.stop();
  return storage;
}

const connected = (client: ClawtrateClient) =>
  until(() => client.state.connection.status === "connected");

describe("a new pairing on iPhone", () => {
  it("at a protected address asks once for what sending needs, lists it, and holds it once approved", async () => {
    const { gateway, approve } = pairingGateway();
    const { client, storage } = phone(gateway);
    await client.start();
    await client.connect({ url: PROTECTED, token: SHARED });
    await until(() => client.state.connection.status === "pairing");
    expect((gateway.connects[0] as ConnectParams).scopes).toEqual(INTERACTIVE);
    // The pairing screen lists the four in the desktop's words, and nothing differs.
    expect(pairingScopes(client.state.connection)).toEqual({ asked: INTERACTIVE, echoed: null });
    expect(INTERACTIVE.map(scopeWords)).toEqual([
      "Read bots, tasks and conversations",
      "Send messages and stop runs",
      "Decide what a bot asks to run",
      "Answer a bot's questions",
    ]);

    approve();
    await client.retryNow();
    await connected(client);
    expect(client.state.connection).toMatchObject({
      scopes: INTERACTIVE,
      canWrite: true,
      canAnswer: true,
      canApprove: true,
      canAdmin: false,
    });
    expect(held(storage, PROTECTED)).toEqual(INTERACTIVE);
    expect(phoneAccess(client.state.connection)).toBe("writes");
    // Where the composer goes, and in Settings, nothing stands in its place.
    expect(accessWords(client.state.connection, "Otto")).toBeNull();
    expect(pairingNote(client.state.connection)).toContain("This device can read and send.");

    // A reconnect asks for exactly what it holds, and nothing is asked of the gateway's owner.
    gateway.dropAll();
    await until(() => gateway.connects.length >= 3);
    await connected(client);
    expect((gateway.connects.at(-1) as ConnectParams).scopes).toEqual(INTERACTIVE);
    expect(gateway.calls("device.scopes.requestUpgrade")).toEqual([]);
    client.stop();
  });

  it("at any other address pairs to read, as the desktop does there, and offers Request access", async () => {
    const { gateway, approve } = pairingGateway();
    const { client } = phone(gateway);
    await client.start();
    approve();
    await client.connect({ url: PLAIN, token: SHARED });
    await connected(client);
    expect((gateway.connects[0] as ConnectParams).scopes).toEqual([...READ_SCOPES]);
    expect(client.state.connection.canWrite).toBe(false);
    expect(phoneAccess(client.state.connection)).toBe("reads");
    expect(accessWords(client.state.connection, "Otto")).toEqual({
      lead: "Read-only.",
      rest: " You can follow Otto's work here.",
      action: "Request access",
    });
    expect(pairingNote(client.state.connection)).toContain("This device can read.");
    client.stop();
  });
});

describe("a phone already paired to read", () => {
  it("keeps reading at launch and asks for nothing until a tap; the tap asks for the interactive tier, and its approval brings write", async () => {
    const { gateway } = pairingGateway({ approved: true });
    const storage = await pairedToRead(gateway);
    const asked: unknown[] = [];
    const wait = deferred<unknown>();
    gateway.handlers["device.scopes.requestUpgrade"] = (params) => {
      asked.push(params);
      return { requestId: "up-1" };
    };
    gateway.handlers["device.scopes.waitUpgrade"] = () => wait.promise;
    const { client, session } = phone(gateway, storage);
    await client.start({ resume: true });
    await connected(client);
    expect((gateway.connects.at(-1) as ConnectParams).scopes).toEqual([...READ_SCOPES]);
    expect(client.state.connection.fullOffer).toBeNull();
    await sleep(100);
    expect(asked).toEqual([]);
    expect(phoneAccess(client.state.connection)).toBe("reads");

    // The person taps Request access.
    await session.apply({ type: "requestAccess" });
    await until(() => client.state.connection.upgrade.status === "pending");
    expect(asked).toEqual([{ scopes: INTERACTIVE }]);
    expect(phoneAccess(client.state.connection)).toBe("waiting");
    expect(accessWords(client.state.connection)).toMatchObject({
      lead: "Waiting for the gateway's owner.",
      action: null,
    });

    wait.resolve({
      status: "approved",
      requestId: "up-1",
      deviceToken: ROTATED,
      scopes: INTERACTIVE,
    });
    await until(
      () => client.state.connection.canWrite && client.state.connection.status === "connected",
    );
    expect(gateway.connects.at(-1) as ConnectParams).toMatchObject({
      scopes: INTERACTIVE,
      auth: { deviceToken: ROTATED },
    });
    expect(held(storage, PROTECTED)).toEqual(INTERACTIVE);
    expect(phoneAccess(client.state.connection)).toBe("writes");
    client.stop();
  });

  it("refused, says so and offers Request again, and still reads", async () => {
    const { gateway } = pairingGateway({ approved: true });
    const storage = await pairedToRead(gateway);
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-1" });
    gateway.handlers["device.scopes.waitUpgrade"] = () => ({
      status: "rejected",
      requestId: "up-1",
    });
    const { client, session } = phone(gateway, storage);
    await client.start({ resume: true });
    await connected(client);
    await session.apply({ type: "requestAccess" });
    await until(() => client.state.connection.upgrade.status === "rejected");
    expect(phoneAccess(client.state.connection)).toBe("refused");
    expect(accessWords(client.state.connection)).toEqual({
      lead: "The request was denied.",
      rest: " Nothing changed. This device can still read.",
      action: "Request again",
    });
    expect(client.state.connection).toMatchObject({ scopes: [...READ_SCOPES], canWrite: false });
    expect(held(storage, PROTECTED)).toEqual([...READ_SCOPES]);
    client.stop();
  });
});

describe("the access line's states", () => {
  const at = (
    status: ScopeUpgradeStatus,
    change: Partial<ConnectionState> = {},
  ): ConnectionState => ({
    ...initialConnectionState,
    status: "connected",
    paired: true,
    scopes: [...READ_SCOPES],
    requestedScopes: [...READ_SCOPES],
    upgrade: {
      status,
      scopes: INTERACTIVE,
      requestId: "up-1234567890",
      approveCommand: "openclaw devices approve up-1234567890",
      approveNote: null,
      error: status === "error" ? "The gateway didn't answer." : null,
    },
    ...change,
  });

  it.each<[ScopeUpgradeStatus, PhoneAccess, string, string | null]>([
    ["idle", "reads", "Read-only.", "Request access"],
    ["requesting", "asking", "Asking the gateway…", null],
    ["pending", "waiting", "Waiting for the gateway's owner.", null],
    ["approved", "approved", "Approved.", null],
    ["rejected", "refused", "The request was denied.", "Request again"],
    ["expired", "expired", "The request expired", "Request again"],
    ["error", "failed", "Couldn't send the request.", "Try again"],
  ])("%s is %s: %s", (status, access, lead, action) => {
    const connection = at(status);
    expect(phoneAccess(connection)).toBe(access);
    expect(accessWords(connection, "Otto")).toMatchObject({ lead, action });
    // Asking needs the gateway: offline, the line only explains.
    expect(accessWords({ ...connection, status: "reconnecting" }, "Otto")?.action).toBeNull();
  });

  it("says a failure's reason, and the approve command only while waiting", () => {
    expect(accessWords(at("error"))?.rest).toBe(" The gateway didn't answer.");
    expect(shownCommand(at("pending"), (text) => text)).toBe(
      "openclaw devices approve up-1234567890",
    );
    expect(shownCommand(at("rejected"), (text) => text)).toBeNull();
  });

  it("writes once the connection holds write, offline too while it means to hold it", () => {
    const writes = { scopes: INTERACTIVE, requestedScopes: INTERACTIVE, canWrite: true };
    expect(phoneAccess(at("idle", writes))).toBe("writes");
    expect(phoneAccess(at("idle", { ...writes, status: "reconnecting", canWrite: false }))).toBe(
      "writes",
    );
  });

  it("a first pairing granted less than sending asks for nothing more", () => {
    const connection = at("idle", { fullPairing: true });
    expect(phoneAccess(connection)).toBe("granted-less");
    expect(accessWords(connection, "Otto")).toEqual({
      lead: "OpenClaw granted read access only.",
      rest: " You can follow Otto's work here.",
      action: null,
    });
  });
});

describe("nothing at the admin tier", () => {
  it("is ever asked for: admin, device access and full control are refused before anything is sent", async () => {
    const { gateway } = pairingGateway({ approved: true });
    const storage = await pairedToRead(gateway);
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-1" });
    gateway.handlers["device.scopes.waitUpgrade"] = () => new Promise(() => {});
    const { client, session } = phone(gateway, storage);
    await client.start({ resume: true });
    await connected(client);
    await expect(session.apply({ type: "requestAccess", tier: "admin" })).rejects.toThrow();
    await expect(session.apply({ type: "requestAccess", tier: "pairing" })).rejects.toThrow();
    await expect(
      client.requestFullControl({
        gatewayUrl: PROTECTED,
        deviceId: "device-1",
        stamp: {
          gatewayId: client.state.connection.gatewayId,
          target: client.state.connection.target,
        },
      }),
    ).rejects.toThrow();
    expect(gateway.calls("device.scopes.requestUpgrade")).toEqual([]);
    client.stop();
  });

  it("is done, by a phone whose gateway grants it everything: it sends only what reading, sending, stopping and reading a task use", async () => {
    // The gateway's owner granted all six: the phone uses only what it signed for.
    const { gateway } = pairingGateway({
      approved: true,
      grant: [...INTERACTIVE_SCOPES, "operator.admin", "operator.pairing"],
    });
    gateway.handlers["agents.list"] = () => ({
      defaultId: "otto",
      agents: [{ id: "otto", identity: { name: "Otto" } }],
    });
    const key = "agent:otto:main";
    const row = { key, agentId: "otto", updatedAt: 1, unread: true };
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: [row], hasMore: false },
    });
    gateway.handlers["sessions.list"] = () => ({ sessions: [row], hasMore: false });
    gateway.handlers["sessions.patch"] = () => ({ ok: true });
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-1" });
    gateway.handlers["chat.send"] = () => ({ runId: "run-1", status: "started" });
    gateway.handlers["chat.abort"] = () => ({ ok: true, aborted: true });
    const { client, session } = phone(gateway);
    await client.start();
    await client.connect({ url: PROTECTED, token: SHARED });
    await until(
      () =>
        client.state.connection.status === "connected" && client.state.discovery.status === "ready",
    );
    expect(client.state.connection).toMatchObject({ canWrite: true, canAdmin: false });
    await session.apply({ type: "openSession", key });
    await until(() => client.state.transcripts[key]?.status === "ready");
    await session.apply({ type: "markTask", key, unread: false, opened: true });
    client.sendMessage(key, "hello");
    await until(() => gateway.calls("chat.send").length === 1);
    gateway.emit("agent", agentEvent("run-1", 1, "lifecycle", { phase: "start" }, key));
    await until(() => client.state.transcripts[key]!.runs.some((run) => run.id === "run-1"));
    await client.stopRun(key, "run-1");
    await sleep(200);
    expect(gateway.calls("sessions.patch")).toEqual([
      expect.objectContaining({ key, unread: false }),
    ]);
    // What a phone may send. A core feature that starts sending anything else here fails this:
    // decide whether the phone should, and keep it off by its own option if not.
    const sent = new Set(gateway.requests.map((request) => request.method));
    expect([...sent].filter((method) => !PHONE_METHODS.includes(method))).toEqual([]);
    expect(
      gateway.connects.every((c) =>
        (c as ConnectParams).scopes.every((s) => INTERACTIVE.includes(s)),
      ),
    ).toBe(true);
    client.stop();
  });
});

describe("credentials on iPhone", () => {
  it("never show in the access line: a failure that repeats the device token, or an approve command that carries one", async () => {
    const { gateway } = pairingGateway({ approved: true });
    const secrets = createSecrets();
    const storage = learningStore(await pairedToRead(gateway), secrets);
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-1" });
    gateway.handlers["device.scopes.waitUpgrade"] = () => {
      throw new GatewayError({
        code: "UNAVAILABLE",
        message: `token ${ISSUED} is not allowed here`,
      });
    };
    const { client, session } = phone(gateway, storage as never);
    await client.start({ resume: true });
    await connected(client);
    await session.apply({ type: "requestAccess" }).catch(() => {});
    await until(() => client.state.connection.upgrade.status === "error");
    const words = accessWords(client.state.connection)!;
    expect(words.action).toBe("Try again");
    // What the line shows goes through the host's redaction, as every screen's words do: core
    // keeps the gateway's words as they came (`connection.upgrade.error`).
    expect(words.rest).toContain(ISSUED);
    const shown = secrets.redact(`${words.lead}${words.rest}`);
    for (const secret of [SHARED, ISSUED]) expect(shown).not.toContain(secret);
    const carrying = {
      ...client.state.connection,
      upgrade: {
        ...client.state.connection.upgrade,
        status: "pending" as const,
        approveCommand: `openclaw devices approve up-1 --token ${ISSUED}`,
      },
    };
    expect(shownCommand(carrying, secrets.redact)).toBeNull();
    client.stop();
  });
});

describe("unread on iPhone", () => {
  const otto = {
    id: "otto",
    name: "Otto",
    emoji: null,
    avatarUrl: null,
    theme: null,
    model: null,
    isDefault: true,
  };
  const task = {
    key: "agent:otto:main",
    botId: "otto",
    sessionId: null,
    title: "main",
    preview: null,
    updatedAt: 10,
    status: "idle" as const,
    unread: true,
  };
  const state = (scopes: string[]): ClawtrateState => ({
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayUrl: PROTECTED,
      scopes,
      requestedScopes: scopes,
      canWrite: scopes.includes("operator.write"),
    },
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
    bots: [otto],
    tasksByBot: { otto: [task] },
  });
  // The phone has read the task as it now is.
  const seen = { [task.key]: 10 };

  it("is the gateway's while the connection writes: a task it marks unread shows so, whatever the phone read", () => {
    const writes = state(INTERACTIVE);
    expect(unreadSeenOnPhone(writes, seen)).toEqual({});
    expect(homeModel(writes, seen, 20).rows[0]!.unread).toBe(true);
  });

  it("is the phone's own reads while it reads, which the gateway never hears", () => {
    const reads = state([...READ_SCOPES]);
    expect(unreadSeenOnPhone(reads, seen)).toBe(seen);
    expect(homeModel(reads, seen, 20).rows[0]!.unread).toBe(false);
  });

  it("opening a task reads it on the gateway only while the connection writes", async () => {
    for (const write of [false, true]) {
      const { gateway } = pairingGateway({ approved: true });
      const row = { key: task.key, agentId: "otto", updatedAt: 1, unread: true };
      gateway.handlers["sessions.subscribe"] = () => ({
        subscribed: true,
        list: { sessions: [row], hasMore: false },
      });
      gateway.handlers["sessions.patch"] = () => ({ ok: true });
      const { client, session } = phone(gateway);
      await client.start();
      await client.connect({ url: write ? PROTECTED : PLAIN, token: SHARED });
      await until(
        () => client.state.connection.canWrite === write && !!client.state.tasksByBot.otto,
      );
      await session.apply({ type: "markTask", key: task.key, unread: false, opened: true });
      await sleep(50);
      expect(gateway.calls("sessions.patch")).toHaveLength(write ? 1 : 0);
      client.stop();
    }
  });
});
