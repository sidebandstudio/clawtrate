// The SwiftUI app's core.js is committed, so Xcode and `swift build` need no Node: it must be what
// its sources build today (`pnpm ios:bridge`).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { BUNDLE, buildBridge } from "../apps/ios/bridge/build.ts";

test("the iPhone app's core.js matches its sources; run pnpm ios:bridge after changing them", async () => {
  const out = mkdtempSync(join(tmpdir(), "ios-bridge-"));
  try {
    expect((await buildBridge(out)) === readFileSync(BUNDLE, "utf8")).toBe(true);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}, 60_000);
