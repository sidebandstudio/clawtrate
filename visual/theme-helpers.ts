import type { Page } from "@playwright/test";

export const THEME_ENDINGS = {
  "timed-out-first-reply":
    "The model didn't start a reply within 10 minutes. Your prompt and theme are unchanged.",
  "timed-out": "Studio stopped after one hour. Your prompt and theme are unchanged.",
  "connection-lost": "The connection timed out. Your theme is unchanged.",
};

/** Give the fixture the engine's long wait and end the question by code as soon as it arrives. */
export function endThemeQuestion(page: Page, kind: string) {
  return page.evaluate((kind) => {
    const { clawtrateFixture: fixture } = window as unknown as {
      clawtrateFixture: { invoke(command: { type: string; wait?: string }): Promise<unknown> };
    };
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command) => {
      if (command.type === "listAskableSubscriptions") {
        const listed = (await invoke(command)) as { subscriptions: string[] };
        const offer = { effort: true, long: { firstReplyMs: 600_000, totalMs: 3_600_000 } };
        return { ...listed, asks: { claude: offer, codex: offer } };
      }
      if (command.type === "askAgent" && command.wait === "long")
        return { kind, refused: "The question ended." };
      return invoke(command);
    };
  }, kind);
}

/** Compare both the selection and the colours on screen. */
export const themeInUse = (page: Page) =>
  page.evaluate(() => {
    const root = document.documentElement;
    const style = getComputedStyle(root);
    return {
      palette: root.dataset.palette,
      background: style.getPropertyValue("--bg"),
      rail: style.getPropertyValue("--bg-rail"),
      accent: style.getPropertyValue("--accent"),
      selected: localStorage.getItem("clawtrate.themes"),
    };
  });
