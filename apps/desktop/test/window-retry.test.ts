// A window's retry: it dials at once where the client reconnects by itself (another computer's
// engine, or this Mac's own one the app runs), and dials nothing where the host brings it back.
import type { EngineClient } from "@clawtrate/engine-client";
import { describe, expect, it, vi } from "vitest";
import { windowSession } from "../src/host/engine-runtime.ts";

const clientWith = (retry: () => void) => ({ retry }) as unknown as EngineClient;

describe("a window's retry", () => {
  it("dials at once, once a press, where the client reconnects by itself", async () => {
    const retry = vi.fn();
    const session = windowSession(clientWith(retry), {}, true);
    await expect(session.apply({ type: "retry" })).resolves.toBeUndefined();
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("dials nothing where the host brings the client back", async () => {
    const retry = vi.fn();
    const session = windowSession(clientWith(retry), {}, false);
    await expect(session.apply({ type: "retry" })).resolves.toBeUndefined();
    expect(retry).not.toHaveBeenCalled();
  });
});
