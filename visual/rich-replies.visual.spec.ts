// A trail report in a bot's reply. The file is the Word scene's actual report.
import { test, type Locator, type Page } from "@playwright/test";
import { newRun } from "../packages/core/src/runs.ts";
import type { TranscriptItem } from "../packages/core/src/index.ts";
import { readClipboardText } from "./clipboard-helpers.ts";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { type Fixture, onEngine, TASK } from "./link-chips-helpers.ts";

const route = `<!doctype html>
<html lang="en"><head><title>North ridge</title>
<style>
body { margin:0; height:100vh; display:grid; grid-template-rows:auto minmax(0, 1fr); color:#f4fbff; background:#142733; font:15px system-ui }
section { padding:20px; display:flex; align-items:center; justify-content:space-between }
b { display:block; font-size:22px; letter-spacing:-.6px }
small { color:#c2d4df }
label { cursor:pointer; display:flex; align-items:center; gap:5px }
input { accent-color:#85edc1 }
svg { display:block; width:100%; height:100% }
#path { fill:none; stroke:#f5cd6f; stroke-width:4; stroke-dasharray:7 5 }
body:has(input:checked) #path { display:none }
</style></head>
<body><section><div><b>North ridge</b><small>6.4 km · 380 m ascent</small></div>
<label><input type="checkbox"> Hide route</label></section>
<svg viewBox="0 0 660 210" preserveAspectRatio="xMidYMid slice" role="img" aria-label="A trail through the valley to the ridge">
<circle cx="420" cy="63" r="42" fill="#f6c975"/>
<path fill="#607f92" d="M0 56 120 92 174 39 242 73 320 23 375 62 420 78 532 24 660 94V210H0Z"/>
<path fill="#b8d3da" d="M271 54 320 23 375 62 331 48 322 54 305 40Z"/>
<path fill="#375d61" d="M0 139 120 80 310 152 438 99 535 109 660 63V210H0Z"/>
<path fill="#234745" d="M0 80 190 154 330 175 548 127 660 121V210H0Z"/>
<path fill="#122f30" d="M0 144 155 185 344 210H0Z M365 210 660 133V210Z"/>
<g id="path"><path d="M240 207 Q320 188 353 184 T303 162 Q260 157 334 141 T358 118 L397 102"/>
<circle cx="397" cy="102" r="6" fill="#f5cd6f"/></g></svg></body></html>`;
const fence = (name: string, source: string) => [`\`\`\`${name}`, source, "```"].join("\n");
const answer = [
  "## Take the ridge trail",
  "The ridge adds **20 minutes** and avoids both closed footbridges.",
  fence("html preview", route),
].join("\n\n");

async function reply(page: Page, text: string, attach = false, theme: "light" | "dark" = "dark") {
  await openFixture(page, `scene=artifact-word&${OTTO_DISK}&panel=closed&access=admin`, theme);
  await onEngine(page);
  const at = NOW.getTime() - 60_000;
  const run = newRun(
    "hike",
    {
      bound: true,
      state: "completed",
      origin: "gateway",
      anchorItemId: "request",
      anchorKeyed: true,
      textComplete: true,
      endedAt: at + 48_000,
    },
    at,
  );
  await page.evaluate(
    ({ task, text, attach, run, at }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const transcript = state.transcripts[task]!;
        const file = transcript.items
          .flatMap((item) => item.files ?? [])
          .find((file) => file.name === "trail-report.docx")!;
        const bot = (id: string, words: string, seconds: number): TranscriptItem => ({
          id,
          role: "assistant",
          messageId: id,
          runId: run.id,
          timestamp: at + seconds * 1000,
          model: null,
          blocks: [{ kind: "text", text: words, messageId: id }],
        });
        const items: TranscriptItem[] = [
          {
            id: "request",
            role: "user",
            messageId: "request",
            timestamp: at,
            model: null,
            blocks: [
              { kind: "text", text: "Which route should we take? Send the trail report, too." },
            ],
          },
          bot("start", "I’ll check the trail notes for closures.", 2),
          bot(
            "weather",
            "Both footbridges are closed for repairs. I’ll compare the detour with the ridge.",
            12,
          ),
          bot("map", "I found the elevation profile. I’ll mark the climb.", 26),
          {
            ...bot("answer", text, 47),
            ...(attach ? { files: [{ ...file, messageId: "answer" }] } : {}),
          },
        ];
        return {
          ...state,
          tasksByBot: {
            ...state.tasksByBot,
            otto: state.tasksByBot.otto!.map((row) =>
              row.key === task ? { ...row, title: "North ridge trail" } : row,
            ),
          },
          transcripts: { ...state.transcripts, [task]: { ...transcript, items, runs: [run] } },
        };
      });
    },
    { task: TASK, text, attach, run, at },
  );
  await expect(page.locator('[data-item="answer"]')).toBeVisible();
  await page.mouse.move(0, 0);
  await settle(page);
}

// A drawing with only a viewBox and its title at the top edge: a wide one, and a square one
// with a line of words before it, as tall as its frame allows.
const ridge = (width: number) =>
  `<svg viewBox="0 0 ${width} 300" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="The ridge trail">
<rect width="${width}" height="300" fill="#142733"/>
<text x="${width / 2}" y="44" text-anchor="middle" font-size="32" fill="#f4fbff">North ridge</text>
<path fill="#375d61" d="M0 220 240 150 495 230 690 170 900 190V300H0Z"/>
</svg>`;
const drawing = fence("svg preview", ridge(900));
const captioned = fence("svg preview", "From the car park\n" + ridge(300));

const missing =
  "## Take the ridge trail\n\nThe bridges are closed for repairs. The ridge takes **20 minutes** longer. I saved the report with the trail crew’s notes.\n\n[Open the Word draft](sandbox:/out/trail-report.docx)";

const workspaceLinks = [
  "## Router and deploy paths",
  "Check [the router config](src/router/config.ts#L42), the [retry window](src/router/config.ts#L42-L50), [deploy notes](./docs/deploy.md), and [the old draft](file:///other/trail-report.docx).",
  "Already named: [`src/router/config.ts:42`](src/router/config.ts#L42) and [See ./docs/deploy.md](./docs/deploy.md).",
].join("\n\n");

const wide = [
  "## Release checklist",
  [
    "|Package|Channel|Version|Bundle|Architecture|Signed|Notarized|Checksum|Released|Downloads|",
    "|---|---|---|---|---|---|---|---|---|---|",
    "|desktop|beta|v0.2.0_beta.1|Clawtrate.dmg|universal|yes|yes|sha256:4f9c2e81|2026/12/18|12,480|",
    "|engine|stable|v0.1.9|engine.tgz|arm64,x86_64|yes|n/a|sha256:a01b77d3|2026/12/11|8,215|",
  ].join("\n"),
  fence(
    "ts",
    'const release = await publish({ channel: "beta", version: "v0.2.0-beta.1", bundle: "Clawtrate.dmg", notes: "Waiting on the final build" });',
  ),
  "|Step|Done|\n|---|---|\n|Build|yes|",
].join("\n\n");

for (const size of SIZES.filter((size) => size.phone || size.name === "1440")) {
  test.describe(`Rich replies at ${size.name}`, () => {
    test.use(contextFor(size));
    test("F-065: a visual and an attached report", async ({ page }) => {
      await reply(page, answer, true);
      const frame = page.getByTestId("page-frame");
      await expect(frame.contentFrame().getByText("North ridge", { exact: true })).toBeVisible();
      await expect(page).toHaveScreenshot(`rich-reply-dark-${size.name}.png`);
    });
    test("F-065: a drawing with only a viewBox fits its frame, title included", async ({
      page,
    }) => {
      await reply(page, drawing + "\n\n" + captioned);
      const frames = page.getByTestId("page-frame");
      await expect(frames).toHaveCount(2);
      for (const frame of await frames.all()) {
        const svg = frame.contentFrame().locator("svg");
        await expect(svg).toBeVisible();
        const fits = await svg.evaluate((svg) => {
          const box = svg.getBoundingClientRect();
          const view = svg.ownerDocument.documentElement;
          return (
            box.top >= 0 &&
            box.left >= 0 &&
            box.bottom <= view.clientHeight &&
            box.right <= view.clientWidth
          );
        });
        expect(fits).toBe(true);
      }
      await expect(page).toHaveScreenshot(`rich-drawing-dark-${size.name}.png`);
    });
    test("F-065: in dark mode a drawing shorter than its frame sits on its card, white only behind its own box, and words beside it read light", async ({
      page,
    }) => {
      await reply(page, drawing);
      const frame = page.getByTestId("page-frame");
      const svg = frame.contentFrame().locator("svg");
      await expect(svg).toBeVisible();
      const [drawn, framed] = await Promise.all([svg.boundingBox(), frame.boundingBox()]);
      expect(drawn!.height).toBeLessThan(framed!.height - 20);
      const behind = await Promise.all(
        [frame, frame.contentFrame().locator("html"), frame.contentFrame().locator("body")].map(
          (box) => box.evaluate((box) => getComputedStyle(box).backgroundColor),
        ),
      );
      expect(behind).not.toContain("rgb(255, 255, 255)");
      await expect(svg).toHaveCSS("background-image", /rgb\(255, 255, 255\)/);
      await expect(frame.contentFrame().locator("body")).not.toHaveCSS("color", "rgb(0, 0, 0)");
    });
    test("F-065: in dark mode a drawing with no fill or background of its own stays black on white", async ({
      page,
    }) => {
      await reply(
        page,
        fence(
          "svg preview",
          '<svg viewBox="0 0 300 100" xmlns="http://www.w3.org/2000/svg"><text x="20" y="60">North ridge</text></svg>',
        ),
      );
      const svg = page.getByTestId("page-frame").contentFrame().locator("svg");
      await expect(svg.locator("text")).toHaveCSS("fill", "rgb(0, 0, 0)");
      await expect(svg).toHaveCSS("background-image", /rgb\(255, 255, 255\)/);
    });
    test("F-065: a drawing's own background wins over the white behind its box", async ({
      page,
    }) => {
      await reply(
        page,
        fence(
          "svg preview",
          '<svg viewBox="0 0 300 100" xmlns="http://www.w3.org/2000/svg"><style>svg{background:#142733}</style><text x="20" y="60" fill="#fff">North ridge</text></svg>',
        ),
      );
      const svg = page.getByTestId("page-frame").contentFrame().locator("svg");
      await expect(svg).toHaveCSS("background-color", "rgb(20, 39, 51)");
      await expect(svg).toHaveCSS("background-image", "none");
    });
    test("F-115: a path the engine didn't hand keeps its label and shows its path in code, with no card and nothing to press", async ({
      page,
    }) => {
      await reply(page, missing);
      const answer = page.locator('[data-item="answer"]');
      await expect(
        answer.getByText("Open the Word draft (sandbox:/out/trail-report.docx)", { exact: true }),
      ).toBeVisible();
      await expect(answer.locator("code")).toHaveText("sandbox:/out/trail-report.docx");
      await expect(answer.getByRole("link")).toHaveCount(0);
      await expect(answer.getByRole("button", { name: /Word draft|trail-report/ })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Ask for file" })).toHaveCount(0);
      await expect(answer).not.toContainText("Path only");
      await expect(page).toHaveScreenshot(`rich-path-dark-${size.name}.png`);
    });
    test("F-115: a workspace file link keeps its label and shows its path in code", async ({
      page,
    }) => {
      await reply(page, workspaceLinks);
      const md = page.locator('[data-item="answer"] [data-markdown]');
      await expect(md.getByRole("link")).toHaveCount(0);
      await expect(md.getByRole("button")).toHaveCount(0);
      await expect(md).not.toContainText("file://");
      const paragraphs = md.locator("p");
      await expect(paragraphs.nth(0)).toHaveText(
        "Check the router config (src/router/config.ts:42), the retry window (src/router/config.ts:42-50), deploy notes (./docs/deploy.md), and the old draft (/other/trail-report.docx).",
      );
      await expect(paragraphs.nth(1)).toHaveText(
        "Already named: src/router/config.ts:42 and See ./docs/deploy.md.",
      );
      const measured = await md.evaluate((root) => {
        const box = root.getBoundingClientRect();
        const bodyFont = getComputedStyle(root.querySelector("p")!).fontFamily;
        return [...root.querySelectorAll("code")].map((code) => {
          const style = getComputedStyle(code);
          const rects = [...code.getClientRects()];
          return {
            text: code.textContent,
            lines: rects.length,
            mono: style.fontFamily !== bodyFont,
            hasFill: style.backgroundColor !== "rgba(0, 0, 0, 0)",
            inside:
              rects.length > 0 &&
              rects.every((r) => r.left >= box.left - 0.5 && r.right <= box.right + 0.5),
          };
        });
      });
      expect(measured).toEqual([
        { text: "src/router/config.ts:42", lines: 1, mono: true, hasFill: true, inside: true },
        { text: "src/router/config.ts:42-50", lines: 1, mono: true, hasFill: true, inside: true },
        { text: "./docs/deploy.md", lines: 1, mono: true, hasFill: true, inside: true },
        { text: "/other/trail-report.docx", lines: 1, mono: true, hasFill: true, inside: true },
        { text: "src/router/config.ts:42", lines: 1, mono: true, hasFill: true, inside: true },
      ]);
      await expect(page).toHaveScreenshot(`rich-workspace-links-dark-${size.name}.png`);
    });
    test("#3091: a wide table and a long code line fade at each edge they continue past", async ({
      page,
    }) => {
      await reply(page, wide);
      const answer = page.locator('[data-item="answer"]');
      const [table, narrow] = [
        answer.locator(".table-wrap").first(),
        answer.locator(".table-wrap").last(),
      ];
      const code = answer.getByTestId("reply-code").locator("pre");
      const fades = (box: Locator) =>
        box.evaluate((el) => {
          const style = getComputedStyle(el);
          return [style.getPropertyValue("--fade-start"), style.getPropertyValue("--fade-end")];
        });
      const scroll = (box: Locator, to: "middle" | "end") =>
        box.evaluate((el, to) => {
          const most = el.scrollWidth - el.clientWidth;
          el.scrollLeft = to === "end" ? most : most / 2;
        }, to);
      await table.scrollIntoViewIfNeeded();
      expect(await narrow.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
      expect(await fades(narrow)).toEqual(["0px", "0px"]);
      for (const box of [table, code]) {
        expect(await box.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
        expect(await fades(box)).toEqual(["0px", "32px"]);
        expect(await box.evaluate((el) => getComputedStyle(el).maskImage)).toContain("gradient");
      }
      await expect(page).toHaveScreenshot(`rich-wide-dark-${size.name}.png`);
      for (const box of [table, code]) {
        await scroll(box, "middle");
        await expect.poll(() => fades(box)).toEqual(["32px", "32px"]);
        await scroll(box, "end");
        await expect.poll(() => fades(box)).toEqual(["32px", "0px"]);
      }
      // It follows the scroll, not time, so it stays under reduced motion.
      await page.evaluate(() => document.documentElement.setAttribute("data-motion", "reduce"));
      await scroll(table, "middle");
      await expect.poll(() => fades(table)).toEqual(["32px", "32px"]);
      // Both scrollers are reached by keyboard, and the fade gives way to the focus ring, which a
      // mask would cut off.
      const copy = answer.getByRole("button", { name: "Copy the code" });
      await copy.focus();
      for (const [key, box] of [
        ["Shift+Tab", table],
        ["Tab", copy],
        ["Tab", code],
      ] as const) {
        await page.keyboard.press(key);
        await expect(box).toBeFocused();
        if (box === copy) continue;
        expect(await box.evaluate((el) => getComputedStyle(el).maskImage)).toBe("none");
        await expect(box).toHaveCSS("outline-style", "solid");
      }
    });
  });
}

test.describe("A narrow touch screen", () => {
  test.use(contextFor({ name: "phone", width: 320, height: 650, phone: true }, "light"));

  test("F-065 F-115: all preview and file controls fit, and a wide table scrolls on its own", async ({
    page,
  }) => {
    const columns =
      "\n\n|Trail|Length|Ascent|Landmarks|\n|---|---|---|---|\n|North ridge|6.4 km|380 m|Eastern overlook, footbridge and campground|";
    await reply(page, answer + columns, true, "light");
    const card = page.getByTestId("reply-code");
    const head = card.locator(".reply-code-head").first();
    const tools = head.getByRole("button");
    await expect(tools).toHaveCount(3);
    await expect(page.getByTestId("page-frame")).toBeVisible();
    await head.scrollIntoViewIfNeeded();
    const top = await tools.evaluateAll((list) =>
      list.map((tool) => tool.getBoundingClientRect().top),
    );
    expect(new Set(top).size).toBe(1);
    for (const box of [
      head,
      page.getByTestId("bot-file"),
      page.locator('[data-item="answer"] .table-wrap'),
    ]) {
      const bounds = (await box.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
    }
    expect(
      await page
        .locator('[data-item="answer"] .table-wrap')
        .evaluate((box) => box.scrollWidth > box.clientWidth),
    ).toBe(true);
    await card.getByRole("button", { name: "Expand preview" }).click();
    const dialog = page.getByRole("dialog", { name: "HTML preview" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Close preview" }).click();
    await expect(dialog).not.toBeVisible();
  });
});

test.describe("Using rich replies", () => {
  test.use({ ...contextFor(SIZES[0]!), permissions: ["clipboard-read", "clipboard-write"] });

  test("#3965: Copy includes hidden code and Show all colours the rest of the reply", async ({
    page,
  }) => {
    const lines = Array.from({ length: 120 }, (_, i) => `const sample${i} = ${i};`);
    const source = lines.join("\n");
    await reply(page, fence("typescript", source));
    const block = page.getByTestId("reply-code");
    const keywords = block.locator(".hljs-keyword");
    await expect(keywords).toHaveCount(15);
    expect(await block.locator("code").textContent()).toBe(lines.slice(0, 15).join("\n"));
    await block.getByRole("button", { name: "Copy the code" }).click();
    await expect(page.getByTestId("announcer")).toHaveText("Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(source);
    await block.getByRole("button", { name: "Show all 120 lines" }).click();
    await expect(block.locator("pre")).toBeFocused();
    await expect(keywords).toHaveCount(120);
    expect(await block.locator("code").textContent()).toBe(source);
  });

  test("F-065: a visual keeps its controls when expanded, and Source and Copy give the original HTML", async ({
    page,
  }) => {
    await reply(page, answer);
    const card = page.getByTestId("reply-code");
    const frame = card.getByTestId("page-frame");
    await expect(frame).toHaveAttribute("sandbox", "");
    const hide = frame.contentFrame().getByRole("checkbox", { name: "Hide route" });
    await hide.check();
    await expect(frame.contentFrame().locator("#path")).toBeHidden();
    const expand = card.getByRole("button", { name: "Expand preview" });
    await expand.press("Enter");
    const dialog = page.getByRole("dialog", { name: "HTML preview" });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("iframe")).toBeVisible();
    await expect(hide).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(expand).toBeFocused();
    await expect(hide).toBeChecked();
    await card.getByRole("button", { name: "Copy the code" }).click();
    expect(await readClipboardText(page)).toBe(route);
    await card.getByRole("button", { name: "Save source" }).click();
    const saved = () =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              clawtrateFixture: { savedFiles: Array<{ name: string; data: string }> };
            }
          ).clawtrateFixture.savedFiles,
      );
    await expect
      .poll(saved)
      .toEqual([{ name: "visual.html", data: Buffer.from(route).toString("base64") }]);
    await card.getByRole("tab", { name: "Preview" }).press("ArrowLeft");
    await expect(card.getByRole("tab", { name: "Source" })).toBeFocused();
    await expect(card.getByRole("tabpanel", { name: "Source" })).toContainText("<!doctype html>");
    await expect(frame).toHaveCount(0);
    await page.keyboard.press("End");
    const preview = card.getByRole("tab", { name: "Preview" });
    await expect(preview).toBeFocused();
    const panel = card.getByRole("tabpanel", { name: "Preview" });
    await expect(panel).toBeVisible();
    await expect(preview).toHaveAttribute("aria-controls", (await panel.getAttribute("id"))!);
    await page.keyboard.press("Home");
    await expect(card.getByRole("tab", { name: "Source" })).toBeFocused();
  });

  test("F-065: plain code and raw HTML stay readable, and Preview runs and loads nothing", async ({
    page,
  }) => {
    const requests: string[] = [];
    await page.route("**/outside.example/**", (route) => {
      requests.push(route.request().url());
      return route.abort();
    });
    const code =
      '<h2>Range</h2><script>document.body.textContent="ran"</script>' +
      '<input type="file"><input type="password"><input type="checkbox" autofocus>' +
      '<img src="https://outside.example/load"><iframe src="https://outside.example/framed"></iframe>' +
      "<style>body{background:url(https://outside.example/pixel)}</style>" +
      '<a href="https://outside.example/leave">Leave</a><form action="https://outside.example/submit"><button>Send</button></form>';
    await reply(page, fence("html", code) + "\n\n<section>Notes from the walk</section>");
    const card = page.getByTestId("reply-code");
    await expect(card).toHaveCount(2);
    await expect(card.last().locator("pre")).toContainText(
      "<section>Notes from the walk</section>",
    );
    await expect(card.first().getByRole("tab", { name: "Source" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("page-frame")).toHaveCount(0);
    await card.first().getByRole("tab", { name: "Preview" }).click();
    const frame = page.getByTestId("page-frame").contentFrame();
    await expect(frame.getByRole("heading", { name: "Range" })).toBeVisible();
    await expect(
      frame.locator(
        "script, iframe, form, a[href], img[src], input[type=file], input[type=password], [autofocus]",
      ),
    ).toHaveCount(0);
    await frame.getByText("Leave").click();
    await frame.getByRole("button", { name: "Send" }).click();
    await expect(frame.getByRole("heading", { name: "Range" })).toBeVisible();
    expect(requests).toEqual([]);
  });

  test("F-065: local SVG gradients render, and even a waiting preview can be expanded", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 2400 });
    const drawings = Array.from({ length: 4 }, (_, i) =>
      fence(
        "svg preview",
        `<svg viewBox="0 0 60 30" xmlns="http://www.w3.org/2000/svg">
        <defs><linearGradient id="sun"><stop stop-color="red"/><stop offset="1" stop-color="gold"/></linearGradient></defs>
        <rect width="60" height="30" style="fill:url(#sun)" />
        <text x="2" y="20">Trail ${i + 1}</text>
      </svg>`,
      ),
    );
    await reply(page, drawings.join("\n\n"));
    const frames = page.getByTestId("page-frame");
    await expect(frames).toHaveCount(3);
    const waiting = page.getByTestId("reply-code").filter({ hasNot: frames });
    await expect(waiting).toHaveCount(1);
    await waiting.getByRole("button", { name: "Expand preview" }).click();
    const large = page.getByRole("dialog", { name: "SVG preview" });
    const frame = large.locator("iframe").contentFrame();
    await expect(frame.locator("text")).toBeVisible();
    await expect(frame.locator("rect")).toHaveCSS("fill", /#sun/);
    await expect(frames).toHaveCount(3);
    await large.getByRole("button", { name: "Close preview" }).click();
    await expect(large).not.toBeVisible();
  });

  test("F-065: a page that ends mid-fence stays on Source until the closing line arrives", async ({
    page,
  }) => {
    const start = fence("html preview", "<h1>North ridge</h1>");
    await reply(page, start + "extra");
    await expect(page.getByTestId("page-frame")).toHaveCount(0);
    await expect(page.getByText(/before the closing fence/)).toBeVisible();
    await page.evaluate(
      ({ task, start }) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => {
          const transcript = state.transcripts[task]!;
          const items = transcript.items.map((item) =>
            item.id !== "answer"
              ? item
              : {
                  ...item,
                  blocks: [{ kind: "text" as const, text: start, messageId: "answer" }],
                },
          );
          return {
            ...state,
            transcripts: { ...state.transcripts, [task]: { ...transcript, items } },
          };
        });
      },
      { task: TASK, start },
    );
    await expect(page.getByTestId("page-frame").contentFrame().getByRole("heading")).toHaveText(
      "North ridge",
    );
  });

  test("F-088: only earlier updates fold, and Find reveals a match in place", async ({ page }) => {
    await reply(page, missing);
    const updates = page.getByTestId("reply-updates");
    await expect(updates.locator("summary")).toHaveText("3 updates");
    await expect(updates.getByText(/Both footbridges/)).not.toBeVisible();
    await expect(page.getByRole("heading", { name: "Take the ridge trail" })).toBeVisible();
    await updates.locator("summary").press("Enter");
    await expect(updates.getByText(/Both footbridges/)).toBeVisible();
    await updates.locator("summary").press("Enter");
    await page.keyboard.press("ControlOrMeta+f");
    await page.getByRole("textbox", { name: "Find in conversation" }).fill("footbridges");
    await expect(updates.getByText(/Both footbridges/)).toBeVisible();
  });

  test("F-088: a reaction, a question or an incomplete turn keeps the updates in view", async ({
    page,
  }) => {
    await reply(page, missing);
    const updates = page.getByTestId("reply-updates");
    await expect(updates).toHaveCount(1);
    for (const reason of ["reaction", "question", "incomplete"] as const) {
      await page.evaluate(
        ({ task, reason }) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => {
            const transcript = state.transcripts[task]!;
            return {
              ...state,
              transcripts: {
                ...state.transcripts,
                [task]: {
                  ...transcript,
                  reactions:
                    reason === "reaction"
                      ? { weather: [{ emoji: "👍", count: 1, mine: true }] }
                      : {},
                  items: transcript.items.map((item) =>
                    item.id !== "weather"
                      ? item
                      : {
                          ...item,
                          blocks: [
                            {
                              kind: "text" as const,
                              messageId: item.id,
                              text:
                                reason === "question"
                                  ? "Should we leave before sunrise?"
                                  : "Rain is likely.",
                            },
                          ],
                        },
                  ),
                  runs: transcript.runs.map((run) => ({
                    ...run,
                    textComplete: reason !== "incomplete",
                  })),
                },
              },
            };
          });
        },
        { task: TASK, reason },
      );
      await expect(updates).toHaveCount(0);
      await expect(page.locator('[data-item="weather"]')).toContainText(
        reason === "question" ? "Should we leave" : "Rain is likely",
      );
      await expect(page.locator('[data-item="weather"]')).toBeVisible();
    }
  });

  test("F-115: a file link opens only the handoff recorded for this task and machine", async ({
    page,
  }) => {
    await reply(page, "I attached the report.", true);
    await page.evaluate((task) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const transcript = state.transcripts[task]!;
        const file = transcript.items.at(-1)!.files![0]!;
        const handoff = (machine = state.connection.gatewayId!, key = task) =>
          "clawtrate://file/" + [machine, key, file.artifactId!].map(encodeURIComponent).join("/");
        const words = [
          "[a different label](" + handoff() + ")",
          "[wrong machine](" + handoff("other") + ")",
          "[wrong task](" + handoff(undefined, "other") + ")",
          "[old draft](file:///other/trail-report.docx)",
        ].join("\n\n");
        const items = [
          ...transcript.items,
          {
            ...transcript.items.at(-1)!,
            id: "again",
            messageId: "again",
            files: [{ ...file, messageId: "again", artifactId: "different-id" }],
            blocks: [{ kind: "text" as const, text: words, messageId: "again" }],
          },
        ];
        return {
          ...state,
          transcripts: { ...state.transcripts, [task]: { ...transcript, items } },
        };
      });
    }, TASK);
    // Unmatched handoffs stay words alone; an unhanded file path keeps its label and path in code.
    for (const words of ["wrong machine", "wrong task"])
      await expect(page.getByText(words, { exact: true })).toBeVisible();
    await expect(
      page.getByText("old draft (/other/trail-report.docx)", { exact: true }),
    ).toBeVisible();
    await expect(page.locator('[data-item="again"] code')).toHaveText("/other/trail-report.docx");
    await expect(page.getByText("File unavailable in this task")).toHaveCount(0);
    const open = page.locator("button.reply-file-link");
    await expect(open).toHaveCount(1);
    await expect(open).toHaveAccessibleName("trail-report.docx");
    await open.click();
    await expect(page.getByTestId("artifact-reader")).toHaveAttribute("data-body", "docx");
    await expect(page.getByRole("heading", { name: "Trail maintenance report" })).toBeVisible();
  });
});
