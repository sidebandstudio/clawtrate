import { expect, test } from "@playwright/test";
import { defaultApprovalInstructions, type ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, openFixture, OTTO_DISK, pictureOnly, settingsPage, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;

test.use(contextFor(WIDE, "light"));

for (const size of SIZES.filter((size) => size.name === "1440" || size.phone)) {
  test.describe(`OpenClaw profiles at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-002: the desktop step-up shows the approval note with profile help", async ({
      page,
    }) => {
      await openFixture(page, `gateway=on&scene=main&${OTTO_DISK}&panel=closed`, "dark");
      await page.evaluate(
        (approval) => {
          const fixture = (
            window as unknown as {
              clawtrateFixture: {
                setState(change: (state: ClawtrateState) => ClawtrateState): void;
              };
            }
          ).clawtrateFixture;
          fixture.setState((state) => ({
            ...state,
            connection: {
              ...state.connection,
              canOperate: false,
              upgrade: {
                ...state.connection.upgrade,
                status: "pending",
                requestId: "fixture-0001",
                approveCommand: approval.command,
                approveNote: approval.note,
              },
            },
          }));
        },
        defaultApprovalInstructions("ws://192.0.2.10:18789", "fixture-0001"),
      );
      const bar = page.getByTestId("access-bar");
      await expect(bar.getByText(/open http:\/\/127\.0\.0\.1:18789/)).toBeVisible();
      await expect(bar.getByRole("button", { name: "About OpenClaw profiles" })).toBeVisible();
      await pictureOnly(page).toHaveScreenshot(`1881-step-up-dark-${size.name}.png`);
    });
  });
}

test("F-003: the app opens, read-only, as soon as the bots have loaded, before the tasks have", async ({
  page,
}) => {
  await openFixture(page, "gateway=on&scene=discovering", "light");
  await expect(page.locator("main.connect")).toBeVisible();
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: {
          setState(f: (s: { bots: unknown[]; tasksByBot: unknown }) => unknown): void;
        };
      }
    ).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      bots: [
        {
          id: "otto",
          name: "Otto",
          emoji: null,
          avatarUrl: null,
          theme: null,
          model: null,
          isDefault: true,
        },
      ],
      tasksByBot: {},
    }));
  });
  await expect(page.locator("main.connect")).toHaveCount(0);
  await expect(page.getByTestId("bot")).toHaveCount(1);
  // Its tasks are still on their way, and its name says so; the row itself is its picture and name.
  await expect(page.getByTestId("bot")).toHaveAccessibleName("Otto, loading tasks, primary bot");
  await expect(page.getByTestId("bot").locator(".bot-line")).toHaveText("Otto");
});

test("F-227: Cmd/Ctrl+, opens Settings in the window, which has a Gateway section; Escape goes back to the chats and gives focus back", async ({
  page,
}) => {
  await openFixture(page, `gateway=on&scene=main&${OTTO_DISK}`, "light");
  const opener = page.locator(".transcript");
  await opener.focus();
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = settingsPage(page);
  await expect(dialog.first()).toBeVisible();
  // It opens on Accounts, with focus on its heading.
  await expect(dialog.getByRole("heading", { level: 3 })).toHaveText("Accounts");
  await expect(dialog.getByRole("heading", { level: 3 })).toBeFocused();
  await dialog.getByRole("button", { name: "Gateway", exact: true }).click();
  await expect(dialog.getByRole("heading", { level: 3 })).toHaveText("Gateway");
  // A page in the window, not a dialog over it: the rest of the shell stays usable, and Escape
  // goes back to the chats with focus where it was.
  await expect(page.locator(".shell")).not.toHaveAttribute("inert", "");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  // It also opens from the gateway menu.
  await page
    .getByRole("button", { name: /Open the gateway menu\.$/ })
    .last()
    .click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await expect(dialog.first()).toBeVisible();
});

test("F-227: Settings opened from a field in the Work drawer gives focus back to that field on Escape", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=open&tab=files&files=many`, "light");
  const drawer = page.getByTestId("work-panel");
  await expect(drawer).toHaveAttribute("role", "dialog");
  const filter = drawer.getByRole("searchbox", { name: "Search file names and folders" });
  await filter.focus();
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = settingsPage(page);
  await expect(dialog.first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(filter).toBeFocused();
});
