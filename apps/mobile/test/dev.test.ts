import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findDevice, nativeKey, parseDevice } from "../scripts/dev.ts";

describe("#3270: pnpm mobile:dev", () => {
  it("takes the device it is given, and refuses none", () => {
    expect(parseDevice(["--device", "iPhone Duo"])).toBe("iPhone Duo");
    expect(parseDevice(["--device=ABC-123"])).toBe("ABC-123");
    expect(() => parseDevice([])).toThrow(/Name a Simulator device/);
    expect(() => parseDevice(["--device", " "])).toThrow(/Name a Simulator device/);
  });

  const list = JSON.stringify({
    devices: {
      "iOS-27-1": [
        { udid: "AAA-1", name: "Mine", state: "Shutdown", isAvailable: true },
        { udid: "BBB-2", name: "Twin", state: "Booted", isAvailable: true },
        { udid: "GONE-3", name: "Gone", state: "Shutdown", isAvailable: false },
      ],
      "iOS-27-3": [{ udid: "CCC-4", name: "Twin", state: "Shutdown", isAvailable: true }],
    },
  });

  it("finds one available device by UDID or exact name, and no other", () => {
    expect(findDevice(list, "aaa-1").udid).toBe("AAA-1");
    expect(findDevice(list, "Mine").udid).toBe("AAA-1");
    expect(findDevice(list, "BBB-2").name).toBe("Twin");
    expect(() => findDevice(list, "Twin")).toThrow(/2 Simulator devices.*BBB-2, CCC-4/);
    expect(() => findDevice(list, "Gone")).toThrow(/No available Simulator device/);
    expect(() => findDevice(list, "mine")).toThrow(/No available Simulator device/);
  });

  let repo: string | undefined;
  afterEach(() => repo && rmSync(repo, { recursive: true, force: true }));

  it("rebuilds only for a native change", () => {
    repo = mkdtempSync(join(tmpdir(), "clawtrate-dev-key-"));
    const write = (path: string, text: string) => {
      mkdirSync(join(repo!, path, ".."), { recursive: true });
      writeFileSync(join(repo!, path), text);
    };
    write("pnpm-lock.yaml", "lock");
    write("apps/mobile/app.json", "{}");
    write("apps/mobile/package.json", "{}");
    write("apps/mobile/modules/fetch/Fetch.swift", "a");
    write("apps/mobile/src/App.tsx", "one");
    const key = nativeKey(repo, "/Xcode", {});
    expect(nativeKey(repo, "/Xcode", {})).toBe(key);

    write("apps/mobile/src/App.tsx", "two");
    expect(nativeKey(repo, "/Xcode", {})).toBe(key);

    expect(nativeKey(repo, "/Other-Xcode", {})).not.toBe(key);
    expect(nativeKey(repo, "/Xcode", { EXPO_PUBLIC_CLAWTRATE_BRIEFS: "1" })).not.toBe(key);
    write("apps/mobile/modules/fetch/Fetch.swift", "b");
    expect(nativeKey(repo, "/Xcode", {})).not.toBe(key);
  });
});
