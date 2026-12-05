// The Computer tab's behaviour on fixed state (work-pane.md, Part 3): the
// keyboard and focus of the full view, input that reaches the page only while
// held, the hand-back before an answer, a read-only connection, and leaving.
// The fixture answers with the engine itself and a scripted computer plugin.
// Test names carry the parity rows they prove.
import { expect, test, type Page } from "@playwright/test";
import type { ClawtrateBridge } from "../packages/core/src/bridge.ts";
import type { ClawtrateState } from "../packages/core/src/types.ts";
import { contextFor, NOW, openFixture, SIZES } from "./fixture.ts";
import {
  COMPUTER,
  computerPanel,
  control,
  controlBar,
  fullView,
  openFull,
  OTTO_COMPUTER,
  painted,
  take,
  tileReady,
  watch,
} from "./computer-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

type Sent = { type: string; [key: string]: unknown };
const sent = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { clawtrateFixture: { sent: Sent[] } }).clawtrateFixture.sent,
  );
const sentOf = async (page: Page, type: string) =>
  (await sent(page)).filter((each) => each.type === type);
const pane = (page: Page) =>
  page.evaluate(() => {
    const state = (
      window as unknown as {
        clawtrateFixture: { getState(): { computer?: { panes: Record<string, unknown> } } };
      }
    ).clawtrateFixture.getState();
    return state.computer?.panes["fixture-viewer"] as
      | { view: { status: string } | null; control: { status: string; released: boolean } }
      | undefined;
  });

test.describe("the full view on the desktop", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-142: the picture fits the stage and is never drawn larger than the page's own size", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=watching`, "light");
    await openFull(page);
    const width = await fullView(page)
      .getByTestId("screen-frame")
      .evaluate((el) => el.getBoundingClientRect().width);
    expect(width).toBeLessThanOrEqual(1280);
    expect(width).toBeGreaterThan(1000);
  });

  test("F-142: Escape in Watching closes the full view, focus returns to Open, and watching continues", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=watching`, "light");
    await openFull(page);
    await expect(fullView(page)).toHaveAttribute("role", "dialog");
    await expect(fullView(page).getByText("Watching", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(fullView(page)).toHaveCount(0);
    await expect(
      computerPanel(page).getByRole("button", { name: "Open Juniper's browser full window" }),
    ).toBeFocused();
    expect((await pane(page))?.view?.status).toBe("live");
  });

  test("F-142: in control, Escape moves focus to Give back control and never ends control; the collapse control keeps control, shown in the tile with Give back control", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await control(page);
    // You have control is never alone: its second line stands under it.
    await expect(controlBar(page)).toContainText(
      "You have control" +
        "Juniper's new browser actions are paused. Something it already started can still change this page." +
        "I'm done" +
        "Skip" +
        "Give back control",
    );
    await fullView(page).getByTestId("screen-frame").focus();
    await page.keyboard.press("Escape");
    await expect(controlBar(page).getByRole("button", { name: "Give back control" })).toBeFocused();
    await expect(fullView(page)).toBeVisible();
    expect((await pane(page))?.control.status).toBe("granted");
    expect(await sentOf(page, "computerRelease")).toEqual([]);
    await fullView(page).getByRole("button", { name: "Close the full view (Esc)" }).click();
    await expect(fullView(page)).toHaveCount(0);
    const tile = computerPanel(page).getByTestId("computer-tile-control");
    await expect(tile).toContainText("You have control.");
    await expect(tile).toContainText("Juniper's new browser actions are paused.");
    await tile.getByRole("button", { name: "Give back control" }).click();
    await expect.poll(async () => (await pane(page))?.control.status).toBe("none");
  });

  test("F-142: a paste the gateway takes only part of goes in order up to the refusal, and says what wasn't sent", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await control(page);
    // The host takes the first input call and refuses the next, as with one queue slot left.
    await page.evaluate(() => {
      type Command = { type: string; input?: { text?: string } };
      const fixture = window as unknown as {
        clawtrateFixture: { invoke(command: Command): Promise<unknown> };
        pasteAttempts: string[];
      };
      const bridge = fixture.clawtrateFixture;
      const invoke = bridge.invoke.bind(bridge);
      fixture.pasteAttempts = [];
      bridge.invoke = (command) => {
        if (command.type !== "computerInput" || !command.input?.text) return invoke(command);
        fixture.pasteAttempts.push(command.input.text);
        return fixture.pasteAttempts.length === 2
          ? Promise.resolve({ sent: false })
          : invoke(command);
      };
    });
    const frame = fullView(page).getByTestId("screen-frame");
    await frame.focus();
    await frame.evaluate((element) => {
      const data = new DataTransfer();
      data.setData("text/plain", "a".repeat(2000) + "b".repeat(2000) + "c");
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    });
    await expect(
      fullView(page)
        .getByRole("status")
        .filter({ hasText: "Only part of the paste was sent: the last 2001 characters weren't." }),
    ).toBeVisible();
    const attempts = await page.evaluate(
      () => (window as unknown as { pasteAttempts: string[] }).pasteAttempts,
    );
    expect(attempts).toEqual(["a".repeat(2000), "b".repeat(2000)]);
  });

  test("F-142: closing the view during a paste drops the unsent suffix", async ({ page }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await control(page);
    const frame = fullView(page).getByTestId("screen-frame");
    await frame.focus();
    await frame.evaluate((element) => {
      type Command = { type: string };
      const { clawtrateFixture: bridge } = window as unknown as {
        clawtrateFixture: { invoke(command: Command): Promise<unknown> };
      };
      const invoke = bridge.invoke.bind(bridge);
      const ack = new Promise<void>((resolve) =>
        window.addEventListener("ack-paste", () => resolve(), { once: true }),
      );
      bridge.invoke = async (command) => {
        const result = await invoke(command);
        if (command.type === "computerInput") await ack;
        return result;
      };
      const data = new DataTransfer();
      data.setData("text/plain", "a".repeat(2000) + "suffix");
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    });
    await expect.poll(async () => (await sentOf(page, "computerInput")).length).toBe(1);
    await fullView(page).getByRole("button", { name: "Close the full view (Esc)" }).click();
    await expect(fullView(page)).toHaveCount(0);
    await page.evaluate(async () => {
      window.dispatchEvent(new Event("ack-paste"));
      await new Promise(requestAnimationFrame);
    });
    const attempts = await sentOf(page, "computerInput");
    expect(attempts.map((cmd) => cmd.input)).toEqual([{ kind: "text", text: "a".repeat(2000) }]);
  });

  test("F-142: a scroll, click and key during a paste reach the page in order after the paste", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await control(page);
    const frame = fullView(page).getByTestId("screen-frame");
    await frame.focus();
    await frame.evaluate((element) => {
      type Command = { type: string; input?: { text?: string } };
      const { clawtrateFixture: bridge } = window as unknown as {
        clawtrateFixture: { invoke(command: Command): Promise<unknown> };
      };
      const invoke = bridge.invoke.bind(bridge);
      // The paste's first call is answered only on "ack-paste".
      const ack = new Promise<void>((resolve) =>
        window.addEventListener("ack-paste", () => resolve(), { once: true }),
      );
      bridge.invoke = async (command) => {
        const result = await invoke(command);
        if (command.type === "computerInput" && command.input?.text === "a".repeat(2000)) await ack;
        return result;
      };
      const data = new DataTransfer();
      data.setData("text/plain", "a".repeat(2000) + "b");
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    });
    await expect.poll(async () => (await sentOf(page, "computerInput")).length).toBe(1);
    await frame.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const point = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
      element.dispatchEvent(new WheelEvent("wheel", { ...point, deltaY: 120, cancelable: true }));
      element.dispatchEvent(new MouseEvent("click", { ...point, bubbles: true }));
    });
    await page.keyboard.type("x");
    await page.evaluate(() => window.dispatchEvent(new Event("ack-paste")));
    await expect
      .poll(async () =>
        (await sentOf(page, "computerInput")).map((each) => {
          const input = each.input as { kind: string; text?: string };
          return input.text ?? input.kind;
        }),
      )
      .toEqual(["a".repeat(2000), "b", "scroll", "click", "x"]);
  });

  test("F-142: typed text, clicks and scrolling reach the page only while this viewer holds control and the picture has focus; Enter is not sent; a paste goes only on a paste", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await openFull(page);
    const frame = fullView(page).getByTestId("screen-frame");
    await frame.focus();
    await page.keyboard.type("no");
    await frame.click();
    expect(await sentOf(page, "computerInput")).toEqual([]);
    await take(page);
    await expect(controlBar(page)).toContainText("You have control");
    await frame.click({ position: { x: 100, y: 50 } });
    await page.keyboard.type("4821");
    await page.keyboard.press("Enter");
    await expect(
      fullView(page).getByRole("status").filter({ hasText: "Enter isn't sent to the page." }),
    ).toBeVisible();
    await page.mouse.wheel(0, 200);
    await frame.evaluate((element) => {
      const data = new DataTransfer();
      data.setData("text/plain", "pasted");
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    });
    await expect
      .poll(async () => (await sentOf(page, "computerInput")).length)
      .toBeGreaterThanOrEqual(7);
    const inputs = (await sentOf(page, "computerInput")).map(
      (each) => each.input as { kind: string; text?: string; x?: number },
    );
    expect(inputs[0]).toMatchObject({ kind: "click" });
    // Mapped from the picture to the page's own pixels (1280 wide).
    expect(inputs[0]!.x).toBeGreaterThan(50);
    expect(
      inputs
        .filter((each) => each.kind === "text")
        .map((each) => each.text)
        .join(""),
    ).toBe("4821pasted");
    expect(inputs.some((each) => each.kind === "scroll")).toBe(true);
    // Focus leaves the picture: typing no longer reaches the page.
    await fullView(page).getByRole("button", { name: "Give back control" }).focus();
    const before = (await sentOf(page, "computerInput")).length;
    await page.keyboard.type("x");
    expect((await sentOf(page, "computerInput")).length).toBe(before);
  });

  test("F-142: a click is mapped with the picture on screen: a newer frame of a resized page that was never drawn changes nothing", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=resized`, "light");
    await control(page);
    const frame = fullView(page).getByTestId("screen-frame");
    await frame.focus();
    // The page is now half as wide, in a frame that can't be decoded: the 1280-wide picture stays.
    await page.keyboard.type("x");
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                clawtrateFixture: {
                  getState(): { computer?: { panes: Record<string, { view: { width: number } }> } };
                };
              }
            ).clawtrateFixture.getState().computer?.panes["fixture-viewer"]?.view.width,
        ),
      )
      .toBe(640);
    const canvas = fullView(page).locator("canvas");
    const box = (await canvas.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(async () => (await sentOf(page, "computerInput")).length).toBe(2);
    const click = (await sentOf(page, "computerInput"))[1]!.input as { kind: string; x: number };
    expect(click.kind).toBe("click");
    // The middle of the 1280-wide picture on screen, not of the 640-wide page not yet drawn.
    expect(Math.abs(click.x - 640)).toBeLessThanOrEqual(8);
  });

  test("F-145: choosing an answer gives control back first; the answer goes once the release is confirmed, and the bot can carry on", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await control(page);
    await controlBar(page).getByRole("button", { name: "I'm done" }).click();
    await expect(controlBar(page)).toContainText(
      /Giving control back…|Sending your answer…|Answer sent/,
    );
    await expect(controlBar(page)).toContainText("Answer sent. Juniper can carry on.");
    const release = (await sentOf(page, "computerRelease"))[0]!;
    expect(release.answer).toEqual({ questionId: "ask_library_sign_in", itemId: "q1", option: 0 });
    await expect(fullView(page).getByText("Watching", { exact: true })).toBeVisible();
  });

  test("F-145: the answer chosen in the bar is the one recorded: Skip records Skip", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await control(page);
    await controlBar(page).getByRole("button", { name: "Skip" }).click();
    await expect(controlBar(page)).toContainText("Answer sent. Juniper can carry on.");
    const answers = await page.evaluate(
      () =>
        (
          window as unknown as {
            clawtrateFixture: {
              getState(): {
                transcripts: Record<string, { questions: Array<{ id: string; answers: unknown }> }>;
              };
            };
          }
        ).clawtrateFixture
          .getState()
          .transcripts["agent:clawtrate-main-bot:ebook-apps"]!.questions.find(
            (q) => q.id === "ask_library_sign_in",
          )?.answers,
    );
    expect(answers).toEqual({ q1: ["Skip"] });
  });

  test("F-145: a release that is refused leaves ownership unknown with Try again and Check; Check finds control still held", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=releasefail`, "light");
    await control(page);
    await controlBar(page).getByRole("button", { name: "I'm done" }).click();
    await expect(controlBar(page)).toContainText(
      "Giving control back wasn't confirmed. This device may still have control of Juniper's browser.",
    );
    await expect(controlBar(page)).toContainText(
      "Your answer wasn't sent. Answer in the chat once control is given back.",
    );
    await expect(fullView(page).getByText("Watching", { exact: true })).toHaveCount(0);
    await expect(fullView(page).getByRole("button", { name: "Take control" })).toHaveCount(0);
    const tabs = fullView(page).getByRole("group", { name: "Tabs" });
    await tabs.getByRole("button", { name: "Lending apps" }).click();
    await expect(controlBar(page).getByRole("button", { name: "Check" })).toHaveCount(0);
    await tabs.getByRole("button", { name: "Your account" }).click();
    await controlBar(page).getByRole("button", { name: "Check" }).click();
    await expect(fullView(page).getByText("You still have control.")).toBeVisible();
  });

  test("F-145: a question the bar cannot answer is answered in the chat after control is given back", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=complexquestion`, "light");
    await control(page);
    await controlBar(page).getByRole("button", { name: "Give back control and answer" }).click();
    await expect(fullView(page)).toHaveCount(0);
    await expect.poll(async () => (await pane(page))?.control.status).toBe("none");
    await expect(page.locator(".transcript [data-testid=question-card]").last()).toBeInViewport();
  });

  test("F-145: a refused Give back control and answer is retired: a later, plain hand-back keeps the full view open and focus in it", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=complexreleasefail`, "light");
    await control(page);
    await controlBar(page).getByRole("button", { name: "Give back control and answer" }).click();
    await expect(controlBar(page)).toContainText("Giving control back wasn't confirmed.");
    await controlBar(page).getByRole("button", { name: "Check" }).click();
    await expect(fullView(page).getByText("You still have control.")).toBeVisible();
    await controlBar(page).getByRole("button", { name: "Give back control", exact: true }).click();
    await expect.poll(async () => (await pane(page))?.control.status).toBe("none");
    await expect(fullView(page).getByText("Watching", { exact: true })).toBeVisible();
    await page.waitForTimeout(500);
    await expect(fullView(page)).toBeVisible();
  });

  test("F-145: Try again straight from a refused Give back control and answer is the same hand-back: confirmed, it opens the question", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=complexreleasefail`, "light");
    await control(page);
    await controlBar(page).getByRole("button", { name: "Give back control and answer" }).click();
    await expect(controlBar(page)).toContainText("Giving control back wasn't confirmed.");
    await controlBar(page).getByRole("button", { name: "Try again" }).click();
    await expect(fullView(page)).toHaveCount(0);
    await expect.poll(async () => (await pane(page))?.control.status).toBe("none");
    await expect(page.locator(".transcript [data-testid=question-card]").last()).toBeInViewport();
  });

  test("F-145: leaving Computer while Give back control and answer is on its way retires it: the late confirmation moves nothing", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=complexreleaseslow`, "light");
    await control(page);
    await controlBar(page).getByRole("button", { name: "Give back control and answer" }).click();
    await expect(controlBar(page)).toContainText("Giving control back…");
    await fullView(page).getByRole("button", { name: "Close the full view (Esc)" }).click();
    const files = page.getByRole("tab", { name: "Files" });
    await files.click();
    await expect(files).toBeFocused();
    // The release is confirmed after the person left.
    await expect
      .poll(async () => (await pane(page))?.control.status, { timeout: 8_000 })
      .toBe("none");
    await page.waitForTimeout(500);
    await expect(files).toBeFocused();
    await expect(files).toHaveAttribute("aria-selected", "true");
  });

  test("F-145: answering in the chat goes to the question it was offered for, not a later card below it", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=complexlater`, "light");
    await control(page);
    await controlBar(page).getByRole("button", { name: "Give back control and answer" }).click();
    await expect(fullView(page)).toHaveCount(0);
    const card = page.locator("#card-question-ask_library_sign_in");
    await expect(card).toBeInViewport();
    await expect
      .poll(() => card.evaluate((element) => element.contains(document.activeElement)))
      .toBe(true);
  });

  test("F-144: the waiting banner's Take control opens the full view and asks for control; Show the question goes to the card", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    const banner = computerPanel(page).getByTestId("computer-banner");
    await expect(banner).toContainText("Juniper is waiting for you");
    await expect(banner).toContainText(
      "Sign in to your library account, then hand the browser back.",
    );
    await banner.getByRole("button", { name: "Show the question" }).click();
    await expect(page.locator("#card-question-ask_library_sign_in")).toBeInViewport();
    await banner.getByRole("button", { name: "Take control" }).click();
    await expect(fullView(page)).toBeVisible();
    await expect(controlBar(page)).toContainText("You have control");
  });

  test("F-142: Cancel while waiting withdraws the take; nothing says You have control", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=draining`, "light");
    await openFull(page);
    await take(page);
    await expect(controlBar(page)).toContainText("Waiting for the gateway to confirm control…");
    await expect(controlBar(page).getByRole("button", { name: "Cancel" })).toBeFocused();
    await controlBar(page).getByRole("button", { name: "Cancel" }).click();
    await expect(fullView(page).getByText("Watching", { exact: true })).toBeVisible();
    expect(await sentOf(page, "computerCancelTake")).toHaveLength(1);
  });

  test("F-142: Live only while a usable picture arrived within 10 s; on a quiet page the tile and the full view say the last picture's age by themselves", async ({
    page,
  }) => {
    // The fixture's stream sends one frame and, with nothing typed, no other, while its
    // renewals go on answering. The fixture's clock is fixed: the check moves it on.
    await openFixture(page, `${COMPUTER}&computer=watching`, "light");
    await watch(page);
    const badge = computerPanel(page).locator(".screen-live");
    await expect(badge).toHaveText("Live");
    await page.clock.setFixedTime(new Date(NOW.getTime() + 9_000));
    await page.waitForTimeout(1_500);
    await expect(badge).toHaveText("Live");
    await page.clock.setFixedTime(new Date(NOW.getTime() + 12_000));
    await expect(badge).toHaveText("Last picture, 12 s ago");
    const tile = computerPanel(page).getByTestId("computer-tile");
    // Only the picture is the image: the tile's buttons are not inside it.
    await expect(tile.locator("[role=img] button")).toHaveCount(0);
    await expect(tile.getByRole("button", { name: "Stop watching" })).toBeVisible();
    await expect(tile.getByRole("img")).toHaveAccessibleName(
      /^Juniper's browser, last picture, 12 s ago: /,
    );
    expect((await pane(page))?.view?.status).toBe("live");
    await computerPanel(page)
      .getByRole("button", { name: "Open Juniper's browser full window" })
      .click();
    await expect(fullView(page).locator(".screen-age")).toHaveText("Last picture, 12 s ago");
    await expect(fullView(page).getByTestId("screen-frame")).toHaveAccessibleName(
      "Juniper's browser, last picture, 12 s ago",
    );
    await page.clock.setFixedTime(new Date(NOW.getTime() + 75_000));
    await expect(fullView(page).locator(".screen-age")).toHaveText("Last picture, 1 min ago");
  });

  for (const mode of ["elsewhere", "elsewhere-taking"]) {
    test(`F-142: the full view refuses a take on the tab held by another device (${mode})`, async ({
      page,
    }) => {
      await openFixture(page, `${COMPUTER}&computer=${mode}`, "light");
      await openFull(page);
      await take(page);
      await expect.poll(async () => (await pane(page))?.control.status).toBe("conflict");
    });
  }

  test("F-142: another device's take that is still waiting for the bot is asking for control, never has control", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=elsewhere-taking`, "light");
    await tileReady(page);
    await expect(computerPanel(page).getByTestId("computer-elsewhere")).toHaveText(
      "Someone on another device is asking for control of Juniper's browser.",
    );
    await expect(page.getByText(/has control of Juniper's browser/)).toHaveCount(0);
  });

  for (const [mode, line] of [
    ["tabslater", "Couldn't check for tabs in Juniper's browser."],
    ["tabsfail", "Couldn't ask the computer plugin about Juniper."],
  ] as const)
    test(`F-141: a tab lookup that fails while watching (${mode}) keeps the full view, the picture and its controls, with the failure beside them`, async ({
      page,
    }) => {
      await openFixture(page, `${COMPUTER}&computer=${mode}`, "light");
      // Each control event reads the tabs again; those reads fail.
      await control(page);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const p = (
              window as unknown as {
                clawtrateFixture: {
                  getState(): {
                    computer?: {
                      panes: Record<string, { availability: string; browser: string | null }>;
                    };
                  };
                };
              }
            ).clawtrateFixture.getState().computer?.panes["fixture-viewer"];
            return p?.availability === "error" || p?.browser === "unknown";
          }),
        )
        .toBe(true);
      await expect(fullView(page)).toBeVisible();
      await expect(fullView(page).locator("canvas")).toHaveCount(1);
      await fullView(page).getByRole("button", { name: "Close the full view (Esc)" }).click();
      await expect(computerPanel(page)).toContainText(line);
      await expect(computerPanel(page).locator(".screen[data-state=live] canvas")).toHaveCount(1);
      await expect(
        computerPanel(page).getByRole("button", { name: "Stop watching" }),
      ).toBeVisible();
      await expect(computerPanel(page).getByTestId("computer-caption")).toContainText(
        "Your account",
      );
    });

  test("F-142: an ended view drops a queued scroll and ignores typing and paste while control is held", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await control(page);
    const frame = fullView(page).getByTestId("screen-frame");
    await frame.focus();
    // End the view in the same browser turn that queued the scroll, before its timer fires.
    const queued = await frame.evaluate((element) => {
      const rect = element.querySelector("canvas")!.getBoundingClientRect();
      const wheel = new WheelEvent("wheel", {
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        deltaY: 120,
        cancelable: true,
      });
      element.dispatchEvent(wheel);
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => {
        const computer = state.computer!;
        const pane = computer.panes["fixture-viewer"]!;
        return {
          ...state,
          computer: {
            ...computer,
            panes: {
              ...computer.panes,
              "fixture-viewer": {
                ...pane,
                view: { ...pane.view!, status: "ended", end: "gateway-ended" },
              },
            },
          },
        };
      });
      return wheel.defaultPrevented;
    });
    expect(queued).toBe(true);
    await expect(frame.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(controlBar(page)).toContainText("You have control");
    await expect(frame).toBeFocused();
    await page.keyboard.type("unseen");
    await frame.evaluate((element) => {
      const data = new DataTransfer();
      data.setData("text/plain", "unseen paste");
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    });
    await page.waitForTimeout(300);
    expect(await sentOf(page, "computerInput")).toEqual([]);
  });

  test("leaving the Computer tab while in control gives control back first, then ends the view", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await control(page);
    await fullView(page).getByRole("button", { name: "Close the full view (Esc)" }).click();
    await page.getByRole("tab", { name: "Files" }).click();
    await expect.poll(async () => (await pane(page))?.control.status).toBe("none");
    expect((await pane(page))?.view).toBeNull();
    expect(await sentOf(page, "computerLeave")).not.toHaveLength(0);
  });

  test("F-140: opening the tab shows the computer by itself: the view starts once, watching only, and Take control is never sent", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=watching`, "light");
    await expect(computerPanel(page).locator(".screen[data-state=live] canvas")).toBeVisible();
    await page.waitForTimeout(800);
    expect(await sentOf(page, "computerWatch")).toHaveLength(1);
    expect(await sentOf(page, "computerTake")).toEqual([]);
    await expect(computerPanel(page).getByRole("button", { name: /^Watch/ })).toHaveCount(0);
    await expect(computerPanel(page).getByText("Show live when I open Computer")).toHaveCount(0);
  });

  test("F-140: leaving the tab ends the view and nothing asks to watch; shown again, it starts once more", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=watching`, "light");
    await expect(computerPanel(page).locator(".screen[data-state=live]")).toBeVisible();
    await page.getByRole("tab", { name: "Files" }).click();
    await expect.poll(async () => (await pane(page))?.view ?? null).toBeNull();
    await page.waitForTimeout(800);
    expect(await sentOf(page, "computerWatch")).toHaveLength(1);
    await page.getByRole("tab", { name: "Computer" }).click();
    await expect(computerPanel(page).locator(".screen[data-state=live]")).toBeVisible();
    expect(await sentOf(page, "computerWatch")).toHaveLength(2);
  });

  test("F-140: leaving the conversation ends the view", async ({ page }) => {
    await openFixture(page, `${COMPUTER}&computer=watching`, "light");
    await expect(computerPanel(page).locator(".screen[data-state=live]")).toBeVisible();
    const leaves = (await sentOf(page, "computerLeave")).length;
    await page.getByTestId("task").filter({ hasText: "Heat pump" }).first().click();
    await expect
      .poll(async () => (await sentOf(page, "computerLeave")).length)
      .toBeGreaterThan(leaves);
    await expect.poll(async () => (await pane(page))?.view ?? null).toBeNull();
  });

  test("F-140: a hidden window ends the view, and nothing asks to watch while it is hidden", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=watching`, "light");
    await expect(computerPanel(page).locator(".screen[data-state=live]")).toBeVisible();
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(async () => (await pane(page))?.view ?? null).toBeNull();
    await page.waitForTimeout(800);
    expect(await sentOf(page, "computerWatch")).toHaveLength(1);
  });

  test("F-140: a view that can't be shown says so in one line with Try again, which starts it once; nothing starts it by itself", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=viewfail`, "light");
    const tile = computerPanel(page).locator(".screen[data-state=ended]");
    await expect(tile.getByRole("status")).toBeVisible();
    await page.waitForTimeout(800);
    expect(await sentOf(page, "computerWatch")).toHaveLength(1);
    await tile.getByRole("button", { name: "Try again" }).click();
    await expect.poll(async () => (await sentOf(page, "computerWatch")).length).toBe(2);
    await page.waitForTimeout(800);
    expect(await sentOf(page, "computerWatch")).toHaveLength(2);
  });

  test("F-140: after Stop watching the tile says no view is open, with Try again, which starts it once; nothing starts it by itself", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=watching`, "light");
    await expect(computerPanel(page).locator(".screen[data-state=live]")).toBeVisible();
    await computerPanel(page).getByRole("button", { name: "Stop watching" }).click();
    const tile = computerPanel(page).locator(".screen[data-state=idle]");
    await expect(tile.getByRole("status")).toHaveText("No view open");
    await page.waitForTimeout(800);
    expect(await sentOf(page, "computerWatch")).toHaveLength(1);
    await tile.getByRole("button", { name: "Try again" }).click();
    await expect(computerPanel(page).locator(".screen[data-state=live]")).toBeVisible();
    expect(await sentOf(page, "computerWatch")).toHaveLength(2);
  });

  test("F-140: who can see the live browser is behind the caption's i", async ({ page }) => {
    await openFixture(page, `${COMPUTER}&computer=watching`, "light");
    await computerPanel(page).getByRole("button", { name: "About Juniper's browser" }).click();
    await expect(computerPanel(page).locator("#computer-live-why")).toHaveText(
      "This is Juniper's browser, used by all of Juniper's tasks. It may be signed in to sites, and what you see here is live: anyone who can see your screen sees it too.",
    );
  });
});

test.describe("a read-only connection (section 19)", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-141: never asks for a view, never opens the full view and offers Request access", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control&access=read`, "light");
    await expect(
      computerPanel(page).getByText(
        "Watching needs a connection that can send. This device is read-only.",
      ),
    ).toBeVisible();
    await expect(computerPanel(page).getByRole("button", { name: "Request access" })).toBeVisible();
    await expect(computerPanel(page).getByRole("button", { name: /^Watch/ })).toHaveCount(0);
    await expect(computerPanel(page).getByTestId("computer-banner")).toHaveCount(0);
    await expect(fullView(page)).toHaveCount(0);
    for (const type of ["computerWatch", "computerTake", "computerInput"])
      expect(await sentOf(page, type)).toEqual([]);
  });
});

test.describe("the computer button, recovery and the machine", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-139: the header's computer button opens the pane on Computer with focus on its tab, and says when the browser is in use", async ({
    page,
  }) => {
    await openFixture(
      page,
      `scene=main&bot=clawtrate-main-bot&task=agent:clawtrate-main-bot:ebook-apps&panel=closed&tab=files&computer=active`,
      "light",
    );
    const button = page.getByTestId("computer-button");
    await expect(button).toHaveAccessibleName("Juniper's computer, in use. Show the computer");
    await expect(button).toHaveAttribute("data-active", "true");
    await button.click();
    await expect(page.getByRole("tab", { name: "Computer, in use" })).toBeFocused();
    await expect(page.getByRole("tab", { name: "Computer, in use" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await openFull(page);
    await take(page);
    await expect(controlBar(page)).toContainText("Juniper is still acting");
  });

  test("F-140: the Computer tab asks the gateway nothing while another tab of the pane is shown", async ({
    page,
  }) => {
    await openFixture(
      page,
      `${COMPUTER.replace("tab=computer", "tab=files")}&computer=watching`,
      "light",
    );
    await expect(page.getByRole("tab", { name: "Files" })).toHaveAttribute("aria-selected", "true");
    await page.waitForTimeout(500);
    for (const type of ["readMachine", "computerShow", "computerTabs", "computerWatch"])
      expect(await sentOf(page, type), type).toEqual([]);
    await page.getByRole("tab", { name: "Computer" }).click();
    await tileReady(page);
    expect(await sentOf(page, "computerShow")).toHaveLength(1);
    // The machine is no longer the tab's (#1440): it is never read here.
    expect(await sentOf(page, "readMachine")).toEqual([]);
  });

  test("F-139: a task that never used the browser has no computer button", async ({ page }) => {
    await openFixture(page, `${COMPUTER}&computer=unused`, "light");
    await expect(page.getByTestId("computer-button")).toHaveCount(0);
  });

  test("F-149: stopping a waiting fixture run closes its pending question", async ({ page }) => {
    await openFixture(page, `${COMPUTER}&computer=stuck`, "light");
    await tileReady(page);
    const questionStatus = () =>
      page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: ClawtrateBridge };
        return clawtrateFixture
          .getState()
          .transcripts["agent:clawtrate-main-bot:ebook-apps"]?.questions.find(
            (question) => question.id === "ask_library_sign_in",
          )?.status;
      });
    expect(await questionStatus()).toBe("pending");
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: ClawtrateBridge };
      return clawtrateFixture.send({ type: "computerStopTask" });
    });
    await expect.poll(questionStatus).toBe("closed");
  });

  test("F-149: after three refusals the viewer can stop the active run, wait for its end and take control", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=active`, "light");
    await openFull(page);
    await take(page);
    for (let i = 0; i < 2; i++) {
      await expect(controlBar(page)).toContainText("Juniper is still acting");
      await controlBar(page).getByRole("button", { name: "Try again" }).click();
    }
    await expect(controlBar(page)).toContainText("Juniper is still acting");
    await page.keyboard.press("Escape");
    await expect(fullView(page)).toHaveCount(0);
    const stuck = computerPanel(page).getByTestId("computer-stuck");
    await expect(stuck).toContainText("The last three requests didn't give you control.");
    await stuck.getByRole("button", { name: "Stop Juniper in this task" }).click();
    const confirm = computerPanel(page).getByRole("alertdialog", {
      name: "Stop Juniper in this task?",
    });
    await expect(confirm).toContainText(
      "Steps already done stay done. The request affects only this task.",
    );
    await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    await confirm.getByRole("button", { name: "Stop", exact: true }).click();
    // Accepted, the run still stopping: Stopping, never Stopped, until the run's own end.
    const line = computerPanel(page).getByTestId("computer-stopped");
    await expect(line).toHaveText("Stopping Juniper's runs in this task…");
    await expect(line).toHaveText("Stopped Juniper's runs in this task.");
    expect(await sentOf(page, "computerStopTask")).toHaveLength(1);
    await expect(page.getByRole("tab", { name: "Computer", exact: true })).toBeVisible();
    await computerPanel(page)
      .getByRole("button", { name: "Open Juniper's browser full window" })
      .click();
    await controlBar(page).getByRole("button", { name: "Try again" }).click();
    await expect(controlBar(page)).toContainText("You have control");
  });

  test("F-149: a stop the gateway refuses says so, keeps the run as it was and offers Stop again; it never says Stopped", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=stuck-refused`, "light");
    await openFull(page);
    await take(page);
    for (let i = 0; i < 2; i++) {
      await expect(controlBar(page)).toContainText("Juniper is still acting");
      await controlBar(page).getByRole("button", { name: "Try again" }).click();
    }
    await expect(controlBar(page)).toContainText("Juniper is still acting");
    await page.keyboard.press("Escape");
    await computerPanel(page)
      .getByTestId("computer-stuck")
      .getByRole("button", { name: "Stop Juniper in this task" })
      .click();
    await computerPanel(page)
      .getByRole("alertdialog", { name: "Stop Juniper in this task?" })
      .getByRole("button", { name: "Stop", exact: true })
      .click();
    const stuck = computerPanel(page).getByTestId("computer-stuck");
    await expect(stuck).toContainText(
      "Couldn't stop Juniper's runs in this task. The gateway refused to stop this run.",
    );
    await expect(stuck.getByRole("button", { name: "Stop Juniper in this task" })).toBeVisible();
    await expect(page.getByText(/Stopped Juniper's runs/)).toHaveCount(0);
  });
});

test.describe("the full view on the phone (section 18, On the phone)", () => {
  test.use(contextFor(PHONE, "light"));

  test("F-142: an input method's text goes only once it is committed, never the keys that composed it", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await control(page);
    await fullView(page).getByRole("button", { name: "Type into the page" }).click();
    const field = fullView(page).getByRole("textbox", { name: "Type into the page" });
    await field.focus();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "n", selectionStart: 1, selectionEnd: 1 });
    await cdp.send("Input.imeSetComposition", { text: "ni", selectionStart: 2, selectionEnd: 2 });
    await page.waitForTimeout(300);
    expect(await sentOf(page, "computerInput")).toEqual([]);
    // A candidate-confirmation Enter belongs to the input method, including a 229 keydown.
    const accepted = await field.evaluate((input) =>
      [{ isComposing: true }, { keyCode: 229 }].map((flags) =>
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...flags }),
        ),
      ),
    );
    expect(accepted).toEqual([true, true]);
    await expect(fullView(page).getByText(/Enter isn't sent to the page/)).toHaveCount(0);
    await cdp.send("Input.insertText", { text: "你" });
    await expect
      .poll(async () =>
        (await sentOf(page, "computerInput")).map((each) => (each.input as { text?: string }).text),
      )
      .toEqual(["你"]);
    await expect(field).toHaveValue("你");
  });

  test("F-142: a character refused while an input method composes goes once, ahead of the committed text", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await control(page);
    // "a" is answered only on "ack-a", and refused.
    await page.evaluate(() => {
      type Command = { type: string; input?: { text?: string } };
      const fixture = window as unknown as {
        clawtrateFixture: { invoke(command: Command): Promise<unknown> };
        refusedInput: string[];
        acceptedInput: string[];
      };
      fixture.refusedInput = [];
      fixture.acceptedInput = [];
      const bridge = fixture.clawtrateFixture;
      const invoke = bridge.invoke.bind(bridge);
      const ack = new Promise<void>((resolve) =>
        window.addEventListener("ack-a", () => resolve(), { once: true }),
      );
      bridge.invoke = async (command) => {
        if (command.type !== "computerInput" || !command.input?.text) return invoke(command);
        const text = command.input.text;
        if (text === "a") {
          fixture.refusedInput.push(text);
          await ack;
          return { sent: false };
        }
        const answer = (await invoke(command)) as { sent: boolean };
        if (answer.sent) fixture.acceptedInput.push(text);
        return answer;
      };
    });
    await fullView(page).getByRole("button", { name: "Type into the page" }).click();
    const field = fullView(page).getByRole("textbox", { name: "Type into the page" });
    await field.pressSequentially("a");
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { refusedInput: string[] }).refusedInput),
      )
      .toEqual(["a"]);
    expect(await sentOf(page, "computerInput")).toEqual([]);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "n", selectionStart: 1, selectionEnd: 1 });
    await page.evaluate(() => window.dispatchEvent(new Event("ack-a")));
    const unsent = fullView(page).getByTestId("type-unsent");
    await expect(unsent).toContainText("Not sent yet: a");
    await cdp.send("Input.insertText", { text: "你" });
    await expect(unsent).toContainText("Not sent yet: a你");
    await unsent.getByRole("button", { name: "Send again" }).click();
    await expect(field).toHaveValue("a你");
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { acceptedInput: string[] }).acceptedInput),
      )
      .toEqual(["a你"]);
  });

  test("F-142: a late reply from a closed typing field cannot accept text in the reopened field", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await control(page);
    await page.evaluate(() => {
      type Command = { type: string; input?: { text?: string } };
      const bridge = (
        window as unknown as {
          clawtrateFixture: { invoke(command: Command): Promise<unknown> };
        }
      ).clawtrateFixture;
      const invoke = bridge.invoke.bind(bridge);
      bridge.invoke = (command) => {
        if (command.type !== "computerInput" || !command.input?.text) return invoke(command);
        const text = command.input.text;
        return new Promise((resolve) =>
          window.addEventListener(`ack-${text}`, () => resolve({ sent: text === "old" }), {
            once: true,
          }),
        );
      };
    });
    const view = fullView(page);
    const keyboard = view.getByRole("button", { name: "Type into the page" });
    const field = view.getByRole("textbox", { name: "Type into the page" });
    await keyboard.click();
    await field.fill("old");
    await view.getByRole("button", { name: "Done", exact: true }).click();
    await keyboard.click();
    await field.fill("new");
    await page.evaluate(() => window.dispatchEvent(new Event("ack-old")));
    await page.evaluate(() => window.dispatchEvent(new Event("ack-new")));
    await expect(view.getByTestId("type-unsent")).toContainText("Not sent yet: new");
    await expect(field).toHaveValue("");
  });

  test("F-142: closing the full view drops phone text still waiting for the previous reply", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await control(page);
    await page.evaluate(() => {
      type Command = { type: string; input?: { text?: string } };
      const bridge = (
        window as unknown as { clawtrateFixture: { invoke(command: Command): Promise<unknown> } }
      ).clawtrateFixture;
      const invoke = bridge.invoke.bind(bridge);
      const ack = new Promise<void>((resolve) =>
        window.addEventListener("first-input-accepted", () => resolve(), { once: true }),
      );
      bridge.invoke = async (command) => {
        const result = await invoke(command);
        if (command.type === "computerInput" && command.input?.text === "a") {
          await ack;
          window.dispatchEvent(new Event("first-input-returned"));
        }
        return result;
      };
    });
    const view = fullView(page);
    await view.getByRole("button", { name: "Type into the page" }).click();
    await view.getByRole("textbox", { name: "Type into the page" }).pressSequentially("ab");
    await view.getByRole("button", { name: "Close the full view" }).click();
    await expect(view).toHaveCount(0);
    await page.evaluate(async () => {
      const returned = new Promise<void>((resolve) =>
        window.addEventListener("first-input-returned", () => resolve(), { once: true }),
      );
      window.dispatchEvent(new Event("first-input-accepted"));
      await returned;
      await new Promise(requestAnimationFrame);
    });
    const inputs = await sentOf(page, "computerInput");
    expect(inputs.map((command) => command.input)).toEqual([{ kind: "text", text: "a" }]);
  });

  test("F-142: with the input queue full, text the gateway didn't take stays out of the field, shown as not sent; sent again, it goes once and in order", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await openFull(page);
    await fullView(page)
      .locator(".control-dock")
      .getByRole("button", { name: "Take control" })
      .click();
    await expect(fullView(page).locator(".control-dock")).toContainText("You have control");
    await fullView(page).getByRole("button", { name: "Type into the page" }).click();
    const field = fullView(page).getByRole("textbox", { name: "Type into the page" });
    // Fill the host's input queue (one call on its way, 32 waiting) with clicks.
    await page.evaluate(() => {
      const bridge = (
        window as unknown as { clawtrateFixture: { invoke(command: unknown): Promise<unknown> } }
      ).clawtrateFixture;
      for (let i = 0; i < 40; i++)
        void bridge.invoke({ type: "computerInput", input: { kind: "click", x: 10, y: 10 } });
    });
    await field.pressSequentially("rejected");
    const unsent = fullView(page).getByTestId("type-unsent");
    await expect(unsent).toContainText("Not sent yet: rejected");
    await expect(field).toHaveValue("");
    // The queue drains; sent again, the text goes once, whole, and the field shows it.
    await page.waitForTimeout(6_000);
    await unsent.getByRole("button", { name: "Send again" }).click();
    await expect(field).toHaveValue("rejected");
    await expect(unsent).toHaveCount(0);
    const texts = (await sentOf(page, "computerInput"))
      .map((each) => (each.input as { text?: string }).text)
      .filter((text): text is string => text !== undefined);
    // The first keystroke refused, then the whole held text once, in order: nothing else.
    expect(texts).toEqual(["r", "rejected"]);
  });

  test("F-142: the phone field sends nothing once the view has ended, though control is held; Give back control stays", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=controlended`, "light");
    await openFull(page);
    await fullView(page)
      .locator(".control-dock")
      .getByRole("button", { name: "Take control" })
      .click();
    await expect(fullView(page).locator(".control-dock")).toContainText("You have control");
    await fullView(page).getByRole("button", { name: "Type into the page" }).click();
    await expect(fullView(page).getByRole("button", { name: "Try again" })).toBeVisible();
    const before = (await sentOf(page, "computerInput")).length;
    await fullView(page)
      .getByRole("textbox", { name: "Type into the page" })
      .pressSequentially("unseen");
    await expect(fullView(page).getByTestId("type-unsent")).toContainText("Not sent yet: unseen");
    expect(await sentOf(page, "computerInput")).toHaveLength(before);
    await expect(
      fullView(page).locator(".control-dock").getByRole("button", { name: "Give back control" }),
    ).toBeVisible();
  });

  test("F-150: after a drop the phone's bar says control may still be held, and offers no Take control until it is read", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=controldropped`, "light");
    await control(page);
    const dock = fullView(page).locator(".control-dock");
    await expect(dock).toContainText("The connection dropped. Input has stopped.");
    await expect(fullView(page).getByRole("button", { name: "Take control" })).toHaveCount(0);
  });

  test("F-142: in control the page opens at its own size; zoom is the device's own; the dock keeps You have control with its second line", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await openFull(page);
    const fitted = await fullView(page)
      .locator(".screen-zoom-inner")
      .evaluate((el) => el.clientWidth);
    await fullView(page)
      .locator(".control-dock")
      .getByRole("button", { name: "Take control" })
      .click();
    await expect(fullView(page).locator(".control-dock")).toContainText(
      "You have control" +
        "Juniper's new browser actions are paused. Something it already started can still change this page.",
    );
    // The picture itself, not its box with the gutters.
    await expect
      .poll(() =>
        fullView(page)
          .locator(".screen-zoom-inner .screen-frame")
          .evaluate((el) => el.getBoundingClientRect().width),
      )
      .toBe(1280);
    expect(fitted).toBeLessThan(400);
    await fullView(page).getByRole("button", { name: "Zoom out" }).click();
    expect(await sentOf(page, "computerInput")).toEqual([]);
    await fullView(page).getByRole("button", { name: "Type into the page" }).click();
    await fullView(page)
      .getByRole("textbox", { name: "Type into the page" })
      .pressSequentially("ab");
    await expect.poll(async () => (await sentOf(page, "computerInput")).length).toBeGreaterThan(0);
    // A deletion can't reach the page, so the field doesn't show one: it shows what was sent.
    const field = fullView(page).getByRole("textbox", { name: "Type into the page" });
    await field.press("Backspace");
    await field.pressSequentially("c");
    await expect(field).toHaveValue("abc");
    await expect
      .poll(async () =>
        (await sentOf(page, "computerInput"))
          .map((each) => (each.input as { text?: string }).text ?? "")
          .join(""),
      )
      .toBe("abc");
    // A paste longer than one input call: the field keeps only what was sent.
    await field.fill("abc" + "x".repeat(2001));
    await expect(field).toHaveValue("abc" + "x".repeat(2000));
    await expect
      .poll(async () =>
        (await sentOf(page, "computerInput"))
          .map((each) => (each.input as { text?: string }).text ?? "")
          .join(""),
      )
      .toBe("abc" + "x".repeat(2000));
    await fullView(page).getByRole("textbox", { name: "Type into the page" }).press("Enter");
    await expect(
      fullView(page).getByText("Enter isn't sent to the page. Tap the page's button instead."),
    ).toBeVisible();
    await fullView(page).getByRole("button", { name: "Done", exact: true }).click();
    await expect(fullView(page).getByRole("textbox", { name: "Type into the page" })).toHaveCount(
      0,
    );
  });
});

test.describe("closing edits", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-142: choosing another tab while Computer stays open opens a view of it, and a take there is granted; a full view with no view open says so and offers Watch", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await openFull(page);
    const pills = fullView(page).getByRole("group", { name: "Tabs" });
    await pills.getByRole("button", { name: "Lending apps" }).click();
    // The view of the new tab: its title, and its picture.
    await expect(fullView(page).locator(".viewer-title")).toContainText("Lending apps");
    await expect(fullView(page).getByText("Watching", { exact: true })).toBeVisible();
    await painted(fullView(page).locator("canvas"));
    await take(page);
    await expect(controlBar(page)).toContainText("You have control");
    expect(await sentOf(page, "computerTake")).toHaveLength(1);

    // The view ends, then another tab is chosen: nothing is being watched, and the view says so.
    await page.goto("about:blank");
    await openFixture(page, `${COMPUTER}&computer=ended`, "light");
    await openFull(page);
    await expect(fullView(page)).toContainText("The view ended.");
    await fullView(page)
      .getByRole("group", { name: "Tabs" })
      .getByRole("button", { name: "Lending apps" })
      .click();
    await expect(fullView(page)).toContainText("No view open");
    await expect(fullView(page).getByText("Watching", { exact: true })).toHaveCount(0);
    await expect(fullView(page)).not.toContainText("Connecting to Juniper's browser");
    await fullView(page).getByRole("button", { name: "Try again", exact: true }).click();
    await expect(fullView(page).getByText("Watching", { exact: true })).toBeVisible();
  });

  test("F-142: a refused take while another request waits says who is asking, never that anyone has control, and the line goes once that request ends", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=conflict-window`, "light");
    await openFull(page);
    await take(page);
    await expect(controlBar(page)).toContainText(
      "Another window of this app is asking for control of Juniper's browser.",
    );
    await expect(page.getByText(/has control of Juniper's browser/)).toHaveCount(0);

    await page.goto("about:blank");
    await openFixture(page, `${COMPUTER}&computer=conflict-ends`, "light");
    await openFull(page);
    await take(page);
    await expect(controlBar(page)).toContainText(
      "Someone on another device is asking for control of Juniper's browser.",
    );
    await expect(controlBar(page)).toHaveCount(0, { timeout: 10_000 });
    await expect(fullView(page).getByRole("button", { name: "Take control" })).toBeVisible();
    await take(page);
    await expect(controlBar(page)).toContainText("You have control");
  });

  test("F-142: scrolling reaches the page only while the picture has focus", async ({ page }) => {
    await openFixture(page, `${COMPUTER}&computer=control`, "light");
    await control(page);
    const frame = fullView(page).getByTestId("screen-frame");
    const box = (await frame.boundingBox())!;
    await fullView(page).getByRole("button", { name: "Give back control" }).focus();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(300);
    expect(await sentOf(page, "computerInput")).toEqual([]);
    await frame.focus();
    await page.mouse.wheel(0, 300);
    await expect
      .poll(async () =>
        (await sentOf(page, "computerInput")).some(
          (each) => (each.input as { kind: string }).kind === "scroll",
        ),
      )
      .toBe(true);
  });

  test("F-142: control kept on a bot's browser after switching to another bot's task names that bot's browser, and says the gateway lets it expire", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=releaseunknown`, "light");
    await control(page);
    await controlBar(page).getByRole("button", { name: "Give back control" }).click();
    await expect(controlBar(page)).toContainText("Giving control back…");
    await page.keyboard.press("Escape");
    await fullView(page)
      .getByRole("button", { name: /^Close the full view/ })
      .click()
      .catch(() => {});
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Otto\b/ })
      .click();
    await page
      .getByRole("list", { name: "Otto's tasks" })
      .getByTestId("task")
      .filter({ hasText: "Disk almost full" })
      .click();
    await expect(computerPanel(page).getByTestId("computer-held")).toHaveText(
      "This device may still have control of Juniper's browser. Giving it back wasn't confirmed. The gateway will let it expire if it isn't renewed.Give it back",
    );
  });

  test("F-141: a tab list the plugin couldn't read says so with Retry; without the plugin, nothing offers to install it", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=tabsunknown`, "light");
    const unknown = computerPanel(page).getByTestId("computer-tabs-unknown");
    await expect(unknown).toContainText("Couldn't check for tabs in Juniper's browser.");
    await expect(computerPanel(page).getByTestId("computer-no-tabs")).toHaveCount(0);
    await unknown.getByRole("button", { name: "Retry" }).click();
    await expect.poll(async () => (await sentOf(page, "computerTabs")).length).toBeGreaterThan(0);

    await page.goto("about:blank");
    await openFixture(page, `${COMPUTER}&computer=noplugin&desktop=off`, "light");
    const tab = computerPanel(page);
    await expect(tab.getByTestId("desktop-row")).toBeVisible();
    await expect(tab).not.toContainText("installs");
    await expect(tab.getByRole("button", { name: "What the plugin adds" })).toHaveCount(0);
  });

  test("F-141: without the plugin, watching the browser isn't offered or explained, and no sentence says there is no computer", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=noplugin&desktop=off`, "light");
    const tab = computerPanel(page);
    await expect(tab.getByTestId("desktop-row")).toBeVisible();
    await expect(tab).not.toContainText("no computer to show");
    await expect(tab.getByRole("heading", { name: "Screen" })).toHaveCount(0);
    await expect(tab.getByRole("button", { name: /Watch/ })).toHaveCount(0);
    for (const words of ["Watching", "development gateway", "Not reported", "not set", "plugin"])
      await expect(tab).not.toContainText(words);
    await expect(tab.getByTestId("computer-browser-failed")).toHaveCount(0);
  });

  test("F-144: Show the question brings that question's own card into view and focuses it, even with a later answered card below it", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=laterquestion`, "light");
    const banner = computerPanel(page).getByTestId("computer-banner");
    await expect(banner).toContainText("Juniper is waiting for you");
    await page.locator(".transcript").evaluate((element) => {
      const scroller =
        element.closest<HTMLElement>("[data-testid=conversation-scroll], .conversation-scroll") ??
        element.parentElement!;
      scroller.scrollTop = 0;
    });
    await banner.getByRole("button", { name: "Show the question" }).click();
    const card = page.locator("#card-question-ask_library_sign_in");
    await expect(card).toBeInViewport();
    await expect
      .poll(() => card.evaluate((element) => element.contains(document.activeElement)))
      .toBe(true);
    // Not the later, answered card.
    expect(
      await page
        .locator("#card-question-ask_holds_checked")
        .evaluate((element) => element.contains(document.activeElement)),
    ).toBe(false);
  });

  test("F-144: the banner offers Take control only while the shown tab can be asked for", async ({
    page,
  }) => {
    await openFixture(page, `${COMPUTER}&computer=elsewhere`, "light");
    const banner = computerPanel(page).getByTestId("computer-banner");
    await expect(banner).toContainText("Juniper is waiting for you");
    await expect(banner.getByRole("button", { name: "Show the question" })).toBeVisible();
    await expect(banner.getByRole("button", { name: "Take control" })).toHaveCount(0);
  });
});

// The gateway's own desktop moved from the Computer tab to the page where the bot's machine is
// set (#1440): its line, its reason behind the "i" and Prepare it again, as they were.
test.describe("the gateway's desktop, where Otto runs (F-150)", () => {
  test.use(contextFor(WIDE));
  const RUNS = OTTO_COMPUTER.replace("tab=computer", "tab=settings");
  const openRuns = async (page: Page, mode: string) => {
    await openFixture(page, `${RUNS}&computer=${mode}`, "light");
    await page.getByRole("button", { name: /^Where Otto runs: / }).click();
    return page.getByTestId("runs-on-page");
  };
  const probes = async (page: Page) =>
    (await sentOf(page, "readMachine")).filter((each) => each.probe === true).length;

  test("F-150: when the gateway's own desktop isn't available, Prepare it again asks the gateway to prepare it, and nothing else does; the Computer tab no longer says it", async ({
    page,
  }) => {
    const runs = await openRuns(page, "desktop");
    await expect(runs.getByTestId("desktop-state").getByRole("alert")).toHaveText(
      "The gateway's desktop isn't available. Prepare it again",
    );
    await expect(runs.locator("#desktop-unavailable-why")).toHaveText("No display is attached.");
    const reads = await sentOf(page, "readMachine");
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((each) => each.probe === false)).toBe(true);
    await runs.getByRole("button", { name: "Prepare it again" }).click();
    // A prepare that worked: nothing is wrong, so nothing is said.
    await expect(runs.getByTestId("desktop-state")).toHaveCount(0);
    await expect(runs.getByTestId("desktop-prepare-failed")).toHaveCount(0);
    expect(await probes(page)).toBe(1);
    await page.getByRole("tab", { name: "Computer" }).click();
    await expect(computerPanel(page)).not.toContainText("desktop");
  });

  test("F-150: a prepare that fails says what it found, with its own reason, and is offered again beside it once the page is opened again, the gateway now silent about the reason", async ({
    page,
  }) => {
    const runs = await openRuns(page, "desktopfail");
    await runs.getByRole("button", { name: "Prepare it again" }).click();
    const failed = runs.getByTestId("desktop-prepare-failed");
    await expect(failed.getByRole("alert")).toHaveText("Couldn't prepare the gateway's desktop.");
    await expect(runs.locator("#desktop-prepare-failed-why")).toHaveText(
      "The display didn't start in time.",
    );
    await expect(runs.getByRole("button", { name: "Prepare it again" })).toHaveCount(0);
    expect(await probes(page)).toBe(1);
    // Opened again: the statement stays, and Prepare it again is offered beside it.
    await page.getByRole("button", { name: "Back to settings" }).click();
    await page.getByRole("button", { name: /^Where Otto runs: / }).click();
    const again = page.getByTestId("runs-on-page").getByTestId("desktop-prepare-failed");
    await expect(again.getByRole("alert")).toHaveText(
      "Couldn't prepare the gateway's desktop. Prepare it again",
    );
    await again.getByRole("button", { name: "Prepare it again" }).click();
    await expect.poll(() => probes(page)).toBe(2);
    await expect(again.getByRole("button", { name: "Prepare it again" })).toHaveCount(0);
  });

  test("F-150: a prepare the gateway refuses says it couldn't prepare the desktop, with the refusal behind the i", async ({
    page,
  }) => {
    const runs = await openRuns(page, "desktoprefused");
    await runs.getByRole("button", { name: "Prepare it again" }).click();
    await expect(runs.getByTestId("desktop-prepare-failed").getByRole("alert")).toHaveText(
      "Couldn't prepare the gateway's desktop.",
    );
    await expect(runs.locator("#desktop-prepare-failed-why")).toHaveText(
      "The gateway refused to prepare its desktop.",
    );
  });

  test("F-150: an idle desktop, not prepared and with no reason from the gateway, says nothing", async ({
    page,
  }) => {
    const runs = await openRuns(page, "desktopidle");
    await expect.poll(async () => (await sentOf(page, "readMachine")).length).toBeGreaterThan(0);
    await expect(runs.getByTestId("desktop-state")).toHaveCount(0);
    await expect(runs.getByRole("button", { name: "Prepare it again" })).toHaveCount(0);
  });
});

test.describe("the Computer tab shows the computer and nothing else (#1440)", () => {
  test.use(contextFor(WIDE));

  test("F-141: without the plugin, a task with no browser action shows the gateway's computer as one row, and nothing else", async ({
    page,
  }) => {
    await openFixture(page, `${OTTO_COMPUTER}&computer=nopluginempty&desktop=off`, "light");
    const tab = computerPanel(page);
    await expect(tab.getByTestId("desktop-word")).toHaveText("Not set up");
    await expect(tab).not.toContainText("no computer to show");
    await expect(tab.getByRole("heading")).toHaveCount(0);
    await expect(tab.getByRole("button")).toHaveCount(1);
  });

  test("F-141: the row says what its press does before it changes the gateway; the sign-in card says why it asks, and Not now asks nothing until the row is pressed", async ({
    page,
  }) => {
    await openFixture(page, `${OTTO_COMPUTER}&computer=nopluginempty&desktop=off`, "dark");
    const row = computerPanel(page).getByTestId("desktop-row");
    await expect(row.getByTestId("desktop-line")).toHaveText(
      "Press to show this computer's screen here. Turns on screen viewing on the gateway.",
    );
    await row.getByRole("button", { name: /not set up/ }).click();
    await expect(row.getByTestId("desktop-word")).toHaveText("Needs its login");
    await expect(row.getByTestId("desktop-line")).toHaveText(
      "Shows this computer's screen while your bots work.",
    );
    const form = row.getByRole("form", { name: /^Sign in to / });
    await expect(form.getByTestId("desktop-sign-in-why")).toHaveText(
      /^.+ asks for a login before it shares its screen\. It goes only to the gateway, and Clawtrate stores it nowhere but this device\.$/,
    );
    await expect(form.getByLabel(/^Account name on /)).toHaveAttribute(
      "placeholder",
      "the short name you log in with",
    );
    await form.getByRole("button", { name: "Not now" }).click();
    await expect(form).toHaveCount(0);
    await expect(row.getByTestId("desktop-word")).toHaveText("Not signed in");
    const signIns = () =>
      page.evaluate(
        () =>
          (
            window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
          ).clawtrateFixture.sent.filter((each) => each.type === "desktopSignIn").length,
      );
    expect(await signIns()).toBe(0);
    await row.getByRole("button", { name: /not signed in/ }).click();
    await expect(row.getByRole("form", { name: /^Sign in to / })).toBeVisible();
    await expect(row.getByTestId("desktop-word")).toHaveText("Needs its login");
    expect(await signIns()).toBe(0);
  });

  test("F-141: the row's one press turns Host Desktop on, and the computer's sign-in shows once", async ({
    page,
  }) => {
    await openFixture(page, `${OTTO_COMPUTER}&computer=nopluginempty&desktop=off`, "dark");
    const row = computerPanel(page).getByTestId("desktop-row");
    await row.getByRole("button", { name: /not set up/ }).click();
    await expect(row.getByTestId("desktop-word")).toHaveText("Needs its login");
    const form = row.getByRole("form", { name: /^Sign in to / });
    await form.getByLabel(/^Account name on /).fill("scripted");
    await form.getByLabel("Password").fill("not-real");
    await form.getByRole("button", { name: "Sign in" }).click();
    await expect(row.getByTestId("desktop-word")).toHaveText("Awake");
    await expect(form).toHaveCount(0);
    await expect(row.locator(".desktop-screen canvas")).toBeVisible();
  });

  test("F-142: Watching is the computer's view only; leaving the tab closes it", async ({
    page,
  }) => {
    await openFixture(page, `${OTTO_COMPUTER}&computer=nopluginempty&desktop=live`, "dark");
    const row = computerPanel(page).getByTestId("desktop-row");
    await expect(row.locator(".desktop-screen canvas")).toBeVisible();
    await row.getByRole("button", { name: /awake/ }).click();
    const full = page.getByRole("dialog");
    // Focus is on the picture, never on the way back: a stray Enter closes nothing.
    await expect(full).toBeFocused();
    await full.locator(".desktop-screen canvas").click({ position: { x: 40, y: 40 } });
    await page.keyboard.press("Enter");
    await expect(full).toBeVisible();
    await expect(full).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(full).toHaveCount(0);
    await expect(row.getByRole("button", { name: /awake/ })).toBeFocused();
    await page.getByRole("tab", { name: /^Settings/ }).click();
    await expect(row).toBeHidden();
    await expect.poll(async () => (await sentOf(page, "computerLeave")).length).toBeGreaterThan(0);
  });

  test("F-142: Back from Take control returns to Watching, the full view opens in Watching, and Tab stays in it", async ({
    page,
  }) => {
    await openFixture(page, `${OTTO_COMPUTER}&computer=nopluginempty&desktop=live`, "dark");
    const row = computerPanel(page).getByTestId("desktop-row");
    await expect(row.locator(".desktop-screen canvas")).toBeVisible();
    await row.getByRole("button", { name: /awake/ }).click();
    const full = page.getByRole("dialog");
    const take = full.getByRole("button", { name: "Take control" });
    await take.click();
    await expect(take).toHaveAttribute("aria-pressed", "true");
    // Keys go to the computer at once: its picture has the focus, with no click first.
    await expect(full.locator(".desktop-screen canvas")).toBeFocused();
    await full.getByRole("button", { name: "Back" }).click();
    await expect(full).toHaveCount(0);
    await expect
      .poll(async () => (await sentOf(page, "desktopControl")).map((each) => each.control))
      .toEqual([true, false]);
    await row.getByRole("button", { name: /awake/ }).click();
    await expect(full.getByRole("button", { name: "Watching" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Round the full view's controls, both ways, and never into the pane behind it.
    for (const key of ["Tab", "Tab", "Tab", "Tab", "Shift+Tab", "Shift+Tab"]) {
      await page.keyboard.press(key);
      await expect(full.locator(":focus")).toHaveCount(1);
    }
  });

  test("F-141: a computer that asks for its VNC password alone gets the password, and is watched", async ({
    page,
  }) => {
    await openFixture(page, `${OTTO_COMPUTER}&computer=nopluginempty&desktop=password`, "dark");
    const row = computerPanel(page).getByTestId("desktop-row");
    const form = row.getByRole("form", { name: /^Sign in to/ });
    await expect(form.getByLabel(/^Account name on /)).toHaveCount(0);
    // Neither "saved" nor "forgotten": true too while the gateway hasn't said who it is.
    await expect(form.getByTestId("desktop-sign-in-why")).toHaveText(
      /^.+ asks for its screen-sharing password before it shares its screen\. It stays on this device\.$/,
    );
    await form.getByLabel("Password").fill("anything");
    await form.getByRole("button", { name: "Sign in" }).click();
    await expect(row.getByTestId("desktop-word")).toHaveText("Awake");
    await expect(row.locator(".desktop-screen canvas")).toBeVisible();
    expect((await sentOf(page, "desktopSignIn"))[0]).toMatchObject({ username: "" });
  });

  test("F-141: a wrong password is said where the person is looking, and the field keeps the focus", async ({
    page,
  }) => {
    await openFixture(page, `${OTTO_COMPUTER}&computer=nopluginempty&desktop=password`, "dark");
    const row = computerPanel(page).getByTestId("desktop-row");
    const form = row.getByRole("form", { name: /^Sign in to/ });
    await form.getByLabel("Password").fill("wrong");
    await form.getByRole("button", { name: "Sign in" }).click();
    await expect(form.getByRole("alert")).toHaveText("That password didn't work.");
    await expect(form.getByLabel("Password")).toBeFocused();
    await expect(form.getByLabel("Password")).toHaveAttribute("aria-invalid", "true");
    await page.keyboard.type("right");
    await page.keyboard.press("Enter");
    await expect(row.getByTestId("desktop-word")).toHaveText("Awake");
  });

  test("F-141: an account name or password too long to send is said, and kept", async ({
    page,
  }) => {
    await openFixture(page, `${OTTO_COMPUTER}&computer=nopluginempty&desktop=signin`, "dark");
    const form = computerPanel(page).getByRole("form", { name: /^Sign in to/ });
    await form.getByLabel(/^Account name on /).fill("a".repeat(64));
    await form.getByLabel("Password").fill("secret");
    await form.getByRole("button", { name: "Sign in" }).click();
    await expect(form.getByRole("alert")).toHaveText("Account name is too long.");
    await expect(form.getByLabel("Password")).toHaveValue("secret");
    expect(await sentOf(page, "desktopSignIn")).toEqual([]);
  });

  test("the tab has no Machine, Recent actions or Commands, and asks nothing about the machine", async ({
    page,
  }) => {
    await openFixture(page, OTTO_COMPUTER, "light");
    const tab = computerPanel(page);
    await expect(tab.getByRole("heading", { name: "Screen", exact: true })).toBeVisible();
    for (const name of ["Machine", "Recent actions", "Commands"])
      await expect(tab.getByRole("heading", { name })).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(await sentOf(page, "readMachine")).toEqual([]);
  });
});
