import { describe, expect, it, vi } from "vitest";
import { prepareScanner } from "../src/host/scanner.ts";
import {
  inspectSetupCode,
  setupCodeConnectionProblem,
  setupCodeSelection,
  setupWindowInsets,
  type SetupCodes,
  type SetupCodeReview,
} from "../src/setup-code.ts";

const sample = () => ({
  url: "wss://gateway.example/",
  expiresAtMs: 100,
  redeem: vi.fn(async () => {}),
});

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

  it("ignores anything the shared parser refuses in view and explains a refused paste", () => {
    const inspect = vi.fn<SetupCodes["inspect"]>(() => ({ problem: "unsafe" }));
    const codes = { inspect, cancel: vi.fn() };
    expect(inspectSetupCode(codes, "scan", "an unrelated QR")).toBeNull();
    expect(inspectSetupCode(codes, "paste", " the input ")).toEqual({ problem: "unsafe" });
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
  });

  it("rechecks expiry when Connect is tapped", () => {
    const review: SetupCodeReview = sample();
    const selection = setupCodeSelection();
    selection.choose(review);
    expect(selection.take(100)).toEqual({ problem: "expired" });
    expect(selection.take(100)).toBeNull();
  });

  it("only says what the gateway confirmed when a connection fails", () => {
    expect(setupCodeConnectionProblem("AUTH_BOOTSTRAP_TOKEN_INVALID")).toBe("invalid");
    expect(setupCodeConnectionProblem("UNREACHABLE")).toBe("unreachable");
    expect(setupCodeConnectionProblem("unexpected gateway reply")).toBe("failed");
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
