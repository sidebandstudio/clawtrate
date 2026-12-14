// Losing access, operation by operation: send, Stop, answering a question and
// resolving an approval, started before and after the connection stopped for
// good. None waits forever, each stays retryable, read access is kept, and
// nothing reaches the gateway that it would refuse.

import { describe, expect, it } from "vitest";
import { ClawtrateClient, ROUTE_IDENTITY_CHANGED, type ClientOptions } from "../src/client.ts";
import { initialScopeUpgrade } from "../src/types.ts";
import { ADMIN_SCOPES, INTERACTIVE_SCOPES, READ_SCOPES } from "../src/scopes.ts";
import { agentEvent, FAST, KEY, ONCE, openTask, questionRecord, URL_A } from "./client-harness.ts";
import {
  deferred,
  FakeGateway,
  helloOk,
  memoryStorage,
  sleep,
  testHost,
  tokenKey,
  until,
} from "./fake-gateway.ts";

type ConnectParams = { scopes: string[]; auth?: { deviceToken?: string } };

const execItem = (id: string) => ({
  id,
  request: {
    command: "uname -s",
    host: "gateway",
    sessionKey: KEY,
    runId: "run-1",
    allowedDecisions: ["allow-once", "deny"],
  },
  createdAtMs: 1,
  expiresAtMs: 9_000_000_000_000,
});

function gatewayWithWork() {
  const gateway = new FakeGateway();
  gateway.connectReply = (params) => {
    const { scopes, auth } = params as ConnectParams;
    return { ok: true, payload: helloOk(scopes, auth?.deviceToken ?? "device-token") };
  };
  gateway.handlers["chat.history"] = () => ({ messages: [], inFlightRun: { runId: "run-1" } });
  gateway.handlers["chat.send"] = () => ({ runId: "run-new", status: "started" });
  gateway.handlers["chat.abort"] = () => ({ ok: true, aborted: true });
  gateway.handlers["question.resolve"] = () => ({ status: "answered" });
  gateway.handlers["exec.approval.resolve"] = () => ({ ok: true });
  gateway.handlers["question.list"] = () => ({ questions: [questionRecord("ask_1", "run-1")] });
  gateway.handlers["exec.approval.list"] = () => [execItem("ap-1")];
  gateway.handlers["plugin.approval.list"] = () => [];
  gateway.handlers["openclaw.approval.list"] = () => [];
  return gateway;
}

const revoked = {
  ok: false as const,
  error: {
    code: "UNAUTHORIZED",
    message: "device token mismatch",
    details: { code: "AUTH_DEVICE_TOKEN_MISMATCH", recommendedNextStep: "re_pair" },
  },
};

const ACTIONS = ["chat.send", "chat.abort", "question.resolve", "exec.approval.resolve"];

async function withWork() {
  const gateway = gatewayWithWork();
  const opened = await openTask({ gateway, held: INTERACTIVE_SCOPES });
  gateway.emit("agent", agentEvent("run-1", 1, "lifecycle", { phase: "start" }));
  await until(
    () => opened.transcript().questions.length === 1 && opened.transcript().approvals.length === 1,
  );
  return opened;
}

/** Start all four operations; each settles one way or the other. */
function startAll(client: Awaited<ReturnType<typeof withWork>>["client"]) {
  // A question is pending: a plain message would be held. Steer is not wanted here, so queue it.
  const messageId = client.sendMessage(KEY, "after this", { mode: "queue" });
  const settled = (promise: Promise<unknown>) =>
    promise.then(
      () => "resolved",
      (error: Error) => error.message,
    );
  return {
    messageId,
    stop: settled(client.stopRun(KEY, "run-1")),
    answer: settled(client.answerQuestion(KEY, "ask_1", { color: ["Blue"] })),
    approval: settled(client.resolveApproval(KEY, "ap-1", "deny")),
  };
}

describe("operations across a terminal connection failure (A3)", () => {
  it("started before the failure: all are refused when it stops, none waits", async () => {
    const { client, gateway, transcript } = await withWork();
    gateway.connectReply = () => revoked;
    gateway.dropAll();
    await until(() => client.state.connection.status !== "connected");
    const pending = startAll(client);
    await until(() => client.state.connection.status === "error");
    expect(await pending.answer).toMatch(/stopped|refused|Not connected/);
    expect(await pending.approval).toMatch(/stopped|refused|Not connected/);
    expect(await pending.stop).toBe("resolved");
    expect(client.pendingAccessWaiters).toBe(0);
    for (const method of ACTIONS) expect(gateway.calls(method)).toEqual([]);
    // The run went back to how it was, with the reason; the question and approval can be tried again.
    expect(transcript().runs.find((run) => run.id === "run-1")).toMatchObject({
      state: "waiting",
      stopError: expect.any(String),
    });
    expect(transcript().questions[0]).toMatchObject({ status: "pending", submitting: false });
    expect(transcript().approvals[0]).toMatchObject({ status: "pending", submitting: false });
    client.stop();
  });

  it("started after the failure: each fails at once and stays retryable", async () => {
    const { client, gateway, transcript } = await withWork();
    gateway.connectReply = () => revoked;
    gateway.dropAll();
    await until(() => client.state.connection.status === "error");
    const pending = startAll(client);
    expect(await pending.answer).toMatch(/Not connected/);
    expect(await pending.approval).toMatch(/Not connected/);
    expect(await pending.stop).toBe("resolved");
    // The question is still pending, so the message is held, however it was sent (§15).
    const held = transcript().outbox.find((each) => each.id === pending.messageId)!;
    expect(held.status).toBe("held");
    expect(client.pendingAccessWaiters).toBe(0);
    expect(transcript().runs.find((run) => run.id === "run-1")!.state).toBe("waiting");
    for (const method of ACTIONS) expect(gateway.calls(method)).toEqual([]);
    // Read state is kept on screen.
    expect(transcript().status).toBe("ready");
    client.stop();
  });

  it("a new task's message sent after the failure fails visibly and is retried once access is back", async () => {
    const gateway = gatewayWithWork();
    gateway.handlers["chat.history"] = () => ({ messages: [] });
    gateway.handlers["question.list"] = () => ({ questions: [] });
    gateway.handlers["exec.approval.list"] = () => [];
    const { client, transcript } = await openTask({ gateway, held: INTERACTIVE_SCOPES });
    const accepting = gateway.connectReply;
    gateway.connectReply = () => revoked;
    gateway.dropAll();
    await until(() => client.state.connection.status === "error");
    const id = client.sendMessage(KEY, "hello");
    await until(() => transcript().outbox[0]?.status === "failed");
    expect(transcript().runs.every((run) => run.state !== "running")).toBe(true);
    expect(client.pendingAccessWaiters).toBe(0);
    expect(gateway.calls("chat.send")).toEqual([]);
    // The revoked token is gone: the device reconnects read-only, and the retry asks for access again.
    gateway.connectReply = accepting;
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-1" });
    gateway.handlers["device.scopes.waitUpgrade"] = () => ({
      status: "approved",
      requestId: "up-1",
      deviceToken: "rotated",
      scopes: [...INTERACTIVE_SCOPES],
    });
    await client.retryNow();
    await until(() => client.state.connection.status === "connected");
    expect(client.state.connection.canWrite).toBe(false);
    client.retryMessage(KEY, id);
    await until(() => gateway.calls("chat.send").length === 1);
    await sleep(30);
    expect(gateway.calls("chat.send")).toEqual([
      expect.objectContaining({ idempotencyKey: id, message: "hello" }),
    ]);
    client.stop();
  });
});

describe("a capped grant, then an action needing what it left out", () => {
  it.each([
    ["answering a question", "question.resolve"],
    ["resolving an approval", "exec.approval.resolve"],
  ])("%s asks for access again and completes on the second grant", async (_name, method) => {
    const gateway = gatewayWithWork();
    let requests = 0;
    const waits = [deferred<unknown>(), deferred<unknown>()];
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({
      requestId: `up-${(requests += 1)}`,
    });
    gateway.handlers["device.scopes.waitUpgrade"] = () => waits[requests - 1]!.promise;
    const { client, transcript } = await openTask({ gateway, held: READ_SCOPES });
    gateway.emit("agent", agentEvent("run-1", 1, "lifecycle", { phase: "start" }));
    await client.requestAccess();
    await until(() => requests === 1);
    waits[0]!.resolve({
      status: "approved",
      requestId: "up-1",
      deviceToken: "rotated",
      scopes: ["operator.read", "operator.write"],
    });
    await until(() => client.state.connection.canWrite);
    expect(client.state.connection).toMatchObject({ canAnswer: false, canApprove: false });
    // Without the scopes the lists were not read; the events still bring the cards.
    gateway.emit("question.requested", questionRecord("ask_1", "run-1"));
    gateway.emit("exec.approval.requested", execItem("ap-1"));
    await until(() => transcript().questions.length === 1 && transcript().approvals.length === 1);
    const action =
      method === "question.resolve"
        ? client.answerQuestion(KEY, "ask_1", { color: ["Blue"] })
        : client.resolveApproval(KEY, "ap-1", "deny");
    await until(() => requests === 2);
    expect(gateway.calls(method)).toEqual([]);
    expect(client.pendingAccessWaiters).toBe(1);
    expect(client.state.connection.scopes).toContain("operator.read");
    waits[1]!.resolve({
      status: "approved",
      requestId: "up-2",
      deviceToken: "rotated-2",
      scopes: [...INTERACTIVE_SCOPES],
    });
    await action;
    expect(gateway.calls(method)).toHaveLength(1);
    expect(client.pendingAccessWaiters).toBe(0);
    expect(client.state.connection).toMatchObject({
      canWrite: true,
      canAnswer: true,
      canApprove: true,
    });
    client.stop();
  });
});

describe("an upgrade waiting when the connection stops for good", () => {
  it("ends a pending request when the socket drops and the reconnect gets AUTH_DEVICE_TOKEN_MISMATCH; the next connection starts without it", async () => {
    const gateway = gatewayWithWork();
    const wait = deferred<unknown>();
    let activeToken = "device-token";
    gateway.connectReply = (params) => {
      const { scopes, auth } = params as ConnectParams;
      if (auth?.deviceToken && auth.deviceToken !== activeToken) return revoked;
      return { ok: true, payload: helloOk(scopes, auth?.deviceToken ?? activeToken) };
    };
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-1" });
    gateway.handlers["device.scopes.waitUpgrade"] = () => wait.promise;

    const { client } = await openTask({ gateway, held: INTERACTIVE_SCOPES });
    await client.requestAccess("admin");
    await until(() => client.state.connection.upgrade.status === "pending");
    expect(client.state.connection.upgrade).toMatchObject({
      status: "pending",
      scopes: [...ADMIN_SCOPES],
      requestId: "up-1",
    });

    // The gateway's owner approves, replacing the device token, and the waiting socket drops
    // before the new token reaches this client. The reconnect sends the old token and is refused.
    activeToken = "rotated-token";
    gateway.dropAll();
    await until(() => client.state.connection.error?.code === "AUTH_DEVICE_TOKEN_MISMATCH");

    expect(client.state.connection).toMatchObject({
      status: "error",
      paired: false,
      upgrade: {
        status: "error",
        scopes: [...ADMIN_SCOPES],
        requestId: null,
        approveCommand: null,
        approveNote: null,
        error: "Pair this device again.",
        stopped: true,
      },
    });

    // Paired again on the same gateway: the stop's words go as the new connection starts.
    gateway.connectReply = (params) => {
      const { scopes } = params as ConnectParams;
      return { ok: true, payload: helloOk(scopes, activeToken) };
    };
    await client.retryNow();
    await until(() => client.state.connection.status === "connected");
    expect(client.state.connection.upgrade).toEqual(initialScopeUpgrade);
    client.stop();
  });

  it("ends waiting when reconnecting stops after the socket drops", async () => {
    const gateway = gatewayWithWork();
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-2" });
    gateway.handlers["device.scopes.waitUpgrade"] = () => new Promise(() => {});
    const storage = memoryStorage({
      connection: JSON.stringify({ url: URL_A, token: null }),
      [tokenKey(URL_A)]: JSON.stringify({
        token: "device-token",
        grantedScopes: READ_SCOPES,
        heldScopes: READ_SCOPES,
      }),
    });
    const host = testHost(gateway, storage);
    let failSockets = false;
    const createWebSocket = host.createWebSocket;
    host.createWebSocket = (url) => {
      if (failSockets) throw new Error("socket blocked");
      return createWebSocket(url);
    };
    const client = new ClawtrateClient(host, FAST);
    await client.start();
    await until(() => client.state.connection.status === "connected");

    await client.requestAccess();
    await until(() => client.state.connection.upgrade.status === "pending");

    failSockets = true;
    gateway.dropAll();
    await until(() => client.state.connection.error?.code === "STOPPED");

    expect(client.state.connection.upgrade).toMatchObject({
      status: "error",
      scopes: [...INTERACTIVE_SCOPES],
      requestId: null,
      approveCommand: null,
      approveNote: null,
      error: null,
      stopped: true,
    });
    // A Retry starts a new connection, and the stopped request goes with that stop.
    failSockets = false;
    await client.retryNow();
    await until(() => client.state.connection.status === "connected");
    expect(client.state.connection.upgrade).toEqual(initialScopeUpgrade);
    client.stop();
  });

  it("ends a pending request on Disconnect, so Reconnect starts without it (#2009)", async () => {
    const gateway = gatewayWithWork();
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-4" });
    gateway.handlers["device.scopes.waitUpgrade"] = () => new Promise(() => {});
    const { client } = await openTask({ gateway, held: READ_SCOPES });
    await client.requestAccess();
    await until(() => client.state.connection.upgrade.status === "pending");

    await client.suspend();
    expect(client.state.connection).toMatchObject({
      status: "disconnected",
      upgrade: {
        status: "error",
        scopes: [...INTERACTIVE_SCOPES],
        requestId: null,
        approveCommand: null,
        approveNote: null,
        error: null,
        stopped: true,
      },
    });

    await client.retryNow();
    await until(() => client.state.connection.status === "connected");
    expect(client.state.connection.upgrade).toEqual(initialScopeUpgrade);
    client.stop();
  });

  it("keeps an approval it received when the reconnect that follows it is refused", async () => {
    const gateway = gatewayWithWork();
    const wait = deferred<unknown>();
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-3" });
    gateway.handlers["device.scopes.waitUpgrade"] = () => wait.promise;
    const { client } = await openTask({ gateway, held: READ_SCOPES });
    await client.requestAccess();
    await until(() => client.state.connection.upgrade.status === "pending");

    // The grant arrives and its token is saved; the reconnect with it is then refused for good.
    gateway.connectReply = () => revoked;
    wait.resolve({
      status: "approved",
      requestId: "up-3",
      deviceToken: "rotated",
      scopes: [...INTERACTIVE_SCOPES],
    });
    await until(() => client.state.connection.status === "error");
    expect(client.state.connection.upgrade).toMatchObject({ status: "approved", error: null });
    expect(client.state.connection.upgrade.stopped).not.toBe(true);
    client.stop();
  });
});

describe("writes waiting for access when the connection stops in other ways (#2009)", () => {
  const ROUTE = ".openclaw-clawtrate";
  const mismatch = {
    ok: false as const,
    error: {
      code: "INVALID_REQUEST",
      message: "protocol mismatch",
      details: { code: "PROTOCOL_MISMATCH", expectedProtocol: 5 },
    },
  };
  const pairing = (requestId: string, recommendedNextStep?: string) => ({
    ok: false as const,
    error: {
      code: "NOT_PAIRED",
      message: "device pairing required",
      details: {
        code: "PAIRING_REQUIRED",
        reason: "not-paired",
        requestId,
        deviceId: "device-1",
        requestedRole: "operator",
        requestedScopes: [...READ_SCOPES],
        ...(recommendedNextStep ? { recommendedNextStep } : {}),
      },
    },
  });

  /** A route the host proves while `proved`, saying why once a proof of it refused a socket. */
  function provedRoute(gateway: FakeGateway, proved: () => boolean) {
    let refused: string | null = null;
    return {
      createSocket: (url: string) => gateway.createWebSocket(url),
      verify: async () => {
        refused = proved() ? null : "This computer's gateway couldn't be checked.";
        return refused === null;
      },
      refusal: () => refused,
    };
  }

  const routed = () =>
    memoryStorage({
      connection: JSON.stringify({ url: URL_A, token: null, route: ROUTE }),
      [tokenKey(URL_A)]: JSON.stringify({
        token: "device-token",
        grantedScopes: READ_SCOPES,
        heldScopes: READ_SCOPES,
        route: ROUTE,
      }),
    });

  /** A read connection whose answer to a question waits for access, its request pending. */
  async function waitingAnswer(
    options: (gateway: FakeGateway) => {
      storage?: ReturnType<typeof memoryStorage>;
      client?: ClientOptions;
    } = () => ({}),
  ) {
    const gateway = gatewayWithWork();
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-5" });
    gateway.handlers["device.scopes.waitUpgrade"] = () => new Promise(() => {});
    const opened = await openTask({ gateway, held: READ_SCOPES, ...options(gateway) });
    gateway.emit("agent", agentEvent("run-1", 1, "lifecycle", { phase: "start" }));
    gateway.emit("question.requested", questionRecord("ask_1", "run-1"));
    await until(() => opened.transcript().questions.length === 1);
    const answer = opened.client.answerQuestion(KEY, "ask_1", { color: ["Blue"] }).then(
      () => "answered",
      (error: Error) => error.message,
    );
    await until(() => opened.client.state.connection.upgrade.status === "pending");
    expect(opened.client.pendingAccessWaiters).toBe(1);
    return { client: opened.client, gateway, answer };
  }

  const stoppedRequest = {
    status: "error",
    scopes: [...INTERACTIVE_SCOPES],
    requestId: null,
    approveCommand: null,
    approveNote: null,
    error: null,
    stopped: true,
  };

  it.each([
    {
      stop: "the gateway greets with a protocol outside this client's range",
      run: async () => {
        const waiting = await waitingAnswer();
        waiting.gateway.connectReply = (params) => ({
          ok: true,
          payload: { ...helloOk((params as ConnectParams).scopes, "device-token"), protocol: 5 },
        });
        waiting.gateway.dropAll();
        await until(() => waiting.client.state.connection.error?.code === "PROTOCOL_MISMATCH");
        return { waiting, upgrade: stoppedRequest };
      },
    },
    {
      stop: "the gateway refuses the connect for its protocol",
      run: async () => {
        const waiting = await waitingAnswer();
        waiting.gateway.connectReply = () => mismatch;
        waiting.gateway.dropAll();
        await until(() => waiting.client.state.connection.error?.code === "PROTOCOL_MISMATCH");
        return { waiting, upgrade: stoppedRequest };
      },
    },
    {
      stop: "the gateway's pairing request for this device ends",
      run: async () => {
        const waiting = await waitingAnswer();
        let asked = 0;
        waiting.gateway.connectReply = () => pairing(`req-${(asked += 1)}`);
        waiting.gateway.dropAll();
        await until(() => waiting.client.state.connection.status === "pairing");
        // Check now: the gateway answers with a new request, so the one shown is gone.
        await waiting.client.retryNow();
        await until(() => waiting.client.state.connection.error?.code === "PAIRING_ENDED");
        return { waiting, upgrade: stoppedRequest };
      },
    },
    {
      stop: "the gateway asks this device to pair, and not to wait for it",
      run: async () => {
        const waiting = await waitingAnswer();
        waiting.gateway.connectReply = () => pairing("req-1", "review_auth_configuration");
        waiting.gateway.dropAll();
        await until(() => waiting.client.state.connection.status === "pairing");
        return { waiting, upgrade: stoppedRequest };
      },
    },
    {
      stop: "the host stops allowing the gateway before a reconnect",
      run: async () => {
        let allowed = true;
        const waiting = await waitingAnswer(() => ({
          client: { allowGatewayUrl: () => allowed },
        }));
        allowed = false;
        waiting.gateway.dropAll();
        await until(() => waiting.client.state.connection.error?.code === "GATEWAY_NOT_ALLOWED");
        return { waiting, upgrade: stoppedRequest };
      },
    },
    {
      stop: "the host stops allowing the gateway before Retry",
      run: async () => {
        let allowed = true;
        const waiting = await waitingAnswer(() => ({
          client: { reconnect: ONCE.reconnect!, allowGatewayUrl: () => allowed },
        }));
        waiting.gateway.dropAll();
        await until(() => waiting.client.state.connection.status === "reconnecting");
        allowed = false;
        await waiting.client.retryNow();
        await until(() => waiting.client.state.connection.error?.code === "GATEWAY_NOT_ALLOWED");
        // Nothing of the gateway's is kept, its request included.
        return { waiting, upgrade: initialScopeUpgrade };
      },
    },
    {
      stop: "the host can no longer prove the gateway's route at Retry",
      run: async () => {
        let available = true;
        const waiting = await waitingAnswer((gateway) => ({
          storage: routed(),
          client: {
            reconnect: ONCE.reconnect!,
            localConnect: () => (available ? provedRoute(gateway, () => true) : null),
          },
        }));
        waiting.gateway.dropAll();
        await until(() => waiting.client.state.connection.status === "reconnecting");
        available = false;
        await waiting.client.retryNow();
        await until(() => waiting.client.state.connection.error?.code === "LOCAL_UNVERIFIED");
        return { waiting, upgrade: stoppedRequest };
      },
    },
    {
      stop: "the host refuses a socket of the gateway's route",
      run: async () => {
        let proved = true;
        const waiting = await waitingAnswer((gateway) => {
          const route = provedRoute(gateway, () => proved);
          return { storage: routed(), client: { localConnect: () => route } };
        });
        proved = false;
        waiting.gateway.dropAll();
        await until(() => waiting.client.state.connection.error?.code === "LOCAL_UNVERIFIED");
        return { waiting, upgrade: stoppedRequest };
      },
    },
    {
      stop: "another gateway answers on the route",
      run: async () => {
        const identity = { id: "gateway-a" };
        const storage = routed();
        const waiting = await waitingAnswer((gateway) => {
          gateway.handlers["gateway.identity.get"] = () => ({ deviceId: identity.id });
          const route = provedRoute(gateway, () => true);
          return { storage, client: { localConnect: () => route } };
        });
        await until(() => storage.data.get("connection")!.includes("gateway-a"));
        identity.id = "gateway-b";
        waiting.gateway.dropAll();
        await until(() => waiting.client.state.connection.error?.code === ROUTE_IDENTITY_CHANGED);
        return { waiting, upgrade: stoppedRequest };
      },
    },
  ])("$stop: the request ends and the waiting answer fails", async ({ run }) => {
    const { waiting, upgrade } = await run();
    const { client, gateway, answer } = waiting;
    expect(client.state.connection.upgrade).toMatchObject(upgrade);
    expect(client.pendingAccessWaiters).toBe(0);
    expect(await answer).toBe("The connection stopped.");
    expect(gateway.calls("question.resolve")).toEqual([]);
    client.stop();
  });
});
