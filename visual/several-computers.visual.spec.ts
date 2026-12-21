// Settings › Computers with several computers, each its own entry: two machines added over SSH and
// one computer added with a setup code; adding a second machine beside the first; and removing one,
// which leaves the others and says which went. The host is the desktop app; the machine commands are
// the test's, answered as the host would. Every name is made up.
import { test, type Locator, type Page } from "@playwright/test";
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
      // Recovery presses are only recorded: the test sets what the host would say after.
      if (
        command.type === "machineConnectAgain" ||
        command.type === "retryBotHome" ||
        command.type === "machineVerify"
      ) {
        host.machineCalls.push(command);
        return;
      }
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
  return openComputers(page);
}

/** Settings › Computers, opened from the window. */
async function openComputers(page: Page) {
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

/**
 * The session `box` had there ended, as the host says it: in use (`current`) or not. `checking`:
 * meanwhile Tailscale holds a try of `mini`'s for its check, said on mini's own entry.
 */
async function endBox(page: Page, { current, checking }: { current: boolean; checking: boolean }) {
  await page.evaluate(
    ({ current, checking }) => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      fixture.setState((state) => {
        const machine = state.connection.machine!;
        const check = { state: "waiting" as const, name: "mini", key: 42 };
        const list = machine.list!.map((each) =>
          each.target === "box"
            ? { ...each, revoked: true, current }
            : checking && each.target === "mini"
              ? { ...each, check }
              : each,
        );
        return {
          ...state,
          ...(current ? { botHomeId: "home-box" } : {}),
          botHomes: state.botHomes!.map((home) =>
            home.id === "home-box"
              ? { ...home, connected: false, current }
              : { ...home, ...(current && { current: false }) },
          ),
          connection: {
            ...state.connection,
            ...(current && {
              status: "error" as const,
              error: { code: "DEVICE_SESSION_ENDED", message: "", hint: null },
              computer: "box",
              otherComputer: { name: "box", host: "box", current: true, here: "This Mac" },
            }),
            machine: { ...machine, kept: list[0]!, list, ...(checking && { check }) },
          },
        };
      });
    },
    { current, checking },
  );
}

/** The computer by setup code, `studio`, in use, with its session there ended. */
async function endStudio(page: Page) {
  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      botHomeId: "home-studio",
      botHomes: state.botHomes!.map((home) => ({
        ...home,
        current: home.id === "home-studio",
        ...(home.id === "home-studio" && { connected: false }),
      })),
      connection: {
        ...state.connection,
        status: "error" as const,
        error: { code: "DEVICE_SESSION_ENDED", message: "", hint: null },
        computer: "studio",
        otherComputer: {
          name: "studio",
          host: "studio.example.net",
          current: true,
          here: "This Mac",
        },
      },
    }));
  });
}

/** The machine row for `name` in Computers: its title starts with the name. */
const row = (settings: Locator, name: string) =>
  settings
    .getByTestId("machines")
    .locator(".mh-row")
    .filter({
      has: settings.page().locator(".settings-card-title", { hasText: new RegExp(`^${name}`) }),
    });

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

    test("#3973 rule 8: two long names both show their last characters at 390", async ({
      page,
    }) => {
      const prefix = "render-farm-north-america-macos-runner-0";
      const settings = await open(page, theme, [prefix + "1", prefix + "2"]);
      const titles = settings
        .getByTestId("machines")
        .locator('[data-machine="ssh"] .settings-card-title');
      const ends = await titles.evaluateAll((nodes) =>
        nodes.map((title) => {
          const text = title.firstChild!;
          const last = document.createRange();
          last.setStart(text, text.textContent!.length - 1);
          last.setEnd(text, text.textContent!.length);
          const end = last.getBoundingClientRect();
          const box = title.getBoundingClientRect();
          return {
            fits: end.right <= box.right + 0.5 && end.bottom <= box.bottom + 0.5,
            end: [end.right, end.bottom].map(Math.round),
            box: [box.width, box.height, box.right, box.bottom].map(Math.round),
          };
        }),
      );
      expect(
        ends.map((each) => each.fits),
        JSON.stringify(ends),
      ).toEqual([true, true]);
      await picture(page, `several-computers-long-names-${theme}-phone.png`);
    });

    test("#3973 rule 5: a machine over SSH whose session ended, not in use, offers Connect again", async ({
      page,
    }) => {
      const settings = await open(page, theme, ["box", "mini"]);
      await endBox(page, { current: false, checking: false });
      const box = row(settings, "box");
      await expect(box).toContainText("Not connected");
      await expect(box.getByRole("button", { name: /^(Retry|Switch)/ })).toHaveCount(0);
      await box.locator(".mh-open").click();
      const detail = settings.getByTestId("machine-page");
      await expect(detail.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
      const again = detail.getByRole("button", { name: "Connect again", exact: true });
      await expect(again).toBeVisible();
      await picture(page, `several-computers-ended-ssh-${theme}-phone.png`);
      await again.click();
      expect(await calls(page)).toEqual([{ type: "machineConnectAgain", homeId: "home-box" }]);
    });

    test("#3973 rule 5: a computer by setup code whose session ended asks for a fresh code", async ({
      page,
    }) => {
      await open(page, theme, ["mini"]);
      // In use now: the window goes to it, so Computers is opened again.
      await endStudio(page);
      const heading = settingsPage(page).getByRole("heading", { name: "Computers" });
      const settings = (await heading.isVisible()) ? settingsPage(page) : await openComputers(page);
      await row(settings, "studio").locator(".mh-open").click();
      const detail = settings.getByTestId("machine-page");
      await expect(detail.getByTestId("other-ended")).toContainText(
        "This Mac is no longer connected to studio",
      );
      await expect(detail.getByRole("button", { name: "Paste a setup code" })).toBeVisible();
      await expect(detail.getByRole("button", { name: "Connect again" })).toHaveCount(0);
      await picture(page, `several-computers-ended-code-${theme}-phone.png`);
    });

    test("#3973 rule 4: another machine's Tailscale check leaves this one's Connect again", async ({
      page,
    }) => {
      await open(page, theme, ["box", "mini"]);
      // box in use, its session ended, while mini's try waits for Tailscale's check.
      await endBox(page, { current: true, checking: true });
      const prompt = page.getByTestId("tailscale-check");
      const title = prompt.getByRole("heading", { name: "Verify access to mini" });
      await expect(title).toBeVisible();
      await prompt.getByRole("button", { name: "Later" }).click();
      await expect(title).toBeHidden();
      const settings = await openComputers(page);
      await row(settings, "box").locator(".mh-open").click();
      const detail = settings.getByTestId("machine-page");
      await expect(detail.getByRole("button", { name: "Verify", exact: true })).toHaveCount(0);
      await detail.getByRole("button", { name: "Connect again", exact: true }).click();
      expect(await calls(page)).toEqual([{ type: "machineConnectAgain", homeId: "home-box" }]);
    });
  });
}

// Recovery shows only what is a computer's own, and Remove says what ran: at phone width, dark.
test.describe("Settings › Computers, each computer's own recovery, dark, at phone", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.name === "phone")!,
      "dark",
    ),
  );

  test("#3973: a revoked code entry keeps Paste a setup code during an SSH check", async ({
    page,
  }) => {
    await open(page, "dark", ["mini"]);
    await endStudio(page);
    await page.evaluate(() => {
      const host = (window as unknown as Fixture).clawtrateFixture;
      const check = { state: "waiting" as const, name: "mini", key: 54 };
      host.setState((state) => {
        const machine = state.connection.machine!;
        return {
          ...state,
          connection: {
            ...state.connection,
            machine: {
              ...machine,
              check,
              list: machine.list!.map((entry) => ({ ...entry, check })),
            },
          },
        };
      });
    });
    await page.getByTestId("tailscale-check").getByRole("button", { name: "Later" }).click();
    const heading = settingsPage(page).getByRole("heading", { name: "Computers" });
    const settings = (await heading.isVisible()) ? settingsPage(page) : await openComputers(page);
    await row(settings, "studio").locator(".mh-open").click();
    const ended = settings.getByTestId("machine-page").getByTestId("other-ended");
    await expect(ended).toContainText("This Mac is no longer connected to studio");
    expect(await ended.getByRole("button").allTextContents()).toEqual(["Paste a setup code"]);
  });

  test("#3973: keyboard Verify on a revoked computer opens its own check", async ({ page }) => {
    const settings = await open(page, "dark", ["box", "mini"]);
    await endBox(page, { current: false, checking: true });
    await page.evaluate(() => {
      const host = (window as unknown as Fixture).clawtrateFixture;
      host.setState((state) => {
        const machine = state.connection.machine!;
        const list = machine.list!.map((entry) =>
          entry.target === "box"
            ? { ...entry, check: { state: "waiting" as const, name: "box", key: 54 } }
            : { ...entry, current: true },
        );
        return {
          ...state,
          botHomeId: "home-mini",
          botHomes: state.botHomes!.map((home) => ({
            ...home,
            current: home.id === "home-mini",
            ...(home.id === "home-mini" && { connected: false }),
          })),
          connection: {
            ...state.connection,
            status: "reconnecting",
            otherComputer: { name: "mini", host: "mini", current: true, here: "This Mac" },
            machine: { ...machine, kept: list[1]!, list },
          },
        };
      });
    });
    const prompt = page.getByTestId("tailscale-check");
    await prompt.getByRole("button", { name: "Later" }).click();
    const list = (await settings.getByRole("heading", { name: "Computers" }).isVisible())
      ? settings
      : await openComputers(page);
    await row(list, "box").locator(".mh-open").focus();
    await page.keyboard.press("Enter");
    const verify = list
      .getByTestId("machine-page")
      .getByRole("button", { name: "Verify", exact: true });
    await expect(verify).toBeVisible();
    await verify.focus();
    await page.keyboard.press("Enter");
    await expect(prompt.getByRole("heading")).toHaveText("Verify access to box");
    await prompt.getByRole("button", { name: "Verify with Tailscale" }).click();
    expect(await calls(page)).toContainEqual({ type: "machineVerify", homeId: "home-box" });
  });

  test("#3973: a stale Remove says the entry is gone without claiming a remote state", async ({
    page,
  }) => {
    const settings = await open(page, "dark", ["box", "mini"]);
    await page.evaluate(() => {
      const host = (window as unknown as Fixture).clawtrateFixture;
      const invoke = host.invoke;
      host.invoke = (command) =>
        command.type === "machineRemove"
          ? Promise.resolve({ state: "not-found" })
          : invoke(command);
    });
    await row(settings, "box").locator(".mh-open").click();
    await settings.getByRole("button", { name: /^Remove Clawtrate from box/ }).click();
    const sheet = page.getByTestId("machine-remove");
    await sheet.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(sheet.getByRole("alert")).toHaveText("box isn't on this list anymore.");
    await expect(sheet.getByRole("button", { name: "Try again" })).toHaveCount(0);
  });

  test("#3973: a forget whose save fails keeps the computer and says so", async ({ page }) => {
    const settings = await open(page, "dark", ["box"]);
    await page.evaluate(() => {
      const host = (window as unknown as Fixture).clawtrateFixture;
      const invoke = host.invoke;
      host.invoke = (command) =>
        command.type === "otherComputerForget"
          ? Promise.resolve({ state: "save-failed" })
          : invoke(command);
    });
    await row(settings, "studio").locator(".mh-open").click();
    await settings.getByRole("button", { name: /^Remove studio from/ }).click();
    const sheet = page.getByTestId("machine-remove");
    await sheet.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(sheet.getByRole("alert")).toHaveText(
      "Couldn't update the list of computers. studio is still on it.",
    );
    await expect(settings.getByTestId("machine-removed")).toHaveCount(0);
  });

  test("#3973: Add a computer reopens a setup-code pairing that is still in flight", async ({
    page,
  }) => {
    const settings = await open(page, "dark", ["mini"]);
    await page.evaluate(() => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      const invoke = fixture.invoke;
      fixture.invoke = (command) => {
        if (command.type === "otherComputerRead")
          return Promise.resolve({ kind: "read", host: "studio.example.test", here: false });
        if (command.type === "otherComputerConnect") {
          (window as unknown as Fixture).machineCalls.push(command);
          return new Promise(() => {});
        }
        return invoke(command);
      };
    });
    const add = settings.getByRole("button", { name: /^Add a computer/ });
    await add.click();
    await page
      .getByTestId("add-machine")
      .getByRole("button", { name: /setup code/i })
      .click();
    const code = page.getByTestId("other-computer");
    await code.getByRole("textbox", { name: "Setup code" }).fill("test-setup-code");
    await code.getByRole("textbox", { name: "Setup code" }).press("Enter");
    await expect
      .poll(() => calls(page))
      .toContainEqual({ type: "otherComputerConnect", text: "test-setup-code" });
    await code.getByRole("button", { name: "Close" }).click();
    await page.getByTestId("add-machine").getByRole("button", { name: "Close" }).click();
    await add.click();
    await expect(code).toBeVisible();
    await expect(code.getByRole("textbox", { name: "Setup code" })).toHaveValue("test-setup-code");
    expect((await calls(page)).filter((call) => call.type === "otherComputerConnect")).toHaveLength(
      1,
    );
  });

  test("#3973: a connected SSH computer past the metadata cap uses plain connection words", async ({
    page,
  }) => {
    const names = Array.from({ length: 66 }, (_, i) => `box-${String(i + 1).padStart(2, "0")}`);
    const settings = await open(page, "dark", names);
    await page.evaluate(() => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      fixture.setState((state) => {
        const machine = state.connection.machine!;
        return {
          ...state,
          connection: {
            ...state.connection,
            machine: { ...machine, list: machine.list!.slice(-64) },
          },
        };
      });
    });
    await row(settings, "box-01").locator(".mh-open").click();
    await expect(settings.getByTestId("machine-page").getByTestId("machine-state")).toHaveText(
      "Connected",
    );
  });
});
