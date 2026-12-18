import type { ClawtrateState } from "../packages/core/src/index.ts";
import { test, type Page, type Locator } from "@playwright/test";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { withRecord, type ColorRecord } from "./color-record.ts";

const editor = (page: Page) => page.getByTestId("theme-panel");
const toggle = (page: Page) => editor(page).getByRole("button", { name: "Inspect", exact: true });
const chip = (page: Page) => page.locator(".ti-chip");
const root = (page: Page) => page.locator("html");

async function open(page: Page, scene = "main", theme: "dark" | "light" = "dark") {
  await openFixture(page, "scene=" + scene + "&" + OTTO_DISK + "&panel=closed", theme);
  await page.getByTestId("task-context").evaluate((e) => {
    e.closest(".transcript")!.scrollTop = 0;
  });
  await settle(page);
  await page.keyboard.press("ControlOrMeta+Shift+E");
  await expect(toggle(page)).toBeVisible();
  await editor(page).evaluate((e) => e.getAnimations({ subtree: true }).forEach((a) => a.finish()));
}

async function pauseBeforeOpening(page: Page) {
  await page.clock.install({ time: new Date(NOW.getTime() - 60_000) });
  await page.clock.pauseAt(NOW);
}

async function openForKeys(page: Page) {
  await pauseBeforeOpening(page);
  await open(page, "main&access=write&engine=on");
}

async function point(target: Locator) {
  const box = (await target.boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2] as const;
}

async function finish(page: Page) {
  await page.locator(".ti-layer").evaluateAll((layers) => {
    for (const layer of layers) for (const a of layer.getAnimations({ subtree: true })) a.finish();
  });
}

for (const size of SIZES.filter((s) => s.phone || s.name === "1440")) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`Inspect records ${theme} ${size.name}`, () => {
      test.use(contextFor(size, theme));

      // Scope the words to the Inspect layer. The panel has its own records.
      async function record(page: Page, state: string) {
        await settle(page);
        await finish(page);
        await settle(page);
        await expect(page.locator(".ti-layer")).toHaveScreenshot(
          `theme-inspect-${state}-${theme}-${size.name}.png`,
        );
      }

      test("#3457: Inspect names a part and shows its uses in Simple and Advanced", async ({
        page,
      }) => {
        await open(page, "main", theme);
        const panel = editor(page);
        const context = await point(page.getByTestId("task-context"));
        const choose = (name: string) =>
          panel.getByRole("button", { name: "Show where " + name + " is used", exact: true });
        const spotlight = async (state: string, name: string) => {
          await expect(choose(name)).toHaveAttribute("aria-pressed", "true");
          await expect(chip(page)).toContainText(name + " · ");
          await finish(page);
          await settle(page);
          const count = await page.locator(".ti-ring").count();
          expect(count).toBeGreaterThan(0);
          await expect(chip(page).locator("span")).toHaveText(
            name + " · " + count + (count === 1 ? " use" : " uses"),
          );
          await record(page, state);
          await page.keyboard.press("Escape");
          await finish(page);
          await expect(chip(page)).toHaveCount(0);
        };
        await toggle(page).click();
        await expect(page.locator(".ti-bar")).toBeVisible();
        if (size.phone) {
          await page.touchscreen.tap(38, 92);
          await spotlight("tap-one", "Chat and side panel");
          await page.touchscreen.tap(...context);
          await spotlight("tap-two", "Faint text");
          await panel.getByRole("radio", { name: "Simple" }).click();
          await expect(root(page)).toHaveAttribute("data-inspect", "hover");
          const bubble = (await page
            .locator('.msg[data-role="user"] .bubble')
            .first()
            .boundingBox())!;
          await page.touchscreen.tap(bubble.x + 6, bubble.y + bubble.height / 2);
        } else {
          const tag = page.locator(".ti-tag");
          await page.mouse.move(86, 605);
          await expect(tag).toHaveText("Sidebar");
          await record(page, "hover-one");
          await page.mouse.move(...context);
          await expect(tag.locator("span")).toHaveText(["Chat and side panel", "Faint text"]);
          await record(page, "hover-two");
          await page.mouse.click(...context);
        }
        await expect(panel.getByRole("radio", { name: "Advanced" })).toBeChecked();
        await spotlight("switch", size.phone ? "Your messages" : "Faint text");
        await page.keyboard.press("Escape");
        await expect(root(page)).not.toHaveAttribute("data-inspect");
        await panel.getByRole("radio", { name: "Simple" }).click();
        await choose("Accent").click();
        await spotlight("simple", "Accent");
        await panel.getByRole("radio", { name: "Advanced" }).click();
        const name = size.phone ? "Your messages" : "Accent";
        await choose(name).click();
        await spotlight("advanced", name);
        await expect(page.locator(".ti-layer")).toHaveCount(0);
      });

      test("#3457: the document icon shows Fixed color and leaves Simple selected", async ({
        page,
      }) => {
        await openFixture(
          page,
          "scene=artifact-word&" + OTTO_DISK + "&panel=closed&access=write",
          theme,
        );
        const icon = page.locator('.bot-file-icon[data-kind="word"]').first();
        await expect(icon).toBeVisible();
        // Put the file earlier in a longer chat, where a phone can scroll it above the sheet.
        if (size.phone) {
          await page.evaluate(() => {
            const fixture = (
              window as unknown as {
                clawtrateFixture: { setState(update: (s: ClawtrateState) => ClawtrateState): void };
              }
            ).clawtrateFixture;
            fixture.setState((state) => {
              const task = "agent:otto:disk-space";
              const chat = state.transcripts[task]!;
              const more = Array.from({ length: 12 }, (_, i) => ({
                id: "follow-" + i,
                role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
                timestamp: chat.items.at(-1)!.timestamp! + (i + 1) * 60000,
                blocks: [{ kind: "text" as const, text: "Trail note " + (i + 1) }],
                model: null,
                messageId: "follow-" + i,
              }));
              return {
                ...state,
                transcripts: {
                  ...state.transcripts,
                  [task]: { ...chat, items: [...chat.items, ...more] },
                },
              };
            });
          });
          await expect(page.getByText("Trail note 12", { exact: true })).toBeVisible();
          await settle(page);
        }
        await icon.evaluate((element) => {
          element.closest<HTMLElement>(".transcript")!.scrollTop +=
            element.getBoundingClientRect().top - 175;
        });
        await settle(page);
        await page.keyboard.press("ControlOrMeta+Shift+E");
        await expect(toggle(page)).toBeVisible();
        await editor(page).evaluate((e) =>
          e.getAnimations({ subtree: true }).forEach((a) => a.finish()),
        );
        await toggle(page).click();
        const { x, y } = (await icon.boundingBox())!;
        await expect(icon).toBeInViewport({ ratio: 1 });
        if (size.phone) await page.touchscreen.tap(x + 8, y + 8);
        else await page.mouse.click(x + 8, y + 8);
        await expect(page.locator(".ti-tag")).toHaveText("Fixed color");
        await expect(editor(page).getByRole("radio", { name: "Simple" })).toBeChecked();
        await expect(chip(page)).toHaveCount(0);
        await record(page, "fixed");
      });
    });
  }
}

for (const size of SIZES.filter((s) => s.phone || s.name === "1440")) {
  test.describe("Inspect " + size.name, () => {
    test.use(contextFor(size));
    test("#3481: Inspect keeps Tab out of a writable chat and Enter cannot send a message", async ({
      page,
    }) => {
      await openForKeys(page);
      const field = page.getByTestId("composer-input");
      await expect(field).toBeEditable();
      await toggle(page).click();
      await expect(root(page)).toHaveAttribute("data-inspect", "hover");
      await toggle(page).focus();
      const scope = ".theme-panel, .ti-bar, .ti-chip";
      const outside: string[] = [];
      const limit = await page.locator("button,input,textarea,select,a,[tabindex]").count();
      let visited = false;
      for (let i = 0; i <= limit; i++) {
        await page.keyboard.press("Tab");
        const at = await page.evaluate((selector) => {
          const el = document.activeElement!;
          return {
            composer: el.matches('[data-testid="composer-input"]'),
            start: el.matches(".tp-inspect"),
            bar: el.matches(".ti-bar"),
            outside: el.closest(selector) ? null : el.tagName,
          };
        }, scope);
        if (at.outside) outside.push(at.outside);
        visited ||= at.bar;
        if (at.composer || at.start) break;
      }
      // Before the hold, Tab reaches the composer. Now it cycles back to Inspect.
      // Also try to focus the composer from elsewhere, as a shortcut or redraw can do.
      if (await toggle(page).evaluate((el) => el === document.activeElement)) {
        await editor(page).getByRole("radio", { name: "Advanced" }).click();
        await editor(page).getByRole("searchbox").focus();
        await field.evaluate((el) => el.focus());
      }
      const note = "A message must not escape Inspect";
      await page.keyboard.type(note);
      await page.keyboard.press("Enter");
      await page.clock.runFor(64);
      await settle(page);
      await expect(page.locator(".msg").filter({ hasText: note })).toHaveCount(0);
      await expect(field).toHaveValue("");
      await expect(editor(page).getByRole("searchbox")).toHaveValue(note);
      expect(outside).toEqual([]);
      expect(visited).toBe(true);
      await expect(root(page)).toHaveAttribute("data-inspect", "hover");
    });

    test("#3481: Inspect holds window and menu shortcuts but keeps editing and system keys", async ({
      page,
    }) => {
      await openForKeys(page);
      const field = page.getByTestId("composer-input");
      await field.fill("Unsent");
      await toggle(page).click();
      await expect(root(page)).toHaveAttribute("data-inspect", "hover");
      const panel = editor(page);
      const rail = page.locator("#bots-rail");
      const width = await rail.evaluate((e) => e.getBoundingClientRect().width);
      await page.keyboard.press("ControlOrMeta+b");
      await settle(page);
      expect(await rail.evaluate((e) => e.getBoundingClientRect().width)).toBe(width);
      const name = panel.getByLabel("Theme name");
      await name.focus();
      await name.selectText();
      await page.keyboard.type("Night sky");
      await expect(name).toHaveValue("Night sky");
      await panel.getByRole("radio", { name: "Simple" }).focus();
      await page.keyboard.press("ArrowRight");
      const filter = panel.getByLabel("Filter colors");
      await filter.focus();
      await page.keyboard.type("Accent");
      await expect(filter).toHaveValue("Accent");
      const failures = await filter.evaluate((input) => {
        const escaped: string[] = [];
        const heard = (e: KeyboardEvent) => escaped.push(e.key);
        // Capture includes the sidebar, the screen and drag handlers. Desktop menu
        // actions dispatch at window itself rather than bubbling from the field.
        window.addEventListener("keydown", heard, true);
        document.addEventListener("keydown", heard, true);
        document.addEventListener("keydown", heard);
        window.addEventListener("keydown", heard);
        const press = (target: EventTarget, key: string, modifiers: KeyboardEventInit) => {
          const event = new KeyboardEvent("keydown", {
            key,
            code: key === "t" ? "KeyT" : "",
            cancelable: true,
            bubbles: target !== window,
            ...modifiers,
          });
          target.dispatchEvent(event);
          return event.defaultPrevented;
        };
        for (const cmd of [{ metaKey: true }, { ctrlKey: true }]) {
          for (const key of [",", "t", "n", "f", "k", "\\", "/", "Y"]) {
            const mods = { ...cmd, shiftKey: key === "Y" };
            press(window, key, mods);
            press(input, key, mods);
          }
          for (const key of ["b", "[", "]", "j", "Enter", "i", "l", ".", "2", "z", "E", "F"])
            press(input, key, { ...cmd, shiftKey: key === "E" || key === "F" });
          for (const key of ["q", "h", "w"])
            if (press(input, key, cmd)) escaped.push("prevented " + key);
        }
        for (const key of ["t", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"])
          press(input, key, { altKey: true });
        for (const shiftKey of [false, true]) press(input, "Tab", { ctrlKey: true, shiftKey });
        window.removeEventListener("keydown", heard, true);
        document.removeEventListener("keydown", heard, true);
        document.removeEventListener("keydown", heard);
        window.removeEventListener("keydown", heard);
        return escaped;
      });
      expect(failures).toEqual([]);
      await expect(field).toHaveValue("Unsent");
      await expect(filter).toHaveValue("Accent");
      await expect(root(page)).toHaveAttribute("data-inspect", "hover");
      await panel.getByRole("button", { name: "Show where Accent is used", exact: true }).click();
      await expect(chip(page)).toBeVisible();
      await filter.fill("Accent");
      await toggle(page).focus();
      await page.evaluate(() => {
        const record = (event: KeyboardEvent) =>
          (document.documentElement.dataset.escaped = event.key);
        window.addEventListener(
          "keydown",
          (event) => {
            if (event.key === "Tab" || event.key === "Escape") record(event);
          },
          true,
        );
      });
      await page.keyboard.press("Shift+Tab");
      await expect(chip(page)).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(toggle(page)).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(root(page)).toHaveAttribute("data-inspect", "hover");
      await expect(filter).toHaveValue("Accent");
      await page.keyboard.press("Escape");
      await expect(root(page)).not.toHaveAttribute("data-inspect");
      await expect(root(page)).not.toHaveAttribute("data-escaped");
      await page.keyboard.press("ControlOrMeta+k");
      await expect(page.locator("dialog:modal")).toBeVisible();
    });

    test("#3481: Inspect keeps the active run and dictation going through Stop, Done and Escape", async ({
      page,
    }) => {
      await pauseBeforeOpening(page);
      await openFixture(page, `scene=run-working&${OTTO_DISK}&panel=closed&speech=words`);
      const bar = page.getByRole("group", { name: "Dictation" });
      await expect(page.getByRole("button", { name: "Stop Otto" })).toBeVisible();
      await page.getByRole("button", { name: "Dictate", exact: true }).click();
      await page.clock.runFor(160);
      await expect(bar).toHaveAttribute("data-phase", "listening");
      await page.keyboard.press("ControlOrMeta+Shift+E");
      await toggle(page).click();
      await expect(root(page)).toHaveAttribute("data-inspect", "hover");
      await page.keyboard.press("ControlOrMeta+.");
      await page.keyboard.press("ControlOrMeta+Enter");
      await page.keyboard.press("Escape");
      await expect(root(page)).not.toHaveAttribute("data-inspect");
      const actions = await page.evaluate(() => {
        const { clawtrateFixture, clawtrateSpeech } = window as unknown as {
          clawtrateFixture: { sent: { type: string }[] };
          clawtrateSpeech: { finishes: number; cancels: number };
        };
        return {
          stops: clawtrateFixture.sent.filter((c) => c.type === "stopRun").length,
          finishes: clawtrateSpeech.finishes,
          cancels: clawtrateSpeech.cancels,
        };
      });
      expect(actions).toEqual({ stops: 0, finishes: 0, cancels: 0 });
      await expect(bar).toHaveAttribute("data-phase", "listening");
      await bar.getByRole("button", { name: "Done", exact: true }).focus();
      await page.keyboard.press("Escape");
      await expect(bar).toBeHidden();
    });

    test("#3481: Inspect takes focus synchronously and lets a modal take it back", async ({
      page,
    }) => {
      await openForKeys(page);
      await toggle(page).click();
      await expect(root(page)).toHaveAttribute("data-inspect", "hover");
      // focusin runs before focus() returns. A key sent back from the focus
      // callback must already belong to Inspect, even on the first focus.
      await toggle(page).focus();
      const held = await toggle(page).evaluate((button) => {
        let returned = false;
        button.addEventListener(
          "focus",
          () => {
            returned = true;
            window.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true, key: "i" }));
          },
          { once: true },
        );
        document.querySelector<HTMLElement>('[data-testid="composer-input"]')!.focus();
        return returned && document.activeElement === button;
      });
      expect(held).toBe(true);
      await page.evaluate(() => {
        const dialog = document.createElement("dialog");
        dialog.append(document.createElement("input"));
        document.body.append(dialog);
        dialog.showModal();
      });
      await page.clock.runFor(32);
      await expect(root(page)).not.toHaveAttribute("data-inspect");
      await expect(page.locator("dialog:modal input")).toBeFocused();
      await page.keyboard.type("Ready");
      await expect(page.locator("dialog:modal input")).toHaveValue("Ready");
    });

    test("#3457: a part selects its row, rings hug visible text and the count agrees with the color record", async ({
      page,
    }) => {
      await open(page);
      const context = page.getByTestId("task-context");
      const pos = await point(context);
      await toggle(page).click();
      await expect(root(page)).toHaveAttribute("data-inspect", "hover");
      await page.mouse.move(...pos);
      const tag = page.locator(".ti-tag");
      if (size.phone) {
        await expect(tag).toHaveCount(0);
        await page.touchscreen.tap(...pos);
      } else {
        await expect(tag.locator('[data-token="--text-faint"]')).toHaveText("Faint text");
        await expect(tag.locator("i")).toHaveCount(2);
        await page.mouse.click(...pos);
      }
      await expect(root(page)).toHaveAttribute("data-inspect", "spot");
      await expect(chip(page)).toHaveAttribute("data-token", "--text-faint");
      await expect(editor(page).getByRole("radio", { name: "Advanced" })).toBeChecked();
      const selected = editor(page).locator('[data-color="--text-faint"] .tc-show');
      await expect(selected).toHaveAttribute("aria-pressed", "true");
      await expect(selected).toBeInViewport({ ratio: 1 });
      await finish(page);
      await withRecord(page);
      const count = await page.evaluate(() => {
        const { record, elements, usesOf } = (window as unknown as { colorRecord: ColorRecord })
          .colorRecord;
        const panel = document.querySelector(".theme-panel")!.getBoundingClientRect();
        return usesOf(record, elements, "--text-faint").filter(({ element, box }) => {
          if (element.closest(".theme-panel,.tp-pill,.ti-layer")) return false;
          const x = box.x + box.width / 2,
            y = box.y + box.height / 2;
          return x < panel.left || x > panel.right || y < panel.top || y > panel.bottom;
        }).length;
      });
      expect(count).toBeGreaterThan(0);
      await expect(chip(page).locator("span")).toHaveText(
        "Faint text · " + count + (count === 1 ? " use" : " uses"),
      );
      await expect(page.locator(".ti-ring")).toHaveCount(count);
      const width = await context.evaluate((e) => {
        const range = document.createRange();
        range.selectNodeContents(e);
        return range.getBoundingClientRect().width;
      });
      const rings = await page
        .locator(".ti-ring")
        .evaluateAll((nodes) => nodes.map((e) => e.getBoundingClientRect().width));
      expect(rings.some((w) => Math.abs(w - width - 6) < 1)).toBe(true);
      if (size.phone) {
        await page.touchscreen.tap(18, 20);
        await expect(chip(page)).not.toHaveAttribute("data-token", "--text-faint");
      }
      await page.keyboard.press("Escape");
      await expect(root(page)).toHaveAttribute("data-inspect", "hover");
      await finish(page);
      await expect(chip(page)).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(root(page)).not.toHaveAttribute("data-inspect");
      await expect(editor(page)).toBeVisible();
    });

    test("#3457: a button, a link, a message menu and the composer never get the press underneath Inspect", async ({
      page,
    }) => {
      await open(page, "message-actions");
      // Give the chat a link. Keep each real control exposed above the sheet, including
      // the composer which would ordinarily be completely covered by the editor.
      await page.evaluate(() => {
        const link = document.createElement("a");
        link.href = "#followed";
        link.textContent = "Read more";
        document.querySelector(".msg .bubble")!.append(link);
        const controls = [
          document.querySelector('button[aria-label="Attach files"]')!,
          link,
          document.querySelector('.msg-actions button[aria-label^="More for"]')!,
          document.querySelector(".composer-input")!,
        ];
        controls.forEach((node, i) => {
          node.setAttribute("data-probe", String(i));
          const actions = node.closest<HTMLElement>(".msg-actions");
          if (actions) actions.style.opacity = "1";
          for (const type of ["pointerdown", "click", "focus", "touchstart"])
            node.addEventListener(type, () => node.setAttribute("data-activated", type));
          Object.assign((node as HTMLElement).style, {
            position: "fixed",
            top: 80 + i * 48 + "px",
            left: "calc(50% - 60px)",
            width: "120px",
            height: "32px",
            zIndex: "12",
            opacity: "1",
            visibility: "visible",
            pointerEvents: "auto",
          });
        });
      });
      const points = [];
      for (let i = 0; i < 4; i++) {
        const target = page.locator('[data-probe="' + i + '"]');
        const xy = await point(target);
        expect(
          await target.evaluate((el, xy) => el.contains(document.elementFromPoint(...xy)), xy),
          "control " + i + " at " + xy,
        ).toBe(true);
        points.push(xy);
      }
      await toggle(page).click();
      for (const xy of points) {
        if (size.phone) await page.touchscreen.tap(...xy);
        else await page.mouse.click(...xy);
        await expect(page.locator("[data-activated]")).toHaveCount(0);
        await expect(page.getByRole("menu")).toHaveCount(0);
        await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
        expect(page.url()).not.toContain("#followed");
      }
    });
  });
}

test("#3457: a name opens the spotlight without Inspect and minimizing clears it without losing the draft", async ({
  page,
}) => {
  await open(page);
  const panel = editor(page);
  const name = panel.getByRole("textbox", { name: "Theme name" });
  await name.fill("Lagoon");
  await panel.getByRole("button", { name: "Show where Accent is used", exact: true }).click();
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(chip(page)).toHaveAttribute("data-token", "--accent");
  await page.keyboard.press("Escape");
  await expect(root(page)).not.toHaveAttribute("data-inspect");
  await panel.getByRole("radio", { name: "Advanced" }).click();
  await panel.getByRole("button", { name: "Border opacity", exact: true }).click();
  await toggle(page).click();
  await panel.getByRole("button", { name: "Show where Border is used", exact: true }).click();
  await expect(chip(page)).toHaveAttribute("data-token", "--border");
  const opacity = panel.getByRole("slider", { name: "Border opacity", exact: true });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(opacity).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(opacity).toHaveCount(0);
  await expect(name).toHaveValue("Lagoon");
  await toggle(page).click();
  await page.mouse.move(...(await point(page.getByTestId("task-context"))));
  await expect(page.locator(".ti-tag")).toBeVisible();
  await panel.getByRole("button", { name: "Minimize" }).click();
  await expect(page.locator(".ti-layer")).toHaveCount(0);
  await expect(root(page)).not.toHaveAttribute("data-inspect");
  await page.getByTestId("theme-panel-pill").click();
  await expect(name).toHaveValue("Lagoon");
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
});

test("#3457: a see-through Code pick is named by the tag and chip until it becomes transparent", async ({
  page,
}) => {
  await open(page);
  const panel = editor(page);
  await panel.getByRole("radio", { name: "Advanced" }).click();
  const code = panel.locator('[data-color="--bg-code"]');
  await code.getByRole("button", { name: "Code opacity" }).click();
  const slider = code.getByRole("slider");
  await slider.press("ArrowLeft");
  const inline = page.locator(".md li code").first();
  await inline.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await settle(page);
  await toggle(page).click();
  const pos = await point(inline);
  await page.mouse.move(...pos);
  await expect(page.locator('.ti-tag [data-token="--bg-code"]')).toHaveText("Code");
  await page.mouse.click(...pos);
  await expect(chip(page)).toHaveAttribute("data-token", "--bg-code");
  await expect(chip(page)).toContainText(/Code · [1-9]/);
  await slider.press("Home");
  await expect(chip(page)).toContainText("Code · 0 uses");
  await expect(page.locator(".ti-ring")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.mouse.move(...pos);
  await expect(page.locator(".ti-tag")).toBeVisible();
  await expect(page.locator('.ti-tag [data-token="--bg-code"]')).toHaveCount(0);
});

test("#3457: scrolling under a still pointer updates the color and outline together", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => {
    const list = document.body.appendChild(document.createElement("div"));
    list.id = "inspect-list";
    list.style.cssText =
      "position:fixed;left:40px;top:150px;width:220px;height:60px;overflow:auto;z-index:12";
    for (const [token, width] of [
      ["--bg-pane", 190],
      ["--bg-bubble", 155],
    ] as const) {
      const part = list.appendChild(document.createElement("div"));
      part.style.cssText = `height:60px;width:${width}px;background:var(${token})`;
    }
  });
  await toggle(page).click();
  await page.mouse.move(86, 178);
  const tag = page.locator(".ti-tag");
  const outline = page.locator(".ti-hover");
  await expect(tag).toHaveText("Chat and side panel");
  await expect(outline).toHaveCSS("width", "190px");
  const list = page.locator("#inspect-list");
  await list.evaluate((el) => el.scrollBy(0, 60));
  await expect(tag).toHaveText("Bot messages");
  await expect(outline).toHaveCSS("width", "155px");
  await list.evaluate((el) => {
    el.style.opacity = "0";
  });
  await expect(tag).toHaveCount(0);
  await expect(outline).toHaveCount(0);
});

test("#3457: transparent text leaves the visible fill to inspect and select", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const part = document.body.appendChild(document.createElement("div"));
    part.style.cssText =
      "position:fixed;left:40px;top:150px;width:200px;height:64px;background:var(--bg-pane);z-index:12";
    const text = part.appendChild(document.createElement("span"));
    text.id = "inspect-ink";
    text.textContent = "Sample text";
    text.style.color = "#122334";
    document.documentElement.style.setProperty("--chart-1", "#ffffff00");
  });
  await toggle(page).click();
  const text = page.locator("#inspect-ink");
  const pos = await point(text);
  await page.mouse.move(...pos);
  const tag = page.locator(".ti-tag");
  await expect(tag).toHaveText("Fixed color");
  for (const color of ["transparent", "var(--chart-1)"]) {
    await text.evaluate((el, value) => (el.style.color = value), color);
    await page.mouse.move(...pos);
    await expect(tag).toHaveText("Chat and side panel");
    await expect(page.locator(".ti-hover")).toHaveCSS("width", "200px");
    await page.mouse.click(...pos);
    await expect(chip(page)).toHaveAttribute("data-token", "--bg-pane");
    await page.keyboard.press("Escape");
    await finish(page);
  }
});

test("#3457: an embedded picture and a literal color don't select a row", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const canvas = document.body.appendChild(document.createElement("canvas"));
    const part = document.body.appendChild(document.createElement("div"));
    for (const el of [canvas, part])
      el.style.cssText =
        "position:fixed;left:40px;top:90px;background:#234567;width:90px;height:44px;z-index:12";
    part.style.left = "150px";
  });
  await toggle(page).click();
  for (const [x, label] of [
    [60, "Picture"],
    [175, "Fixed color"],
  ] as const) {
    await page.mouse.move(x, 113);
    await expect(page.locator(".ti-tag")).toHaveText(label);
    await page.mouse.click(x, 113);
    await expect(root(page)).toHaveAttribute("data-inspect", "hover");
    await expect(chip(page)).toHaveCount(0);
  }
});

for (const rate of [6, 30]) {
  test(`#3457: Escape reverses the spotlight partway through at ${rate}x and reduced motion draws at once`, async ({
    page,
  }) => {
    await open(page);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setCPUThrottlingRate", { rate });
    try {
      await toggle(page).click();
      const show = editor(page).getByRole("button", {
        name: "Show where Accent is used",
        exact: true,
      });
      // Hold the transition as it is created. No race against how fast a frame draws.
      const halfway = await show.evaluate(async (button) => {
        (button as HTMLButtonElement).click();
        await Promise.resolve();
        const layer = document.querySelector(".ti-layer")!;
        const animations = layer.getAnimations({ subtree: true });
        for (const a of animations) {
          a.pause();
          a.currentTime = Number(a.effect!.getTiming().duration) / 2;
        }
        const dim = layer.querySelector(".ti-shade")!;
        return {
          opacity: Number(getComputedStyle(dim).opacity),
          properties: [
            ...new Set(animations.map((a) => (a as CSSTransition).transitionProperty)),
          ].sort(),
        };
      });
      expect(halfway.properties).toEqual(["opacity", "transform"]);
      expect(halfway.opacity).toBeGreaterThan(0);
      expect(halfway.opacity).toBeLessThan(1);
      const start = await page.evaluate(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await Promise.resolve();
        const shade = document.querySelector(".ti-shade")!;
        return Number(getComputedStyle(shade).opacity);
      });
      expect(start).toBeCloseTo(halfway.opacity, 2);
      await finish(page);
      await expect(root(page)).toHaveAttribute("data-inspect", "hover");
      await expect(chip(page)).toHaveCount(0);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await show.click();
      await expect(chip(page)).toHaveAttribute("data-token", "--accent");
      expect(
        await page
          .locator(".ti-layer")
          .evaluate((layer) => layer.getAnimations({ subtree: true }).length),
      ).toBe(0);
      await expect(page.locator(".ti-shade")).toHaveCSS("opacity", "1");
      await page.keyboard.press("Escape");
      await expect(chip(page)).toHaveCount(0);
    } finally {
      await session.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    }
  });
}
