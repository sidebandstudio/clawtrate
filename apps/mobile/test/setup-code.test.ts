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

function setupInput(form: string) {
  const raw = toBase64(
    utf8Bytes(
      JSON.stringify({
        url: "wss://gateway.example",
        bootstrapToken: randomId(),
        expiresAtMs: Date.now() + 60_000,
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

  it("ignores unrelated QR codes and explains a setup code that uses cleartext", () => {
    const inspect = vi.fn<SetupCodes["inspect"]>(() => ({ problem: "invalid" }));
    const codes = { inspect, cancel: vi.fn() };
    expect(inspectSetupCode(codes, "scan", "an unrelated QR")).toBeNull();
    inspect.mockReturnValue({ problem: "cleartext" });
    expect(inspectSetupCode(codes, "scan", "a recognized code")).toEqual({ problem: "cleartext" });
    expect(inspectSetupCode(codes, "paste", " the input ")).toEqual({ problem: "cleartext" });
    expect(inspect).toHaveBeenLastCalledWith("the input");
    inspect.mockImplementation(() => {
      throw new Error("candidate from the field");
    });
    expect(inspectSetupCode(codes, "scan", "unreadable")).toBeNull();
    expect(inspectSetupCode(codes, "paste", "unreadable")).toEqual({ problem: "invalid" });
    expect(inspectSetupCode(undefined, "paste", "unreadable")).toEqual({ problem: "unavailable" });
  });

  it("keeps the first validated review, consumes it once on Connect, and clears it on Back", async () => {
    const first = sample();
    const next = sample();
    const codes: SetupCodes = { inspect: () => ({ review: first }), cancel: vi.fn() };
    expect(inspectSetupCode(codes, "scan", "accepted by the stand-in")).toEqual({ review: first });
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
      const inspected = inspectSetupCode(codes, "scan", value);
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
