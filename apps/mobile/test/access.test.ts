// Write access on iPhone (#54): a first pairing at a protected address asks once for the
// interactive tier, any other address pairs to read, and a phone that reads asks for more only on
// a person's tap, through core's `requestAccess`, with each state of the request said in the
// desktop's words. Admin needs a separate request from New bot. No run is stopped but by
// the person's Stop, a task is read on the gateway only once the connection writes, and no
// credential shows.

import {
  ADMIN_NEEDS_PROTECTED,
  ADMIN_NEEDS_WRITE,
  ADMIN_SCOPES,
  ClawtrateClient,
  createBridgeSession,
  FULL_SCOPES,
  gatewayStamp,
  initialConnectionState,
  initialState,
  type BridgeCommand,
  type ClawtrateState,
  INTERACTIVE_SCOPES,
  READ_SCOPES,
  UPGRADE_STOPPED,
  type ConnectionState,
  type ScopeUpgradeStatus,
  type Task,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore } from "react";
import { create } from "react-test-renderer";
import { describe, expect, it, onTestFinished, vi } from "vitest";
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
import { agentEvent, questionRecord } from "../../../packages/core/test/client-harness.ts";
import { PHONE_CLIENT } from "../src/client-options.ts";
import { useGatewayRead } from "../src/gateway-read.ts";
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

// The app in the foreground or not, as iOS reports it.
const app = vi.hoisted(() => ({ state: "active", heard: new Set<() => void>() }));
vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return app.state;
    },
    addEventListener: (_event: string, heard: () => void) => {
      app.heard.add(heard);
      return { remove: () => app.heard.delete(heard) };
    },
  },
}));
function appGoes(state: "active" | "background") {
  app.state = state;
  for (const heard of app.heard) heard();
}

const PROTECTED = "wss://gateway.example";
const PLAIN = "ws://gateway.local:18789";
const SHARED = "shared-gateway-token-5e1a";
const ISSUED = "issued-device-token-77c2";
const ROTATED = "rotated-device-token-90bd";
const FAST = { reconnect: { initialMs: 20, maxMs: 40 } };
const INTERACTIVE = [...INTERACTIVE_SCOPES];

/**
 * Every method a phone with write access sends in the flows below: reads, and sending, stopping
 * (`chat.abort`, only after the person's Stop) and reading a task.
 */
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
  "sessions.list",
  "sessions.messages.subscribe",
  "sessions.patch",
  "sessions.subscribe",
  "skills.workshop.changes",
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

/** A task's chat, open on screen: what it reads on the gateway, as `Chat.tsx` runs it. */
function openChat(
  client: ClawtrateClient,
  session: ReturnType<typeof createBridgeSession>,
  key: string,
) {
  const send = (command: BridgeCommand) => session.apply(command);
  let shown: Task | undefined;
  function ChatReads() {
    const state = useSyncExternalStore(client.store.subscribe, client.store.get);
    shown =
      Object.values(state.tasksByBot)
        .flat()
        .find((each) => each.key === key) ?? shown;
    useGatewayRead(state.connection, shown!, state.transcripts[key]?.status === "ready", send);
    return null;
  }
  const renderer = create(createElement(ChatReads));
  return { close: () => renderer.unmount() };
}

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

  it("approved, but connected again without write: says what was granted and offers Request again, which asks again", async () => {
    const { gateway } = pairingGateway({ approved: true });
    const storage = await pairedToRead(gateway);
    const reply = gateway.connectReply!;
    // The rotated token's connection is granted less than its approval said.
    gateway.connectReply = (params, url) =>
      (params as ConnectParams).auth?.deviceToken === ROTATED
        ? { ok: true, payload: helloOk(["operator.read", "operator.approvals"], ROTATED) }
        : reply(params, url);
    let asks = 0;
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: `up-${(asks += 1)}` });
    gateway.handlers["device.scopes.waitUpgrade"] = () =>
      asks === 1
        ? { status: "approved", requestId: "up-1", deviceToken: ROTATED, scopes: INTERACTIVE }
        : new Promise(() => {});
    const { client, session } = phone(gateway, storage);
    await client.start({ resume: true });
    await connected(client);
    await session.apply({ type: "requestAccess" });
    await until(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.requestedScopes.includes("operator.write"),
    );
    expect(client.state.connection).toMatchObject({ canWrite: false, canApprove: true });
    expect(phoneAccess(client.state.connection)).toBe("granted-less");
    expect(accessWords(client.state.connection)).toEqual({
      lead: "OpenClaw granted reading and deciding approvals.",
      rest: " You can follow your bots' work here.",
      action: "Request again",
    });
    await session.apply({ type: "requestAccess" });
    await until(() => client.state.connection.upgrade.status === "pending");
    expect(gateway.calls("device.scopes.requestUpgrade")).toHaveLength(2);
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
    ["error", "failed", "The request didn't go through.", "Try again"],
  ])("%s is %s: %s", (status, access, lead, action) => {
    const connection = at(status);
    expect(phoneAccess(connection)).toBe(access);
    expect(accessWords(connection, "Otto")).toMatchObject({ lead, action });
    // Asking needs the gateway: offline, the line only explains.
    expect(accessWords({ ...connection, status: "reconnecting" }, "Otto")?.action).toBeNull();
  });

  it("says a failure in fixed words, not the gateway's, and the approve command only while waiting", () => {
    expect(accessWords(at("error"))?.rest).toBe(" This device can still read.");
    // Ended by the connection's stop: fixed words, never the stop's reason. Admin's line is the
    // same; its test below reaches it through a client.
    const stopped = (error: string | null) => ({
      ...at("error").upgrade,
      requestId: null,
      approveCommand: null,
      error,
      stopped: true,
    });
    expect(
      accessWords(
        at("error", {
          status: "error",
          paired: false,
          upgrade: stopped("Pair this device again."),
        }),
      ),
    ).toEqual({ lead: UPGRADE_STOPPED, rest: " Pair this device again.", action: null });
    expect(accessWords(at("error", { status: "error", upgrade: stopped(null) }))).toEqual({
      lead: UPGRADE_STOPPED,
      rest: "",
      action: null,
    });
    expect(shownCommand(at("pending"), (text) => text)).toBe(
      "openclaw devices approve up-1234567890",
    );
    expect(shownCommand(at("rejected"), (text) => text)).toBeNull();
  });

  it("offline, a waiting request promises nothing and shows no command: it may be asked again", () => {
    const offline = at("pending", { status: "reconnecting" });
    expect(accessWords(offline)).toEqual({
      lead: "Waiting for the gateway's owner.",
      rest: " The owner approves this request on the gateway's machine.",
      action: null,
    });
    expect(shownCommand(offline, (text) => text)).toBeNull();
  });

  it("approved, says it connects again until the connection that asks for write is in; connected without write, says what was granted and offers Request again", () => {
    expect(phoneAccess(at("approved"))).toBe("approved");
    const less = at("approved", {
      requestedScopes: INTERACTIVE,
      scopes: ["operator.read", "operator.approvals"],
    });
    expect(phoneAccess(less)).toBe("granted-less");
    expect(accessWords(less, "Otto")).toEqual({
      lead: "OpenClaw granted reading and deciding approvals.",
      rest: " You can follow Otto's work here.",
      action: "Request again",
    });
  });

  it("F-034: an admin approval whose reconnect comes back without admin says what was granted and asks again", () => {
    const asked = { status: "approved" as const, scopes: [...ADMIN_SCOPES] };
    const waiting = at("approved", {
      scopes: INTERACTIVE,
      requestedScopes: INTERACTIVE,
      canWrite: true,
      upgrade: { ...at("approved").upgrade, ...asked },
    });
    expect(phoneAccess(waiting, "admin")).toBe("approved");
    const less = { ...waiting, requestedScopes: [...ADMIN_SCOPES] };
    expect(phoneAccess(less, "admin")).toBe("granted-less");
    expect(accessWords(less, undefined, "admin")).toEqual({
      lead: "OpenClaw granted reading, sending and stopping, deciding approvals and answering questions.",
      rest: " Creating a bot needs admin access.",
      action: "Request again",
    });
  });

  it("writes once the connection holds write, offline too while it means to hold it", () => {
    const writes = { scopes: INTERACTIVE, requestedScopes: INTERACTIVE, canWrite: true };
    expect(phoneAccess(at("idle", writes))).toBe("writes");
    expect(phoneAccess(at("idle", { ...writes, status: "reconnecting", canWrite: false }))).toBe(
      "writes",
    );
  });

  it("a first pairing granted less than sending asks for nothing more, says what it got, and that pairing again is the way on", () => {
    const connection = at("idle", { fullPairing: true });
    expect(phoneAccess(connection)).toBe("granted-less");
    expect(accessWords(connection, "Otto")).toEqual({
      lead: "OpenClaw granted reading only.",
      rest: " You can follow Otto's work here. To send from this device, pair it again.",
      action: null,
    });
    const more = at("idle", {
      fullPairing: true,
      scopes: ["operator.read", "operator.questions"],
    });
    expect(accessWords(more)?.lead).toBe("OpenClaw granted reading and answering questions.");
  });
});

describe("admin on request", () => {
  it("F-034: admin requires a writing connection, and the phone never asks for device access or full control", async () => {
    const { gateway } = pairingGateway({ approved: true });
    const storage = await pairedToRead(gateway);
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-1" });
    gateway.handlers["device.scopes.waitUpgrade"] = () => new Promise(() => {});
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-1" });
    const { client, session } = phone(gateway, storage);
    await client.start({ resume: true });
    await until(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId !== null,
    );
    await expect(session.apply({ type: "requestAccess", tier: "admin" })).rejects.toThrow(
      "Connect with write access",
    );
    await expect(session.apply({ type: "requestAccess", tier: "pairing" })).rejects.toThrow(
      "This host asks for no device access.",
    );
    // Bound to this very connection, so only the phone's own rule can refuse it.
    await expect(
      client.requestFullControl({
        gatewayUrl: PROTECTED,
        deviceId: client.state.connection.deviceId!,
        stamp: gatewayStamp(client.state.connection),
      }),
    ).rejects.toThrow("This host does not ask for full control.");
    expect(gateway.calls("device.scopes.requestUpgrade")).toEqual([]);
    client.stop();
  });

  it("F-034: an admin request waiting when the connection drops asks for nothing once it comes back without write", async () => {
    const options: { approved: boolean; grant?: string[] } = { approved: true };
    const { gateway } = pairingGateway(options);
    const storage = await pairedToRead(gateway);
    const { client, session } = phone(gateway, storage);
    onTestFinished(() => client.stop());
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-1" });
    let asks = 0;
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: `up-${++asks}` });
    // The first request, for write, is approved; the second, for admin, is never answered.
    gateway.handlers["device.scopes.waitUpgrade"] = () =>
      asks === 1
        ? { status: "approved", requestId: "up-1", deviceToken: ROTATED, scopes: INTERACTIVE }
        : new Promise(() => {});
    await client.start({ resume: true });
    await connected(client);
    await session.apply({ type: "requestAccess" });
    await until(
      () => client.state.connection.canWrite && client.state.connection.status === "connected",
    );
    await session.apply({ type: "requestAccess", tier: "admin" });
    await until(() => gateway.calls("device.scopes.requestUpgrade").length === 2);

    // The socket drops while admin waits, and the gateway now grants this device only reading.
    options.grant = [...READ_SCOPES];
    gateway.dropAll();
    await until(
      () => client.state.connection.status === "connected" && !client.state.connection.canWrite,
    );
    await sleep(150);
    expect(gateway.calls("device.scopes.requestUpgrade")).toHaveLength(2);
    expect(client.state.connection.canAdmin).toBe(false);
    // The request ends as a failure that says why, not as one still waiting.
    expect(client.state.connection.upgrade).toMatchObject({
      status: "error",
      error: ADMIN_NEEDS_WRITE,
    });
    expect(phoneAccess(client.state.connection, "admin")).toBe("failed");
  });

  it("an admin request waiting when the connection stops on AUTH_DEVICE_TOKEN_MISMATCH stops saying Waiting for the gateway's owner", async () => {
    const { gateway } = pairingGateway({ approved: true });
    let activeToken = ISSUED;
    const baseReply = gateway.connectReply!;
    gateway.connectReply = (params, url) => {
      const { auth } = params as ConnectParams;
      if (auth?.deviceToken && auth.deviceToken !== activeToken) {
        return {
          ok: false,
          error: {
            code: "UNAUTHORIZED",
            message: "unauthorized: device token mismatch (rotate/reissue device token)",
            details: { code: "AUTH_DEVICE_TOKEN_MISMATCH", recommendedNextStep: "re_pair" },
          },
        };
      }
      return baseReply(params, url);
    };
    const { client, session } = phone(gateway);
    onTestFinished(() => client.stop());
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-1" });
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-1" });
    gateway.handlers["device.scopes.waitUpgrade"] = () => new Promise(() => {});

    await client.start();
    await client.connect({ url: PROTECTED, token: SHARED });
    await until(
      () => client.state.connection.status === "connected" && client.state.connection.canWrite,
    );

    await session.apply({ type: "requestAccess", tier: "admin" });
    await until(() => client.state.connection.upgrade.status === "pending");
    expect(accessWords(client.state.connection, undefined, "admin")?.lead).toBe(
      "Waiting for the gateway's owner.",
    );

    activeToken = ROTATED;
    gateway.dropAll();
    await until(() => client.state.connection.error?.code === "AUTH_DEVICE_TOKEN_MISMATCH");

    expect(phoneAccess(client.state.connection, "admin")).toBe("failed");
    expect(accessWords(client.state.connection, undefined, "admin")).toEqual({
      lead: UPGRADE_STOPPED,
      rest: " Pair this device again.",
      action: null,
    });
    expect(shownCommand(client.state.connection, (text) => text, "admin")).toBeNull();
  });

  it("F-034: at an unencrypted address a phone that writes asks for no admin, and the bar says why", async () => {
    const { gateway } = pairingGateway({ approved: true });
    const { client, session } = phone(gateway);
    onTestFinished(() => client.stop());
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-1" });
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-1" });
    gateway.handlers["device.scopes.waitUpgrade"] = () => ({
      status: "approved",
      requestId: "up-1",
      deviceToken: ROTATED,
      scopes: INTERACTIVE,
    });
    await client.start();
    await client.connect({ url: PLAIN, token: SHARED });
    await connected(client);
    await session.apply({ type: "requestAccess" });
    await until(
      () => client.state.connection.canWrite && client.state.connection.status === "connected",
    );
    expect(accessWords(client.state.connection, undefined, "admin")).toEqual({
      lead: "Admin access needed.",
      rest: ` Creating a bot changes the gateway's settings, which needs admin access. ${ADMIN_NEEDS_PROTECTED}`,
      action: null,
    });
    await expect(session.apply({ type: "requestAccess", tier: "admin" })).rejects.toThrow(
      ADMIN_NEEDS_PROTECTED,
    );
    expect(gateway.calls("device.scopes.requestUpgrade")).toHaveLength(1);
  });

  it("F-034: a protected pairing can explicitly step up to admin and reconnect with the confirmed grant", async () => {
    const { gateway } = pairingGateway({ approved: true });
    const { client, session, storage } = phone(gateway);
    onTestFinished(() => client.stop());
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-1" });
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-1" });
    gateway.handlers["device.scopes.waitUpgrade"] = () => ({
      status: "approved",
      requestId: "up-1",
      deviceToken: ROTATED,
      scopes: FULL_SCOPES,
    });
    await client.start();
    await client.connect({ url: PROTECTED, token: SHARED });
    await until(() => client.state.connection.fullPairing);
    expect(client.state.connection.scopes).toEqual(INTERACTIVE);
    expect(gateway.calls("device.scopes.requestUpgrade")).toHaveLength(0);
    await session.apply({ type: "requestAccess", tier: "admin" });
    await until(() => client.state.connection.canAdmin);
    expect(gateway.calls("device.scopes.requestUpgrade")).toEqual([
      expect.objectContaining({ scopes: ADMIN_SCOPES }),
    ]);
    expect(held(storage, PROTECTED)).toEqual(ADMIN_SCOPES);
    expect(client.state.connection.scopes).toEqual(ADMIN_SCOPES);
  });

  it("is done, by a phone whose gateway grants it everything: it sends only what reading, sending, stopping and reading a task use, and stops a run only on the person's Stop", async () => {
    // It waits on what the phone does, not on timers, with limits of its own (20 seconds a wait,
    // 40 in all): a loaded machine slows every step of this long check.
    const ready = (check: () => boolean) => until(check, 20_000);
    // The gateway's owner granted all six: the phone uses only what it signed for.
    const { gateway } = pairingGateway({ approved: true, grant: [...FULL_SCOPES] });
    gateway.handlers["agents.list"] = () => ({
      defaultId: "otto",
      agents: [{ id: "otto", identity: { name: "Otto" } }],
    });
    const key = "agent:otto:main";
    const unnamed = "agent:otto:later";
    let row = { key, agentId: "otto", updatedAt: 2, unread: true };
    // A second page of tasks, with a task nobody named.
    const later = { key: unnamed, agentId: "otto", sessionId: "s-later", updatedAt: 1 };
    const page = (offset: unknown) =>
      offset === 1
        ? { sessions: [later], hasMore: false }
        : { sessions: [row], hasMore: true, nextOffset: 1 };
    gateway.handlers["sessions.subscribe"] = () => ({ subscribed: true, list: page(undefined) });
    gateway.handlers["sessions.list"] = (params) => page((params as { offset?: number }).offset);
    // A read is kept, as a gateway keeps it.
    gateway.handlers["sessions.patch"] = () => {
      row = { ...row, unread: false };
      setTimeout(() => gateway.emit("sessions.changed", {}), 0);
      return { ok: true };
    };
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-1" });
    // A question and an approval wait, in the other task.
    gateway.handlers["question.list"] = () => ({
      questions: [questionRecord("ask-1", "run-0", unnamed)],
    });
    gateway.handlers["exec.approval.list"] = () => [
      {
        id: "ap-1",
        request: { command: "uname -s", host: "gateway", sessionKey: unnamed, runId: "run-0" },
        createdAtMs: 1,
        expiresAtMs: 9_000_000_000_000,
      },
    ];
    gateway.handlers["chat.send"] = () => ({ runId: "run-1", status: "started" });
    gateway.handlers["chat.abort"] = () => ({ ok: true, aborted: true });
    const { client, session } = phone(gateway);
    await client.start();
    await client.connect({ url: PROTECTED, token: SHARED });
    await ready(
      () =>
        client.state.discovery.status === "ready" &&
        client.state.tasksByBot.otto?.some((task) => task.key === unnamed) === true,
    );
    expect(client.state.connection).toMatchObject({ canWrite: true, canAdmin: false });

    // The person opens the task: its chat reads it on the gateway.
    await session.apply({ type: "openSession", key });
    const chat = openChat(client, session, key);
    await ready(() => gateway.calls("sessions.patch").length === 1);
    expect(gateway.calls("sessions.patch")).toEqual([
      expect.objectContaining({ key, unread: false }),
    ]);

    // A run whose tool calls keep timing out goes on: the phone stops it only on the person's Stop.
    client.sendMessage(key, "hello");
    await ready(() => gateway.calls("chat.send").length === 1);
    gateway.emit("agent", agentEvent("run-1", 1, "lifecycle", { phase: "start" }, key));
    await ready(() => client.state.transcripts[key]!.runs.some((run) => run.id === "run-1"));
    for (const [seq, id] of [
      [2, "c1"],
      [4, "c2"],
      [6, "c3"],
    ] as const) {
      gateway.emit(
        "agent",
        agentEvent(
          "run-1",
          seq,
          "tool",
          { phase: "start", name: "exec", toolCallId: id, args: {} },
          key,
        ),
      );
      gateway.emit(
        "agent",
        agentEvent(
          "run-1",
          seq + 1,
          "tool",
          {
            phase: "result",
            name: "exec",
            toolCallId: id,
            isError: true,
            result: {
              content: [],
              details: { status: "failed", failureKind: "overall-timeout", timedOut: true },
            },
          },
          key,
        ),
      );
    }
    const run = () => client.state.transcripts[key]!.runs.find((each) => each.id === "run-1")!;
    // Every timeout taken in, the run still goes and nothing stopped it.
    await ready(
      () => run().steps.length === 3 && run().steps.every((step) => step.status === "failed"),
    );
    expect(run().state).toBe("running");
    expect(gateway.calls("chat.abort")).toEqual([]);
    await client.stopRun(key, "run-1");
    await ready(() => gateway.calls("chat.abort").length === 1 && run().state === "stopped");
    chat.close();
    // What a phone may send. A core feature that starts sending anything else here fails this:
    // decide whether the phone should, and keep it off by its own option if not.
    const sent = new Set(gateway.requests.map((request) => request.method));
    expect([...sent].filter((method) => !PHONE_METHODS.includes(method))).toEqual([]);
    expect(gateway.calls("chat.abort")).toHaveLength(1);
    expect(
      gateway.connects.every((c) =>
        (c as ConnectParams).scopes.every((s) => INTERACTIVE.includes(s)),
      ),
    ).toBe(true);
    client.stop();
  }, 40_000);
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
    // Core keeps the gateway's words without the token (`connection.upgrade.error`); the line says
    // fixed words instead, and still goes through the host's redaction, as every screen's do.
    expect(client.state.connection.upgrade.error).not.toContain(ISSUED);
    const shown = `${words.lead}${words.rest}`;
    expect(shown).toBe("The request didn't go through. This device can still read.");
    for (const secret of [SHARED, ISSUED]) expect(secrets.redact(shown)).not.toContain(secret);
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

  it("is the phone's own reads offline too, whatever it means to hold: the gateway's count only as granted", () => {
    const offline = state(INTERACTIVE);
    offline.connection = { ...offline.connection, status: "reconnecting", canWrite: false };
    expect(unreadSeenOnPhone(offline, seen)).toBe(seen);
  });

  /** A phone paired at `url`, its task's row listed unread, the gateway's reads counted. */
  async function withTask(url: string, extra: Record<string, unknown> = {}) {
    const { gateway, approve } = pairingGateway({ approved: true });
    let row: Record<string, unknown> = {
      key: task.key,
      agentId: "otto",
      updatedAt: 1,
      unread: true,
      ...extra,
    };
    const list = () => ({ sessions: [row], hasMore: false });
    gateway.handlers["sessions.subscribe"] = () => ({ subscribed: true, list: list() });
    gateway.handlers["sessions.list"] = list;
    gateway.handlers["sessions.patch"] = () => ({ ok: true });
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-1" });
    const reads = () => gateway.calls("sessions.patch").length;
    /** The gateway's row changes, and the list is read again. */
    const change = (next: Record<string, unknown>) => {
      row = { key: task.key, agentId: "otto", ...next };
      gateway.emit("sessions.changed", {});
    };
    return { gateway, approve, reads, change, ...phone(gateway) };
  }
  const listed = (client: ClawtrateClient) =>
    until(() => client.state.connection.gatewayId !== null && !!client.state.tasksByBot.otto);

  it("opening a task reads it on the gateway once the connection writes, after an approval too; then only a new reply, not a refresh or another device's mark", async () => {
    const { gateway, reads, change, client, session } = await withTask(PLAIN);
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-1" });
    const approval = deferred<unknown>();
    gateway.handlers["device.scopes.waitUpgrade"] = () => approval.promise;
    await client.start();
    await client.connect({ url: PLAIN, token: SHARED });
    await listed(client);
    await session.apply({ type: "openSession", key: task.key });
    const chat = openChat(client, session, task.key);
    await until(() => client.state.transcripts[task.key]?.status === "ready");
    await sleep(50);
    // Read access: nothing is read there.
    expect(reads()).toBe(0);
    await session.apply({ type: "requestAccess" });
    approval.resolve({
      status: "approved",
      requestId: "up-1",
      deviceToken: ROTATED,
      scopes: INTERACTIVE,
    });
    await until(() => reads() === 1);
    expect(gateway.calls("sessions.patch")).toEqual([
      expect.objectContaining({ key: task.key, unread: false }),
    ]);
    const shown = () => client.state.tasksByBot.otto?.find((each) => each.key === task.key);
    change({ updatedAt: 1, unread: false });
    await until(() => shown()?.unread === false);
    // A refresh that changes nothing the read depends on.
    change({ updatedAt: 1, unread: false });
    await sleep(100);
    expect(reads()).toBe(1);
    // Another device marks it unread while it is open here: it stays so.
    change({ updatedAt: 1, unread: true, markedUnreadAt: 9 });
    await until(() => shown()?.unreadMarker === 9);
    await sleep(100);
    expect(reads()).toBe(1);
    // A new reply while it is open is read.
    change({ updatedAt: 3, unread: true });
    await until(() => reads() === 2);
    chat.close();
    client.stop();
  });

  it("nothing is read while the app is away, and a read that failed is made again back in the foreground, one another device marked unread too", async () => {
    const { gateway, reads, client, session } = await withTask(PROTECTED, { markedUnreadAt: 5 });
    let fail = true;
    gateway.handlers["sessions.patch"] = () => {
      if (fail) throw new GatewayError({ code: "UNAVAILABLE", message: "try later" });
      return { ok: true };
    };
    await client.start();
    await client.connect({ url: PROTECTED, token: SHARED });
    await listed(client);
    appGoes("background");
    await session.apply({ type: "openSession", key: task.key });
    const chat = openChat(client, session, task.key);
    await until(() => client.state.transcripts[task.key]?.status === "ready");
    await sleep(50);
    expect(reads()).toBe(0);
    appGoes("active");
    await until(() => reads() === 1);
    fail = false;
    appGoes("background");
    await sleep(50);
    appGoes("active");
    await until(() => reads() === 2);
    chat.close();
    client.stop();
  });

  /** A phone with the task's chat open, its opening read held until `land`. */
  async function readHeld() {
    const opened = await withTask(PROTECTED);
    const first = deferred<unknown>();
    let patches = 0;
    // Each later read answers after a turn of the clock, as a socket does.
    opened.gateway.handlers["sessions.patch"] = () =>
      (patches += 1) === 1 ? first.promise : sleep(1).then(() => ({ ok: true }));
    const { client, session, reads } = opened;
    await client.start();
    await client.connect({ url: PROTECTED, token: SHARED });
    await listed(client);
    await session.apply({ type: "openSession", key: task.key });
    const chat = openChat(client, session, task.key);
    onTestFinished(() => {
      chat.close();
      client.stop();
    });
    await until(() => reads() === 1);
    const shown = () => client.state.tasksByBot.otto?.find((each) => each.key === task.key);
    return { ...opened, shown, land: () => first.resolve({ ok: true }) };
  }

  it("a reply that lands while the opening's read is out, unread throughout with no marker, is read once that read settles", async () => {
    const { reads, change, shown, land } = await readHeld();
    change({ updatedAt: 3, unread: true });
    await until(() => shown()?.updatedAt === 3);
    await sleep(50);
    // Nothing the read depends on changed: one read until the first lands.
    expect(reads()).toBe(1);
    land();
    await until(() => reads() === 2);
    await sleep(100);
    expect(reads()).toBe(2);
  });

  it("a refresh while the opening's read is out that brings nothing newer sends nothing more", async () => {
    const { reads, change, shown, land } = await readHeld();
    change({ updatedAt: 1, unread: true, label: "Renamed meanwhile" });
    await until(() => shown()?.title === "Renamed meanwhile");
    land();
    await sleep(150);
    expect(reads()).toBe(1);
  });

  it("a chat opened before the gateway names itself reads its task there once it has", async () => {
    const { gateway, reads, client, session } = await withTask(PROTECTED);
    await client.start();
    await client.connect({ url: PROTECTED, token: SHARED });
    await listed(client);
    // A reconnect whose gateway hasn't said who it is yet.
    const named = deferred<unknown>();
    gateway.handlers["gateway.identity.get"] = () => named.promise;
    gateway.dropAll();
    await until(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId === null,
    );
    await session.apply({ type: "openSession", key: task.key });
    const chat = openChat(client, session, task.key);
    await until(() => client.state.transcripts[task.key]?.status === "ready");
    await sleep(50);
    expect(reads()).toBe(0);
    named.resolve({ deviceId: "gateway-1" });
    await until(() => reads() === 1);
    chat.close();
    client.stop();
  });

  it("a chat left open across a Connect to another gateway reads nothing there, whatever its task's key", async () => {
    const { reads, client, session } = await withTask(PROTECTED);
    await client.start();
    await client.connect({ url: PROTECTED, token: SHARED });
    await listed(client);
    await session.apply({ type: "openSession", key: task.key });
    const chat = openChat(client, session, task.key);
    await until(() => reads() === 1);
    await client.connect({ url: "wss://other.example", token: SHARED });
    await until(
      () => client.state.connection.status === "connected" && client.state.connection.canWrite,
    );
    await listed(client);
    await session.apply({ type: "openSession", key: task.key });
    await until(() => client.state.transcripts[task.key]?.status === "ready");
    await sleep(100);
    expect(reads()).toBe(1);
    chat.close();
    client.stop();
  });
});
