// Whether something moving behind the chat is seen (#3353): covered while Settings stands in the
// chat's pane or a pane covers the whole window, never by Settings for what moves inside it. And a
// scene's light and weather have room to show only past the fade at their mask's edge.
import { afterEach, describe, expect, it, vi } from "vitest";
import { covered, roomBeside } from "../src/appearance/on-screen.ts";

/** An element whose `closest` finds an ancestor for each selector named in `matches`. */
const inside = (...matches: string[]) => ({
  closest: (selector: string) => (matches.includes(selector) ? ({} as Element) : null),
});

describe("#3353: what covers the chat", () => {
  it("#3353: Settings standing in the chat's pane covers it", () => {
    expect(covered(inside(".main-pane[data-settings] > :not(.settings-pane)"))).toBe(true);
  });

  it("#3353: a pane over the whole window covers the chat, not what isn't in the chat", () => {
    expect(covered(inside(".conversation", ".shell[data-covers-window]"))).toBe(true);
    expect(covered(inside(".shell[data-covers-window]"))).toBe(false);
  });

  it("#3353: nothing over the chat, or Settings' own sample, is uncovered", () => {
    expect(covered(inside(".conversation"))).toBe(false);
    expect(covered(inside())).toBe(false);
  });
});

describe("room beside the column", () => {
  afterEach(() => void vi.unstubAllGlobals());
  /** A frame whose moving layer's mask leaves `clear` from each side, fading over `feather`. */
  const frame = (clear: string, feather: string) => {
    const motion = {};
    vi.stubGlobal("getComputedStyle", (element: object) => {
      expect(element).toBe(motion);
      const values: Record<string, string> = { "--scene-clear": clear, "--scene-feather": feather };
      return { getPropertyValue: (name: string) => values[name] ?? "" };
    });
    return { querySelector: (selector: string) => (selector === ".scene-motion" ? motion : null) };
  };

  it("has room once some of the layer shows past its fade, beside the chat or Adjust's sample", () => {
    expect(roomBeside(frame("175px", "24px") as unknown as Element)).toBe(true);
    expect(roomBeside(frame("25px", "24px") as unknown as Element)).toBe(true);
    expect(roomBeside(frame("13px", "12px") as unknown as Element)).toBe(true);
  });

  it("has none where the column leaves only the fade, or nothing, beside it", () => {
    // 800 px with side crops: 1 px past the column's margin, all of it inside the fade.
    expect(roomBeside(frame("1px", "24px") as unknown as Element)).toBe(false);
    expect(roomBeside(frame("24px", "24px") as unknown as Element)).toBe(false);
    expect(roomBeside(frame("0px", "24px") as unknown as Element)).toBe(false);
    expect(roomBeside({ querySelector: () => null } as unknown as Element)).toBe(false);
  });
});
