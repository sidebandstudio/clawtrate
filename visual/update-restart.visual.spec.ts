import type { ClawtrateState } from "../packages/core/src/types.ts";
import {
  MAX_OUTBOX as MAX_OUTBOX_PER_TASK,
  MAX_TRACKED_TASKS,
} from "../packages/core/src/state-bounds.ts";
import { MAX_NAME_CHARS } from "../packages/core/src/state-bounds.ts";
import type { DesktopUpdates } from "../packages/core/src/desktop-updates.ts";
import { test } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settle,
  showList,
  SIZES,
  THEMES,
} from "./fixture.ts";

for (const size of SIZES.filter((s) => s.name === "1440" || s.phone)) {
  test.describe(size.name, () => {
    test.use(contextFor(size, "light"));
    for (const state of [
      "ready",
      "inspecting",
      "unsigned",
      "confirmation",
      "preparing",
      "handing-off",
      "handed-to-system",
      "handoff-unconfirmed",
      "installer-failed",
      "target-running",
      "unreadable",
      "old-version-running",
      "unconfirmed",
    ]) {
      test(`F-231 F-030: Restart ${state} fits ${size.name}`, async ({ page }) => {
        const after = [
          "target-running",
          "old-version-running",
          "unconfirmed",
          "unreadable",
        ].includes(state);
        await openFixture(
          page,
          `scene=main&updates=${after ? "not-checked&after=" + state : state === "confirmation" ? "ready" : state}`,
          "light",
        );
        // Restarting, one pane is all the bots going on: Settings opens over it.
        if (size.phone && (state === "preparing" || state === "handing-off"))
          await expect(page.getByTestId("restarting")).toBeVisible();
        else await showList(page);
        // Ready restarts from the title bar and Restarting can't be pressed, so Settings opens Updates.
        await page.keyboard.press("ControlOrMeta+,");
        await page.getByRole("button", { name: "Updates", exact: true }).click();
        if (state === "confirmation")
          await page.getByRole("button", { name: "Restart to Update", exact: true }).click();
        const panel =
          state === "confirmation" ? page.getByRole("alertdialog") : page.getByTestId("settings");
        await expect(panel).toBeVisible();
        // No row of the page under the pointer the clicks left behind.
        await settle(page);
        expect(
          await panel.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth &&
              [...el.querySelectorAll("p,dd,small")].every(
                (row) => row.scrollWidth <= row.clientWidth + 1,
              ),
          ),
        ).toBe(true);
        await picture(panel, `restart-${state}-${size.name}.png`);
      });
    }

    test(`#6315: an update that didn't take says that the record of the quit couldn't be read, ${size.name}`, async ({
      page,
    }) => {
      await openFixture(
        page,
        "scene=main&updates=not-checked&after=old-version-running&quit=not-read",
        "light",
      );
      await showList(page);
      await page.keyboard.press("ControlOrMeta+,");
      await page.getByRole("button", { name: "Updates", exact: true }).click();
      await expect(page.getByRole("group", { name: "Update status" })).toContainText(
        "Clawtrate couldn't read whether the app finished quitting for the update. Check for updates to try again.",
      );
      await settle(page);
      await picture(page.getByTestId("settings"), `restart-quit-not-read-${size.name}.png`);
    });
  });
}

test("#531: Escape on Restart to update? goes back to Restart to Update while the bots' work redraws Settings, never to Update engine", async ({
  page,
}) => {
  await openFixture(page, "scene=main&engine=on&updates=ready&engineupdate=ready");
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Updates", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Update Clawtrate on Devbox", exact: true }),
  ).toBeVisible();
  const restart = page.getByRole("button", { name: "Restart to Update", exact: true });
  await restart.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alertdialog")).toBeVisible();
  // The state changes in the same task as Escape closes it, so Settings draws again with the close.
  await page.getByRole("alertdialog").evaluate((dialog) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState: (update: (s: ClawtrateState) => ClawtrateState) => void };
    };
    dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
    clawtrateFixture.setState((state) => ({ ...state }));
  });
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await settle(page);
  await expect(restart).toBeFocused();
});

test("#8026: after a download check fails, check again and get a fresh Download without restarting", async ({
  page,
}) => {
  await openFixture(page, "scene=main&updates=inspection-failed&signed=1", "dark");
  await showList(page);
  await page.getByRole("button", { name: "Open Updates" }).click();
  const panel = page.getByTestId("settings");
  await expect(panel.getByRole("button", { name: "Restart to Update", exact: true })).toHaveCount(
    0,
  );
  await panel.getByRole("button", { name: "Check for updates", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Download", exact: true })).toBeEnabled();
  await expect(panel.getByRole("button", { name: "Copy details" })).toHaveCount(0);
});

// A failed inspection's plain reason and its "Copy details" control, in both themes.
for (const size of SIZES.filter((s) => s.name === "1440" || s.phone))
  for (const theme of THEMES)
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      test(`F-231: Restart inspection-failed says why at ${size.name} ${theme}`, async ({
        page,
      }) => {
        await openFixture(page, "scene=main&updates=inspection-failed", theme);
        await showList(page);
        await page.getByRole("button", { name: "Open Updates" }).click();
        const panel = page.getByTestId("settings");
        await expect(panel).toContainText(
          "The update checker stopped while checking this app's signature: it couldn't read a signature.",
        );
        await expect(panel.getByRole("button", { name: "Copy details" })).toBeVisible();
        await settle(page);
        expect(
          await panel.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth &&
              [...el.querySelectorAll("p,dd,small")].every(
                (row) => row.scrollWidth <= row.clientWidth + 1,
              ),
          ),
        ).toBe(true);
        await picture(panel, `restart-inspection-failed-${size.name}-${theme}.png`);
      });
    });

for (const [scene, warning] of [
  [
    "stopped-not-sent",
    "1 message to Otto hasn't been sent yet. Restarting discards it: it isn't kept as a draft. Runs on the gateway keep going.",
  ],
  [
    "send-unknown",
    "1 message to Otto was sent to the gateway and isn't confirmed yet. Restarting stops following it. The gateway may still have it.",
  ],
] as const) {
  test(`F-231: confirmation describes the outbox in ${scene}`, async ({ page }) => {
    await openFixture(page, `gateway=on&scene=${scene}&${OTTO_DISK}&updates=ready`, "light");
    // Restart in the title bar's panel asks first while a message waits.
    await page.getByRole("button", { name: /^Restart to Update/ }).click();
    await page
      .locator(":popover-open")
      .getByRole("button", { name: "Restart", exact: true })
      .click();
    await expect(page.getByRole("alertdialog")).toContainText(warning);
  });
}

test("F-231: Restart asks first while a file waits in the composer, and not once it is gone", async ({
  page,
}) => {
  await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed&updates=ready`, "dark");
  await page
    .locator('.composer input[type="file"]')
    .setInputFiles([{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") }]);
  await expect(page.locator(".attachments .chip")).toHaveCount(1);
  const restart = async () => {
    await page.getByRole("button", { name: /^Restart to Update/ }).click();
    await page
      .locator(":popover-open")
      .getByRole("button", { name: "Restart", exact: true })
      .click();
  };
  await restart();
  const ask = page.getByRole("alertdialog", { name: "Restart to update?" });
  await expect(ask).toContainText(
    "1 file added to a message hasn't been sent yet. Restarting discards it.",
  );
  await ask.getByRole("button", { name: "Cancel" }).click();
  await page.locator(".attachments .chip").getByRole("button").last().click();
  await expect(page.locator(".attachments .chip")).toHaveCount(0);
  await restart();
  await expect(ask).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Restarting…/ })).toBeVisible();
});

test("F-231: downloading an offered update enables restart for that version", async ({ page }) => {
  await openFixture(page, "scene=main&updates=offered", "light");
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Updates", exact: true }).click();
  await page.getByRole("button", { name: "Download", exact: true }).click();
  const restart = page.getByRole("button", { name: "Restart to Update", exact: true });
  await expect(restart).toBeVisible();
  await restart.click();
  const confirmation = page.getByRole("alertdialog");
  await expect(confirmation).toContainText("installs version 0.2.0 and opens again");
  await confirmation.getByRole("button", { name: "Restart", exact: true }).click();
  await expect(page.getByRole("group", { name: "Update status" })).toContainText(
    "Preparing Clawtrate 0.2.0 for restart",
  );
});

test("F-231: a retired offer closes its confirmation without restarting", async ({ page }) => {
  await openFixture(page, "scene=main&updates=ready", "light");
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Updates", exact: true }).click();
  await page.getByRole("button", { name: "Restart to Update", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.evaluate(() => {
    const host = window as unknown as {
      clawtrateFixture: { desktopUpdates: DesktopUpdates };
    };
    return host.clawtrateFixture.desktopUpdates.chooseTrack("nightly");
  });
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Restart to Update/ })).toHaveCount(0);
  const result = page.getByRole("group", { name: "Update status" });
  await expect(result).toContainText("Not checked yet.");
  await expect(result).toBeFocused();
});

for (const size of SIZES.filter((s) => s.name === "1440" || s.phone))
  for (const height of [720, 820]) {
    test.describe(`${size.name} × ${height}`, () => {
      test.use(contextFor({ ...size, height }, "light"));
      test("F-231: a full outbox keeps the restart terms and both buttons in view", async ({
        page,
      }) => {
        await openFixture(
          page,
          `gateway=on&scene=stopped-not-sent&${OTTO_DISK}&updates=ready`,
          "light",
        );
        await showList(page);
        await page.evaluate(
          ({ tasks, messages }) => {
            const fixture = (
              window as unknown as {
                clawtrateFixture: {
                  setState: (change: (s: ClawtrateState) => ClawtrateState) => void;
                };
              }
            ).clawtrateFixture;
            fixture.setState((s) => {
              const task = s.tasksByBot.otto!.find((t) => t.key === "agent:otto:disk-space")!;
              const transcript = s.transcripts[task.key]!;
              const all = Array.from({ length: tasks }, (_, i) => ({ ...task, key: task.key + i }));
              return {
                ...s,
                tasksByBot: { ...s.tasksByBot, otto: all },
                transcripts: Object.fromEntries(
                  all.map((t) => [
                    t.key,
                    {
                      ...transcript,
                      outbox: Array.from({ length: messages }, (_, i) => ({
                        ...transcript.outbox[0]!,
                        id: t.key + "-" + i,
                        status: i % 2 ? "unknown" : "not-sent",
                        leftAt: i % 2 ? 1 : null,
                      })),
                    },
                  ]),
                ),
              };
            });
          },
          { tasks: MAX_TRACKED_TASKS, messages: MAX_OUTBOX_PER_TASK },
        );
        await page.getByRole("button", { name: /^Restart to Update/ }).click();
        await page
          .locator(":popover-open")
          .getByRole("button", { name: "Restart", exact: true })
          .click();
        const dialog = page.getByRole("alertdialog");
        const count = (MAX_TRACKED_TASKS * MAX_OUTBOX_PER_TASK) / 2;
        const description = dialog.locator("#b-confirm-details");
        await expect(description).toHaveText(
          new RegExp(
            `^${count} messages .*Runs on the gateway keep going\\. ${count} messages .*The gateway may still have them\\.$`,
          ),
        );
        await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
        const fixed = () =>
          dialog.evaluate((el) => {
            const card = el.getBoundingClientRect();
            return [
              el.querySelector("h2")!,
              el.querySelector("#b-confirm-text")!,
              ...el.querySelectorAll("button"),
            ].map((item) => {
              const rect = item.getBoundingClientRect();
              return (
                rect.top >= Math.max(card.top, 0) &&
                rect.bottom <= Math.min(innerHeight, card.bottom) &&
                el.scrollTop === 0
              );
            });
          });
        expect(await fixed()).toEqual([true, true, true, true]);
        await picture(dialog, `restart-full-outbox-${size.name}-${height}.png`);
        await page.evaluate((length) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { setState: (update: (s: ClawtrateState) => ClawtrateState) => void };
          };
          clawtrateFixture.setState((s) => ({
            ...s,
            bots: s.bots.map((bot) =>
              bot.id === "otto" ? { ...bot, name: "W".repeat(length) } : bot,
            ),
          }));
        }, MAX_NAME_CHARS);
        await expect(description).toContainText("W".repeat(MAX_NAME_CHARS));
        expect(
          await description.evaluate((el) => {
            el.scrollTop = el.scrollHeight;
            return el.scrollTop > 0 && el.scrollWidth <= el.clientWidth;
          }),
        ).toBe(true);
        expect(await fixed()).toEqual([true, true, true, true]);
      });
    });
  }
