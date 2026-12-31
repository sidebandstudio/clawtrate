// The live picture in the chat while its bot uses the Mac (#7267), on the fixture's made-up screen
// (`mac=`, apps/desktop/src/fixture/mac-view.ts). Its words and times are in
// packages/ui/test/live-computer.test.ts.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, picture, SIZES, THEMES } from "./fixture.ts";
import { OPEN, TASK, type Fixture } from "./link-chips-helpers.ts";

const open = (page: Page, mac: string, more = "", theme: "dark" | "light" = "dark") =>
  openFixture(page, `${OPEN}&mac=${mac}${more}`, theme);
const row = (page: Page, word: string, mac = "this Mac") =>
  page.getByRole("button", { name: `Otto on ${mac}, ${word}. Open.` });
const full = (page: Page, mac = "This Mac") => page.getByRole("dialog", { name: mac, exact: true });

/** Every picture asked for from now on, small or full. */
const countAsks = (page: Page) =>
  page.evaluate(() => {
    const host = window as unknown as {
      clawtrateFixture: { invoke(command: BridgeCommand): Promise<unknown> };
      asks: { full: boolean; out: number }[];
    };
    const { clawtrateFixture: fixture } = host;
    const invoke = fixture.invoke.bind(fixture);
    let out = 0;
    host.asks = [];
    fixture.invoke = async (command) => {
      if (command.type !== "viewMac") return invoke(command);
      out += 1;
      host.asks.push({ full: command.full, out });
      try {
        // As a Mac does, it takes a moment: two readers would overlap.
        await new Promise((resolve) => setTimeout(resolve, 60));
        return await invoke(command);
      } finally {
        out -= 1;
      }
    };
  });
const asks = (page: Page) =>
  page.evaluate(() => (window as unknown as { asks: { full: boolean; out: number }[] }).asks);

test.describe("The live picture in a narrow chat", () => {
  test.use(contextFor({ name: "phone", width: 320, height: 844, phone: true }));
  test("#7267: below 360 pixels the state sits under the picture and clears Hide", async ({
    page,
  }) => {
    for (const [mac, word] of [
      ["waiting", "Waiting"],
      ["person", "Mac in use"],
    ] as const) {
      await open(page, mac);
      const button = row(page, word);
      await expect(button).toBeVisible();
      for (const width of [320, 359, 360]) {
        await page.setViewportSize({ width, height: 844 });
        const thumbnail = await button.locator(".mac-thumbnail").boundingBox();
        const state = await button.locator(".live-mac-state").boundingBox();
        const hide = await page
          .getByRole("button", { name: "Hide the picture in this chat" })
          .boundingBox();
        expect(state!.x + state!.width).toBeLessThan(hide!.x);
        if (width === 320)
          await picture(page.getByTestId("live-mac"), `live-computer-${mac}-dark-320.png`);
        if (width < 360) expect(state!.y).toBeGreaterThanOrEqual(thumbnail!.y + thumbnail!.height);
        else expect(state!.x).toBeGreaterThanOrEqual(thumbnail!.x + thumbnail!.width);
      }
    }
  });
});

for (const size of SIZES.filter((s) => s.name === "1440" || s.phone))
  for (const theme of THEMES)
    test.describe(`The live picture in the chat at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const [mac, word] of [
        ["looking", "Looking"],
        ["working", "Working"],
        ["writing", "Working"],
        ["waiting", "Waiting"],
        ["person", "Mac in use"],
        ["paused", "Paused"],
        ["locked", "Mac is locked"],
      ] as const)
        test(`#7267: ${mac}: the row says ${word}, in the running line's place`, async ({
          page,
        }) => {
          await open(page, mac, "", theme);
          await expect(row(page, word)).toBeVisible();
          await expect(row(page, word).locator("img")).toHaveCount(mac === "locked" ? 0 : 1);
          if (mac === "locked") await expect(row(page, word)).toHaveAttribute("data-tone", "warn");
          if (mac === "person")
            await expect(page.getByTestId("live-mac")).toHaveAttribute("data-tone", "muted");
          await expect(page.getByTestId("status-line")).toHaveCount(0);
          if (mac === "writing")
            await expect(
              page.getByText("The first three readings are in.", { exact: false }),
            ).toBeVisible();
          await picture(
            mac === "locked" ? row(page, word) : page.getByTestId("live-mac"),
            `live-computer-${mac}-${theme}-${size.name}.png`,
          );
        });
    });

for (const size of SIZES.filter((s) => s.name === "1440" || s.phone))
  test.describe(`Using the live picture at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#7267: hidden in this chat it stays hidden after a reload, and one press brings it back", async ({
      page,
    }) => {
      await open(page, "working");
      await expect(row(page, "Working")).toBeVisible();
      await page.getByRole("button", { name: "Hide the picture in this chat" }).click();
      await expect(row(page, "Working")).toHaveCount(0);
      const show = page.getByRole("button", { name: "Show the picture" });
      await expect(show).toBeFocused();
      await expect(page.getByTestId("status-line")).toBeVisible();
      await page.reload();
      await expect(show).toBeVisible();
      await expect(page.getByTestId("live-mac")).toHaveCount(0);
      await picture(show, `live-computer-hidden-dark-${size.name}.png`);
      await show.click();
      await expect(row(page, "Working")).toBeVisible();
    });

    test("#8576: the full picture names the paired Mac beside its controls", async ({ page }) => {
      await open(page, "working", "&macon=paired");
      await row(page, "Working", "Studio Mac").click();
      const bar = full(page, "Studio Mac").locator(".mac-view-bar");
      const name = bar.getByText("Studio Mac", { exact: true });
      await expect(name).toBeVisible();
      await expect(bar.getByRole("button", { name: "Take control" })).toBeVisible();
      await bar.getByRole("button", { name: "About this picture" }).click();
      const note = full(page, "Studio Mac").getByRole("note");
      await expect(note).toBeVisible();
      const label = await name.boundingBox();
      expect(label!.y + label!.height).toBeLessThanOrEqual((await note.boundingBox())!.y);
    });

    test("#7267: a press opens the full view on this Mac and on a paired one, and Back gives control and focus back", async ({
      page,
    }) => {
      for (const [more, mac, name] of [
        ["", "this Mac", "This Mac"],
        ["&macon=paired", "Studio Mac", "Studio Mac"],
      ] as const) {
        await open(page, "working", more);
        await row(page, "Working", mac).click();
        const panel = full(page, name);
        await expect(panel.getByRole("img", { name: "Mac desktop" })).toBeVisible();
        await panel.getByRole("button", { name: "About this picture" }).click();
        await expect(panel.getByRole("note")).toContainText("Clawtrate doesn’t save this picture.");
        await picture(
          panel,
          `live-computer-full-${more ? "paired" : "local"}-dark-${size.name}.png`,
        );
        await page.keyboard.press("Escape");
        await expect(panel.getByRole("note")).toBeHidden();
        await panel.getByRole("button", { name: "Take control" }).click();
        await expect(panel.getByRole("button", { name: "Take control" })).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        await panel.getByRole("button", { name: "Back" }).click();
        await expect(panel).toBeHidden();
        // On the Mac itself the person keeps control until they give it back; a paired view that
        // closes has none.
        await expect(row(page, more ? "Working" : "Paused", mac)).toBeFocused();
      }
    });

    test("#7267: the picture turns round on its way, from the button and from a press on it", async ({
      page,
    }) => {
      await open(page, "working");
      await expect(row(page, "Working")).toBeVisible();
      // Pressed, held and read in one go, so no check depends on how fast this runs.
      const press = (what: string, at: number | null) =>
        page.evaluate(
          async ({ what, at }) => {
            document.querySelector<HTMLElement>(what)!.click();
            await Promise.resolve();
            const [way] = document.querySelector(".mac-picture")!.getAnimations();
            // Read and held before it moves on: a slow machine can take the rest of the way until
            // the animation is ready, which is when reverse() applies its playback rate.
            const was = Number(way!.currentTime);
            way!.pause();
            await way!.ready;
            if (at !== null) way!.currentTime = at;
            return { goes: way!.playbackRate > 0 ? "to the view" : "to the row", was };
          },
          { what, at },
        );
      expect((await press("button.live-mac-open", 140)).goes).toBe("to the view");
      // From where it was, not from an end.
      const back = await press(".mac-view-bar .icon-button", null);
      expect(back.goes).toBe("to the row");
      expect(Math.abs(back.was - 140)).toBeLessThan(60);
      expect((await press(".mac-picture", null)).goes).toBe("to the view");
      await page.evaluate(() => {
        for (const way of document.querySelector(".mac-picture")!.getAnimations()) way.finish();
      });
      const moving = () =>
        page.evaluate(
          () => document.querySelector(".mac-picture")!.getAnimations({ subtree: true }).length,
        );
      await expect.poll(moving).toBe(0);
      await expect(full(page)).toBeVisible();
      await expect(full(page).getByRole("button", { name: "Watching" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    });

    test("#7267: Stop in another window takes the picture and leaves the keyboard in the dialog", async ({
      page,
    }) => {
      await open(page, "working", "&macon=paired&motion=reduce");
      await row(page, "Working", "Studio Mac").click();
      const panel = full(page, "Studio Mac");
      await panel.getByRole("button", { name: "Take control" }).click();
      await expect(panel.getByRole("img", { name: "Mac desktop" })).toBeFocused();
      await page.evaluate((key) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => {
          const chat = state.transcripts[key]!;
          return {
            ...state,
            transcripts: {
              ...state.transcripts,
              [key]: {
                ...chat,
                runs: chat.runs.map((run) => ({ ...run, state: "stopping" as const })),
              },
            },
          };
        });
      }, TASK);
      await expect(panel.getByRole("img")).toHaveCount(0);
      await expect(panel.locator(".mac-display")).toBeFocused();
      for (const key of ["b", "Space", "c", "Enter"]) await page.keyboard.press(key);
      await expect(panel).toBeVisible();
      await expect(page.getByTestId("composer-input")).toHaveValue("");
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
    });

    test("#7267: what is typed for a paired Mac as its connection drops stays out of the chat", async ({
      page,
    }) => {
      await open(page, "working", "&macon=paired&motion=reduce");
      await row(page, "Working", "Studio Mac").click();
      const panel = full(page, "Studio Mac");
      await panel.getByRole("button", { name: "Take control" }).click();
      await expect(panel.getByRole("img", { name: "Mac desktop" })).toBeFocused();
      await page.keyboard.press("a");
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, status: "reconnecting" },
        }));
      });
      await expect(panel.getByRole("img")).toHaveCount(0);
      // A space presses no button, and a Return sends nothing.
      for (const key of ["b", "Space", "c", "Enter"]) await page.keyboard.press(key);
      await expect(panel).toBeVisible();
      await expect(page.getByTestId("composer-input")).toHaveValue("");
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
      await expect(page.getByTestId("composer-input")).toHaveValue("");
    });

    test("#7267: under reduced motion the view opens and closes at once", async ({ page }) => {
      await open(page, "working", "&motion=reduce");
      await row(page, "Working").click();
      const moving = () =>
        page.evaluate(() => document.querySelector(".mac-picture")?.getAnimations().length ?? null);
      expect(await moving()).toBe(0);
      // The dialog closes immediately. Its close event removes the picture on a later turn.
      const openAfterBack = await full(page)
        .getByRole("button", { name: "Back" })
        .evaluate((back) => {
          if (!(back instanceof HTMLButtonElement)) throw new Error("Back must be a button");
          const dialog = back.closest("dialog")!;
          back.click();
          return dialog.open;
        });
      expect(openAfterBack).toBe(false);
      await expect.poll(moving).toBeNull();
      await expect(full(page)).toBeHidden();
    });

    test("#7267: the chat and the Computer tab share one stream, and nothing is asked once neither shows", async ({
      page,
    }) => {
      await open(page, "working", "&panel=open&tab=computer");
      await countAsks(page);
      const tab = page.getByRole("button", { name: "Open this Mac, Working" });
      await expect(tab.getByRole("img")).toBeVisible();
      await expect.poll(async () => (await asks(page)).length).toBeGreaterThan(3);
      expect(Math.max(...(await asks(page)).map(({ out }) => out))).toBe(1);
      if (size.phone) return;
      const picture = row(page, "Working").locator("img");
      await expect(picture).toHaveCount(1);
      /** How many are asked for in a second and a half, longer than any pause between two. */
      const more = async () => {
        const before = (await asks(page)).length;
        await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 1500)));
        return (await asks(page)).length - before;
      };
      // A modal over both rows must stop the tab too.
      await page.evaluate(() =>
        document.body.appendChild(document.createElement("dialog")).showModal(),
      );
      await expect(page.locator(".mac-thumbnail img")).toHaveCount(0);
      expect(await more()).toBe(0);
      await page.evaluate(() => document.querySelector("body > dialog[open]")?.remove());
      await expect(picture).toHaveCount(1);
      // Under Settings the chat and Work stay drawn, and nobody sees them.
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await expect(page.locator(".mac-thumbnail img")).toHaveCount(0);
      expect(await more()).toBe(0);
      await page.keyboard.press("Escape");
      await expect(picture).toHaveCount(1);
      await page.getByRole("button", { name: "Hide work panel" }).click();
      expect(await more()).toBeGreaterThan(0);
      await page.getByRole("button", { name: "Hide the picture in this chat" }).click();
      await expect(page.locator(".mac-thumbnail img")).toHaveCount(0);
      expect(await more()).toBe(0);
    });

    test("#7267: a full view opened while a small picture is on its way never says Unavailable", async ({
      page,
    }) => {
      await open(page, "working");
      await expect(row(page, "Working")).toBeVisible();
      await countAsks(page);
      await expect.poll(async () => (await asks(page)).length).toBeGreaterThan(0);
      await row(page, "Working").click();
      await expect.poll(async () => (await asks(page)).at(-1)?.full).toBe(true);
      expect(Math.max(...(await asks(page)).map(({ out }) => out))).toBe(1);
      await expect(full(page).getByText("Unavailable")).toHaveCount(0);
      await expect(full(page).getByRole("img", { name: "Mac desktop" })).toBeVisible();
    });

    test("#7267: Stop takes the picture off the screen at once, and the chat's own line says how it ended", async ({
      page,
    }) => {
      await open(page, "working");
      await expect(row(page, "Working")).toBeVisible();
      await page.getByRole("button", { name: "Stop Otto" }).click();
      await expect(page.locator(".transcript .mac-thumbnail")).toHaveCount(0);
      await expect(page.getByTestId("stop-note")).toBeVisible();
      await expect(page.getByTestId("live-mac-stopped")).toHaveCount(0);
    });

    test("#7267: a chat opened while the bot is at other work shows its running line", async ({
      page,
    }) => {
      await open(page, "other");
      await expect(page.getByTestId("status-line")).toBeVisible();
      await expect(page.getByTestId("live-mac")).toHaveCount(0);
    });
  });
