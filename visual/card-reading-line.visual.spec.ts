// An open action becomes a message card when the engine records what the call sends to T3 Code.
// The approval below it is what the person is reading as that record arrives.
import { expect, test, type Page } from "@playwright/test";
import { NOW, settle } from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

/** The engine's record of what the call sends, as it comes with the owner's yes. */
async function recorded(page: Page) {
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => {
      const key = "agent:otto:transcode-cache";
      const chat = state.transcripts[key]!;
      const runs = chat.runs.map((run) => ({
        ...run,
        steps: run.steps.map((step) => ({
          ...step,
          t3: {
            tool: "send" as const,
            title: "Weekly check",
            project: "0c2e6f0a-6f3c-4b0e-9a55-3f3f2a1d7c11",
            sent: "Make the weekly check skip machines that are asleep.",
            outcome: "unknown" as const,
          },
        })),
      }));
      return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, runs } } };
    });
  });
}

async function placeApproval(page: Page, distance: number) {
  const transcript = page.getByTestId("transcript");
  const title = page.getByTestId("approval-card").locator(".request-title");
  // Give the approval exactly enough content below it to put its title at the
  // reading line at this distance from the end, whatever the window height.
  const line = await title.evaluate((el, distance) => {
    const view = el.closest<HTMLElement>('[data-testid="transcript"]')!;
    const column = view.firstElementChild!;
    const line = view.getBoundingClientRect().top + parseFloat(getComputedStyle(column).paddingTop);
    const top = Math.round(view.scrollTop + el.getBoundingClientRect().top - line);
    const tail = document.createElement("div");
    tail.style.height =
      top + distance + view.clientHeight - column.getBoundingClientRect().height + "px";
    column.append(tail);
    view.scrollTop = view.scrollHeight;
    return line;
  }, distance);
  await settle(page);
  await transcript.evaluate((el, px) => {
    el.scrollTop -= px;
  }, distance);
  await settle(page);
  expect(await transcript.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBe(
    distance,
  );
  const before = (await title.boundingBox())!.y;
  expect(Math.abs(before - line)).toBeLessThanOrEqual(1);
  return before;
}

for (const motion of ["full", "reduced"] as const) {
  test.describe(`${motion} motion`, () => {
    test.use({ reducedMotion: motion === "reduced" ? "reduce" : "no-preference" });
    for (const rate of [6, 30]) {
      for (const height of [900, 1000, 1100]) {
        for (const distance of [95, 96, 300]) {
          for (const input of ["pointer", "keyboard"]) {
            test(`#3576: the approval stays at the reading line when an open action becomes a T3 Code card, ${distance}px from the end, ${height} high, ${input}, ${rate}x`, async ({
              page,
            }) => {
              await page.setViewportSize({ width: 1440, height });
              await page.clock.install({ time: new Date(NOW.getTime() - 60_000) });
              await page.clock.pauseAt(NOW);
              await page.goto(
                `/?scene=t3-approval&commands=show${motion === "reduced" ? "&motion=reduce" : ""}`,
              );
              const step = page.getByTestId("tool-call");
              const summary = step.locator("summary");
              const title = page.getByTestId("approval-card").locator(".request-title");
              await expect(title).toBeVisible();
              await page.evaluate(() => document.fonts.ready);
              await settle(page);
              if (input === "keyboard") await summary.press("Enter");
              else await summary.click();
              await expect(step).toHaveAttribute("open", "");
              // The longer Raw view can still collapse past a reader 300 px from the end.
              if (distance === 300) {
                const raw = step.getByRole("tab", { name: "Raw" });
                if (input === "keyboard") await raw.press("Enter");
                else await raw.click();
                await expect(raw).toHaveAttribute("aria-selected", "true");
              }
              await summary.evaluate((el: HTMLElement) => el.focus({ preventScroll: true }));
              await settle(page);
              const before = await placeApproval(page, distance);
              const cdp = await page.context().newCDPSession(page);
              await cdp.send("Emulation.setCPUThrottlingRate", { rate });
              await recorded(page);
              const card = page.getByTestId("t3-card");
              await expect(card).toHaveAttribute("open", "");
              await expect(step).toHaveCount(0);
              await settle(page);
              expect(Math.abs((await title.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
              await expect(card.locator("summary")).toBeFocused();
            });
          }
        }
      }
    }
  });
}

test("#48: a closed action that has focus hands it to the T3 Code card, which stays closed", async ({
  page,
}) => {
  await page.clock.setFixedTime(NOW);
  await page.goto("/?scene=t3-approval&commands=show");
  await page.getByTestId("tool-call").locator("summary").focus();
  await recorded(page);
  const card = page.getByTestId("t3-card");
  await expect(card.locator("summary")).toBeFocused();
  await expect(card).not.toHaveAttribute("open", "");
});
