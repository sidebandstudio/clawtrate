// Trackpad feedback on a Mac: the main process's gate in front of the native module (the pattern for
// each moment, only the window in front, only while the Mac's own setting is on, never in quick
// succession), its loading, what the preload lets cross, and, on a Mac, the module itself built as
// packaging builds it. The Mac's setting is always a stand-in here: no test reads or writes it.

import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildModules } from "../packaging/haptics.ts";
import { HAPTIC_GAP_MS, HAPTICS_FILE, hapticGate, loadHaptics } from "../src/main/haptics.ts";
import type { DesktopHostApi } from "../src/preload/index.ts";
import { tempDir } from "../../../test/temp-dir.ts";

/** A gate over a stand-in for the native module and the Mac's setting, on a clock the test moves. */
function gate() {
  const performed: number[] = [];
  let clock = 1_000;
  const mac = { setting: null as unknown };
  const pass = hapticGate(
    { perform: (pattern) => performed.push(pattern), forceClick: () => mac.setting },
    () => clock,
  );
  const front = { isFocused: () => true };
  return {
    performed,
    front,
    mac,
    at(ms: number) {
      clock = 1_000 + ms;
    },
    pass,
  };
}

describe("trackpad feedback in the main process", () => {
  it("asks for alignment at a step, a level change at a lift and a return, and generic at a confirm", () => {
    const { performed, front, at, pass } = gate();
    ["align", "lift", "return", "confirm"].forEach((kind, index) => {
      at(index * 100);
      expect(pass(kind, front)).toBe(true);
    });
    expect(performed).toEqual([0, 1, 1, 2]);
  });

  it("takes only the four kind words: anything else asks for nothing", () => {
    const { performed, front, at, pass } = gate();
    [undefined, null, 0, 2, "tap", "Align", "toString", { kind: "align" }, ["align"]].forEach(
      (raw, index) => {
        at(index * 100);
        expect(pass(raw, front)).toBe(false);
      },
    );
    expect(performed).toEqual([]);
  });

  it("gives nothing to a window that is not the key window of the active app", () => {
    const { performed, at, pass } = gate();
    let focused = false;
    const window = { isFocused: () => focused };
    for (const kind of ["align", "lift", "return", "confirm"])
      expect(pass(kind, window)).toBe(false);
    expect(performed).toEqual([]);
    // The refused ones took no time from the next: in front again, it is felt at once.
    focused = true;
    at(1);
    expect(pass("align", window)).toBe(true);
    expect(performed).toEqual([0]);
  });

  it("follows the Mac's own trackpad setting at each moment: off plays nothing, on or never set plays", () => {
    const { performed, front, mac, at, pass } = gate();
    mac.setting = false;
    at(0);
    expect(pass("align", front)).toBe(false);
    expect(pass("confirm", front)).toBe(false);
    expect(performed).toEqual([]);
    // Turned on, it counts at once, and the moments refused took no time from the next.
    mac.setting = true;
    at(1);
    expect(pass("align", front)).toBe(true);
    // Never set is the Mac's default: on.
    mac.setting = null;
    at(100);
    expect(pass("lift", front)).toBe(true);
    mac.setting = undefined;
    at(200);
    expect(pass("return", front)).toBe(true);
    expect(performed).toEqual([0, 1, 1]);
    // Off again, read at the next moment without a restart.
    mac.setting = false;
    at(300);
    expect(pass("confirm", front)).toBe(false);
    expect(performed).toEqual([0, 1, 1]);
  });

  it("gives a step at most once in 68 ms, and any other moment once in 45 ms", () => {
    expect(HAPTIC_GAP_MS).toEqual({ align: 68, other: 45 });
    const { performed, front, at, pass } = gate();
    const felt: string[] = [];
    const ask = (ms: number, kind: string) => {
      at(ms);
      if (pass(kind, front)) felt.push(`${kind}@${ms}`);
    };
    ask(0, "align");
    ask(30, "align");
    ask(67, "align");
    ask(68, "align");
    // A lift 44 ms after the last step waits; at 45 it is felt.
    ask(112, "lift");
    ask(113, "lift");
    // A step 67 ms after that lift waits too: the gap is from the last of any kind.
    ask(180, "align");
    ask(181, "align");
    ask(225, "return");
    ask(226, "confirm");
    expect(felt).toEqual(["align@0", "align@68", "lift@113", "align@181", "confirm@226"]);
    expect(performed).toEqual([0, 0, 1, 0, 2]);
  });
});

describe("the native module's loading", () => {
  it("is its perform, called with the pattern alone, and its read of the Mac's setting", () => {
    const perform = vi.fn(() => true);
    const forceClick = vi.fn(() => false);
    const loaded = loadHaptics("/app/Contents/Resources", (module, file) => {
      expect(file).toBe(join("/app/Contents/Helpers", HAPTICS_FILE));
      module.exports = { perform, forceClick };
    });
    loaded?.perform(1);
    expect(perform).toHaveBeenCalledExactlyOnceWith(1);
    expect(loaded?.forceClick()).toBe(false);
  });

  it("is nothing where the module is missing, fails to load or has no perform", () => {
    expect(
      loadHaptics("/app/Contents/Resources", () => {
        throw new Error("dlopen failed");
      }),
    ).toBeNull();
    expect(
      loadHaptics("/app/Contents/Resources", (module) => (module.exports = { other: () => {} })),
    ).toBeNull();
    // An older module without the setting's read is not used.
    expect(
      loadHaptics("/app/Contents/Resources", (module) => (module.exports = { perform: () => {} })),
    ).toBeNull();
    // A development build's Resources, with no Helpers beside them.
    expect(loadHaptics(join(tempDir("haptics-"), "Resources"))).toBeNull();
    // Outside Electron there are no Resources at all.
    expect(loadHaptics(undefined as unknown as string)).toBeNull();
  });
});

describe("the preload's haptic call", () => {
  const platform = process.platform;
  afterEach(() => {
    Object.defineProperty(process, "platform", { value: platform });
    vi.resetModules();
  });

  async function preloadOn(system: string) {
    Object.defineProperty(process, "platform", { value: system });
    vi.resetModules();
    const send = vi.fn();
    const expose = vi.fn();
    vi.doMock("electron", () => ({
      ipcRenderer: { send, invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
      contextBridge: { exposeInMainWorld: expose },
      webFrame: { getZoomFactor: () => 1 },
    }));
    await import("../src/preload/index.ts");
    return { api: expose.mock.calls[0]![1] as DesktopHostApi, send };
  }

  it("on a Mac sends the kind word alone, and nothing else crosses", async () => {
    const { api, send } = await preloadOn("darwin");
    const haptic = api.haptic as (...args: unknown[]) => void;
    haptic("align", { more: "data" }, () => {});
    expect(send).toHaveBeenCalledExactlyOnceWith("clawtrate:haptic", "align");
  });

  it("is not there on Windows or Linux", async () => {
    for (const system of ["win32", "linux"]) {
      const { api, send } = await preloadOn(system);
      expect(api.haptic).toBeUndefined();
      expect(send).not.toHaveBeenCalled();
    }
  });

  it("#8609: on a Mac and on Windows the page says what a quit would lose", async () => {
    const lost = [true, ["draft"], 1, { pages: 1, files: 2, marks: [] }] as const;
    for (const system of ["darwin", "win32"]) {
      const { api, send } = await preloadOn(system);
      api.setUnsent!(...lost);
      expect(send).toHaveBeenCalledExactlyOnceWith("clawtrate:unsent", ...lost);
    }
  });

  it("#6985: on Linux the page says what a quit would lose too", async () => {
    const lost = [true, ["draft"], 1, { pages: 1, files: 2, marks: [] }] as const;
    const { api, send } = await preloadOn("linux");
    api.setUnsent!(...lost);
    expect(send).toHaveBeenCalledExactlyOnceWith("clawtrate:unsent", ...lost);
  });

  it("#6091: on a Mac and on Windows the page says which chat is on screen", async () => {
    for (const system of ["darwin", "win32"]) {
      const { api, send } = await preloadOn(system);
      api.chatOnScreen!("plan");
      expect(send).toHaveBeenCalledExactlyOnceWith("clawtrate:chat-on-screen", "plan");
    }
  });

  it("#6985: on Linux the page says which chat is on screen too, and when none is", async () => {
    const { api, send } = await preloadOn("linux");
    api.chatOnScreen!("plan");
    api.chatOnScreen!(null);
    expect(send.mock.calls).toEqual([
      ["clawtrate:chat-on-screen", "plan"],
      ["clawtrate:chat-on-screen", null],
    ]);
  });
});

describe.runIf(process.platform === "darwin")(
  "the native module, built as packaging builds it",
  () => {
    it("loads through Node-API and asks for nothing outside an app with a key window", () => {
      const helpers = tempDir("haptics-");
      buildModules(helpers);
      const loaded = {
        exports: {} as { perform?: (pattern: unknown) => unknown; forceClick?: unknown },
      };
      process.dlopen(loaded, join(helpers, HAPTICS_FILE));
      expect(typeof loaded.exports.perform).toBe("function");
      // Present; never called here, since it reads this Mac's own setting.
      expect(typeof loaded.exports.forceClick).toBe("function");
      for (const pattern of [0, 1, 2, 3, -1, "align", undefined])
        expect(loaded.exports.perform!(pattern)).toBe(false);
    });
  },
);
