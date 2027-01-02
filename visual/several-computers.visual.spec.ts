// Settings › Computers with several computers, each its own entry: two machines added over SSH and
// one computer added with a setup code; adding a second machine beside the first; removing the one
// in use, which leaves the others with This Mac in use; another computer's page, and removing it;
// a setup or a removal running meanwhile; a removal whose list couldn't be written; and one for a
// computer already gone. The host is the desktop app; the machine commands are the test's, answered
// as the host would. Every name is made up.
import { test, type Locator, type Page } from "@playwright/test";
import type {
  BotHome,
  BridgeCommand,
  ClawtrateState,
  KeptMachineEntry,
  MachineResult,
  MachineRun,
} from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  holdClock,
  openFixture,
  OTTO_DISK,
  passes,
  picture,
  settingsPage,
  showList,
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
 * machine commands answered here as the host would: Remove takes away that computer alone, and Add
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
      name: "this Mac",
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
      tasksRead: true,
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
    /** This Mac in use again, as the host says it once the computer in use leaves the list. */
    const back = (current: ClawtrateState): ClawtrateState => {
      const connection = {
        ...current.connection,
        status: "connected" as const,
        error: null,
        computer: "this Mac",
      };
      delete connection.otherComputer;
      return {
        ...current,
        botHomeId: here.id,
        botHomes: current.botHomes!.map((home) => ({ ...home, current: home.kind === "here" })),
        connection,
      };
    };
    let names = machines;
    fixture.setState((current) => ({
      ...kept(current, names, null),
      botHomeId: here.id,
      connection: { ...kept(current, names, null).connection, engine: true, computer: "this Mac" },
    }));
    const { invoke, send } = fixture;
    fixture.invoke = async (command) => {
      if (command.type === "machinesFound") return [];
      // Recorded: the test sets what the host would say after.
      if (command.type === "machineConnectAgain") {
        host.machineCalls.push(command);
        return { state: command.cancel ? "stopped" : "started" };
      }
      if (command.type === "machineAdd") {
        host.machineCalls.push(command);
        const run: MachineRun = {
          name: command.name,
          step: "installing",
          status: "running",
          results: {},
        };
        fixture.setState((current) => kept(current, names, run));
        return { state: "started" };
      }
      if (command.type === "otherComputerForget") {
        host.machineCalls.push(command);
        fixture.setState((current) => ({
          ...current,
          botHomes: current.botHomes!.filter((home) => home.id !== command.homeId),
        }));
        return { state: "removed" };
      }
      if (command.type !== "machineRemove") return invoke(command);
      host.machineCalls.push(command);
      names = names.filter((name) => `home-${name}` !== command.homeId);
      fixture.setState((current) => back(kept(current, names, null)));
      return { state: "removed", lingering: null, lingerOffCommand: null };
    };
    fixture.send = async (command) => {
      // Recovery presses are only recorded: the test sets what the host would say after.
      if (command.type === "retryBotHome" || command.type === "machineVerify") {
        host.machineCalls.push(command);
        return;
      }
      return send(command);
    };
    // The run the test lets finish: the machine is kept beside the others.
    (window as unknown as { finish(name: string): void }).finish = (name) => {
      names = [...names, name];
      const run: MachineRun = { name, step: "connect", status: "done", results: {} };
      fixture.setState((current) => kept(current, names, run));
    };
    // Another window removes the machine named: it leaves the list, and This Mac is in use.
    (window as unknown as { removedElsewhere(name: string): void }).removedElsewhere = (name) => {
      names = names.filter((each) => each !== name);
      fixture.setState((current) => back(kept(current, names, null)));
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
 * meanwhile Tailscale holds a try of `mini`'s for its check.
 */
async function endBox(page: Page, { current, checking }: { current: boolean; checking: boolean }) {
  await page.evaluate(
    ({ current, checking }) => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      fixture.setState((state) => {
        const machine = state.connection.machine!;
        const check = { state: "waiting" as const, name: "mini", key: 42 };
        const list = machine.list!.map((each) =>
          each.target === "box" ? { ...each, revoked: true, current } : each,
        );
        return {
          ...state,
          ...(current ? { botHomeId: "home-box" } : {}),
          botHomes: state.botHomes!.map((home) =>
            home.id === "home-box"
              ? { ...home, connected: false, ended: true as const, current }
              : { ...home, ...(current && { current: false }) },
          ),
          connection: {
            ...state.connection,
            ...(current && {
              status: "error" as const,
              error: { code: "DEVICE_SESSION_ENDED", message: "", hint: null },
              computer: "box",
              otherComputer: { name: "box", host: "box", current: true, here: "this Mac" },
            }),
            machine: { ...machine, kept: list[0]!, list, ...(checking && { check }) },
          },
        };
      });
    },
    { current, checking },
  );
}

/** The machine over SSH named `name` in use, connected, as the host says it after a Switch. */
async function inUse(page: Page, name: string) {
  await page.evaluate((name) => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    fixture.setState((state) => {
      const machine = state.connection.machine!;
      const list = machine.list!.map((each) => ({ ...each, current: each.target === name }));
      return {
        ...state,
        botHomeId: `home-${name}`,
        botHomes: state.botHomes!.map((home) => ({ ...home, current: home.id === `home-${name}` })),
        connection: {
          ...state.connection,
          computer: name,
          otherComputer: { name, host: name, current: true, here: "this Mac" },
          machine: { ...machine, kept: list.find((each) => each.current)!, list },
        },
      };
    });
  }, name);
}

/** The computer in use, where the bots live, is away: it restarts on its update, or didn't in time. */
async function away(page: Page, how: "restarting" | "late") {
  await page.evaluate((how) => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    const engineUpdate =
      how === "restarting"
        ? ({ phase: "restarting" } as const)
        : ({ phase: "failed", reason: "not-running", asked: true } as const);
    fixture.setState((state) => ({
      ...state,
      engineUpdate,
      botHomes: state.botHomes!.map((home) =>
        home.current
          ? { ...home, connected: false, engineUpdate, bots: state.bots }
          : { ...home, bots: [], tasksByBot: {} },
      ),
      connection: { ...state.connection, status: "reconnecting" as const, retryAt: null },
    }));
  }, how);
}

/** Settings › Computers once the window has gone to the computer now in use: opened again if closed. */
async function computersAgain(page: Page) {
  const heading = settingsPage(page).getByRole("heading", { name: "Computers" });
  return (await heading.isVisible()) ? settingsPage(page) : openComputers(page);
}

/** A setup running in another window, as the host says it to this one. */
async function setUpElsewhere(page: Page) {
  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        machine: { ...state.connection.machine!, setup: { by: "another-window" } },
      },
    }));
  });
}

/** Out of Settings, to the bots and the chat. */
async function toBots(page: Page) {
  const settings = settingsPage(page);
  const back = settings.getByRole("button", { name: "Back to settings" });
  if (await back.isVisible()) await back.click();
  await settings.getByRole("button", { name: "Back to chats" }).click();
  await expect(page.getByTestId("machines")).toHaveCount(0);
  // The app gives the keyboard back a frame after Settings is gone.
  await expect(page.locator(":focus")).toHaveCount(1);
}

/**
 * The window's card for the computer in use, whose session ended: whole and in view, its one button
 * `button`, This Mac's bots still listed, and nothing that says it can't be reached or tries again.
 */
async function endedInWindow(page: Page, name: string, button: string) {
  const card = page.getByTestId("other-screen").getByTestId("other-ended");
  await expect(card).toContainText(`This Mac is no longer connected to ${name}`);
  await expect(card).toBeInViewport({ ratio: 1 });
  await expect(card.getByRole("button")).toHaveText([button]);
  await expect(page.getByRole("button", { name: /^Otto, .*This Mac$/ })).toBeInViewport();
  await expect(page.getByText(/Can't reach|offline/i).filter({ visible: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Retry/ })).toHaveCount(0);
  // Its chats fold as it leaves the chat: wait out the fade.
  await expect(page.getByRole("list", { name: "Otto's tasks, This Mac" })).toHaveCount(0);
  return card;
}

/** The card's button says why while a removal runs, and does nothing; once that is done it works. */
async function pressedWhileRemoving(page: Page, card: Locator) {
  await removingElsewhere(page);
  await card.getByRole("button").click();
  await expect(card.getByTestId("setup-elsewhere")).toHaveText(
    "A computer is being added or removed. Try again when that's done.",
  );
  await expect(page.getByTestId("other-computer")).toHaveCount(0);
  expect(await calls(page)).toEqual([]);
  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    fixture.setState((state) => {
      const { setup: _, ...machine } = state.connection.machine!;
      return { ...state, connection: { ...state.connection, machine } };
    });
  });
  await expect(card.getByTestId("setup-elsewhere")).toHaveCount(0);
  await card.getByRole("button").click();
}

/** `count` made-up bots on `mini`, listed with the others. */
async function listed(page: Page, count: number) {
  await page.evaluate((count) => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      botHomes: state.botHomes!.map((home) =>
        home.id === "home-mini"
          ? {
              ...home,
              bots: Array.from({ length: count }, (_, i) => ({
                ...state.bots[0]!,
                id: `made-up-${i}`,
                name: `Made up ${i}`,
                // One alone is a computer's own, and that one isn't listed beside others.
                isDefault: false,
              })),
            }
          : home,
      ),
    }));
  }, count);
}

/** A removal running, pressed in this window or another, as the host says it. */
async function removingElsewhere(page: Page) {
  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        machine: { ...state.connection.machine!, setup: { removal: true } },
      },
    }));
  });
}

/**
 * Connect again of `name` under way, as the host says it: its run, and, with `check`, Tailscale's
 * check its try waits on, on its own entry and as the window's prompt.
 */
async function connecting(page: Page, name: string, check: boolean) {
  await page.evaluate(
    ({ name, check }) => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      fixture.setState((state) => {
        const machine = state.connection.machine!;
        const own = { state: "waiting" as const, name, key: 77, id: `home-${name}` };
        const list = machine.list!.map((each) =>
          each.target === name && check ? { ...each, check: own } : each,
        );
        return {
          ...state,
          connection: {
            ...state.connection,
            machine: {
              ...machine,
              list,
              run: {
                name,
                step: "connect",
                status: "running" as const,
                results: {},
                again: true as const,
              },
              ...(check && { check: own }),
            },
          },
        };
      });
    },
    { name, check },
  );
}

/** The setup under way, `by` that window, waits for a yes there, or no longer does, as the host says it. */
async function waitingForYes(page: Page, waits: boolean, by?: string) {
  await page.evaluate(
    ({ waits, by }) => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      fixture.setState((state) => {
        const { setup: _, ...machine } = state.connection.machine!;
        const command = "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine";
        const join = by
          ? { expiresAt: 0, command }
          : { expiresAt: 0, command, way: "here" as const };
        const setup = { ...(by && { by }), join };
        return {
          ...state,
          connection: { ...state.connection, machine: { ...machine, ...(waits && { setup }) } },
        };
      });
    },
    { waits, by },
  );
}

/** The wait for a yes in `card`, with Cancel, which a press ends it with, as the host says it. */
async function cancelsWait(page: Page, card: Locator, answer: (answer: unknown) => Promise<void>) {
  await expect(card.getByTestId("join-wait")).toContainText(
    "No other device? Run this in Terminal on studio:",
  );
  await expect(card.getByRole("button")).toHaveText(["", "Cancel", "Enter link"]);
  // It takes no press in its first half second, meant for the button it took the place of.
  const types = async () => (await calls(page)).map(({ type }) => type);
  await passes(page, 499);
  await card.getByRole("button", { name: "Cancel" }).click();
  expect(await types()).toEqual(["otherComputerConnect"]);
  await passes(page, 1);
  await card.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(types).toEqual(["otherComputerConnect", "otherComputerCancel"]);
  await waitingForYes(page, false);
  await answer({ kind: "cancelled" });
  await expect(card.getByTestId("join-wait")).toHaveCount(0);
  await expect(card.getByRole("button")).toHaveText(["Paste a setup code"]);
  // The button pressed is gone: the keyboard's place isn't lost with it.
  await expect(page.locator(":focus")).toHaveCount(1);
}

/** Pastes a code in `card`'s sheet, and closes the sheet while it waits for a yes. */
async function codeWaits(page: Page, card: Locator) {
  await card.getByRole("button", { name: "Paste a setup code" }).click();
  const sheet = page.getByTestId("other-computer");
  await sheet.getByRole("textbox", { name: "Setup code" }).fill("made-up-code");
  await sheet.getByRole("button", { name: "Connect", exact: true }).click();
  await expect.poll(async () => (await calls(page)).length).toBe(1);
  const { by } = (await calls(page))[0] as { by: string };
  await holdClock(page);
  await waitingForYes(page, true, by);
  await expect(sheet.getByTestId("join-wait")).toBeVisible();
  await sheet.getByRole("button", { name: "Close" }).click();
}

/** The latest Connect again of `name` ended: `failed` says why it failed, else it is in. */
async function connectEnded(page: Page, name: string, failed?: MachineResult) {
  await page.evaluate(
    ({ name, failed }) => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      fixture.setState((state) => {
        const { check: _, ...machine } = state.connection.machine!;
        const list = machine.list!.map((each) => {
          if (each.target !== name) return each;
          const { check: __, failed: ___, ...rest } = each;
          return failed ? { ...rest, failed } : { ...rest, revoked: false };
        });
        return {
          ...state,
          botHomes: state.botHomes!.map((home) => {
            if (home.id !== `home-${name}` || failed) return home;
            const { ended: _, ...rest } = home;
            return { ...rest, connected: true };
          }),
          connection: {
            ...state.connection,
            machine: {
              ...machine,
              kept: list[0]!,
              list,
              run: {
                name,
                step: "connect",
                status: failed ? ("stopped" as const) : ("done" as const),
                results: {},
                again: true as const,
              },
            },
          },
        };
      });
    },
    { name, failed },
  );
}

/** The first answer to `type` never comes: the press ends with an error, and nothing changed. */
async function losesAnswer(page: Page, type: BridgeCommand["type"]) {
  await page.evaluate((type) => {
    const host = window as unknown as Fixture;
    const fixture = host.clawtrateFixture;
    const invoke = fixture.invoke;
    let lost = false;
    fixture.invoke = async (command) => {
      if (command.type !== type || lost) return invoke(command);
      lost = true;
      host.machineCalls.push(command);
      throw new Error("The answer was lost.");
    };
  }, type);
}

/** `name` offline: its bots can't be read now, and its session there stands. */
async function offline(page: Page, name: string, off = true) {
  await page.evaluate(
    ({ name, off }) => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        botHomes: state.botHomes!.map((home) =>
          home.id === `home-${name}` ? { ...home, connected: !off } : home,
        ),
      }));
    },
    { name, off },
  );
}

/**
 * Remove answered as the host answers it once Clawtrate was removed from `name` and its entry's
 * write failed: listed, its session gone. A press again answers as the host's.
 */
async function writeFailsOnce(page: Page, name: string) {
  await page.evaluate((name) => {
    const host = window as unknown as Fixture;
    const fixture = host.clawtrateFixture;
    const invoke = fixture.invoke;
    let failed = false;
    fixture.invoke = async (command) => {
      if (command.type !== "machineRemove" || failed) return invoke(command);
      failed = true;
      host.machineCalls.push(command);
      const failure = { state: "save-failed" };
      fixture.setState((state) => {
        const machine = state.connection.machine!;
        const list = machine.list!.map((each) =>
          each.target === name ? { ...each, revoked: true, removal: failure } : each,
        );
        return {
          ...state,
          botHomes: state.botHomes!.map((home) =>
            home.id === `home-${name}` ? { ...home, connected: false, ended: true as const } : home,
          ),
          connection: { ...state.connection, machine: { ...machine, kept: list[0]!, list } },
        };
      });
      return failure;
    };
  }, name);
}

/**
 * Remove of `name` answered as the host answers it once another window removed it first: not
 * found, and the list without it.
 */
async function goneBeforeRemove(page: Page, name: string) {
  await page.evaluate((name) => {
    const host = window as unknown as Fixture;
    const fixture = host.clawtrateFixture;
    const invoke = fixture.invoke;
    fixture.invoke = async (command) => {
      if (command.type !== "machineRemove") return invoke(command);
      host.machineCalls.push(command);
      (window as unknown as { removedElsewhere(name: string): void }).removedElsewhere(name);
      return { state: "not-found" };
    };
  }, name);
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
        ...(home.id === "home-studio" && { connected: false, ended: true as const }),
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
          here: "this Mac",
        },
      },
    }));
  });
}

/** The session of `studio`, by setup code and not in use, ended there, as the host says it. */
async function endStudioAway(page: Page, replaced = false) {
  await page.evaluate((replaced) => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      botHomes: state.botHomes!.map((home) =>
        home.id === "home-studio"
          ? {
              ...home,
              connected: false,
              ended: true as const,
              gatewayId: null,
              ...(replaced && { replaced: true as const }),
            }
          : home,
      ),
    }));
  }, replaced);
}

/**
 * `studio` has a session there again, as the host says it: connected, or not, and then still
 * `connecting` until its tries are given up.
 */
async function studioBack(page: Page, now: "connected" | "connecting" | "offline") {
  await page.evaluate((now) => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      botHomes: state.botHomes!.map((home) => {
        if (home.id !== "home-studio") return home;
        const { ended: _, connecting: __, ...rest } = home;
        return {
          ...rest,
          connected: now === "connected",
          ...(now === "connecting" && { connecting: true as const }),
        };
      }),
    }));
  }, now);
}

/**
 * Setup codes answered here: each reads as leading to studio, and Connect waits for the test's
 * `answerCode`, which says what the host would.
 */
async function answerCodes(page: Page) {
  await page.evaluate(() => {
    const host = window as unknown as Fixture & { answerCode(answer: unknown): void };
    const fixture = host.clawtrateFixture;
    const invoke = fixture.invoke;
    fixture.invoke = (command) => {
      if (command.type === "otherComputerRead")
        return Promise.resolve({ kind: "read", host: "studio.example.net", here: false });
      if (command.type === "otherComputerCancel") {
        host.machineCalls.push(command);
        return Promise.resolve(undefined);
      }
      if (command.type !== "otherComputerConnect") return invoke(command);
      host.machineCalls.push(command);
      return new Promise((resolve) => {
        host.answerCode = (answer) => {
          if ((answer as { kind: string }).kind === "connected")
            fixture.setState((state) => ({
              ...state,
              botHomes: state.botHomes!.map((home) => {
                if (home.id !== "home-studio") return home;
                const { ended: _, ...rest } = home;
                return { ...rest, connected: true };
              }),
            }));
          resolve(answer);
        };
      });
    };
  });
  return (answer: unknown) =>
    page.evaluate(
      (answer) => (window as unknown as { answerCode(answer: unknown): void }).answerCode(answer),
      answer,
    );
}

/**
 * The computer `mac-mini` as the host lists it: with its own name, and Rename answered as the host
 * answers it, the new name on its home and its entry.
 */
async function renames(page: Page) {
  await page.evaluate(() => {
    const host = window as unknown as Fixture;
    const fixture = host.clawtrateFixture;
    const { invoke } = fixture;
    const named = (called: string | null) =>
      fixture.setState((state) => {
        const machine = state.connection.machine!;
        const list = machine.list!.map((each) =>
          each.target === "mac-mini" ? { ...each, name: called ?? "mac-mini" } : each,
        );
        return {
          ...state,
          botHomes: state.botHomes!.map((home) => {
            if (home.id !== "home-mac-mini") return home;
            const { called: _, ...rest } = home;
            return {
              ...rest,
              name: called ?? "mac-mini",
              ownName: "mac-mini",
              ...(called !== null && { called }),
            };
          }),
          connection: { ...state.connection, machine: { ...machine, kept: list[0]!, list } },
        };
      });
    named(null);
    fixture.invoke = async (command) => {
      if (command.type !== "otherComputerRename") return invoke(command);
      host.machineCalls.push(command);
      named(command.name);
      return { state: "renamed" };
    };
  });
}

/** The machine row for `name` in Computers: its title starts with the name. */
const row = (settings: Locator, name: string) =>
  settings
    .getByTestId("machines")
    .locator(".mh-row")
    .filter({
      has: settings.page().locator(".sp-title", { hasText: new RegExp(`^${name}`) }),
    });

/**
 * Each of `names` has Switch on its own page and none on its row, and Back puts the keyboard on the
 * row it was opened from.
 */
async function switchEach(settings: Locator, names: string[]) {
  for (const name of names) {
    await expect(row(settings, name).getByRole("button")).toHaveCount(1);
    await row(settings, name).locator(".mh-open").click();
    await expect(
      settings
        .getByTestId("machine-away")
        .getByRole("button", { name: `Switch to ${name}`, exact: true }),
    ).toBeVisible();
    await settings.getByRole("button", { name: "Back to Computers" }).click();
    await expect(row(settings, name).locator(".mh-open")).toBeFocused();
  }
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`a computer that restarts on its update, dark, at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#6441: the list of bots, its foot and Settings all say that it restarts, with no Retry until that took too long", async ({
      page,
    }) => {
      await open(page, "dark", ["mini"]);
      await inUse(page, "mini");
      const settings = await computersAgain(page);
      await away(page, "restarting");
      const retry = page.getByRole("button", { name: /Retry/ }).filter({ visible: true });
      await expect(row(settings, "mini")).toContainText("Restarting…");
      await expect(retry).toHaveCount(0);
      await expect(settings.getByText(/offline|Reconnecting/i)).toHaveCount(0);
      await picture(page, `computer-restarting-settings-dark-${size.name}.png`);
      await toBots(page);
      await showList(page);
      const line = page.locator(".rail-offline");
      const juniper = page
        .getByTestId("bot")
        .filter({ hasText: "Juniper" })
        .locator(".bot-machine");
      await expect(line).toHaveText("Restarting Clawtrate on mini…");
      await expect(juniper).toHaveText("mini · Restarting…");
      await expect(page.locator(".gateway-pill:visible")).toContainText("Restarting…");
      await expect(retry).toHaveCount(0);
      await expect(page.locator(".rail").getByText(/offline|Reconnecting/i)).toHaveCount(0);
      await picture(page, `computer-restarting-list-dark-${size.name}.png`);
      await away(page, "late");
      await expect(line).toHaveText(/^mini offline/);
      await expect(line.getByRole("button", { name: "Retry mini" })).toBeVisible();
      await expect(juniper).toHaveText("mini · Offline");
    });
  });
}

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
        await picture(page, name("list"));
        await switchEach(settings, [...MACHINES, "studio"]);
      });

      test("#3872: adding a second machine keeps the first", async ({ page }) => {
        const settings = await open(page, theme, ["homelab"]);
        const list = settings.getByTestId("machines");
        await expect(list.locator('[data-machine="ssh"]')).toHaveCount(1);
        await settings.getByRole("button", { name: /^Add computer/ }).click();
        await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
        const sheet = page.getByTestId("add-machine");
        await expect(sheet.getByRole("heading", { name: "Add a computer" })).toBeVisible();
        await sheet.getByRole("textbox").fill("mac-mini");
        await sheet.getByRole("button", { name: "Add", exact: true }).click();
        await expect(page.getByText("Installing Clawtrate on mac-mini…")).toBeVisible();
        expect(await calls(page)).toEqual([
          { type: "machineAdd", name: "mac-mini", by: expect.any(String) },
        ]);
        await picture(page, name("adding"));
        await page.evaluate(() =>
          (window as unknown as { finish(name: string): void }).finish("mac-mini"),
        );
        // A run that is done closes Add by itself: the list shows both.
        await expect(page.getByTestId("machine-run")).toHaveCount(0);
        await expect(list.locator('[data-machine="ssh"]')).toHaveCount(2);
        for (const each of ["homelab", "mac-mini"]) await expect(row(settings, each)).toBeVisible();
        await picture(page, name("added"));
        await switchEach(settings, ["homelab", "mac-mini"]);
      });

      test("#4401: one added over SSH whose bots are still on their way says so and never that it failed, offers Retry once it is offline, and closes once they are here", async ({
        page,
      }) => {
        const settings = await open(page, theme, ["homelab"]);
        const list = settings.getByTestId("machines");
        await settings.getByRole("button", { name: /^Add computer/ }).click();
        await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
        const sheet = page.getByTestId("add-machine");
        await sheet.getByRole("textbox").fill("mac-mini");
        await sheet.getByRole("button", { name: "Add", exact: true }).click();
        const run = page.getByTestId("machine-run");
        await expect(run.getByText("Installing Clawtrate on mac-mini…")).toBeVisible();
        /** The run is done, not switched to; `mac-mini`'s home is as the host says it goes on. */
        const macMini = (now: Partial<BotHome>) =>
          page.evaluate((now) => {
            const fixture = (window as unknown as Fixture).clawtrateFixture;
            fixture.setState((state) => ({
              ...state,
              botHomes: [
                ...state.botHomes!.filter((home) => home.id !== "home-mac-mini"),
                {
                  id: "home-mac-mini",
                  name: "mac-mini",
                  ownName: "mac-mini",
                  kind: "ssh",
                  current: false,
                  connected: false,
                  bots: [],
                  tasksByBot: {},
                  ...now,
                },
              ],
              connection: {
                ...state.connection,
                machine: {
                  ...state.connection.machine!,
                  run: {
                    name: "mac-mini",
                    step: "connect",
                    status: "done",
                    results: {},
                    opened: false,
                  },
                },
              },
            }));
          }, now);
        const note = run.getByTestId("added-note");
        await macMini({ connecting: true });
        await expect(note).toHaveText("mac-mini was added. Its bots are still loading.");
        await expect(run.getByRole("alert")).toHaveCount(0);
        await picture(page, name("ssh-added-loading"));

        await macMini({});
        await expect(note.getByRole("status")).toHaveText(
          "mac-mini was added, but it's offline now.",
        );
        await picture(page, name("ssh-added-offline"));
        await note.getByRole("button", { name: "Retry mac-mini" }).click();
        expect(await calls(page)).toEqual([
          { type: "machineAdd", name: "mac-mini", by: expect.any(String) },
          { type: "retryBotHome", homeId: "home-mac-mini" },
        ]);

        await macMini({ connected: true });
        await expect(run).toHaveCount(0);
        await expect(list).toBeVisible();
      });

      test("#4082: This Mac's line has no full stop where its state follows it, and keeps it where the state is at the row's end", async ({
        page,
      }) => {
        await open(page, theme, MACHINES);
        await inUse(page, "homelab");
        const settings = await computersAgain(page);
        const line = row(settings, "This Mac").locator(".sp-line");
        // Its bots follow on the same line; at phone width its state is under them.
        const bots =
          "main, Juniper, Marlow, Otto, Pip, Quartermaster of the Family Calendar and Errands";
        await expect(line).toHaveText(
          `Bots here work while Clawtrate is open and this Mac is awake · ${bots}${size.name === "phone" ? " Connected" : ""}`,
          { useInnerText: true },
        );
        // Its bots not read: nothing follows but its state, at phone width.
        await page.evaluate(() => {
          const fixture = (window as unknown as Fixture).clawtrateFixture;
          fixture.setState((state) => ({
            ...state,
            botHomes: state.botHomes!.map((home) =>
              home.id === "home-here" ? { ...home, bots: [], connecting: true } : home,
            ),
          }));
        });
        await expect(line).toHaveText(
          size.name === "phone"
            ? /^Bots here work while Clawtrate is open and this Mac is awake · [A-Z]/u
            : "Bots here work while Clawtrate is open and this Mac is awake.",
          { useInnerText: true },
        );
      });

      test("#4657: This Mac's page while the bots live on another computer says its state and its bots, and Switch is all there is to press", async ({
        page,
      }) => {
        await open(page, theme, MACHINES);
        await inUse(page, "homelab");
        const settings = await computersAgain(page);
        await expect(row(settings, "This Mac").getByRole("button")).toHaveCount(1);
        await row(settings, "This Mac").locator(".mh-open").click();
        const detail = settings.getByTestId("machine-page");
        const away = detail.getByTestId("machine-away");
        await expect(away).toContainText(
          "Bots here work while Clawtrate is open and this Mac is awake.",
        );
        await expect(
          detail.getByRole("list", { name: "Bots" }).locator(".settings-card-title"),
        ).toHaveText([
          "main",
          "Juniper",
          "Marlow",
          "Otto",
          "Pip",
          "Quartermaster of the Family Calendar and Errands",
        ]);
        await expect(away.getByTestId("machine-state")).toHaveText("Connected");
        await expect(detail.getByRole("button")).toHaveText(["Switch"]);
        await picture(page, name("here-away"));

        // The way back, and in again, by the keyboard alone.
        await settings.getByRole("button", { name: "Back to Computers" }).focus();
        await page.keyboard.press("Enter");
        await expect(row(settings, "This Mac").locator(".mh-open")).toBeFocused();
        await page.keyboard.press("Enter");
        // Pressed twice before it is answered, it asks once.
        await page.evaluate(() => {
          const host = window as unknown as Fixture;
          const { clawtrateFixture: fixture } = host;
          const { invoke } = fixture;
          fixture.invoke = (command) => {
            if (command.type !== "useBotHome") return invoke(command);
            host.machineCalls.push(command);
            return new Promise(() => {});
          };
        });
        await away.getByRole("button", { name: "Switch to this Mac", exact: true }).dblclick();
        expect(await calls(page)).toEqual([{ type: "useBotHome", homeId: "home-here" }]);
      });

      test("#4657: Retry pressed on a row from the keyboard leaves it on that computer's row", async ({
        page,
      }) => {
        await open(page, theme, MACHINES);
        const settings = await computersAgain(page);
        await offline(page, "mac-mini");
        const again = row(settings, "mac-mini");
        await again.getByRole("button", { name: "Retry mac-mini" }).focus();
        await page.keyboard.press("Enter");
        await offline(page, "mac-mini", false);
        await expect(again.getByRole("button", { name: "Retry mac-mini" })).toHaveCount(0);
        await expect(again.locator(".mh-open")).toBeFocused();
      });

      test("#4657: a computer by setup code that is offline has Retry on its page, as on its row", async ({
        page,
      }) => {
        await open(page, theme, MACHINES);
        await offline(page, "studio");
        const settings = await computersAgain(page);
        await expect(
          row(settings, "studio").getByRole("button", { name: "Retry studio" }),
        ).toBeVisible();
        await row(settings, "studio").locator(".mh-open").click();
        const away = settings.getByTestId("machine-away");
        await expect(away.getByTestId("machine-state")).toHaveText("Offline");
        await away.getByRole("button", { name: "Retry" }).click();
        expect(await calls(page)).toEqual([{ type: "retryBotHome", homeId: "home-studio" }]);
      });

      test("#3872: removing the one in use leaves the others, with This Mac in use", async ({
        page,
      }) => {
        await open(page, theme, MACHINES);
        await inUse(page, "homelab");
        const settings = await computersAgain(page);
        await row(settings, "homelab").locator(".mh-open").click();
        await expect(settings.getByTestId("machine-page")).toBeVisible();
        await settings.getByRole("button", { name: /^Remove Clawtrate from homelab/ }).click();
        const sheet = page.getByTestId("machine-remove");
        await expect(
          sheet.getByRole("heading", { name: "Remove Clawtrate from homelab?" }),
        ).toBeVisible();
        await picture(page, name("remove-sheet"));
        await sheet.getByRole("button", { name: "Remove", exact: true }).click();
        await expect(sheet).toHaveCount(0);
        expect(await calls(page)).toEqual([{ type: "machineRemove", homeId: "home-homelab" }]);
        // This Mac is in use again, so the window goes to it: Computers, opened again, lists the rest.
        const list = (await computersAgain(page)).getByTestId("machines");
        await expect(list.locator('[data-machine="ssh"]')).toHaveCount(1);
        await expect(list.locator('[data-machine="here"]')).toContainText("Your bots");
        for (const each of ["mac-mini", "studio"])
          await expect(row(settingsPage(page), each)).toBeVisible();
        await picture(page, name("removed"));
        await switchEach(settingsPage(page), ["mac-mini", "studio"]);
      });

      test("#4124: removing a computer takes along what was typed for its bots, and no other's", async ({
        page,
      }) => {
        await open(page, theme, MACHINES);
        await page.evaluate(() => {
          for (const each of ["homelab", "mac-mini", "studio"])
            localStorage.setItem(`clawtrate.draft.engine:home-${each}-engine|beds`, "Water them");
        });
        for (const [each, button] of [
          ["homelab", /^Remove Clawtrate from homelab/],
          ["studio", /^Remove/],
        ] as const) {
          const settings = await computersAgain(page);
          await row(settings, each).locator(".mh-open").click();
          await settings.getByRole("button", { name: button }).click();
          const sheet = page.getByTestId("machine-remove");
          await sheet.getByRole("button", { name: "Delete and remove", exact: true }).click();
          await expect(sheet).toHaveCount(0);
        }
        const drafts = await page.evaluate(() =>
          Object.keys(localStorage).filter((key) => key.endsWith("|beds")),
        );
        expect(drafts).toEqual(["clawtrate.draft.engine:home-mac-mini-engine|beds"]);
      });

      test("#3872: Add a computer while a setup runs opens that setup, and starts no other", async ({
        page,
      }) => {
        const settings = await open(page, theme, ["homelab"]);
        await settings.getByRole("button", { name: /^Add computer/ }).click();
        await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
        const sheet = page.getByTestId("add-machine");
        await sheet.getByRole("textbox").fill("mac-mini");
        await sheet.getByRole("button", { name: "Add", exact: true }).click();
        const running = page.getByTestId("machine-run");
        await expect(running.getByText("Installing Clawtrate on mac-mini…")).toBeVisible();
        await running.getByRole("button", { name: "Back" }).click();
        await expect(running).toHaveCount(0);
        await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
        await expect(running.getByText("Installing Clawtrate on mac-mini…")).toBeVisible();
        await expect(page.getByTestId("add-machine")).toHaveCount(0);
        expect(await calls(page)).toEqual([
          { type: "machineAdd", name: "mac-mini", by: expect.any(String) },
        ]);
      });

      test("#3973: Add a computer while another window sets one up says so, and opens nothing", async ({
        page,
      }) => {
        const settings = await open(page, theme, ["homelab"]);
        await setUpElsewhere(page);
        await settings.getByRole("button", { name: /^Add computer/ }).click();
        await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
        await expect(settings.getByTestId("setup-elsewhere")).toHaveText(
          "A computer is being set up in another window.",
        );
        await expect(page.getByTestId("add-machine")).toHaveCount(0);
        expect(await calls(page)).toEqual([]);
        await picture(page, name("elsewhere"));
      });

      test("#3973: another computer's page says how it is reached and its state, with Switch", async ({
        page,
      }) => {
        const settings = await open(page, theme, MACHINES);
        await row(settings, "mac-mini").locator(".mh-open").click();
        const detail = settings.getByTestId("machine-page");
        const away = detail.getByTestId("machine-away");
        await expect(away).toContainText("Over SSH");
        await expect(away.getByTestId("machine-state")).toHaveText("Connected");
        await expect(away.getByRole("button")).toHaveText(["Switch"]);
        await picture(page, name("away"));
      });

      test("#6053: Settings on Windows explains a locked SSH key and retries only that computer", async ({
        page,
      }) => {
        const settings = await open(page, theme, ["box", "mini"]);
        await page.evaluate(() => {
          const fixture = (window as unknown as Fixture).clawtrateFixture;
          fixture.setState((state) => ({
            ...state,
            connection: { ...state.connection, computer: "this PC" },
            botHomes: state.botHomes!.map((home) =>
              home.kind === "here"
                ? { ...home, name: "this PC" }
                : home.id === "home-mini"
                  ? { ...home, connected: false, passphrase: true as const }
                  : home,
            ),
          }));
        });
        await expect(row(settings, "mini")).toContainText("Passphrase needed");
        await expect(row(settings, "box")).not.toContainText("Passphrase needed");
        await picture(page, name("passphrase-list"));
        await row(settings, "mini").locator(".mh-open").click();
        const card = settings.getByTestId("machine-away");
        await expect(card).toContainText("Your SSH key for mini is locked");
        await expect(card.locator(".command code")).toBeHidden();
        await picture(page, name("passphrase-away"));
        await card.getByRole("button", { name: "Check again" }).click();
        expect(await calls(page)).toEqual([{ type: "retryBotHome", homeId: "home-mini" }]);
      });

      test("#4082: another computer over SSH connects again from its own page, says its own check, and Retry when offline", async ({
        page,
      }) => {
        const settings = await open(page, theme, ["box", "mini"]);
        await endBox(page, { current: false, checking: false });
        await row(settings, "box").locator(".mh-open").click();
        const detail = settings.getByTestId("machine-page");
        const away = detail.getByTestId("machine-away");
        await expect(away.getByTestId("machine-state")).toHaveText("Not connected");
        await expect(away.getByRole("button")).toHaveText(["Connect again"]);
        await expect(away).toContainText("It was removed there, or went unused for 30 days.");
        await picture(page, name("away-ended"));

        await away.getByRole("button", { name: "Connect again" }).click();
        expect(await calls(page)).toEqual([
          { type: "machineConnectAgain", by: expect.any(String), homeId: "home-box" },
        ]);
        await connecting(page, "box", false);
        await expect(away.getByTestId("machine-state")).toHaveText("Connecting…");
        await expect(away.getByRole("button")).toHaveText(["Cancel"]);
        await picture(page, name("away-connecting"));

        // Its engine has it wait for a yes: said on its page, with what lets it in without one.
        await waitingForYes(page, true);
        await expect(away.getByTestId("join-wait")).toContainText(
          "No other device? Run this in Terminal on box:",
        );
        await expect(away.getByRole("button")).toHaveText(["", "Cancel", "Enter link"]);
        await picture(page, name("away-waiting"));
        await waitingForYes(page, false);

        // Its own check: the prompt opens for it once, and its page says it, with Verify.
        await connecting(page, "box", true);
        const prompt = page.getByTestId("tailscale-check");
        await expect(prompt.getByRole("heading", { name: "Verify access to box" })).toBeVisible();
        await prompt.getByRole("button", { name: "Later" }).click();
        await expect(prompt).toHaveCount(0);
        await expect(away).toContainText("Tailscale needs you to verify access to box.");
        await expect(away.getByRole("button")).toHaveText(["Cancel", "Verify"]);
        await picture(page, name("away-check"));
        await away.getByRole("button", { name: "Verify" }).click();
        await prompt.getByRole("button", { name: "Verify with Tailscale" }).click();
        expect((await calls(page)).slice(1)).toEqual([
          { type: "machineVerify", homeId: "home-box", key: 77 },
        ]);

        // Another computer, offline: Retry on its page, for it alone.
        await settings.getByRole("button", { name: "Back to Computers" }).click();
        await offline(page, "mini");
        await row(settings, "mini").locator(".mh-open").click();
        await expect(away.getByTestId("machine-state")).toHaveText("Offline");
        await expect(away.getByRole("button")).toHaveText(["Retry"]);
        await picture(page, name("away-offline"));
        await away.getByRole("button", { name: "Retry" }).click();
        expect((await calls(page)).slice(2)).toEqual([
          { type: "retryBotHome", homeId: "home-mini" },
        ]);
      });

      test("#4082: a computer by setup code whose session ended stays listed, and a new code pasted on its page connects it again there", async ({
        page,
      }) => {
        const settings = await open(page, theme, ["mini"]);
        const answer = await answerCodes(page);
        await endStudioAway(page);
        const studio = row(settings, "studio");
        await expect(studio).toContainText("Not connected");
        await expect(studio.getByRole("button", { name: /^(Retry|Switch)/ })).toHaveCount(0);
        await picture(page, name("code-ended-list"));
        await studio.locator(".mh-open").click();
        const detail = settings.getByTestId("machine-page");
        const away = detail.getByTestId("machine-away");
        await expect(away.getByTestId("machine-state")).toHaveText("Not connected");
        await expect(away.getByRole("button")).toHaveText(["Paste a setup code"]);
        await expect(detail.getByRole("button", { name: /^Remove/ })).toHaveText([
          "Remove studio from this Mac…",
        ]);
        await expect(away).toContainText(
          "It was removed there, or went unused for 30 days. To use it again, paste a new setup code.",
        );
        // Nothing on the card is cut: at phone width its state and button go under the label.
        const label = away.locator(".settings-card-title");
        expect(await label.evaluate((at) => at.scrollWidth <= at.clientWidth)).toBe(true);
        await picture(page, name("code-ended"));

        await away.getByRole("button", { name: "Paste a setup code" }).click();
        const sheet = page.getByTestId("other-computer");
        await expect(sheet.getByRole("textbox", { name: "Setup code" })).toBeFocused();
        await picture(page, name("code-ended-paste"));
        await sheet.getByRole("textbox", { name: "Setup code" }).fill("made-up-code");
        await sheet.getByRole("button", { name: "Connect", exact: true }).click();
        await expect
          .poll(() => calls(page))
          .toEqual([
            {
              type: "otherComputerConnect",
              text: "made-up-code",
              by: expect.any(String),
              homeId: "home-studio",
            },
          ]);
        // Its page says so meanwhile, with nothing to press; the code isn't shown a second time.
        await sheet.getByRole("button", { name: "Close" }).click();
        await expect(away.getByTestId("machine-state")).toHaveText("Connecting…");
        await expect(away.getByRole("button")).toHaveCount(0);
        await picture(page, name("code-ended-connecting"));

        await answer({ kind: "connected" });
        await expect(away.getByTestId("machine-state")).toHaveText("Connected");
        await expect(away.getByRole("button")).toHaveText(["Switch"]);
        // This Mac is still in use.
        await settings.getByRole("button", { name: "Back to Computers" }).click();
        await expect(row(settings, "This Mac")).toContainText("Your bots");
      });

      test("#4269: a code that fails once its sheet is closed says why on the computer's page, until the next one", async ({
        page,
      }) => {
        const settings = await open(page, theme, ["mini"]);
        const answer = await answerCodes(page);
        await endStudioAway(page);
        await row(settings, "studio").locator(".mh-open").click();
        const away = settings.getByTestId("machine-away");
        const press = away.getByRole("button", { name: "Paste a setup code" });
        const sheet = page.getByTestId("other-computer");
        const connect = async () => {
          const before = (await calls(page)).length;
          await press.click();
          await sheet.getByRole("textbox", { name: "Setup code" }).fill("made-up-code");
          await sheet.getByRole("button", { name: "Connect", exact: true }).click();
          await expect.poll(async () => (await calls(page)).length).toBe(before + 1);
        };
        await connect();
        await sheet.getByRole("button", { name: "Close" }).click();
        await expect(away.getByTestId("machine-state")).toHaveText("Connecting…");
        await answer({ kind: "expired" });
        const why = away.getByTestId("again-failed");
        const line =
          "This code has expired. On that computer, click Clawtrate in the menu bar, then Connect a device. For a team, an Owner can choose that computer in Settings › Computers and click Make a code.";
        await expect(why).toHaveText(line);
        await expect(settings.getByTestId("b-announcer")).toHaveText(line);
        await expect(away.getByTestId("machine-state")).toHaveText("Not connected");
        await expect(away.getByRole("button")).toHaveText(["Paste a setup code"]);
        await picture(page, name("code-left"));

        // The next code takes it away. One whose sheet is still open says why there only.
        await connect();
        await expect(why).toHaveCount(0);
        await answer({ kind: "used" });
        await expect(sheet.getByTestId("other-problem")).toContainText("couldn't be used");
        await sheet.getByRole("button", { name: "Close" }).click();
        await expect(why).toHaveCount(0);

        // And so does a connection: nothing is left of it when a later session ends.
        await connect();
        await sheet.getByRole("button", { name: "Close" }).click();
        await answer({ kind: "expired" });
        await expect(why).toHaveText(line);
        await studioBack(page, "connected");
        await expect(away.getByTestId("machine-state")).toHaveText("Connected");
        await endStudioAway(page);
        await expect(away.getByTestId("machine-state")).toHaveText("Not connected");
        await expect(why).toHaveCount(0);
      });

      test("#4124: a code pasted on a computer's page that waits for a yes says so there with its sheet closed, and Cancel ends it", async ({
        page,
      }) => {
        const settings = await open(page, theme, ["mini"]);
        const answer = await answerCodes(page);
        await endStudioAway(page);
        await row(settings, "studio").locator(".mh-open").click();
        const away = settings.getByTestId("machine-away");
        await codeWaits(page, away);
        await expect(away.getByTestId("machine-state")).toHaveText("Connecting…");
        await picture(page, name("code-ended-waiting"));
        await cancelsWait(page, away, answer);
      });

      test("#4124: Enter link on a computer's page opens its sheet once the wait is over, and the link goes to that computer", async ({
        page,
      }) => {
        const settings = await open(page, theme, ["mini"]);
        const answer = await answerCodes(page);
        await endStudioAway(page);
        await row(settings, "studio").locator(".mh-open").click();
        const away = settings.getByTestId("machine-away");
        await codeWaits(page, away);
        // The host answers once the wait is over.
        await page.evaluate(() => {
          const host = window as unknown as Fixture & { waitOver(ended: boolean): void };
          const { invoke } = host.clawtrateFixture;
          host.clawtrateFixture.invoke = (command) =>
            command.type === "otherComputerCancel"
              ? invoke(command).then(() => new Promise((resolve) => (host.waitOver = resolve)))
              : invoke(command);
        });
        await passes(page, 500);
        await away.getByRole("button", { name: "Enter link" }).click();
        await expect
          .poll(async () => (await calls(page)).map(({ type }) => type))
          .toEqual(["otherComputerConnect", "otherComputerCancel"]);
        const sheet = page.getByTestId("other-computer");
        await expect(sheet).toHaveCount(0);
        await waitingForYes(page, false);
        await answer({ kind: "cancelled" });
        await page.evaluate(() =>
          (window as unknown as { waitOver(ended: boolean): void }).waitOver(true),
        );
        const field = sheet.getByRole("textbox", { name: "Setup code" });
        await expect(field).toBeFocused();
        await expect(field).toHaveValue("");
        await field.fill("made-up-link");
        await sheet.getByRole("button", { name: "Connect", exact: true }).click();
        await expect.poll(async () => (await calls(page)).length).toBe(3);
        expect((await calls(page))[2]).toMatchObject({
          type: "otherComputerConnect",
          text: "made-up-link",
          homeId: "home-studio",
        });
      });

      for (const [how, says] of [
        ["let in", "Connected"],
        ["not answered", "No one answered in time."],
      ] as const)
        test(`#4124: Enter link pressed on a computer's page as it was ${how} opens no sheet, and the page says so`, async ({
          page,
        }) => {
          const settings = await open(page, theme, ["mini"]);
          const answer = await answerCodes(page);
          await endStudioAway(page);
          await row(settings, "studio").locator(".mh-open").click();
          const away = settings.getByTestId("machine-away");
          await codeWaits(page, away);
          await page.evaluate(() => {
            const { clawtrateFixture } = window as unknown as Fixture;
            const { invoke } = clawtrateFixture;
            clawtrateFixture.invoke = (command) =>
              command.type === "otherComputerCancel"
                ? invoke(command).then(() => false)
                : invoke(command);
          });
          await passes(page, 500);
          await away.getByRole("button", { name: "Enter link" }).click();
          await expect
            .poll(async () => (await calls(page)).map(({ type }) => type))
            .toEqual(["otherComputerConnect", "otherComputerCancel"]);
          await waitingForYes(page, false);
          if (how === "let in") {
            await answer({ kind: "connected" });
            await studioBack(page, "connected");
          } else await answer({ kind: "not-let-in", ended: "expired" });
          await expect(away.getByText(says, { exact: true })).toBeVisible();
          await expect(away.getByRole("button", { name: "Enter link" })).toHaveCount(0);
          await expect(page.getByTestId("other-computer")).toHaveCount(0);
        });

      test("#4269: a computer where another Clawtrate answers now says so on its page", async ({
        page,
      }) => {
        const settings = await open(page, theme, ["mini"]);
        await endStudioAway(page, true);
        await row(settings, "studio").locator(".mh-open").click();
        await expect(settings.getByTestId("machine-away")).toContainText(
          "Another Clawtrate answers at its address now. If you installed it again there, paste a new setup code.",
        );
        await picture(page, name("code-replaced"));
      });

      test("#4082: Paste a setup code while a change runs says why and sends nothing, on the page and in its sheet, where the text stays", async ({
        page,
      }) => {
        const settings = await open(page, theme, ["mini"]);
        await answerCodes(page);
        await endStudioAway(page);
        await row(settings, "studio").locator(".mh-open").click();
        const press = settings
          .getByTestId("machine-away")
          .getByRole("button", { name: "Paste a setup code" });
        await press.click();
        const sheet = page.getByTestId("other-computer");
        const field = sheet.getByRole("textbox", { name: "Setup code" });
        await field.fill("made-up-code");
        const connect = sheet.getByRole("button", { name: "Connect", exact: true });
        await expect(connect).not.toHaveAttribute("aria-disabled", "true");
        await setUpElsewhere(page);
        await connect.click();
        await expect(sheet.getByTestId("other-problem")).toHaveText(
          "A computer is being set up in another window.",
        );
        await expect(field).toHaveValue("made-up-code");
        await picture(page, name("code-ended-busy-sheet"));
        await sheet.getByRole("button", { name: "Close" }).click();
        await removingElsewhere(page);
        await press.click();
        await expect(settings.getByTestId("setup-elsewhere")).toHaveText(
          "A computer is being added or removed. Try again when that's done.",
        );
        await expect(sheet).toHaveCount(0);
        await picture(page, name("code-ended-busy"));
        expect(await calls(page)).toEqual([]);
      });

      test("#4082: Connect again on another computer while a change runs says why, and starts nothing", async ({
        page,
      }) => {
        const settings = await open(page, theme, ["box", "mini"]);
        await endBox(page, { current: false, checking: false });
        await row(settings, "box").locator(".mh-open").click();
        const again = settings
          .getByTestId("machine-away")
          .getByRole("button", { name: "Connect again" });
        await setUpElsewhere(page);
        await again.click();
        await expect(settings.getByTestId("setup-elsewhere")).toHaveText(
          "A computer is being set up in another window.",
        );
        await removingElsewhere(page);
        await again.click();
        await expect(settings.getByTestId("setup-elsewhere")).toHaveText(
          "A computer is being added or removed. Try again when that's done.",
        );
        await picture(page, name("away-busy"));
        expect(await calls(page)).toEqual([]);
      });

      test("#4227: a Connect again that failed says why on its page, in use or not, and Try again presses it again", async ({
        page,
      }) => {
        const settings = await open(page, theme, ["box", "mini"]);
        await endBox(page, { current: false, checking: false });
        await row(settings, "box").locator(".mh-open").click();
        const away = settings.getByTestId("machine-away");
        await connectEnded(page, "box", { state: "unreachable" });
        await expect(away.getByTestId("again-failed")).toHaveText("Can't reach box.");
        await expect(away).toContainText("Check that box is on and online. Then press Try again.");
        await expect(away.getByTestId("machine-state")).toHaveText("Not connected");
        await expect(away.getByRole("button")).toHaveText(["Try again"]);
        await picture(page, name("again-failed"));
        await away.getByRole("button", { name: "Try again" }).click();
        expect(await calls(page)).toEqual([
          { type: "machineConnectAgain", by: expect.any(String), homeId: "home-box" },
        ]);

        // Clawtrate gone there: Install again opens Add a computer with its name.
        await connectEnded(page, "box", { state: "not-installed" });
        await expect(away.getByTestId("again-failed")).toHaveText(
          "Clawtrate isn't installed on box any more.",
        );
        await away.getByRole("button", { name: "Install again" }).click();
        const add = page.getByTestId("add-machine");
        await expect(add.getByRole("textbox")).toHaveValue("box");
        await add.getByRole("button", { name: "Close" }).click();

        // The card of the computer in use says it too.
        await settings.getByRole("button", { name: "Back to Computers" }).click();
        await endBox(page, { current: true, checking: false });
        const now = await computersAgain(page);
        await row(now, "box").locator(".mh-open").click();
        await connectEnded(page, "box", { state: "other-version" });
        const card = now.getByTestId("other-ended");
        await expect(card.getByTestId("again-failed")).toHaveText("box runs another version.");
        await expect(card).toContainText(
          "Update Clawtrate on both computers, then press Try again.",
        );
        await expect(card.getByRole("button")).toHaveText(["Try again"]);
        await picture(page, name("again-failed-in-use"));
      });

      test("#4281: over SSH, the computer in use whose session ended has its card in the window, with Connect again and no retry", async ({
        page,
      }) => {
        await open(page, theme, ["box", "mini"]);
        await toBots(page);
        await endBox(page, { current: true, checking: false });
        const card = await endedInWindow(page, "box", "Connect again");
        await picture(page, name("ended-window-ssh"));
        await pressedWhileRemoving(page, card);
        await expect
          .poll(() => calls(page))
          .toEqual([{ type: "machineConnectAgain", by: expect.any(String) }]);
      });

      test("#4281: by setup code, the computer in use whose session ended has its card in the window, with Paste a setup code and no retry", async ({
        page,
      }) => {
        await open(page, theme, ["mini"]);
        await toBots(page);
        await endStudio(page);
        const card = await endedInWindow(page, "studio", "Paste a setup code");
        await picture(page, name("ended-window-code"));
        await pressedWhileRemoving(page, card);
        await expect(
          page.getByTestId("other-computer").getByRole("textbox", { name: "Setup code" }),
        ).toBeVisible();
      });

      test("#4124: a code pasted for the computer in use that waits for a yes says so in the window with its sheet closed, and Cancel ends it", async ({
        page,
      }) => {
        await open(page, theme, ["mini"]);
        const answer = await answerCodes(page);
        await toBots(page);
        await endStudio(page);
        const card = await endedInWindow(page, "studio", "Paste a setup code");
        await codeWaits(page, card);
        await picture(page, name("ended-window-code-waiting"));
        await cancelsWait(page, card, answer);
      });

      test("#4227: Add pressed while a removal runs says so on the form, keeps the name, and starts nothing later", async ({
        page,
      }) => {
        const settings = await open(page, theme, ["homelab"]);
        await settings.getByRole("button", { name: /^Add computer/ }).click();
        await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
        const add = page.getByTestId("add-machine");
        await add.getByRole("textbox").fill("mac-mini");
        await removingElsewhere(page);
        await add.getByRole("button", { name: "Add", exact: true }).click();
        await expect(add.getByTestId("setup-elsewhere")).toHaveText(
          "A computer is being added or removed. Try again when that's done.",
        );
        await expect(add.getByRole("textbox")).toHaveValue("mac-mini");
        await picture(page, name("add-busy"));
        expect(await calls(page)).toEqual([]);

        // The removal is done: the line goes, nothing starts by itself, and Add works.
        await page.evaluate(() => {
          const fixture = (window as unknown as Fixture).clawtrateFixture;
          fixture.setState((state) => {
            const { setup: _, ...machine } = state.connection.machine!;
            return { ...state, connection: { ...state.connection, machine } };
          });
        });
        await expect(add.getByTestId("setup-elsewhere")).toHaveCount(0);
        await expect(add.getByRole("textbox")).toHaveValue("mac-mini");
        expect(await calls(page)).toEqual([]);
        await add.getByRole("button", { name: "Add", exact: true }).click();
        await expect(page.getByTestId("machine-run")).toBeVisible();
        expect((await calls(page)).map((call) => call.type)).toEqual(["machineAdd"]);
      });

      test("#4227: a Remove whose answer is lost keeps its sheet and says it couldn't be confirmed, and Try again works", async ({
        page,
      }) => {
        const settings = await open(page, theme, ["box"]);
        await losesAnswer(page, "machineRemove");
        await row(settings, "box").locator(".mh-open").click();
        await settings.getByRole("button", { name: /^Remove Clawtrate from box/ }).click();
        const sheet = page.getByTestId("machine-remove");
        await sheet.getByRole("button", { name: "Remove", exact: true }).click();
        await expect(sheet.getByRole("alert")).toHaveText("Couldn't confirm that box was removed.");
        await expect(
          sheet.getByRole("button", { name: "Only remove it from this Mac", exact: true }),
        ).toBeVisible();
        // Close, taller than the title, leaves the message the gap a sheet has under its title.
        const gap = await sheet.evaluate((at) => {
          const close = at.querySelector('[aria-label="Close"]')!.getBoundingClientRect();
          return at.querySelector('[role="alert"]')!.getBoundingClientRect().top - close.bottom;
        });
        expect(gap).toBeGreaterThanOrEqual(8);
        await picture(page, name("remove-unconfirmed"));
        // Without that answer, the "i" doesn't say Clawtrate is still there.
        await sheet.getByRole("button", { name: "About Only remove it from this Mac" }).click();
        const why = sheet.getByText(
          "Clawtrate may still be on box. Add it again to remove it from there.",
          { exact: true },
        );
        await expect(why).toBeVisible();
        // Under the button and as wide as the one over it, not a narrow column beside it.
        const only = sheet.getByRole("button", {
          name: "Only remove it from this Mac",
          exact: true,
        });
        const again = sheet.getByRole("button", { name: "Try again" });
        const [card, button, wide] = await Promise.all(
          [why, only, again].map(async (each) => (await each.boundingBox())!),
        );
        expect(card!.y).toBeGreaterThanOrEqual(button!.y + button!.height);
        expect(card!.width).toBeCloseTo(wide!.width, 0);
        await picture(page, name("remove-unconfirmed-info"));
        await sheet.getByRole("button", { name: "Try again" }).click();
        await expect(sheet).toHaveCount(0);
        expect((await calls(page)).map((call) => call.type)).toEqual([
          "machineRemove",
          "machineRemove",
        ]);
      });

      test("#4082: another computer's page has Remove, with the same sheet and steps, and the others stay", async ({
        page,
      }) => {
        const settings = await open(page, theme, MACHINES);
        await row(settings, "mac-mini").locator(".mh-open").click();
        await settings.getByRole("button", { name: "Remove Clawtrate from mac-mini…" }).click();
        const sheet = page.getByTestId("machine-remove");
        await expect(
          sheet.getByRole("heading", { name: "Remove Clawtrate from mac-mini?" }),
        ).toBeVisible();
        await expect(sheet.locator("#machine-remove-line")).toHaveText(
          "Clawtrate and its bots stop there, including any bot that's working. They can't be reached from this Mac, a phone or another computer any more. Your bots, their files and any accounts you connected stay on mac-mini. Install again to bring them back.",
        );
        await picture(page, name("away-remove"));
        await sheet.getByRole("button", { name: "Remove", exact: true }).click();
        await expect(sheet).toHaveCount(0);
        expect(await calls(page)).toEqual([{ type: "machineRemove", homeId: "home-mac-mini" }]);
        await expect(settings.getByTestId("machine-removed")).toHaveText(
          "Clawtrate was removed from mac-mini, but your bots and their files stay there.",
        );
        const list = settings.getByTestId("machines");
        await expect(list.locator('[data-machine="here"]')).toContainText("Your bots");
        for (const each of ["homelab", "studio"]) await expect(row(settings, each)).toBeVisible();
        await expect(row(settings, "mac-mini")).toHaveCount(0);
        await picture(page, name("away-removed"));
        await switchEach(settings, ["homelab", "studio"]);
      });

      test("#4178: Rename on another computer's page: its field, then the new name with its own name under it, there, on the list and in Remove", async ({
        page,
      }) => {
        const settings = await open(page, theme, MACHINES);
        await renames(page);
        await row(settings, "mac-mini").locator(".mh-open").click();
        const named = settings.getByTestId("computer-name");
        const rename = named.getByRole("button", { name: /^Rename/ });
        await expect(rename).toHaveAccessibleName("Rename mac-mini");
        await picture(page, name("name"));

        await rename.click();
        const field = named.getByRole("textbox", { name: "New name for mac-mini" });
        await expect(field).toBeFocused();
        await expect(field).toHaveAttribute("placeholder", "mac-mini");
        await field.fill("Kitchen Mac");
        await picture(page, name("renaming"));
        await page.keyboard.press("Enter");
        expect(await calls(page)).toEqual([
          { type: "otherComputerRename", homeId: "home-mac-mini", name: "Kitchen Mac" },
        ]);
        await expect(named).toContainText("Its own name is mac-mini.");
        await expect(rename).toBeFocused();
        await expect(settings.getByTestId("b-announcer")).toHaveText("Renamed to Kitchen Mac");
        await picture(page, name("renamed"));

        // While another is typed, its own name stays in sight; a refusal is said of the field.
        await rename.click();
        const again = named.getByRole("textbox", { name: "New name for Kitchen Mac" });
        await expect(again).toHaveAccessibleDescription("Its own name is mac-mini.");
        await again.fill("The Mac in the kitchen that everyone in the house shares for photos");
        await page.keyboard.press("Enter");
        const refused = "That name can't be used. Use one line of up to 60 characters.";
        await expect(settings.getByTestId("computer-name-problem")).toHaveText(refused);
        await expect(again).toHaveAttribute("aria-invalid", "true");
        await expect(again).toHaveAccessibleDescription(`Its own name is mac-mini. ${refused}`);
        await expect(again).toBeFocused();
        await picture(page, name("rename-refused"));
        await page.keyboard.press("Escape");

        await settings.getByRole("button", { name: "Remove Clawtrate from Kitchen Mac…" }).click();
        const sheet = page.getByTestId("machine-remove");
        await expect(sheet.locator("#machine-remove-own")).toHaveText("Its own name is mac-mini.");
        await picture(page, name("renamed-remove"));
        await sheet.getByRole("button", { name: "Cancel" }).click();

        // Escape leaves the name as it was, and Settings open.
        await rename.click();
        await again.fill("Nope");
        await page.keyboard.press("Escape");
        await expect(again).toHaveCount(0);
        await expect(rename).toBeFocused();
        await settings.getByRole("button", { name: "Back to Computers" }).click();
        await expect(row(settings, "Kitchen Mac")).toHaveCount(1);
        await expect(row(settings, "mac-mini")).toHaveCount(0);

        // An empty field brings its own name back.
        await row(settings, "Kitchen Mac").locator(".mh-open").click();
        await rename.click();
        await again.fill("");
        await page.keyboard.press("Enter");
        await expect(rename).toHaveAccessibleName("Rename mac-mini");
        expect((await calls(page)).slice(1)).toEqual([
          { type: "otherComputerRename", homeId: "home-mac-mini", name: null },
        ]);
      });

      test("#4178: Rename, and the field, keep the keyboard when the card around them changes", async ({
        page,
      }) => {
        await open(page, theme, MACHINES);
        await renames(page);
        await inUse(page, "mac-mini");
        const settings = await computersAgain(page);
        await row(settings, "mac-mini").locator(".mh-open").click();
        const named = settings.getByTestId("computer-name");
        const rename = named.getByRole("button", { name: "Rename mac-mini" });
        const connection = (status: "connected" | "reconnecting") =>
          page.evaluate((status) => {
            (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
              ...state,
              botHomes: state.botHomes!.map((home) =>
                home.current ? { ...home, connected: status === "connected" } : home,
              ),
              connection: { ...state.connection, status },
            }));
          }, status);
        const connected = settings.getByText("Connected · over SSH");
        await expect(connected).toBeVisible();
        await rename.focus();
        await connection("reconnecting");
        await expect(connected).toHaveCount(0);
        await expect(rename).toBeFocused();
        await page.keyboard.press("Enter");
        const field = named.getByRole("textbox", { name: "New name for mac-mini" });
        await field.fill("Kitchen");
        await connection("connected");
        await expect(connected).toBeVisible();
        await expect(field).toBeFocused();
        await expect(field).toHaveValue("Kitchen");
      });

      test("#4082: Remove and Add a computer while a removal runs say so, and do nothing", async ({
        page,
      }) => {
        const settings = await open(page, theme, MACHINES);
        await row(settings, "mac-mini").locator(".mh-open").click();
        const remove = settings.getByRole("button", { name: "Remove Clawtrate from mac-mini…" });
        // Pressed in the sheet once a removal started: the sheet says so.
        await remove.click();
        const sheet = page.getByTestId("machine-remove");
        await removingElsewhere(page);
        await sheet.getByRole("button", { name: "Remove", exact: true }).click();
        const busy = "A computer is being added or removed. Try again when that's done.";
        await expect(sheet.getByTestId("setup-elsewhere")).toHaveText(busy);
        await picture(page, name("busy-sheet"));
        await sheet.getByRole("button", { name: "Cancel" }).click();
        // Pressed on the page: the line, and no sheet.
        await remove.click();
        await expect(settings.getByTestId("setup-elsewhere")).toHaveText(busy);
        await expect(sheet).toHaveCount(0);
        await picture(page, name("busy"));
        await settings.getByRole("button", { name: "Back to Computers" }).click();
        await settings.getByRole("button", { name: /^Add computer/ }).click();
        await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
        await expect(settings.getByTestId("setup-elsewhere")).toHaveText(busy);
        await expect(page.getByTestId("add-machine")).toHaveCount(0);
        expect(await calls(page)).toEqual([]);
      });

      test("#4082: a removal whose list couldn't be written says so, and Try again finishes it", async ({
        page,
      }) => {
        const settings = await open(page, theme, MACHINES);
        await writeFailsOnce(page, "mac-mini");
        await row(settings, "mac-mini").locator(".mh-open").click();
        const remove = settings.getByRole("button", { name: "Remove Clawtrate from mac-mini…" });
        await remove.click();
        const sheet = page.getByTestId("machine-remove");
        await sheet.getByRole("button", { name: "Remove", exact: true }).click();
        const failed = "Couldn't update the list of computers. mac-mini is still on it.";
        await expect(sheet.getByRole("alert")).toHaveText(failed);
        // Clawtrate is gone there: Try again is all there is to do.
        await expect(sheet.getByRole("button", { name: "Try again" })).toBeVisible();
        await expect(sheet.getByRole("button", { name: /^Only remove it from/ })).toHaveCount(0);
        await picture(page, name("save-failed"));
        // Closed and opened again: the same words, and the page says it isn't connected.
        await sheet.getByRole("button", { name: "Close" }).click();
        await expect(sheet).toHaveCount(0);
        await expect(settings.getByTestId("machine-away").getByTestId("machine-state")).toHaveText(
          "Not connected",
        );
        await remove.click();
        await expect(sheet.getByRole("alert")).toHaveText(failed);
        await sheet.getByRole("button", { name: "Try again" }).click();
        await expect(sheet).toHaveCount(0);
        expect(await calls(page)).toEqual([
          { type: "machineRemove", homeId: "home-mac-mini" },
          { type: "machineRemove", homeId: "home-mac-mini" },
        ]);
        await expect(row(settings, "mac-mini")).toHaveCount(0);
      });

      test("#4082: Remove of a computer already gone closes its sheet and says it isn't listed", async ({
        page,
      }) => {
        const settings = await open(page, theme, MACHINES);
        await goneBeforeRemove(page, "mac-mini");
        await row(settings, "mac-mini").locator(".mh-open").click();
        await settings.getByRole("button", { name: "Remove Clawtrate from mac-mini…" }).click();
        const sheet = page.getByTestId("machine-remove");
        await sheet.getByRole("button", { name: "Remove", exact: true }).click();
        await expect(sheet).toHaveCount(0);
        await expect(settings.getByTestId("machine-removed")).toHaveText(
          "mac-mini isn't on this list anymore.",
        );
        await expect(row(settings, "mac-mini")).toHaveCount(0);
        await picture(page, name("gone"));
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
        const title = row.locator(".sp-title");
        await expect(title).toHaveText(machine);
        // Whole on screen: nothing of it cut.
        expect(await title.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
        await expect(row.locator(".sp-line")).toHaveText("SSH · No bots yet Connected");
        await expect(row.locator(".mh-end")).toBeHidden();
      }
      await picture(page, `several-computers-alike-${theme}-phone.png`);
    });

    test("#3973 rule 8: two long names both show their last characters at 390", async ({
      page,
    }) => {
      const prefix = "render-farm-north-america-macos-runner-0";
      const settings = await open(page, theme, [prefix + "1", prefix + "2"]);
      const titles = settings.getByTestId("machines").locator('[data-machine="ssh"] .sp-title');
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

    test("#3973: a machine over SSH whose session ended, not in use, shows its state, Connect again on its page and Remove", async ({
      page,
    }) => {
      const settings = await open(page, theme, ["box", "mini"]);
      await endBox(page, { current: false, checking: false });
      const box = row(settings, "box");
      await expect(box).toContainText("Not connected");
      await expect(box.getByRole("button", { name: /^(Retry|Switch)/ })).toHaveCount(0);
      await box.locator(".mh-open").click();
      const detail = settings.getByTestId("machine-page");
      await expect(detail.getByTestId("machine-away")).toContainText("Not connected");
      for (const button of ["Retry", "Switch"])
        await expect(detail.getByRole("button", { name: button, exact: true })).toHaveCount(0);
      // #4082: it connects again from its own page.
      await expect(detail.getByRole("button", { name: "Connect again", exact: true })).toHaveCount(
        1,
      );
      // #4082: any computer but this one can be removed from its page.
      await expect(detail.getByRole("button", { name: /^Remove/ })).toHaveText([
        "Remove Clawtrate from box…",
      ]);
      await picture(page, `several-computers-ended-ssh-${theme}-phone.png`);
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
      expect(await calls(page)).toEqual([
        { type: "machineConnectAgain", by: expect.any(String), homeId: "home-box" },
      ]);
    });
  });
}

/**
 * Install again of `box`, not in use, held by Tailscale's check, or stopped once it ran out, as the
 * host says it.
 */
async function installHeld(page: Page, state: "waiting" | "ended") {
  await page.evaluate((held) => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    fixture.setState((state) => {
      const machine = state.connection.machine!;
      const check = { state: held, name: "box", key: 88, id: "home-box", target: "box" };
      const run: MachineRun = {
        name: "box",
        step: "installing",
        status: held === "waiting" ? "running" : "stopped",
        results: {},
      };
      const list = machine.list!.map((each) => (each.target === "box" ? { ...each, check } : each));
      return {
        ...state,
        connection: { ...state.connection, machine: { ...machine, list, run, check } },
      };
    });
  }, state);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`Install again held by Tailscale's check, dark, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#5680: once the check ran out, Try again installs again on that computer, from the prompt and from its page", async ({
      page,
    }) => {
      const settings = await open(page, "dark", ["box", "mini"]);
      await endBox(page, { current: false, checking: false });
      await row(settings, "box").locator(".mh-open").click();
      const away = settings.getByTestId("machine-away");
      const prompt = page.getByTestId("tailscale-check");
      const installs = { type: "machineAdd", name: "box", by: expect.any(String) };

      await installHeld(page, "waiting");
      await expect(prompt.getByRole("heading", { name: "Verify access to box" })).toBeVisible();
      await installHeld(page, "ended");
      await expect(prompt.getByRole("heading")).toHaveText("Tailscale's check for box ended");
      await prompt.getByRole("button", { name: "Later" }).click();
      await expect(prompt).toHaveCount(0);

      // Closed, its page says it, with the same way on.
      await expect(away).toContainText("Tailscale's check for box ended");
      await expect(away.getByTestId("machine-state")).toHaveText("Not connected");
      await expect(away.getByRole("button")).toHaveText(["Try again"]);
      await picture(page, `several-computers-install-check-ended-dark-${size.name}.png`);
      await away.getByRole("button", { name: "Try again" }).click();
      await expect.poll(() => calls(page)).toEqual([installs]);

      await installHeld(page, "waiting");
      await installHeld(page, "ended");
      await prompt.getByRole("button", { name: "Try again" }).click();
      await expect.poll(() => calls(page)).toEqual([installs, installs]);
    });
  });

// The card comes while someone types (#4281): a key still being typed never presses its button.
for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`The computer in use ends its session while someone types, dark, at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    /** `box` in use, or again in use, connected. */
    const connected = async (page: Page) => {
      await connectEnded(page, "box");
      await inUse(page, "box");
      await page.evaluate(() =>
        (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, status: "connected" as const, error: null },
        })),
      );
    };
    const card = (page: Page) => page.getByTestId("other-screen").getByTestId("other-ended");
    const title = (page: Page) => card(page).locator(".settings-card-title");

    test("#4281: a message being written: the keyboard goes to the card's title, a Space presses nothing, and the words are back once it is connected again", async ({
      page,
    }) => {
      await open(page, "dark", ["box", "mini"]);
      await toBots(page);
      await connected(page);
      const otto = page.getByRole("button", { name: /^Otto, .*box$/ });
      const field = page.locator(".composer-input");
      if (!(await field.isVisible())) await otto.click();
      await field.fill("Half a sentence");
      await expect(field).toBeFocused();
      await endBox(page, { current: true, checking: false });
      await expect(title(page)).toBeFocused();
      await page.keyboard.press("Space");
      await page.keyboard.press("Space");
      expect(await calls(page)).toEqual([]);

      // The chat is back as it was left, also in one pane, where the card stood in the list.
      await connected(page);
      await expect(card(page)).toHaveCount(0);
      await expect(field).toHaveValue("Half a sentence");
    });

    test("#4281: the keyboard on a bot in the sidebar stays there, the card is said by a screen reader, and nothing is pressed", async ({
      page,
    }) => {
      await open(page, "dark", ["box", "mini"]);
      await toBots(page);
      await connected(page);
      await showList(page);
      const otto = page.getByRole("button", { name: /^Otto, .*This Mac$/ });
      await otto.focus();
      await endBox(page, { current: true, checking: false });
      await expect(card(page).getByTestId("b-announcer")).toHaveText(
        "This Mac is no longer connected to box",
      );
      await expect(otto).toBeFocused();
      expect(await calls(page)).toEqual([]);
    });

    test("#4281: a routine being written stays open with its words, and the card is there once it closes", async ({
      page,
    }) => {
      await open(page, "dark", ["box", "mini"]);
      await toBots(page);
      await connected(page);
      await showList(page);
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      await page.getByTestId("routines-view").getByTestId("new-routine").click();
      const editor = page.getByTestId("routine-editor");
      const field = editor.getByLabel("Instruction");
      await field.fill("Water the plants");
      await endBox(page, { current: true, checking: false });
      await expect(page.locator('.app[data-connection="lost"]')).toHaveCount(1);
      await expect(field).toHaveValue("Water the plants");
      await expect(field).toBeFocused();
      await expect(card(page)).toHaveCount(0);

      // The words aren't saved: it asks first, also with the computer gone, starting on the answer
      // that keeps them, which goes back to where the person was.
      await page.keyboard.press("Escape");
      await expect(editor.getByRole("button", { name: "Keep editing" })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(field).toBeFocused();
      await expect(field).toHaveValue("Water the plants");
      await editor.getByRole("button", { name: "Close", exact: true }).click();
      await expect(editor.getByRole("button", { name: "Keep editing" })).toBeFocused();
      await editor.getByRole("button", { name: "Discard" }).click();
      await expect(editor).toHaveCount(0);
      await expect(card(page)).toBeInViewport({ ratio: 1 });
      expect(await calls(page)).toEqual([]);
    });

    test("#4281: a computer's name being written in Settings, which closes: the keyboard goes to the card's title too", async ({
      page,
    }) => {
      await open(page, "dark", ["box", "mac-mini"]);
      await renames(page);
      await connected(page);
      const now = await computersAgain(page);
      await row(now, "mac-mini").locator(".mh-open").click();
      await now.getByRole("button", { name: "Rename mac-mini" }).click();
      const field = now.getByRole("textbox", { name: "New name for mac-mini" });
      await field.fill("Kitchen");
      await endBox(page, { current: true, checking: false });
      await expect(field).toHaveCount(0);
      await expect(title(page)).toBeFocused();
      await page.keyboard.press("Space");
      expect(await calls(page)).toEqual([]);
    });

    test("#4281: a field that stays keeps the keyboard, and the card is said by a screen reader", async ({
      page,
    }) => {
      await open(page, "dark", ["box", "mini"]);
      await toBots(page);
      await listed(page, 24);
      await showList(page);
      await page.getByRole("button", { name: /^Show all \d+ bots$/ }).click();
      const field = page.getByRole("searchbox", { name: "Filter bots" });
      await field.fill("Made");
      await endBox(page, { current: true, checking: false });
      await expect(card(page).getByTestId("b-announcer")).toHaveText(
        "This Mac is no longer connected to box",
      );
      await expect(field).toBeFocused();
      await page.keyboard.press("Space");
      await expect(field).toHaveValue("Made ");
      expect(await calls(page)).toEqual([]);
    });

    test("#4281: with nobody typing, the keyboard starts on the card's button", async ({
      page,
    }) => {
      await open(page, "dark", ["box", "mini"]);
      await toBots(page);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await endBox(page, { current: true, checking: false });
      await expect(card(page).getByRole("button", { name: "Connect again" })).toBeFocused();
    });
  });

// The computer in use reads only its own check, and Remove's sheet belongs to its entry: at phone
// width, dark.
test.describe("Settings › Computers, the computer in use, dark, at phone", () => {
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
            machine: { ...machine, check },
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

  test("#3973: the Remove sheet closes once another window removes its computer, and stays closed", async ({
    page,
  }) => {
    await open(page, "dark", MACHINES);
    await inUse(page, "homelab");
    const settings = await computersAgain(page);
    await row(settings, "homelab").locator(".mh-open").click();
    await settings.getByRole("button", { name: /^Remove Clawtrate from homelab/ }).click();
    const sheet = page.getByTestId("machine-remove");
    await expect(sheet).toBeVisible();
    await page.evaluate(() =>
      (window as unknown as { removedElsewhere(name: string): void }).removedElsewhere("homelab"),
    );
    await expect(sheet).toHaveCount(0);
    // Later, a different computer in use: its page opens with no sheet over it.
    await inUse(page, "mac-mini");
    const list = await computersAgain(page);
    await row(list, "mac-mini").locator(".mh-open").click();
    await expect(list.getByTestId("machine-page")).toBeVisible();
    await expect(page.getByTestId("machine-remove")).toHaveCount(0);
    expect(await calls(page)).toEqual([]);
  });

  test("#3973: Remove while another window sets a computer up says so, and removes nothing", async ({
    page,
  }) => {
    await open(page, "dark", MACHINES);
    await inUse(page, "homelab");
    const settings = await computersAgain(page);
    await row(settings, "homelab").locator(".mh-open").click();
    const remove = settings.getByRole("button", { name: /^Remove Clawtrate from homelab/ });
    // A setup that starts once the sheet is open: its Remove says so and runs nothing.
    await remove.click();
    const sheet = page.getByTestId("machine-remove");
    await setUpElsewhere(page);
    await sheet.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(sheet.getByTestId("setup-elsewhere")).toHaveText(
      "A computer is being set up in another window.",
    );
    await sheet.getByRole("button", { name: "Cancel" }).click();
    await expect(sheet).toHaveCount(0);
    // Pressed on the page while it runs: the line, and no sheet.
    await remove.click();
    await expect(settings.getByTestId("setup-elsewhere")).toHaveText(
      "A computer is being set up in another window.",
    );
    await expect(sheet).toHaveCount(0);
    expect(await calls(page)).toEqual([]);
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
    await settings.getByRole("button", { name: /^Add computer/ }).click();
    const ssh = settings.getByRole("button", { name: /^Set up over SSH/ });
    await ssh.click();
    await page
      .getByTestId("add-machine")
      .getByRole("button", { name: /setup code/i })
      .click();
    const code = page.getByTestId("other-computer");
    await code.getByRole("textbox", { name: "Setup code" }).fill("test-setup-code");
    await code.getByRole("textbox", { name: "Setup code" }).press("Enter");
    await expect
      .poll(() => calls(page))
      .toContainEqual({
        type: "otherComputerConnect",
        text: "test-setup-code",
        by: expect.any(String),
      });
    await code.getByRole("button", { name: "Close" }).click();
    await page.getByTestId("add-machine").getByRole("button", { name: "Close" }).click();
    await ssh.click();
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

test.describe("Settings › Computers, another computer, dark, at phone", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.name === "phone")!,
      "dark",
    ),
  );

  test("#4082: This Mac's row says Connected while another computer is in use, as the others do", async ({
    page,
  }) => {
    await open(page, "dark", ["box", "mini"]);
    await inUse(page, "box");
    const settings = await computersAgain(page);
    for (const name of ["This Mac", "mini"])
      await expect(
        row(settings, name).getByText("Connected").filter({ visible: true }),
      ).toHaveCount(1);
  });

  test("#4082: a computer by setup code not in use is removed from its page, from This Mac only", async ({
    page,
  }) => {
    const settings = await open(page, "dark", MACHINES);
    await row(settings, "studio").locator(".mh-open").click();
    await settings.getByRole("button", { name: "Remove studio from this Mac…" }).click();
    const sheet = page.getByTestId("machine-remove");
    await expect(sheet.locator("#machine-remove-line")).toHaveText(
      "Clawtrate and your bots keep running on studio.",
    );
    await sheet.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    expect(await calls(page)).toEqual([{ type: "otherComputerForget", homeId: "home-studio" }]);
    await expect(settings.getByTestId("machine-removed")).toHaveText(
      "Removed studio from this Mac.",
    );
    await expect(row(settings, "studio")).toHaveCount(0);
    await expect(row(settings, "homelab")).toHaveCount(1);
  });

  test("#4082: a code pasted on a computer's page that was for another says that one is connected, there only, and one for a computer no longer listed says so", async ({
    page,
  }) => {
    const settings = await open(page, "dark", ["mini"]);
    const answer = await answerCodes(page);
    await endStudioAway(page);
    await row(settings, "studio").locator(".mh-open").click();
    const away = settings.getByTestId("machine-away");
    const press = away.getByRole("button", { name: "Paste a setup code" });
    const sheet = page.getByTestId("other-computer");
    const field = sheet.getByRole("textbox", { name: "Setup code" });
    const connect = async () => {
      await press.click();
      // Each time an empty field: no code is kept from the try before.
      await expect(field).toHaveValue("");
      await field.fill("made-up-code");
      const before = (await calls(page)).length;
      await field.press("Enter");
      await expect.poll(async () => (await calls(page)).length).toBe(before + 1);
    };
    await connect();
    await answer({ kind: "gone" });
    await expect(sheet.getByTestId("other-problem")).toHaveText(
      "studio isn't on this list anymore.",
    );
    await sheet.getByRole("button", { name: "Close" }).click();

    await connect();
    await answer({ kind: "another", name: "office", was: "new" });
    await expect(sheet).toHaveCount(0);
    const line = settings.getByTestId("code-another");
    await expect(line).toHaveText(
      "That code was for office, so office was added. studio still isn't connected.",
    );
    await expect(away.getByTestId("machine-state")).toHaveText("Not connected");
    await expect(press).toBeVisible();
    await picture(page, "several-computers-code-another-dark-phone.png");
    await settings.getByRole("button", { name: "Back to Computers" }).click();
    await row(settings, "studio").locator(".mh-open").click();
    await expect(press).toBeVisible();
    await expect(line).toHaveCount(0);

    await connect();
    await answer({ kind: "another", name: "office", was: "connected" });
    await expect(line).toHaveText(
      "That code was for office, which is already connected. studio still isn't.",
    );
    await picture(page, "several-computers-code-another-connected-dark-phone.png");

    await connect();
    await answer({ kind: "another", name: "office", was: "away" });
    await expect(line).toHaveText(
      "That code was for office, so office is connected again. studio still isn't.",
    );
    await picture(page, "several-computers-code-another-again-dark-phone.png");
  });

  test("#4269: a code whose connection isn't up yet closes the sheet and says it is still connecting, and connected only once it is", async ({
    page,
  }) => {
    const settings = await open(page, "dark", ["mini"]);
    const answer = await answerCodes(page);
    await endStudioAway(page);
    await row(settings, "studio").locator(".mh-open").click();
    const away = settings.getByTestId("machine-away");
    await away.getByRole("button", { name: "Paste a setup code" }).click();
    const sheet = page.getByTestId("other-computer");
    await sheet.getByRole("textbox", { name: "Setup code" }).fill("made-up-code");
    await sheet.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(away.getByTestId("machine-state")).toHaveText("Connecting…");
    await studioBack(page, "connecting");
    await answer({ kind: "connecting", name: "studio" });
    await expect(sheet).toHaveCount(0);
    const announced = settings.getByTestId("b-announcer");
    const state = away.getByTestId("machine-state");
    await expect(announced).toHaveText("Still connecting to studio…");
    await expect(state).toHaveText("Connecting…");
    await studioBack(page, "connected");
    await expect(state).toHaveText("Connected");
    await expect(announced).toHaveText("Connected");

    // One whose tries were given up is offline: Retry is on its row, and only then.
    await studioBack(page, "connecting");
    await settings.getByRole("button", { name: "Back to Computers" }).click();
    const retry = row(settings, "studio").getByRole("button", { name: "Retry studio" });
    await expect(row(settings, "studio")).toContainText("Connecting…");
    await expect(retry).toHaveCount(0);
    await studioBack(page, "offline");
    await expect(row(settings, "studio")).toContainText("Offline");
    await expect(retry).toBeVisible();
  });

  test("#4082: a computer whose session ended is out of the sidebar, with no Retry there", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on&access=admin`, "dark");
    await page.evaluate(() => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      fixture.setState((state) => {
        const home = { tasksByBot: {}, bots: [], connected: false, current: false };
        return {
          ...state,
          botHomeId: "home-here",
          botHomes: [
            {
              id: "home-here",
              name: "this Mac",
              kind: "here",
              current: true,
              connected: true,
              gatewayId: state.connection.gatewayId,
              bots: state.bots,
              tasksByBot: state.tasksByBot,
            },
            { ...home, id: "home-office", name: "office", kind: "code" },
            { ...home, id: "home-studio", name: "studio", kind: "code", ended: true },
          ],
        };
      });
    });
    await page.getByRole("button", { name: "Back to bots" }).click();
    // One that is only offline keeps its Retry.
    await expect(page.getByRole("button", { name: "Retry office" })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Retry studio" })).toHaveCount(0);
  });

  test("#4082: a Remove turned down while another change runs goes through after it, and that line goes", async ({
    page,
  }) => {
    const settings = await open(page, "dark", MACHINES);
    await writeFailsOnce(page, "mac-mini");
    await row(settings, "mac-mini").locator(".mh-open").click();
    await settings.getByRole("button", { name: "Remove Clawtrate from mac-mini…" }).click();
    const sheet = page.getByTestId("machine-remove");
    const remove = sheet.getByRole("button", { name: "Remove", exact: true });
    await removingElsewhere(page);
    await remove.click();
    await expect(sheet.getByTestId("setup-elsewhere")).toBeVisible();
    await page.evaluate(() => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      fixture.setState((state) => {
        const { setup: _, ...machine } = state.connection.machine!;
        return { ...state, connection: { ...state.connection, machine } };
      });
    });
    await remove.click();
    // What came of this press, alone.
    await expect(sheet.getByRole("alert")).toHaveText(
      "Couldn't update the list of computers. mac-mini is still on it.",
    );
    await expect(sheet.getByTestId("setup-elsewhere")).toHaveCount(0);
  });

  test("#4227: once a removal failed, Only remove it from this Mac and Try again go to the host before the window hears that the removal ended, and the host's busy is said", async ({
    page,
  }) => {
    const settings = await open(page, "dark", ["box", "mini"]);
    // The host's own order: its answer first, and the state that its change ended after. Here that
    // state never comes, so each press is made while the window still reads a removal under way.
    await page.evaluate(() => {
      const host = window as unknown as Fixture;
      const fixture = host.clawtrateFixture;
      const { invoke } = fixture;
      let forgets = 0;
      fixture.invoke = async (command) => {
        if (command.type === "machineRemove") {
          host.machineCalls.push(command);
          fixture.setState((state) => ({
            ...state,
            connection: {
              ...state.connection,
              machine: { ...state.connection.machine!, setup: { removal: true } },
            },
          }));
          return { state: "remove-failed", at: "service" };
        }
        if (command.type !== "machineForget") return invoke(command);
        host.machineCalls.push(command);
        return { state: ++forgets === 1 ? "busy" : "removed" };
      };
    });
    await row(settings, "box").locator(".mh-open").click();
    await settings.getByRole("button", { name: "Remove Clawtrate from box…" }).click();
    const sheet = page.getByTestId("machine-remove");
    await sheet.getByRole("button", { name: "Remove", exact: true }).click();
    const remove = { type: "machineRemove", homeId: "home-box" };
    const forget = { type: "machineForget", homeId: "home-box" };
    const only = sheet.getByRole("button", { name: "Only remove it from this Mac", exact: true });
    await only.click();
    await expect.poll(() => calls(page)).toEqual([remove, forget]);
    // Another change did run there: the host changed nothing, and the sheet says so.
    const refused = sheet.getByTestId("setup-elsewhere");
    await expect(refused).toHaveText(
      "A computer is being added or removed. Try again when that's done.",
    );
    // Try again is sent too, and that line goes.
    await sheet.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => calls(page)).toEqual([remove, forget, remove]);
    await expect(refused).toHaveCount(0);
    await only.click();
    await expect(sheet).toHaveCount(0);
    expect(await calls(page)).toEqual([remove, forget, remove, forget]);
  });

  test("#4082: set up again from another window, the sheet of its unsaved removal asks afresh, and nothing is removed without that press", async ({
    page,
  }) => {
    const settings = await open(page, "dark", MACHINES);
    await writeFailsOnce(page, "mac-mini");
    await row(settings, "mac-mini").locator(".mh-open").click();
    await settings.getByRole("button", { name: "Remove Clawtrate from mac-mini…" }).click();
    const sheet = page.getByTestId("machine-remove");
    const remove = sheet.getByRole("button", { name: "Remove", exact: true });
    await remove.click();
    await expect(sheet.getByRole("button", { name: "Try again" })).toBeVisible();
    // Another window set it up again: connected, and the host's failure gone.
    await page.evaluate(() => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      fixture.setState((state) => {
        const machine = state.connection.machine!;
        const list = machine.list!.map((each) =>
          each.target === "mac-mini" ? { ...each, revoked: false, removal: null } : each,
        );
        return {
          ...state,
          botHomes: state.botHomes!.map((home) =>
            home.id === "home-mac-mini" ? { ...home, connected: true } : home,
          ),
          connection: { ...state.connection, machine: { ...machine, kept: list[0]!, list } },
        };
      });
    });
    await expect(sheet.getByRole("button", { name: "Try again" })).toHaveCount(0);
    await expect(sheet.getByRole("alert")).toHaveCount(0);
    await expect(sheet.locator("#machine-remove-line")).toHaveText(
      "Clawtrate and its bots stop there, including any bot that's working. They can't be reached from this Mac, a phone or another computer any more. Your bots, their files and any accounts you connected stay on mac-mini. Install again to bring them back.",
    );
    expect(await calls(page)).toHaveLength(1);
    await remove.click();
    await expect(sheet).toHaveCount(0);
    expect(await calls(page)).toHaveLength(2);
  });

  test("#4082: Remove while this window sets a computer up says a computer is being added", async ({
    page,
  }) => {
    const settings = await open(page, "dark", MACHINES);
    await settings.getByRole("button", { name: /^Add computer/ }).click();
    await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
    const add = page.getByTestId("add-machine");
    await add.getByRole("textbox").fill("box");
    await add.getByRole("button", { name: "Add", exact: true }).click();
    const { by } = (await calls(page))[0] as { by: string };
    await page.getByTestId("machine-run").getByRole("button", { name: "Back" }).click();
    await settings.getByRole("button", { name: "Back to Computers" }).click();
    // This window's own setup, as the host says it.
    await page.evaluate((by) => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          machine: { ...state.connection.machine!, setup: { by } },
        },
      }));
    }, by);
    await row(settings, "homelab").locator(".mh-open").click();
    await settings.getByRole("button", { name: "Remove Clawtrate from homelab…" }).click();
    await expect(settings.getByTestId("setup-elsewhere")).toHaveText(
      "A computer is being added or removed. Try again when that's done.",
    );
    await expect(page.getByTestId("machine-remove")).toHaveCount(0);
    expect((await calls(page)).map((call) => call.type)).toEqual(["machineAdd"]);
  });

  test("#4227: a computer by setup code whose Remove gets no answer keeps its sheet, says so, and Try again removes it", async ({
    page,
  }) => {
    const settings = await open(page, "dark", ["mini"]);
    await losesAnswer(page, "otherComputerForget");
    await row(settings, "studio").locator(".mh-open").click();
    await settings.getByRole("button", { name: /^Remove studio from/ }).click();
    const sheet = page.getByTestId("machine-remove");
    await sheet.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(sheet.getByRole("alert")).toHaveText("Couldn't confirm that studio was removed.");
    await expect(sheet.getByRole("button", { name: /^Only remove it/ })).toHaveCount(0);
    await sheet.getByRole("button", { name: "Try again" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(settings.getByTestId("machine-removed")).toContainText("Removed studio from");
  });

  test("#4227: Only remove it from this Mac whose answer is lost keeps the sheet, and Try again makes that press again", async ({
    page,
  }) => {
    const settings = await open(page, "dark", ["box"]);
    // Remove couldn't reach it; the first Only remove it gets no answer, the next one does.
    await page.evaluate(() => {
      const host = window as unknown as Fixture;
      const fixture = host.clawtrateFixture;
      const invoke = fixture.invoke;
      let forgets = 0;
      fixture.invoke = async (command) => {
        if (command.type !== "machineRemove" && command.type !== "machineForget")
          return invoke(command);
        host.machineCalls.push(command);
        if (command.type === "machineRemove") return { state: "remove-failed", at: "reach" };
        if (++forgets === 1) throw new Error("The answer was lost.");
        (window as unknown as { removedElsewhere(name: string): void }).removedElsewhere("box");
        return { state: "removed" };
      };
    });
    await row(settings, "box").locator(".mh-open").click();
    await settings.getByRole("button", { name: /^Remove Clawtrate from box/ }).click();
    const sheet = page.getByTestId("machine-remove");
    await sheet.getByRole("button", { name: "Remove", exact: true }).click();
    await sheet.getByRole("button", { name: /^Only remove it from/ }).click();
    await expect(sheet.getByRole("alert")).toHaveText("Couldn't confirm that box was removed.");
    await expect(sheet.getByRole("button", { name: /^Only remove it/ })).toHaveCount(0);
    await sheet.getByRole("button", { name: "Try again" }).click();
    await expect(sheet).toHaveCount(0);
    expect((await calls(page)).map((call) => call.type)).toEqual([
      "machineRemove",
      "machineForget",
      "machineForget",
    ]);
  });

  test("#4227: Cancel ends a Connect again that waits for its check, from the page, in use or not", async ({
    page,
  }) => {
    const settings = await open(page, "dark", ["box", "mini"]);
    await endBox(page, { current: false, checking: false });
    await row(settings, "box").locator(".mh-open").click();
    await connecting(page, "box", true);
    const prompt = page.getByTestId("tailscale-check");
    await prompt.getByRole("button", { name: "Later" }).click();
    await settings.getByTestId("machine-away").getByRole("button", { name: "Cancel" }).click();
    const cancel = { type: "machineConnectAgain", cancel: true, homeId: "home-box" };
    expect(await calls(page)).toEqual([cancel]);

    await settings.getByRole("button", { name: "Back to Computers" }).click();
    await endBox(page, { current: true, checking: false });
    const now = await computersAgain(page);
    await row(now, "box").locator(".mh-open").click();
    const card = now.getByTestId("other-ended");
    await expect(card.getByRole("button")).toHaveText(["Cancel", "Verify"]);
    await card.getByRole("button", { name: "Cancel" }).click();
    expect(await calls(page)).toEqual([cancel, cancel]);
  });

  test("#4281: a long list of the other computers' bots scrolls above the card, and Settings has no card over it", async ({
    page,
  }) => {
    await open(page, "dark", ["box", "mini"]);
    await toBots(page);
    await endBox(page, { current: true, checking: false });
    await listed(page, 24);
    const card = await endedInWindow(page, "box", "Connect again");
    const roster = page.getByRole("list", { name: "Bot list" });
    expect(await roster.evaluate((list) => list.scrollHeight > list.clientHeight)).toBe(true);

    await openComputers(page);
    await settingsPage(page).getByRole("button", { name: "Back to settings" }).click();
    await expect(settingsPage(page).getByRole("button", { name: "Back to chats" })).toBeVisible();
    await expect(card).toBeHidden();
    await settingsPage(page).getByRole("button", { name: "Back to chats" }).click();
    await expect(card).toBeInViewport({ ratio: 1 });
  });

  test("#4227: Connect again pressed in the window, over the bots that ended, says why while a removal runs", async ({
    page,
  }) => {
    await open(page, "dark", ["box", "mini"]);
    await endBox(page, { current: true, checking: false });
    await removingElsewhere(page);
    const cover = page.getByTestId("other-screen");
    if (await settingsPage(page).isVisible()) await page.keyboard.press("Escape");
    const again = cover.getByRole("button", { name: "Connect again" });
    await again.click();
    await expect(cover.getByTestId("setup-elsewhere")).toHaveText(
      "A computer is being added or removed. Try again when that's done.",
    );
    expect(await calls(page)).toEqual([]);
  });

  test("#4227: after Connect again and Verify the keyboard is still on the page, and each new state is announced", async ({
    page,
  }) => {
    const settings = await open(page, "dark", ["box", "mini"]);
    await endBox(page, { current: false, checking: false });
    await row(settings, "box").locator(".mh-open").click();
    const away = settings.getByTestId("machine-away");
    const title = page.locator("#b-section-title");
    const announced = settings.getByTestId("b-announcer");

    // From the keyboard: its button goes as it connects, and focus goes to the page's title.
    await away.getByRole("button", { name: "Connect again" }).focus();
    await page.keyboard.press("Enter");
    await connecting(page, "box", false);
    await expect(title).toBeFocused();
    await expect(announced).toHaveText("Connecting…");

    // Its check: the prompt opens for it, and Later gives the page back.
    await connecting(page, "box", true);
    const prompt = page.getByTestId("tailscale-check");
    await prompt.getByRole("button", { name: "Later" }).click();
    await expect(announced).toHaveText("Tailscale needs you to verify access to box.");
    await expect(title).toBeFocused();
    await away.getByRole("button", { name: "Verify" }).focus();
    await page.keyboard.press("Enter");
    await prompt.getByRole("button", { name: "Verify with Tailscale" }).click();
    await expect(away.getByRole("button", { name: "Verify" })).toBeFocused();
    await connectEnded(page, "box");
    await expect(title).toBeFocused();
    await expect(announced).toHaveText("Connected");

    // Nothing pressed since: a later change of its own moves and says nothing.
    await away.getByRole("button", { name: "Switch to box" }).focus();
    await offline(page, "box");
    await expect(away.getByTestId("machine-state")).toHaveText("Offline");
    await expect(announced).toHaveText("Connected");

    // What was said of this computer isn't left for the next page.
    await settings.getByRole("button", { name: "Back to Computers" }).click();
    await expect(announced).toBeEmpty();
  });
});
