import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  ClawtrateClient,
  INTERACTIVE_SCOPES,
  randomId,
  toBase64,
  utf8Bytes,
} from "@clawtrate/core";
import {
  FakeGateway,
  helloOk,
  memoryStorage,
  testHost,
  until,
} from "../../../packages/core/test/fake-gateway.ts";
import { prepareScanner } from "../src/host/scanner.ts";
import {
  createSetupCodes,
  inspectSetupCode,
  setupCodeConnectionProblem,
  setupCodeClaims,
  setupCodeSelection,
  setupWindowInsets,
  type SetupCodes,
} from "../src/setup-code.ts";

const sample = () => ({
  url: "wss://gateway.example/",
  expiresAtMs: 100,
  redeem: vi.fn(async () => {}),
  discard: vi.fn(),
});

function setupInput(form: string, fields: object = {}) {
  const raw = toBase64(
    utf8Bytes(
      JSON.stringify({
        url: "wss://gateway.example",
        bootstrapToken: randomId(),
        expiresAtMs: Date.now() + 60_000,
        ...fields,
      }),
    ),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const value = form === "bare" ? raw : JSON.stringify({ setupCode: raw, access: "limited" });
  return value;
}

describe("F-507 setup code entry", () => {
  it("checks for a camera before asking, and uses paste when access is off", async () => {
    const camera = {
      available: vi.fn(async () => false),
      requestAccess: vi.fn(async () => ({ granted: false })),
    };
    expect(await prepareScanner(camera, true, () => true)).toBe("no-camera");
    expect(camera.requestAccess).not.toHaveBeenCalled();
    camera.available.mockResolvedValue(true);
    expect(await prepareScanner(camera, false, () => true)).toBe("unavailable");
    expect(await prepareScanner(camera, true, () => false)).toBe("unavailable");
    expect(camera.requestAccess).not.toHaveBeenCalled();
    expect(await prepareScanner(camera, true, () => true)).toBe("camera-off");
    camera.requestAccess.mockResolvedValue({ granted: true });
    expect(await prepareScanner(camera, true, () => true)).toBe("ready");
  });

  it("reports invalid and cleartext without exposing parser errors", () => {
    const inspect = vi.fn<SetupCodes["inspect"]>(() => ({ problem: "invalid" }));
    const codes = { inspect, cancel: vi.fn() };
    expect(inspectSetupCode(codes, "an unrelated QR")).toEqual({ problem: "invalid" });
    inspect.mockReturnValue({ problem: "cleartext" });
    expect(inspectSetupCode(codes, "a recognized code")).toEqual({ problem: "cleartext" });
    expect(inspectSetupCode(codes, " the input ")).toEqual({ problem: "cleartext" });
    expect(inspect).toHaveBeenLastCalledWith("the input");
    inspect.mockImplementation(() => {
      throw new Error("candidate from the field");
    });
    expect(inspectSetupCode(codes, "unreadable")).toEqual({ problem: "invalid" });
    expect(inspectSetupCode(undefined, "unreadable")).toEqual({ problem: "unavailable" });
  });

  it("keeps the first validated review, consumes it once on Connect, and clears it on Back", async () => {
    const first = sample();
    const next = sample();
    const codes: SetupCodes = { inspect: () => ({ review: first }), cancel: vi.fn() };
    expect(inspectSetupCode(codes, "accepted by the stand-in")).toEqual({ review: first });
    const selection = setupCodeSelection();
    expect(selection.choose(first)).toBe(true);
    expect(selection.pending).toBe(true);
    expect(selection.choose(next)).toBe(false);
    expect(first.redeem).not.toHaveBeenCalled();
    const found = selection.take(99);
    expect(found).toEqual({ review: first });
    expect(selection.pending).toBe(false);
    expect(selection.take(99)).toBeNull();
    if (found && "review" in found) await found.review.redeem();
    expect(first.redeem).toHaveBeenCalledOnce();
    selection.choose(next);
    selection.clear();
    expect(selection.take(99)).toBeNull();
    expect(next.redeem).not.toHaveBeenCalled();
    expect(next.discard).toHaveBeenCalledOnce();
  });

  it("rechecks expiry when Connect is tapped", () => {
    const review = sample();
    const selection = setupCodeSelection();
    selection.choose(review);
    expect(selection.take(100)).toEqual({ problem: "expired" });
    expect(selection.take(100)).toBeNull();
    expect(review.discard).toHaveBeenCalledOnce();
  });

  it("only says what the gateway confirmed when a connection fails", () => {
    expect(setupCodeConnectionProblem("AUTH_BOOTSTRAP_TOKEN_INVALID")).toBe("code-refused");
    expect(setupCodeConnectionProblem("UNREACHABLE")).toBe("unreachable");
    expect(setupCodeConnectionProblem("unexpected gateway reply")).toBe("failed");
  });

  it.each(["bare", "limited"])(
    "connects %s codes from review through the shared client",
    async (form) => {
      const gateway = new FakeGateway();
      gateway.connectReply = () => ({
        ok: true,
        payload: helloOk([...INTERACTIVE_SCOPES], "device-token"),
      });
      const storage = memoryStorage();
      const client = new ClawtrateClient({
        ...testHost(gateway, storage),
        secureCredentials: async () => true,
      });
      onTestFinished(() => client.stop());
      const markInstalled = vi.fn();
      const codes = createSetupCodes(client, gateway.createWebSocket, markInstalled);
      const value = setupInput(form);
      const inspected = inspectSetupCode(codes, value);
      expect(inspected).toMatchObject({ review: { url: "wss://gateway.example" } });
      expect(gateway.connects).toHaveLength(0);
      if (!inspected || "problem" in inspected) throw new Error("Expected a code review");
      await inspected.review.redeem();
      await until(() => client.state.connection.status === "connected");
      expect(gateway.connects).toEqual([
        expect.objectContaining({ scopes: [...INTERACTIVE_SCOPES] }),
      ]);
      expect(markInstalled).toHaveBeenCalledOnce();
    },
  );

  it("cancels the core attempt while the phone waits for approval", async () => {
    const gateway = new FakeGateway();
    gateway.connectReply = () => ({
      ok: false,
      error: {
        code: "INVALID_REQUEST",
        message: "Pairing required",
        details: { code: "PAIRING_REQUIRED", requestId: "request-example" },
      },
    });
    const storage = memoryStorage();
    const client = new ClawtrateClient({
      ...testHost(gateway, storage),
      secureCredentials: async () => true,
    });
    onTestFinished(() => client.stop());
    const markInstalled = vi.fn();
    const codes = createSetupCodes(client, gateway.createWebSocket, markInstalled);
    const inspected = codes.inspect(setupInput("bare"));
    if ("problem" in inspected) throw new Error("Expected a code review");
    const attempt = inspected.review.redeem();
    await until(() => client.state.connection.status === "pairing");
    await codes.cancel();
    expect(client.state.connection.status).toBe("idle");
    expect(await attempt).toBeUndefined();
    expect(storage.data.size).toBe(0);
    expect(markInstalled).not.toHaveBeenCalled();
  });

  it.each(["cancelled while it waits", "dropped before the gateway answered"])(
    "a code whose first connection was %s goes again only to its address, and pairs once approved",
    async (ending) => {
      const gateway = new FakeGateway();
      let approved = false;
      gateway.connectReply = () => {
        // The gateway took the code and filed the request, and its answer never arrived.
        if (ending.startsWith("dropped") && gateway.connects.length === 1)
          gateway.sockets.at(-1)!.close(1006, "lost");
        return approved
          ? { ok: true, payload: helloOk([...INTERACTIVE_SCOPES], "device-token") }
          : {
              ok: false,
              error: {
                code: "INVALID_REQUEST",
                message: "Pairing required",
                details: { code: "PAIRING_REQUIRED", requestId: "request-example" },
              },
            };
      };
      const client = new ClawtrateClient({
        ...testHost(gateway),
        secureCredentials: async () => true,
      });
      onTestFinished(() => client.stop());
      const markInstalled = vi.fn();
      const codes = createSetupCodes(client, gateway.createWebSocket, markInstalled);
      const token = randomId();
      const value = setupInput("limited", { bootstrapToken: token });
      const redeem = (code = value) => {
        const inspected = codes.inspect(code);
        if ("problem" in inspected) throw new Error("Expected a code review");
        return inspected.review.redeem();
      };
      const first = redeem();
      if (ending.startsWith("cancelled")) {
        await until(() => client.state.connection.status === "pairing");
        await codes.cancel();
        expect(await first).toBeUndefined();
      } else {
        expect(await first).toBe("unreachable");
      }
      // The same code made to lead elsewhere: refused here, with nothing sent.
      const opened = gateway.sockets.length;
      const elsewhere = setupInput("limited", {
        bootstrapToken: token,
        url: "wss://other.example",
      });
      expect(await redeem(elsewhere)).toBe("code-refused");
      expect(gateway.sockets).toHaveLength(opened);
      const second = redeem();
      await until(() => client.state.connection.status === "pairing");
      approved = true;
      await client.retryNow();
      expect(await second).toBe("paired");
      expect(markInstalled).toHaveBeenCalledOnce();
      const sent = gateway.connects.map(
        (params) => (params as { auth?: { bootstrapToken?: string } }).auth?.bootstrapToken,
      );
      expect(sent.length).toBeGreaterThanOrEqual(3);
      expect(sent.every((token) => token !== undefined && token === sent[0])).toBe(true);
    },
  );

  it("keeps a second review from sending the same code while pairing and after refusal", async () => {
    const gateway = new FakeGateway();
    let refused = false;
    gateway.connectReply = () => ({
      ok: false,
      error: {
        code: "INVALID_REQUEST",
        message: "Setup response",
        details: refused
          ? { code: "AUTH_BOOTSTRAP_TOKEN_INVALID" }
          : { code: "PAIRING_REQUIRED", requestId: "request-example" },
      },
    });
    const client = new ClawtrateClient({
      ...testHost(gateway),
      secureCredentials: async () => true,
    });
    onTestFinished(() => client.stop());
    const codes = createSetupCodes(client, gateway.createWebSocket, vi.fn());
    const raw = setupInput("bare");
    const redeem = (input: string) => {
      const inspected = codes.inspect(input);
      if ("problem" in inspected) throw new Error("Expected a code review");
      return inspected.review.redeem();
    };
    const first = redeem(raw);
    await until(() => client.state.connection.status === "pairing");
    const second = JSON.stringify({ setupCode: raw, access: "limited" });
    expect(await redeem(second)).toBe("code-refused");
    expect(gateway.connects).toHaveLength(1);

    refused = true;
    await client.retryNow();
    expect(await first).toBe("code-refused");
    const refusedCount = gateway.connects.length;
    const opened = gateway.sockets.length;
    expect(await redeem(second)).toBe("code-refused");
    expect(gateway.sockets).toHaveLength(opened);
    expect(gateway.connects).toHaveLength(refusedCount);
    await codes.cancel();
    expect(client.state.connection.status).toBe("idle");
  });

  it("deletes a claim at expiry without another redemption", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100);
    const removed = vi.spyOn(Map.prototype, "delete");
    try {
      const { claim } = setupCodeClaims();
      expect(await claim("digest", 200, null)).toBe(true);
      expect(await claim("digest", 200, null)).toBe(false);
      expect(await setupCodeClaims().claim("other-digest", 200, null)).toBe(true);
      await vi.advanceTimersByTimeAsync(99);
      expect(removed).not.toHaveBeenCalledWith("digest");
      await vi.advanceTimersByTimeAsync(1);
      expect(removed).toHaveBeenCalledWith("digest");
      expect(await claim("digest", 300, null)).toBe(true);
    } finally {
      removed.mockRestore();
      vi.useRealTimers();
    }
  });

  it("dials only the address that was shown for confirmation", async () => {
    const first = new FakeGateway();
    first.refuseConnections = true;
    const other = new FakeGateway();
    const client = new ClawtrateClient({ ...testHost(first), secureCredentials: async () => true });
    onTestFinished(() => client.stop());
    const createSocket = vi.fn((url: string) =>
      url === "wss://gateway.example" ? first.createWebSocket(url) : other.createWebSocket(url),
    );
    const codes = createSetupCodes(client, createSocket, vi.fn());
    const found = codes.inspect(setupInput("bare", { urls: ["wss://other.example"] }));
    if ("problem" in found) throw new Error(found.problem);
    expect(found.review.url).toBe("wss://gateway.example");
    const outcome = await found.review.redeem();
    expect(createSocket.mock.calls).toEqual([["wss://gateway.example"]]);
    expect(outcome).toBe("unreachable");
    expect(other.connects).toHaveLength(0);
  });

  it("keeps the setup form to one side of either fold on the Duo", () => {
    const shape = {
      width: 800,
      height: 800,
      hasHinge: true,
      sizeClass: "regular" as const,
      verticalBarEdge: "none" as const,
      safeArea: { top: 0, bottom: 0, left: 0, right: 0 },
    };
    expect(setupWindowInsets({ ...shape, regions: [] })).toBeNull();
    expect(
      setupWindowInsets({
        ...shape,
        regions: [{ kind: "division", x: 397, y: 0, width: 6, height: 800 }],
      }),
    ).toEqual({ paddingRight: 403 });
    expect(
      setupWindowInsets({
        ...shape,
        regions: [{ kind: "division", x: 0, y: 397, width: 800, height: 6 }],
      }),
    ).toEqual({ paddingBottom: 403 });
  });
});
