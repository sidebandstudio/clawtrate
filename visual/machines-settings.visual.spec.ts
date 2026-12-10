// Settings › Machines on this Mac's engine (panel 9), a machine's page connected and unreachable
// (panel 7 on it), and a computer added with a setup code: its page. The host is the desktop app; the machine commands are the test's, answered as the
// host would. Every name and command is made up.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  SIZES,
  type Theme,
} from "./fixture.ts";

type Change = Partial<ClawtrateState["connection"]>;

/** The app on the machine added over SSH, as the host shows it. */
const onBox = (change: Change = {}): Change => ({
  computer: "homelab",
  otherComputer: { name: "homelab", host: "homelab", current: true, here: "this Mac" },
  machine: { kept: { name: "homelab", current: true, revoked: false, removal: null }, run: null },
  ...change,
});

/** The app on a computer added with a setup code. */
const onCode: Change = {
  computer: "studio",
  otherComputer: { name: "studio", host: "studio.example.net", current: true, here: "this Mac" },
};

/** This Mac's engine with `change` on its connection; Settings opens on Machines. */
async function open(page: Page, theme: Theme, change: Change = {}) {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=connected`,
    theme,
  );
  await page.evaluate((change) => {
    const host = window as unknown as {
      clawtrateFixture: {
        invoke(command: { type: string }): Promise<unknown>;
        setState(change: (state: ClawtrateState) => ClawtrateState): void;
      };
    };
    const fixture = host.clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = (command) =>
      command.type === "machinesFound" ? Promise.resolve([]) : invoke(command);
    fixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "this Mac", ...change },
    }));
  }, change);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings
    .getByRole("button", { name: /^Machines/ })
    .first()
    .click();
  await expect(settings.getByRole("heading", { name: "Machines" })).toBeVisible();
  return settings;
}

/** A machine's page, from its row. */
async function machinePage(settings: ReturnType<Page["getByRole"]>, kind: string) {
  await settings.locator(`[data-machine="${kind}"] .mh-open`).click();
  await expect(settings.getByTestId("machine-page")).toBeVisible();
}

for (const theme of ["dark", "light"] as const) {
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
    const name = (scene: string) => `machines-${scene}-${theme}-${size.name}.png`;

    test.describe(`Settings › Machines, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("This Mac only: where the bots live, Add a machine, and a phone", async ({ page }) => {
        const settings = await open(page, theme);
        const here = settings.locator('[data-machine="here"]');
        await expect(here).toContainText("This MacYour bots");
        await expect(here).toContainText("Bots here work while this Mac is on.");
        await expect(settings.getByText("Over SSH, or with a setup code")).toBeVisible();
        await expect(settings.getByText("Connect a phone to this Mac")).toBeVisible();
        await picture(page, name("here"));
      });

      test("an SSH machine where the bots live, and This Mac with Switch", async ({ page }) => {
        const settings = await open(page, theme, onBox());
        const box = settings.locator('[data-machine="ssh"]');
        await expect(box).toContainText("homelabYour bots");
        await expect(box).toContainText("Over SSH");
        await expect(box).toContainText("Connected");
        await expect(
          settings.locator('[data-machine="here"]').getByRole("button", { name: "Switch" }),
        ).toBeVisible();
        await picture(page, name("ssh"));
      });

      test("the SSH machine's page, connected", async ({ page }) => {
        const settings = await open(page, theme, onBox());
        await machinePage(settings, "ssh");
        await expect(settings.getByText("Connected · over SSH")).toBeVisible();
        await picture(page, name("ssh-page"));
      });

      test("the SSH machine's page, unreachable", async ({ page }) => {
        const settings = await open(page, theme, onBox({ status: "reconnecting" }));
        await machinePage(settings, "ssh");
        await expect(settings.getByText("Can't reach homelab", { exact: true })).toBeVisible();
        await expect(settings.getByRole("button", { name: "Try now" })).toBeVisible();
        await picture(page, name("ssh-unreachable"));
      });

      test("a computer added with a setup code: its page", async ({ page }) => {
        const settings = await open(page, theme, onCode);
        await machinePage(settings, "code");
        await expect(settings.getByText("Connected · with a setup code")).toBeVisible();
        await expect(settings.getByRole("button", { name: "Make a code" })).toBeVisible();
        await expect(settings.getByRole("button", { name: "Forget studio…" })).toBeVisible();
        await picture(page, name("code-page"));
      });
    });
  }
}
