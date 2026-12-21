// Settings › Computers with several computers, each its own entry: two machines added over SSH and
// one computer added with a setup code; adding a second machine beside the first; and removing one,
// which leaves the others and says which went. The host is the desktop app; the machine commands are
// the test's, answered as the host would. Every name is made up.
import { test, type Page } from "@playwright/test";
import type {
  BotHome,
  BridgeCommand,
  ClawtrateState,
  KeptMachineEntry,
  MachineRun,
} from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
  type Theme,
} from "./fixture.ts";

type Fixture = {
  clawtrateFixture: {
    getState(): ClawtrateState;
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
    invoke(command: BridgeCommand): Promise<unknown>;
    send(command: BridgeCommand): Promise<void>;
  };
  machineCalls: BridgeCommand[];
};

/** The machines over SSH the host keeps, by name: each its own entry, none in use. */
const MACHINES = ["homelab", "mac-mini"];

/**
 * This Mac's engine with `machines` kept over SSH and one computer added with a setup code, and the
 * machine commands answered here as the host would: Remove takes away that machine alone, and Add
 * starts a run for the name given.
 */
async function open(page: Page, theme: Theme, machines: string[]) {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on&access=admin`, theme);
  await page.evaluate((machines) => {
    const host = window as unknown as Fixture;
    const fixture = host.clawtrateFixture;
    host.machineCalls = [];
    const state = fixture.getState();
    const here: BotHome = {
      id: "home-here",
      name: "This Mac",
      kind: "here",
      current: true,
      connected: true,
      gatewayId: state.connection.gatewayId,
      bots: state.bots,
      tasksByBot: state.tasksByBot,
    };
    const away = (id: string, name: string, kind: "ssh" | "code"): BotHome => ({
      id,
      name,
      kind,
      current: false,
      connected: true,
      gatewayId: `${id}-engine`,
      bots: [],
      tasksByBot: {},
    });
    const entry = (name: string): KeptMachineEntry => ({
      id: `home-${name}`,
      target: name,
      name,
      current: false,
      revoked: false,
      removal: null,
    });
    /** The host's state with `names` kept over SSH, and `run` as its latest run. */
    const kept = (current: ClawtrateState, names: string[], run: MachineRun | null) => {
      const list = names.map(entry);
      const homes = (current.botHomes ?? [here, away("home-studio", "studio", "code")]).filter(
        (home) => home.kind !== "ssh",
      );
      return {
        ...current,
        botHomes: [...homes, ...names.map((name) => away(`home-${name}`, name, "ssh"))],
        connection: {
          ...current.connection,
          machine: { kept: list[0] ?? null, ...(list.length ? { list } : {}), run },
        },
      };
    };
    let names = machines;
    fixture.setState((current) => ({
      ...kept(current, names, null),
      botHomeId: here.id,
      connection: { ...kept(current, names, null).connection, engine: true, computer: "This Mac" },
    }));
    const { invoke, send } = fixture;
    fixture.invoke = async (command) => {
      if (command.type === "machinesFound") return [];
      if (command.type !== "machineRemove") return invoke(command);
      host.machineCalls.push(command);
      names = names.filter((name) => `home-${name}` !== command.homeId);
      fixture.setState((current) => kept(current, names, null));
      return { state: "removed", lingering: null, lingerOffCommand: null };
    };
    fixture.send = async (command) => {
      if (command.type !== "machineAdd") return send(command);
      host.machineCalls.push(command);
      const run: MachineRun = {
        name: command.name,
        step: "installing",
        status: "running",
        results: {},
      };
      fixture.setState((current) => kept(current, names, run));
    };
    // The run the test lets finish: the machine is kept beside the others.
    (window as unknown as { finish(name: string): void }).finish = (name) => {
      names = [...names, name];
      const run: MachineRun = { name, step: "connect", status: "done", results: {} };
      fixture.setState((current) => kept(current, names, run));
    };
  }, machines);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Computers/ })
    .first()
    .click();
  await expect(settings.getByRole("heading", { name: "Computers" })).toBeVisible();
  return settings;
}

const calls = (page: Page) => page.evaluate(() => (window as unknown as Fixture).machineCalls);

for (const theme of ["dark", "light"] as const) {
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
    const name = (scene: string) => `several-computers-${scene}-${theme}-${size.name}.png`;

    test.describe(`Settings › Computers with several, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("#3872: two machines over SSH and one by setup code, each its own row", async ({
        page,
      }) => {
        const settings = await open(page, theme, MACHINES);
        const list = settings.getByTestId("machines");
        await expect(list.locator('[data-machine="ssh"]')).toHaveCount(2);
        await expect(list.locator('[data-machine="code"]')).toHaveCount(1);
        await expect(list.locator('[data-machine="here"]')).toHaveCount(1);
        for (const machine of [...MACHINES, "studio"])
          await expect(
            list.getByRole("button", { name: `Switch to ${machine}`, exact: true }),
          ).toBeVisible();
        await picture(page, name("list"));
      });

      test("#3872: adding a second machine keeps the first", async ({ page }) => {
        const settings = await open(page, theme, ["homelab"]);
        const list = settings.getByTestId("machines");
        await expect(list.locator('[data-machine="ssh"]')).toHaveCount(1);
        await list.getByRole("button", { name: /^Add a computer/ }).click();
        const sheet = page.getByTestId("add-machine");
        await expect(sheet.getByRole("heading", { name: "Add a computer" })).toBeVisible();
        await sheet.getByRole("textbox").fill("mac-mini");
        await sheet.getByRole("button", { name: "Add", exact: true }).click();
        await expect(page.getByText("Installing Clawtrate on mac-mini…")).toBeVisible();
        expect(await calls(page)).toEqual([{ type: "machineAdd", name: "mac-mini" }]);
        await picture(page, name("adding"));
        await page.evaluate(() =>
          (window as unknown as { finish(name: string): void }).finish("mac-mini"),
        );
        // A run that is done closes Add by itself: the list shows both.
        await expect(page.getByTestId("machine-run")).toHaveCount(0);
        await expect(list.locator('[data-machine="ssh"]')).toHaveCount(2);
        await expect(
          list.getByRole("button", { name: "Switch to homelab", exact: true }),
        ).toBeVisible();
        await expect(
          list.getByRole("button", { name: "Switch to mac-mini", exact: true }),
        ).toBeVisible();
        await picture(page, name("added"));
      });

      test("#3872: removing one leaves the others and says which went", async ({ page }) => {
        const settings = await open(page, theme, MACHINES);
        const list = settings.getByTestId("machines");
        await list.locator('[data-machine="ssh"] .mh-open').first().click();
        await expect(settings.getByTestId("machine-page")).toBeVisible();
        await settings.getByRole("button", { name: /^Remove Clawtrate from homelab/ }).click();
        const sheet = page.getByTestId("machine-remove");
        await sheet.getByRole("button", { name: "Remove", exact: true }).click();
        await expect(settings.getByTestId("machine-removed")).toHaveText(
          "Removed Clawtrate from homelab. Your bots and their files stay there.",
        );
        expect(await calls(page)).toEqual([{ type: "machineRemove", homeId: "home-homelab" }]);
        await expect(list.locator('[data-machine="ssh"]')).toHaveCount(1);
        await expect(
          list.getByRole("button", { name: "Switch to mac-mini", exact: true }),
        ).toBeVisible();
        await expect(
          list.getByRole("button", { name: "Switch to studio", exact: true }),
        ).toBeVisible();
        await picture(page, name("removed"));
      });

      test("#3872: Add a computer while a setup runs opens that setup, and starts no other", async ({
        page,
      }) => {
        const settings = await open(page, theme, ["homelab"]);
        const list = settings.getByTestId("machines");
        await list.getByRole("button", { name: /^Add a computer/ }).click();
        const sheet = page.getByTestId("add-machine");
        await sheet.getByRole("textbox").fill("mac-mini");
        await sheet.getByRole("button", { name: "Add", exact: true }).click();
        const running = page.getByTestId("machine-run");
        await expect(running.getByText("Installing Clawtrate on mac-mini…")).toBeVisible();
        await running.getByRole("button", { name: "Back" }).click();
        await expect(running).toHaveCount(0);
        await list.getByRole("button", { name: /^Add a computer/ }).click();
        await expect(running.getByText("Installing Clawtrate on mac-mini…")).toBeVisible();
        await expect(page.getByTestId("add-machine")).toHaveCount(0);
        expect(await calls(page)).toEqual([{ type: "machineAdd", name: "mac-mini" }]);
      });
    });
  }

  // Two names that start alike, at phone width: each reads whole, its state in its grey line.
  test.describe(`Settings › Computers, names that start alike, ${theme}, at phone`, () => {
    const phone = SIZES.find((size) => size.name === "phone")!;
    test.use(contextFor(phone, theme));

    test("#3872: mac-mini and mac-studio read apart at 390", async ({ page }) => {
      const settings = await open(page, theme, ["mac-mini", "mac-studio"]);
      const list = settings.getByTestId("machines");
      for (const machine of ["mac-mini", "mac-studio"]) {
        const row = list.locator('[data-machine="ssh"]').filter({ hasText: machine });
        const title = row.locator(".settings-card-title");
        await expect(title).toHaveText(machine);
        // Whole on screen: nothing of it cut.
        expect(await title.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
        await expect(row.locator("small")).toHaveText("Over SSH · Connected");
        await expect(row.locator(".mh-end")).toBeHidden();
      }
      await picture(page, `several-computers-alike-${theme}-phone.png`);
    });
  });
}
