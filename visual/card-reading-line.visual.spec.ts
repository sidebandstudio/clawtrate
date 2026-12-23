// An open message card becomes an ordinary action when the result identifies another tool.
// The approval below it is what the person is reading as the result arrives. A gateway names a tool
// late, and its steps stand among the bot's words (#4730): the scene is a gateway's.
import { expect, test, type Page } from "@playwright/test";
import { NOW, settle } from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

async function finish(page: Page) {
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => {
      const key = "agent:otto:transcode-cache";
      const chat = state.transcripts[key]!;
      const runs = chat.runs.map((run) => ({
        ...run,
        steps: run.steps.map((step) => ({
          ...step,
          status: "done" as const,
          endedAt: Date.now(),
          result: { text: "Done", totalChars: 4 },
          raw: {
            ...step.raw!,
            result: {
              phase: "result",
              name: step.toolName,
              toolCallId: step.toolCallId,
              result: {
                content: [{ type: "text", text: "Done" }],
                details: { mcpServer: "t3code", mcpTool: "t3_project_list_v2" },
              },
            },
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
            test(`#3576: the approval stays at the reading line when an open card becomes an action, ${distance}px from the end, ${height} high, ${input}, ${rate}x`, async ({
              page,
            }) => {
              await page.setViewportSize({ width: 1440, height });
              await page.clock.install({ time: new Date(NOW.getTime() - 60_000) });
              await page.clock.pauseAt(NOW);
              await page.goto(
                `/?scene=t3-approval&gateway=on&commands=show${motion === "reduced" ? "&motion=reduce" : ""}`,
              );
              const card = page.getByTestId("t3-card");
              const summary = card.locator("summary");
              const title = page.getByTestId("approval-card").locator(".request-title");
              await expect(title).toBeVisible();
              await page.evaluate(() => document.fonts.ready);
              await settle(page);
              if (input === "keyboard") await summary.press("Enter");
              else await summary.click();
              await expect(card).toHaveAttribute("open", "");
              await settle(page);
              // The longer Raw view can still collapse past a reader 300 px from the end.
              if (distance === 300) {
                const raw = card.getByRole("button", { name: "Raw" });
                if (input === "keyboard") await raw.press("Enter");
                else await raw.click();
                await expect(card.getByRole("button", { name: "Copy arguments" })).toBeVisible();
                await summary.evaluate((el: HTMLElement) => el.focus({ preventScroll: true }));
                await settle(page);
              }
              const before = await placeApproval(page, distance);
              const cdp = await page.context().newCDPSession(page);
              await cdp.send("Emulation.setCPUThrottlingRate", { rate });
              await finish(page);
              const step = page.getByTestId("tool-call");
              await expect(step).toHaveAttribute("open", "");
              if (distance === 300)
                await expect(step.getByRole("tab", { name: "Raw" })).toHaveAttribute(
                  "aria-selected",
                  "true",
                );
              await settle(page);
              expect(Math.abs((await title.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
              await expect(step.locator("summary")).toBeFocused();
            });
          }
        }
      }
    }
  });
}
