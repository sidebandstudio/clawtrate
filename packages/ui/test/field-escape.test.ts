// Escape in the message field while a run can be stopped (F-097, #2946).

import { describe, expect, it } from "vitest";
import { fieldEscape, holdsContent } from "../src/Composer.tsx";

const press = { repeat: false, isComposing: false, keyCode: 27 };
const field = { menu: false, sheet: false, draft: false };
const nothing = { text: "", files: [], tokens: [], quotes: [], linked: [] };

describe("Escape in the message field", () => {
  it("F-097: from an empty field stops the run", () => {
    expect(fieldEscape(press, field)).toBe("stop");
  });

  it("F-097: with words typed leaves the run alone", () => {
    expect(fieldEscape(press, { ...field, draft: true })).toBeNull();
  });

  it("F-097: with words typed and the How to send menu open closes the menu, and the run goes on", () => {
    expect(fieldEscape(press, { ...field, draft: true, menu: true })).toBe("menu");
    // The menu closed, the next Escape leaves the run alone too.
    expect(fieldEscape(press, { ...field, draft: true })).toBeNull();
  });

  it("F-097: a menu in sight closes before the run stops, and the call's sheet keeps the run", () => {
    expect(fieldEscape(press, { ...field, menu: true, sheet: true })).toBe("menu");
    expect(fieldEscape(press, { ...field, sheet: true })).toBeNull();
  });

  it("F-097: with only a file attached leaves the run alone, as a draft", () => {
    const fileOnly = holdsContent({ ...nothing, files: [{ name: "notes.txt" }] });
    expect(fileOnly).toBe(true);
    expect(fieldEscape(press, { ...field, draft: fileOnly })).toBeNull();
    // Spaces alone are no message, as for Send.
    expect(fieldEscape(press, { ...field, draft: holdsContent({ ...nothing, text: "  " }) })).toBe(
      "stop",
    );
  });

  it("F-097: a held key's repeats and an input method's Escape stop nothing", () => {
    expect(fieldEscape({ ...press, repeat: true }, field)).toBeNull();
    expect(fieldEscape({ ...press, isComposing: true }, field)).toBeNull();
    expect(fieldEscape({ ...press, keyCode: 229 }, field)).toBeNull();
  });
});
