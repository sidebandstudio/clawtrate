// A shortcut's label names the keys of the computer the person types on. Where the labels come from
// is checked in test/shortcut-keys.test.ts.
import type { ChatFile } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShortcutList } from "../src/Shortcuts.tsx";
import { shortcutKeys } from "../src/shortcut-keys.ts";
import { ArtifactView } from "../src/work/ArtifactReader.tsx";
import { ASK_WORDS } from "../src/work/ask-about-this.tsx";
import { ZoomGroup } from "../src/work/PdfPages.tsx";
import { pillMenu } from "../src/work/ReadingBar.tsx";

const typedOn = (platform: string) => vi.stubGlobal("navigator", { platform });
afterEach(() => void vi.unstubAllGlobals());

const sheet = () => {
  const html = renderToStaticMarkup(
    createElement(ShortcutList, { newBot: true, onClose: () => {} }),
  );
  const rows = [...html.matchAll(/<kbd>(.*?)<\/kbd><\/dt><dd>(.*?)<\/dd>/g)];
  return { html, rows: rows.map(([, keys, does]) => [keys, does]) };
};

const readerBack = (alone: boolean) =>
  /title="(Back to [^"]*)"/.exec(
    renderToStaticMarkup(
      createElement(ArtifactView, {
        file: { artifactId: "a1", name: "plan.md", mimeType: "text/plain" } as ChatFile,
        bot: "Pip",
        sender: "Pip",
        sentAt: null,
        phase: { status: "loading" },
        view: "preview",
        onView: () => {},
        wide: false,
        alone,
        backLabel: "Back to files",
        actionNote: null,
        onBack: () => {},
        onWide: () => {},
        onDownload: () => {},
        onCopy: () => {},
        onRetry: () => {},
        onShowInChat: () => {},
        onCannotDraw: () => {},
      }),
    ),
  )?.[1];

const hints = () =>
  pillMenu({
    title: "plan.pdf",
    facts: [],
    onShowInChat: () => {},
    steps: { place: { at: 1, count: 3, previous: null, next: null }, onStep: () => {} },
  }).flatMap((entry) => ("hint" in entry ? [entry.hint] : []));

const zoomTitles = () =>
  [
    ...renderToStaticMarkup(
      createElement(ZoomGroup, {
        zoom: { zoom: "fit", onZoom: () => {}, onScale: () => {}, slot: null },
        scale: 1,
      }),
    ).matchAll(/title="([^"]*)"/g),
  ].map(([, title]) => title);

describe.each(["Win32", "Linux x86_64"])("on %s", (platform) => {
  it("#5948: a shortcut has the names this keyboard has for its keys", () => {
    typedOn(platform);
    expect(
      ["⌘B", "⌥T", "⇧⌘↵", "⌥⌘←", "⇧⌃Tab", "↵", "⌘1–9", "⌘−"].map((k) => shortcutKeys(k)),
    ).toEqual([
      ...["Ctrl+B", "Alt+T", "Ctrl+Shift+Enter", "Ctrl+Alt+←", "Ctrl+Shift+Tab"],
      ...["Enter", "Ctrl+1–9", "Ctrl+-"],
    ]);
    expect(shortcutKeys("Click here and press Return, or press Command-C.")).toBe(
      "Click here and press Enter, or press Ctrl+C.",
    );
  });

  it("#5948: the shortcuts sheet has no Mac key, and Back and forward are Alt with the arrows", () => {
    typedOn(platform);
    const { html, rows } = sheet();
    expect(html).not.toMatch(/[⌘⌥⇧⌃↵]/);
    expect(rows).toContainEqual(["Ctrl+Shift+Enter", "Start as new task"]);
    expect(rows).toContainEqual(["Ctrl+T", "New task for the open bot; Alt+T in a browser"]);
    expect(rows).toContainEqual(["Alt+← Alt+→", "Back and forward, or swipe with two fingers"]);
    expect(html).not.toContain("stands for");
  });

  it("#5948: the file readers name keys that work, and an exchange's file names none", () => {
    typedOn(platform);
    expect(readerBack(false)).toBe("Back to files (Ctrl+[)");
    expect(readerBack(true)).toBe("Back to files");
    expect(zoomTitles()).toEqual(["Zoom out (Ctrl+-)", "Fit width (Ctrl+0)", "Zoom in (Ctrl++)"]);
    expect(hints()).toEqual(["Ctrl+Alt+←", "Ctrl+Alt+→"]);
    expect(ASK_WORDS.title()).toBe("Ask about this (Ctrl+L)");
  });
});

describe("on a Mac", () => {
  it("#5948: every label keeps its Mac keys", () => {
    typedOn("MacIntel");
    expect(shortcutKeys("Press Return, ⇧⌘↵ or Command-C")).toBe("Press Return, ⇧⌘↵ or Command-C");
    const { html, rows } = sheet();
    expect(rows).toContainEqual(["⇧⌘↵", "Start as new task"]);
    expect(rows).toContainEqual([
      "⌘[ ⌘]",
      "Back and forward, or swipe with two fingers; Alt+← Alt+→ on Windows and Linux",
    ]);
    expect(html).toContain("On Windows and Linux, Ctrl stands for ⌘ and Alt for ⌥.");
    expect([readerBack(false), readerBack(true)]).toEqual([
      "Back to files (⌘[)",
      "Back to files (⌘[)",
    ]);
    expect(zoomTitles()).toEqual(["Zoom out (⌘−)", "Fit width (⌘0)", "Zoom in (⌘+)"]);
    expect(hints()).toEqual(["⌥⌘←", "⌥⌘→"]);
    expect(ASK_WORDS.title()).toBe("Ask about this (⌘L)");
  });
});
