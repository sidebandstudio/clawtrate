// The theme panel's state and placement (#3384): what opens, what a changed edit blocks, the notice
// a discarded edit leaves with its Undo, and where the panel sits, clamped into the window.
import { beforeEach, describe, expect, it } from "vitest";
import {
  clampPlace,
  openPlace,
  mostHeight,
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
    themePanel.discard({ kind: "add" }, draft("  "));
    expect(themePanel.get().notice!.text).toBe("Discarded your new theme.");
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

  it("#3384: opens at the top right below the title band, 360 wide and as tall as its contents", () => {
    expect(openPlace(room)).toEqual({
      left: 1440 - EDGE - 360,
      top: TITLE_BAND,
      width: 360,
      height: null,
    });
    // A short window: as tall as there is room for.
    expect(mostHeight(TITLE_BAND, { width: 1440, height: 500 })).toBe(500 - TITLE_BAND - EDGE);
  });

  it("#7233: a short window leaves the whole editor above its bottom edge at high zoom", () => {
    const short = { width: 720, height: 224 };
    const opened = openPlace(short);
    const available = short.height - TITLE_BAND - EDGE;
    expect(mostHeight(opened.top, short)).toBe(available);
    expect(clampPlace({ ...opened, top: 90, height: 600 }, short)).toMatchObject({
      top: TITLE_BAND,
      height: available,
    });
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

describe("#312: the theme editor below the Windows title row", () => {
  it("#312: opening, dragging and restoring a tall editor clear the fractional row at 75% zoom", () => {
    const room = { width: 1920, height: 1200, titlebarHeight: 40 / 0.75 };
    const top = 62;
    expect(openPlace(room).top).toBe(top);
    const moved = clampPlace({ ...openPlace(room), top: -100 }, room);
    expect(moved.top).toBe(top);
    const restored = clampPlace({ ...moved, top: 48, height: 1200 }, room);
    expect(restored.top).toBe(top);
    expect(restored.height).toBe(room.height - top - EDGE);
    expect(mostHeight(top, room)).toBe(restored.height);
  });

  it("#312: at 200% zoom even a short window keeps the footer and resize corner on screen", () => {
    const room = { width: 720, height: 280, titlebarHeight: 24 };
    const opened = openPlace(room);
    expect(opened.top).toBe(32);
    expect(mostHeight(opened.top, room)).toBe(232);
    const resized = clampPlace({ ...opened, top: 90, height: 400 }, room);
    expect(resized).toMatchObject({ top: 32, height: 232 });
  });
});

describe("#3497: a listener that fires inside a call to the panel", () => {
  const draft = () => ({
    name: "Harbour",
    side: "dark" as const,
    made: { light: "dark" as const },
    palettes: { dark: THEMES[0]!.dark, light: THEMES[0]!.light },
  });

  it("inside open: reads the opened state, and what it does there stands after open returns", () => {
    const seen: Array<{ kind: string | null; line: string }> = [];
    const stop = themePanel.subscribe(() => {
      const now = themePanel.get();
      seen.push({ kind: now.open?.view.kind ?? null, line: now.line });
      // The first time, inside open: an edit that reports a change and asks to be finished.
      if (seen.length === 1) {
        themePanel.report(true, "Harbour");
        themePanel.finishFirst();
      }
    });
    themePanel.open({ kind: "import", draft: draft() });
    stop();
    expect(seen[0]).toEqual({ kind: "import", line: "" });
    expect(themePanel.get()).toMatchObject({
      open: { view: { kind: "import" } },
      changed: true,
      line: "Finish editing Harbour first.",
    });
    themePanel.close();
  });

  it("inside open: a close there leaves the panel closed when open returns", () => {
    const stop = themePanel.subscribe(() => {
      if (themePanel.get().open) themePanel.close();
    });
    themePanel.open({ kind: "import", draft: draft() });
    stop();
    expect(themePanel.get().open).toBeNull();
  });

  it("inside finishFirst: reads its line, and a second open there is held, not lost", () => {
    themePanel.open({ kind: "add" });
    themePanel.report(true, "Tide");
    const lines: string[] = [];
    const stop = themePanel.subscribe(() => {
      lines.push(themePanel.get().line);
      // Inside finishFirst: another open with the edit still changed is held too.
      if (lines.length === 1) themePanel.open({ kind: "import", draft: draft() });
    });
    themePanel.finishFirst();
    stop();
    expect(lines[0]).toBe("Finish editing Tide first.");
    expect(themePanel.get()).toMatchObject({
      open: { view: { kind: "add" } },
      changed: true,
      line: "Finish editing Tide first.",
    });
    themePanel.close();
  });
});

describe("#3497: closing an import", () => {
  it("says the theme wasn't imported, and Undo reopens it with the person's changes", () => {
    const view = {
      kind: "import" as const,
      draft: {
        name: "Harbour",
        side: "dark" as const,
        made: {},
        palettes: { dark: OCEAN.dark, light: OCEAN.light },
      },
    };
    themePanel.open(view);
    const changed = draft("Harbour night");
    themePanel.discard(view, changed);
    expect(themePanel.get().open).toBeNull();
    expect(themePanel.get().notice?.text).toBe("Harbour night wasn't imported.");
    themePanel.get().notice!.undo!();
    expect(themePanel.get().open).toMatchObject({ view: { kind: "import" }, draft: changed });
    themePanel.close();
    // An edit that isn't an import keeps its own sentence.
    themePanel.open({ kind: "add" });
    themePanel.discard({ kind: "add" }, draft("Tide"));
    expect(themePanel.get().notice?.text).toBe("Discarded your changes to Tide.");
  });
});
