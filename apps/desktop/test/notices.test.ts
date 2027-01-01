// What keeps a waiting question's notification at a quit on a Mac: the native module's loading and
// its one call, with a stand-in for it, and, on a Mac, the module itself built as packaging builds
// it. No test shows a notification or reads Notification Center.

import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildModules } from "../packaging/haptics.ts";
import { loadNotices, NOTICES_FILE } from "../src/main/notices.ts";
import { tempDir } from "../../../test/temp-dir.ts";

const RESOURCES = "/app/Contents/Resources";

describe("keeping notifications at a quit", () => {
  it("#3938: gives the module in the app's Helpers the ids left, and asks nothing of it when none are", () => {
    const keep = vi.fn(() => 2);
    const held = loadNotices(RESOURCES, (module, file) => {
      expect(file).toBe(join("/app/Contents/Helpers", NOTICES_FILE));
      module.exports = { keep };
    })!;
    held([]);
    expect(keep).not.toHaveBeenCalled();
    held(["a", "b"]);
    expect(keep).toHaveBeenCalledExactlyOnceWith(["a", "b"]);
  });

  it("#3938: a module that is missing, doesn't load, has no such call or throws leaves the quit as it was", () => {
    expect(loadNotices(join(tempDir("notices-"), "Resources"))).toBeNull();
    expect(
      loadNotices(RESOURCES, () => {
        throw new Error("dlopen failed");
      }),
    ).toBeNull();
    expect(loadNotices(RESOURCES, (module) => (module.exports = { other() {} }))).toBeNull();
    // Outside Electron there are no Resources at all.
    expect(loadNotices(undefined as unknown as string)).toBeNull();
    const throwing = loadNotices(RESOURCES, (module) => {
      module.exports = {
        keep() {
          throw new Error("no");
        },
      };
    })!;
    expect(() => throwing(["a"])).not.toThrow();
  });
});

describe.runIf(process.platform === "darwin")(
  "the native module, built as packaging builds it",
  () => {
    it("#3938: finds the system's method as it expects it, and holds only ids it is given", () => {
      const helpers = tempDir("notices-");
      buildModules(helpers);
      const loaded = { exports: {} as { keep?: (ids?: unknown) => unknown } };
      process.dlopen(loaded, join(helpers, NOTICES_FILE));
      const keep = loaded.exports.keep!;
      for (const none of [[], undefined, "a", { length: 1 }, [1, null]]) expect(keep(none)).toBe(0);
      // Its replacement is in this test's own process, which has no notifications to remove.
      expect(keep(["a", 1, "b"])).toBe(2);
    });

    it("#8386: promises macOS's own figure for a folder's volume, and no figure for one that isn't there", async () => {
      const helpers = tempDir("notices-");
      buildModules(helpers);
      const loaded = { exports: {} as { freeForImportantUse?: (folder?: unknown) => unknown } };
      process.dlopen(loaded, join(helpers, NOTICES_FILE));
      const read = loaded.exports.freeForImportantUse!;
      expect(await read(helpers)).toBeGreaterThanOrEqual(0);
      expect(await read(join(helpers, "nowhere"))).toBe(-1);
      for (const none of [undefined, 1, null]) expect(read(none)).toBeUndefined();
    });
  },
);
