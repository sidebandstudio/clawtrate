// The theme panel's state and placement (#3384): what opens, what a changed edit blocks, the notice
// a discarded edit leaves with its Undo, and where the panel sits, clamped into the window.
import { beforeEach, describe, expect, it } from "vitest";
import {
  clampPlace,
  openPlace,
  LEAST_SIZE,
  TITLE_BAND,
  EDGE,
} from "../src/appearance/theme-panel-place.ts";
import { themePanel, type PanelDraft } from "../src/appearance/theme-panel.ts";
import { THEMES } from "../src/appearance/themes.ts";

const OCEAN = THEMES.find((theme) => theme.name === "Ocean")!;
const draft = (name: string, changed = true): PanelDraft => ({
  name,
  side: "dark",
  palettes: { light: OCEAN.light, dark: OCEAN.dark },
  changed,
});

beforeEach(() => {
  themePanel.close();
  const notice = themePanel.get().notice;
  if (notice) themePanel.dismiss(notice.at);
});

describe("#3384: the theme panel's state", () => {
  it("#3384: opens on a view, and a clean edit gives way to the next", () => {
    themePanel.open({ kind: "add" });
    const first = themePanel.get().open!;
    expect(first.view).toEqual({ kind: "add" });
    themePanel.report(false, "New theme");
    themePanel.open({ kind: "edit", theme: OCEAN });
    expect(themePanel.get().open!.view).toEqual({ kind: "edit", theme: OCEAN });
    expect(themePanel.get().open!.serial).toBeGreaterThan(first.serial);
  });

  it("#3384: a changed edit stays open, comes forward and asks to be finished first", () => {
    themePanel.open({ kind: "add" });
    themePanel.report(true, "Tide");
    themePanel.minimize(true);
    themePanel.open({ kind: "edit", theme: OCEAN });
    expect(themePanel.get().open!.view).toEqual({ kind: "add" });
    expect(themePanel.get().minimized).toBe(false);
    expect(themePanel.get().line).toBe("Finish editing Tide first.");
  });

  it("#3384: another theme may be picked past a clean edit, which closes; never past a changed one", () => {
    expect(themePanel.allowsChoice()).toBe(true);
    themePanel.open({ kind: "add" });
    themePanel.report(true, "Tide");
    expect(themePanel.allowsChoice()).toBe(false);
    expect(themePanel.get().open).not.toBeNull();
    themePanel.report(false, "Tide");
    expect(themePanel.allowsChoice()).toBe(true);
    expect(themePanel.get().open).toBeNull();
  });

  it("#3384: a discarded edit closes, says so with its name, and Undo opens it again on its draft", () => {
    const view = { kind: "edit" as const, theme: OCEAN };
    themePanel.open(view);
    themePanel.report(true, "Ocean copy");
    themePanel.discard(view, draft("Ocean copy"));
    expect(themePanel.get().open).toBeNull();
    const notice = themePanel.get().notice!;
    expect(notice.text).toBe("Discarded your changes to Ocean copy.");
    notice.undo!();
    expect(themePanel.get().open).toMatchObject({ view, draft: draft("Ocean copy") });
    expect(themePanel.get().changed).toBe(true);
    expect(themePanel.get().notice).toBeNull();
    // A new theme with no name yet is "New theme".
    themePanel.discard({ kind: "add" }, draft("  "));
    expect(themePanel.get().notice!.text).toBe("Discarded your changes to New theme.");
  });

  it("#3384: a notice is dismissed only by its own count", () => {
    themePanel.tell("Saved Tide");
    const first = themePanel.get().notice!;
    themePanel.tell("Saved Reef");
    themePanel.dismiss(first.at);
    expect(themePanel.get().notice!.text).toBe("Saved Reef");
  });
});

describe("#3384: where the panel sits", () => {
  const room = { width: 1440, height: 900 };

  it("#3384: opens at the top right below the title band, 360 by 600", () => {
    expect(openPlace(room)).toEqual({
      left: 1440 - EDGE - 360,
      top: TITLE_BAND,
      width: 360,
      height: 600,
    });
    // A short window: as tall as there is room for.
    expect(openPlace({ width: 1440, height: 500 }).height).toBe(500 - TITLE_BAND - EDGE);
  });

  it("#3384: is kept wholly in the window, below the title band, within its least and most size", () => {
    expect(clampPlace({ left: -400, top: -50, width: 10, height: 10 }, room)).toEqual({
      left: EDGE,
      top: TITLE_BAND,
      ...LEAST_SIZE,
    });
    expect(clampPlace({ left: 5000, top: 5000, width: 9000, height: 9000 }, room)).toEqual({
      left: EDGE,
      top: TITLE_BAND,
      width: 1440 - 2 * EDGE,
      height: 900 - TITLE_BAND - EDGE,
    });
    // A place kept on a wider window, clamped into a smaller one.
    expect(
      clampPlace({ left: 1200, top: 300, width: 360, height: 600 }, { width: 1000, height: 700 }),
    ).toEqual({
      left: 1000 - EDGE - 360,
      top: 700 - EDGE - 600,
      width: 360,
      height: 600,
    });
  });
});
