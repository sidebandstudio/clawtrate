// F-471 and visual-language.md section 13: no rendered text is smaller than
// 12 px, and every text colour reaches 4.5:1 on the surface it sits on, with
// translucent fills composited over their real parents. Text behind the Work
// drawer's scrim is inert and deliberately concealed, so it is not measured.
import { expect, test, type Page } from "@playwright/test";
import type { TranscriptItem } from "../packages/core/src/index.ts";
import { CARD_SCENES } from "../apps/desktop/src/fixture/cards.ts";
import {
  contextFor,
  FIXTURE_PORT,
  openFixture,
  OTTO_DISK,
  settle,
  SIZES,
  STATE_SCENES,
  THEMES,
} from "./fixture.ts";
import { OPEN, TASK, type Fixture } from "./link-chips-helpers.ts";
import { LIVE_VIEWS } from "./live-scenes.ts";

type Finding = { text: string; size: number; ratio: number; color: string; background: string };

/** Runs in the page: every visible text node's size and contrast. */
function audit(): Finding[] {
  type Rgba = [number, number, number, number];
  const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  const colorCache = new Map<string, Rgba>();
  const parse = (value: string): Rgba => {
    const cached = colorCache.get(value);
    if (cached) return cached;
    let parsed: Rgba;
    const srgb = /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.e-]+))?\)$/.exec(value);
    if (srgb) {
      parsed = [
        Number(srgb[1]) * 255,
        Number(srgb[2]) * 255,
        Number(srgb[3]) * 255,
        srgb[4] === undefined ? 1 : Number(srgb[4]),
      ];
    } else {
      const rgb = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(value);
      if (rgb) {
        parsed = [
          Number(rgb[1]),
          Number(rgb[2]),
          Number(rgb[3]),
          rgb[4] === undefined ? 1 : Number(rgb[4]),
        ];
      } else {
        // Anything else (oklab and friends): let the canvas resolve it once per unique value.
        probe.clearRect(0, 0, 1, 1);
        probe.fillStyle = value;
        probe.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
        parsed = [r!, g!, b!, a! / 255];
      }
    }
    colorCache.set(value, parsed);
    return parsed;
  };
  const over = (top: Rgba, bottom: Rgba): Rgba => {
    const a = top[3] + bottom[3] * (1 - top[3]);
    if (a === 0) return [0, 0, 0, 0];
    const mix = (i: number) => (top[i]! * top[3] + bottom[i]! * bottom[3] * (1 - top[3])) / a;
    return [mix(0), mix(1), mix(2), a];
  };
  const luminance = ([r, g, b]: Rgba) => {
    const c = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
  };
  const styleCache = new Map<Element, CSSStyleDeclaration>();
  const styleOf = (element: Element): CSSStyleDeclaration => {
    let style = styleCache.get(element);
    if (!style) {
      style = getComputedStyle(element);
      styleCache.set(element, style);
    }
    return style;
  };
  const bgCache = new Map<Element, Rgba>();
  const background = (element: Element): Rgba => {
    const cached = bgCache.get(element);
    if (cached) return cached;
    const fill = parse(styleOf(element).backgroundColor);
    const resolved =
      fill[3] >= 1
        ? fill
        : over(
            fill,
            element.parentElement ? background(element.parentElement) : [255, 255, 255, 1],
          );
    bgCache.set(element, resolved);
    return resolved;
  };

  const findings: Finding[] = [];
  const measure = (text: string, style: CSSStyleDeclaration, element: Element) => {
    const bg = background(element);
    const fg = over(parse(style.color), bg);
    const [hi, lo] = [luminance(fg), luminance(bg)].sort((x, y) => y - x) as [number, number];
    findings.push({
      text: text.slice(0, 60),
      size: Number.parseFloat(style.fontSize),
      ratio: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100,
      color: style.color,
      background: `rgb(${bg.slice(0, 3).map(Math.round).join(", ")})`,
    });
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.trim();
    const element = node.parentElement;
    if (!text || !element) continue;
    if (element.closest("[inert], .visually-hidden, [hidden]")) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const style = styleOf(element);
    if (style.visibility === "hidden") continue;
    measure(text, style, element);
  }
  // A field's value and its placeholder are drawn text too, but not text nodes.
  for (const field of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    "input, textarea",
  )) {
    if (field.closest("[inert], [hidden]") || field.type === "hidden") continue;
    const rect = field.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    if (field.value) measure(`[value] ${field.value}`, styleOf(field), field);
    else if (field.placeholder) {
      measure(
        `[placeholder] ${field.placeholder}`,
        getComputedStyle(field, "::placeholder"),
        field,
      );
    }
  }
  return findings;
}

type Scene = { name: string; query: string; prepare?: (page: Page) => Promise<void> };

const openEverything = async (page: Page) => {
  await page.getByTestId("transcript-turn").first().waitFor();
  await page.evaluate(() => {
    for (const details of document.querySelectorAll("details")) details.open = true;
  });
};

const SCENES: Scene[] = [
  { name: "connect", query: "scene=connecting&engine=on" },
  {
    name: "conversation with all work open",
    query: `scene=main&${OTTO_DISK}`,
    prepare: openEverything,
  },
  {
    name: "fourteen tasks shown",
    query: `scene=main&${OTTO_DISK}`,
    prepare: async (page) => {
      // Fourteen tasks and Main.
      if (!(await page.getByRole("button", { name: "Show 11 more" }).isVisible())) {
        await page.getByRole("button", { name: "Back to bots" }).click();
      }
      await page.getByRole("button", { name: "Show 11 more" }).click();
    },
  },
  { name: "work docked", query: `scene=main&${OTTO_DISK}&panel=open` },
  { name: "reconnecting", query: `scene=reconnecting&${OTTO_DISK}` },
  {
    name: "task failed to sync",
    query: `scene=sync-failed&${OTTO_DISK}`,
    prepare: (page) => expect(page.getByTestId("status-strip")).toContainText("Couldn't sync"),
  },
  { name: "refresh failed", query: `scene=refresh-failed&${OTTO_DISK}` },
  { name: "load failed", query: "scene=load-failed&bot=otto&task=agent:otto:dns-blocklist" },
  { name: "loading", query: `scene=loading&${OTTO_DISK}` },
  { name: "empty gateway", query: "scene=empty" },
  { name: "bot with no tasks", query: "scene=zero-tasks&bot=marlow" },
  {
    name: "gateway menu",
    query: `gateway=on&scene=main&${OTTO_DISK}`,
    prepare: async (page) => {
      const back = page.getByRole("button", { name: "Back to bots" });
      if (await back.isVisible()) await back.click();
      const trigger = page.getByRole("button", { name: /Open the gateway menu\.$/ });
      await trigger.filter({ visible: true }).first().click();
      await expect(page.getByRole("menu", { name: "Gateway" })).toBeVisible();
    },
  },
  ...STATE_SCENES,
];

// Every state of the live conversation, its menus and its shelf included.
for (const view of LIVE_VIEWS) {
  if (view.scene === "main") continue;
  SCENES.push({
    name: `${view.rows ? `${view.rows}: ` : ""}live ${view.scene}`,
    query: `scene=${view.scene}&${OTTO_DISK}&panel=closed${view.query ?? ""}`,
    prepare: view.ready,
  });
}
SCENES.push({
  name: "F-061 F-096: live send menu during a run",
  query: `scene=run-working&${OTTO_DISK}&panel=closed`,
  prepare: async (page) => {
    await page.getByTestId("composer-input").fill("Also check the photos folder");
    await page.getByRole("button", { name: "How to send: Now" }).click();
    await expect(page.getByRole("menu", { name: "How to send" })).toBeVisible();
  },
});

SCENES.push({
  name: "F-467: the shortcut list",
  query: `scene=composer&${OTTO_DISK}&panel=closed`,
  prepare: async (page) => {
    await page.keyboard.press("ControlOrMeta+/");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  },
});

SCENES.push({
  name: "code in your own message",
  query: OPEN,
  prepare: async (page) => {
    await page.evaluate(
      ({ task, text }) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => {
          const transcript = state.transcripts[task]!;
          const item: TranscriptItem = {
            id: "sent-code",
            role: "user",
            timestamp: (transcript.items.at(-1)?.timestamp ?? 0) + 60_000,
            blocks: [{ kind: "text", text }],
            model: null,
            messageId: "sent-code",
          };
          const items = [...transcript.items, item];
          return {
            ...state,
            transcripts: { ...state.transcripts, [task]: { ...transcript, items } },
          };
        });
      },
      {
        task: TASK,
        text: [
          "    if ready:\n        start()",
          "and `this` one:",
          '```ts\n// Two rooms\nconst rooms = ["hall", 2];\n```',
          "```\nplain\n```",
        ].join("\n\n"),
      },
    );
    await expect(page.locator('.msg[data-role="user"] .reply-code')).toHaveCount(3);
  },
});

/** Every card scene, with every card, full request and Raw panel open. */
const openCards = async (page: Page) => {
  await page.locator(".app").waitFor();
  await page.evaluate(() => {
    for (const details of document.querySelectorAll(".transcript details")) {
      (details as HTMLDetailsElement).open = true;
    }
  });
  const raws = page.locator('.transcript .card-actions button:text-is("Raw")');
  for (let i = 0; i < (await raws.count()); i += 1) await raws.nth(i).click();
};

// Every width the screenshots are taken at: 1440, 1100, 800 and the phone.
for (const size of SIZES) {
  for (const theme of THEMES) {
    test.describe(`legibility ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const scene of SCENES) {
        test(`F-471: legibility, ${scene.name}`, async ({ page }) => {
          await openFixture(page, scene.query, theme);
          if (scene.prepare) {
            await settle(page);
            await scene.prepare(page);
          }
          await settle(page);
          const findings = await page.evaluate(audit);
          expect(findings.length, "some text was measured").toBeGreaterThan(0);
          expect(
            findings.filter((f) => f.size < 12),
            "text below 12px",
          ).toEqual([]);
          expect(
            findings.filter((f) => f.ratio < 4.5),
            "text below 4.5:1",
          ).toEqual([]);
        });
      }
    });
  }
}

// The cards, at the desktop and the phone width they are shot at.
for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of THEMES) {
    test.describe(`legibility of cards ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const scene of CARD_SCENES) {
        test(`F-471: legibility, card ${scene}`, async ({ page }) => {
          await openFixture(page, `scene=${scene}`, theme);
          await settle(page);
          await openCards(page);
          await settle(page);
          const findings = await page.evaluate(audit);
          expect(findings.length, "some text was measured").toBeGreaterThan(0);
          expect(
            findings.filter((f) => f.size < 12),
            "text below 12px",
          ).toEqual([]);
          expect(
            findings.filter((f) => f.ratio < 4.5),
            "text below 4.5:1",
          ).toEqual([]);
        });
      }
    });
  }
}

test("the audit reads field values and placeholders, and catches a small, faint one", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&access=write`, "light");
  const composer = page.getByTestId("composer-input");
  const fields = async () => (await page.evaluate(audit)).filter((f) => f.text.startsWith("["));
  const placeholders = (await fields()).filter((f) => f.text.startsWith("[placeholder]"));
  expect(placeholders.length).toBeGreaterThan(0);
  expect(placeholders.every((f) => f.size >= 12 && f.ratio >= 4.5)).toBe(true);
  await composer.fill("Check the disk");
  expect((await fields()).map((f) => f.text)).toContain("[value] Check the disk");
  await composer.fill("");

  await page.addStyleTag({
    content: "textarea::placeholder { color: #e4e4e4 !important; font-size: 10px !important; }",
  });
  const faint = (await fields()).find((f) => f.text.startsWith("[placeholder]") && f.size === 10)!;
  expect(faint.ratio).toBeLessThan(4.5);
});

test("the fixture mode makes no request beyond its own files", async ({ page }) => {
  const foreign: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!url.startsWith(`http://127.0.0.1:${FIXTURE_PORT}/`) && !url.startsWith("data:")) {
      foreign.push(url);
    }
  });
  page.on("websocket", (socket) => foreign.push(socket.url()));
  for (const query of ["scene=connecting&engine=on", `scene=synced&${OTTO_DISK}&panel=open`]) {
    await openFixture(page, query, "light");
    await settle(page);
  }
  expect(foreign).toEqual([]);
});
