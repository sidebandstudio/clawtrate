// What the specs of Apps (#6634) share. The fixture's apps are apps/desktop/src/fixture/app-lists.ts.
import type { Page } from "@playwright/test";
import type { ClawtrateBridge, ClawtrateState } from "../packages/core/src/index.ts";

export const view = (page: Page) => page.getByTestId("apps-view");
export const rail = (page: Page) => page.locator(".rail-apps");
export const surface = (page: Page) => page.getByTestId("app-surface");
export const edit = (page: Page) => page.getByTestId("app-edit");
export const composer = (page: Page) => page.locator(".composer-input");

export const setState = (page: Page, change: (state: ClawtrateState) => ClawtrateState) =>
  page.evaluate((source) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: unknown): void };
    };
    clawtrateFixture.setState(new Function(`return (${source})`)());
  }, change.toString());
export const sent = (page: Page, type: string) =>
  page.evaluate(
    (type) =>
      (
        window as unknown as { clawtrateFixture: ClawtrateBridge & { sent: { type: string }[] } }
      ).clawtrateFixture.sent.filter((command) => command.type === type),
    type,
  );
