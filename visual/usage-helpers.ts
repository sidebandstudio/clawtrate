// Settings › Usage opened on the engine, for its visual tests: the fixture as an engine's client has
// it, with two subscriptions and their limits.
import type { Page } from "@playwright/test";
import type { ClawtrateState, GatewayAccount } from "../packages/core/src/index.ts";
import { expect, NOW, openFixture, OTTO_DISK, settingsPage, SIZES, type Theme } from "./fixture.ts";

const ADMIN = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;

type Window = { label: string; usedPercent: number; resetAt: number };

/**
 * The fixture as an engine's client has it, with two subscriptions and their limits: `extra`, more
 * windows of Claude Code's.
 */
async function onEngine(page: Page, extra: Window[] = []) {
  await page.evaluate(
    ({ now, extra }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      const account = (id: string, plan: string): GatewayAccount => ({
        id,
        provider: id.split(":")[0]!,
        label: "Default",
        type: null,
        status: "ok",
        expiresAt: null,
        kind: "subscription",
        made: null,
        keptBy: null,
        logoutSupported: false,
        plan,
      });
      const hour = 3_600_000;
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, engine: true, computer: "this Mac" },
        accounts: {
          ...state.accounts,
          status: "ready",
          error: null,
          accounts: [account("codex:codex", "pro"), account("claude:claude", "max")],
        },
        usage: {
          ...state.usage!,
          limits: {
            ...state.usage!.limits,
            status: "ok",
            updatedAt: now - 5 * 60_000,
            providers: [
              {
                provider: "codex",
                account: "codex:codex",
                displayName: "Codex",
                windows: [
                  { label: "5h", usedPercent: 21, resetAt: now + 2 * hour + 19 * 60_000 },
                  { label: "Week", usedPercent: 64, resetAt: now + 68 * hour },
                ],
                error: null,
              },
              {
                provider: "claude",
                account: "claude:claude",
                displayName: "Claude Code",
                windows: [
                  { label: "5h", usedPercent: 42, resetAt: now + hour + 14 * 60_000 },
                  { label: "Week", usedPercent: 28, resetAt: now + 127 * hour },
                  ...extra,
                ],
                error: null,
              },
            ],
          },
        },
      }));
    },
    { now: NOW.getTime(), extra },
  );
}

/** Settings opened on Usage; `usage` names the fixture's answer to the engine's read. */
export async function openUsage(
  page: Page,
  theme: Theme = "dark",
  usage = "",
  extra: Window[] = [],
) {
  await openFixture(page, `${ADMIN}${usage ? `&usage=${usage}` : ""}`, theme);
  await onEngine(page, extra);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await expect(settings.first()).toBeVisible();
  const usagePage = page.getByTestId("settings-usage");
  if (!(await usagePage.isVisible()))
    await settings.getByRole("button", { name: "Usage", exact: true }).first().click();
  await expect(usagePage).toBeVisible();
  return usagePage;
}

/** The title row's heading: the page's, or a bot's own. */
export const heading = (page: Page) => page.locator("#b-section-title");
/** Tall enough for the whole page's sections. */
export const WIDE = { ...SIZES[0]!, height: 1300 };
