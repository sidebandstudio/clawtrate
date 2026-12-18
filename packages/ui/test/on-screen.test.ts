// Whether something moving behind the chat is seen (#3353): covered while Settings stands in the
// chat's pane or a pane covers the whole window, never by Settings for what moves inside it.
import { describe, expect, it } from "vitest";
import { covered } from "../src/appearance/on-screen.ts";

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
