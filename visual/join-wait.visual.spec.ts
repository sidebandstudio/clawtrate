// This device's wait for a yes (#4124) wherever an add is shown, dark, at 1440 and at phone width:
// the setup code's sheet, light too, an add over SSH, and this Mac's own card on the first-run page,
// in Settings › Computers and in place of a chat; Cancel and Enter link in each; and how a wait
// ended. Connect again's cards are in `several-computers.visual.spec.ts`. The host is the fixture's
// (`?other=`, `?background=`); every name, address and command here is made up.
import { test, type Page } from "@playwright/test";
import type {
  BridgeCommand,
  ClawtrateState,
  EngineAgent,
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
  SIZES,
  type Theme,
} from "./fixture.ts";

const LINK = "clawtrate://pair?host=studio.example.net&code=PICTURESONLYABCDEFGH";
const ON = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;
const FIRST = "scene=first-bot&access=admin&accounts=none";
/** What `pair --here` prints there, and what the page says of it. */
const HERE_LINK = `clawtrate://pair?host=127.0.0.1%3A4790&code=PICTURESONLYABCDEFGH&key=${"k".repeat(43)}`;
/** Links from elsewhere: another computer's setup code, and another command's. */
const OTHER_LINK = "clawtrate://pair?host=mini.example.net&code=PICTURESONLYABCDEFGH";
const OTHER_HERE_LINK = `${HERE_LINK.slice(0, -1)}m`;
const PRINTS = "It prints a link. Press Enter link and paste it here.";
const COMMAND = "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine";
const WAITING = "Waiting for your yes on another device.";
const ENDS = [
  ["declined", "The request to connect was turned down."],
  ["expired", "No one answered in time."],
  ["closed", "The connection closed before anyone answered."],
] as const;
/** With nobody there to say yes: on this Mac, and on another computer. */
const NOBODY = [
  "This app can't be let back in yet",
  "It needs a yes on another device, and there isn't one. An administrator of this Mac can make your account an administrator too. Then press Connect again. Your account can be changed back afterwards.",
] as const;
const nobodyThere = (computer: string, then: string) =>
  `It needs a yes on another device, and there isn't one. An administrator of ${computer} can make your account there an administrator too. Then ${then}. Your account can be changed back afterwards.`;

type Fixture = {
  sent: BridgeCommand[];
  invoke(command: { type: string }): Promise<unknown>;
  openLink(raw: string): void;
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
};
/** How many times the window sent `type`. */
const sent = (page: Page, type: string) =>
  page.evaluate(
    (type) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
        (command) => command.type === type,
      ).length,
    type,
  );
const connection = (page: Page, change: Partial<ClawtrateState["connection"]>) =>
  page.evaluate((change) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, ...change },
    }));
  }, change);

/** Presses Cancel, or `name`, shown while the clock is held: in its first half second it takes none. */
async function cancel(
  page: Page,
  within: ReturnType<Page["getByTestId"]>,
  type: string,
  name = "Cancel",
) {
  const button = within.getByRole("button", { name });
  await passes(page, 499);
  await button.click();
  expect(await sent(page, type)).toBe(0);
  await passes(page, 1);
  await button.click();
  expect(await sent(page, type)).toBe(1);
}

async function computers(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Computers/ })
    .first()
    .click();
  return settings;
}

/** Another app opens `link`, as Terminal does. */
const openLink = (page: Page, link: string) =>
  page.evaluate(
    (url) => (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.openLink(url),
    link,
  );

/** When a second link comes after the first: with it, or at once after the page drew the first. */
const GAPS = ["at the same moment", "within a moment"] as const;
/** The page has done what it had to do. */
const passesAll = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
/** Another app opens `first`, and then `second`. */
const openTwo = (page: Page, first: string, second: string, gap: (typeof GAPS)[number]) =>
  page.evaluate(
    ([first, second, drawn]) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      // Called once the page has drawn the first link, before it does anything more for it.
      const watch = new MutationObserver(() => {
        watch.disconnect();
        clawtrateFixture.openLink(second);
      });
      if (drawn) watch.observe(document.body, { childList: true, subtree: true });
      clawtrateFixture.openLink(first);
      if (!drawn) clawtrateFixture.openLink(second);
    },
    [first, second, gap === "within a moment"] as const,
  );

/** Settings › Computers' setup code sheet. */
async function codeSheet(page: Page, other: string, theme?: Theme) {
  await openFixture(page, `${ON}&other=${other}`, theme);
  await connection(page, { engine: true, computer: "this Mac" });
  const settings = await computers(page);
  await settings.getByRole("button", { name: /^Add computer/ }).click();
  await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
  const add = page.getByTestId("add-machine");
  const open = () => add.getByRole("button", { name: /^Have a setup code/ }).click();
  await open();
  const sheet = page.getByTestId("other-computer");
  const field = sheet.getByRole("textbox", { name: "Setup code" });
  const connect = async () => {
    await field.fill(LINK);
    await field.press("Enter");
  };
  return { sheet, field, connect, open };
}

/** Presses Enter link in `card`: its wait ends and the sheet opens with the empty field ready. */
async function enterLink(page: Page, card: ReturnType<Page["getByTestId"]>, type: string) {
  await expect(card.getByText(PRINTS)).toBeVisible();
  await cancel(page, card, type, "Enter link");
  const sheet = page.getByTestId("other-computer");
  const field = sheet.getByRole("textbox", { name: "Setup code" });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");
  await expect(
    sheet.getByText("Paste the setup code or link from the computer your bots run on."),
  ).toBeVisible();
  await field.fill(HERE_LINK);
  await expect(sheet.getByTestId("other-leads")).toHaveText(
    "It leads to the computer that made it.",
  );
  return sheet;
}

/** An add of studio over SSH, as the host says it, over the first run's page. */
async function adding(page: Page, run: Partial<MachineRun>, waits: boolean) {
  await connection(page, {
    machine: {
      kept: null,
      run: { name: "studio", step: "connect", status: "running", results: {}, ...run },
      ...(waits && { setup: { join: { expiresAt: 0, command: COMMAND, way: "here" } } }),
    },
  });
}
const AGENTS: EngineAgent[] = [
  {
    agent: "claude",
    state: "not-signed-in",
    canInstall: true,
    canSignIn: true,
    installCommand: null,
    installing: false,
    installUnfinished: false,
    signingIn: false,
    lastSignIn: null,
  },
];
/** The first run on the app's own engine, as its owner, with studio found over SSH. */
async function firstRun(page: Page, query: string) {
  await openFixture(page, `${FIRST}&${query}`);
  await page.evaluate((engineAgents) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
    const studio = {
      name: "studio",
      names: ["studio"],
      from: ["ssh"],
      windows: false,
      online: null,
    };
    clawtrateFixture.invoke = (command) =>
      command.type === "machinesFound"
        ? Promise.resolve([studio])
        : command.type === "machineAdd"
          ? Promise.resolve({ state: "started" })
          : invoke(command);
    clawtrateFixture.setState((state) => ({ ...state, engineAgents }));
  }, AGENTS);
  await connection(page, {
    engine: true,
    computer: "this Mac",
    scopes: ["read", "operate", "manage", "owner"],
  });
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`a wait for a yes at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#4124: the setup code's sheet waits for a yes, and Cancel brings its empty field back", async ({
      page,
    }) => {
      const { sheet, field, connect } = await codeSheet(page, "waiting");
      await holdClock(page);
      await connect();
      await expect(sheet.getByTestId("join-wait").getByText(WAITING).first()).toBeFocused();
      await expect(
        sheet.getByText("No other device? Run this in Terminal on studio.example.net:"),
      ).toBeVisible();
      await expect(sheet.locator("code")).toHaveText(COMMAND);
      await expect(sheet.getByRole("status").filter({ hasText: WAITING })).toHaveCount(1);
      await expect(field).toHaveCount(0);
      await picture(page, `join-wait-code-dark-${size.name}.png`);
      await cancel(page, sheet, "otherComputerCancel");
      await expect(field).toBeFocused();
      await expect(field).toHaveValue("");
      await expect(sheet.getByRole("alert")).toHaveCount(0);
    });

    test("#4124: Enter link in the setup code's sheet ends its wait and brings the empty field back for the link", async ({
      page,
    }) => {
      const { sheet, connect } = await codeSheet(page, "waiting");
      await holdClock(page);
      await connect();
      await enterLink(page, sheet, "otherComputerCancel");
      await picture(page, `join-wait-link-dark-${size.name}.png`);
    });

    test("#4124: the command's link, opened while the setup code's sheet waits, ends the wait and is in the field", async ({
      page,
    }) => {
      const { sheet, field, connect } = await codeSheet(page, "waiting");
      await connect();
      await expect(sheet.getByText(PRINTS)).toBeVisible();
      // A link for another computer's address isn't for this wait: it is there once that is over.
      await openLink(page, LINK);
      await expect(sheet.getByText(PRINTS)).toBeVisible();
      expect(await sent(page, "otherComputerCancel")).toBe(0);
      await openLink(page, HERE_LINK);
      await expect(field).toHaveValue(HERE_LINK);
      await expect(field).toBeFocused();
      await expect(sheet.getByTestId("other-leads")).toHaveText(
        "It leads to the computer that made it.",
      );
      expect(await sent(page, "otherComputerCancel")).toBe(1);
    });

    test("#4124: the command's link, opened while an add over SSH waits, ends the wait and opens the sheet with it", async ({
      page,
    }) => {
      await firstRun(page, "other=waiting");
      await page.getByRole("button", { name: "Use studio" }).click();
      await adding(page, {}, true);
      await expect(page.getByTestId("machine-run").getByText(PRINTS)).toBeVisible();
      await openLink(page, HERE_LINK);
      const sheet = page.getByTestId("other-computer");
      await expect(sheet.getByRole("textbox", { name: "Setup code" })).toHaveValue(HERE_LINK);
      expect(await sent(page, "otherComputerCancel")).toBe(1);
    });

    test("#4124: a link whose computer can't be reached says so, and that its code wasn't sent", async ({
      page,
    }) => {
      const { sheet, field } = await codeSheet(page, "not-reached");
      await field.fill(HERE_LINK);
      await field.press("Enter");
      await expect(sheet.getByRole("alert")).toHaveText(
        "Clawtrate can't reach the computer that made this link.The code in it wasn't sent. Connect to that computer over SSH first. While it waits for your yes, press Enter link and paste the link.",
      );
      await picture(page, `join-wait-link-not-reached-dark-${size.name}.png`);
    });

    test("#4124: Enter link in an add over SSH ends its wait and opens the sheet for the link", async ({
      page,
    }) => {
      await firstRun(page, "other=waiting");
      await page.getByRole("button", { name: "Use studio" }).click();
      await holdClock(page);
      await adding(page, {}, true);
      await enterLink(page, page.getByTestId("machine-run"), "otherComputerCancel");
    });

    test("#4124: Enter link pressed as a wait ended opens no sheet, and the screen says how it ended", async ({
      page,
    }) => {
      await firstRun(page, "other=waiting");
      // The host's answer when there was no wait any more: it said how that one ended before.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        const { invoke } = clawtrateFixture;
        clawtrateFixture.invoke = (command) => {
          if (command.type !== "otherComputerCancel") return invoke(command);
          clawtrateFixture.setState((state) => ({
            ...state,
            connection: {
              ...state.connection,
              machine: {
                kept: null,
                run: {
                  name: "studio",
                  step: "connect",
                  status: "stopped",
                  results: { connect: { state: "join-declined" } },
                },
              },
            },
          }));
          return invoke(command).then(() => false);
        };
      });
      await page.getByRole("button", { name: "Use studio" }).click();
      await holdClock(page);
      await adding(page, {}, true);
      const shown = page.getByTestId("machine-run");
      await cancel(page, shown, "otherComputerCancel", "Enter link");
      await expect(shown.getByText("The request to connect was turned down.")).toBeVisible();
      await expect(shown.getByRole("button", { name: "Try again" })).toBeVisible();
      await expect(shown.getByRole("button", { name: "Enter link" })).toHaveCount(0);
      await expect(page.getByTestId("other-computer")).toHaveCount(0);
    });

    test("#4124: the setup code's sheet says what to add for a computer at an address its owner gave it", async ({
      page,
    }) => {
      const { sheet, connect } = await codeSheet(page, "waiting-own-address");
      await connect();
      await expect(sheet.locator("code")).toHaveText(COMMAND);
      await expect(
        sheet.getByText(
          "You set up this computer's address yourself. Add --host and that address to the command.",
        ),
      ).toBeVisible();
      await picture(page, `join-wait-code-own-address-dark-${size.name}.png`);
    });

    for (const [ended, line] of ENDS)
      test(`#4124: the setup code's sheet says how a wait ended: ${ended}`, async ({ page }) => {
        const { sheet, connect } = await codeSheet(page, `not-let-in-${ended}`);
        await connect();
        await expect(sheet.getByRole("alert")).toHaveText(
          `${line}That code is used up. On that computer, click Clawtrate in the menu bar, then Connect a device. For a team, an Owner can choose that computer in Settings › Computers and click Make a code.`,
        );
        await picture(page, `join-wait-code-${ended}-dark-${size.name}.png`);
      });

    test("#4124: with nobody there to say yes, the setup code's sheet says what helps and keeps its code", async ({
      page,
    }) => {
      const { sheet, field, connect } = await codeSheet(page, "not-let-in-nobody");
      await connect();
      await expect(sheet.getByRole("alert")).toHaveText(
        `This app can't be let in yet.${nobodyThere("studio.example.net", "connect again")}`,
      );
      await expect(field).toHaveValue(LINK);
      await picture(page, `join-wait-code-nobody-dark-${size.name}.png`);
      // The same code again, once it can work.
      await sheet.getByRole("button", { name: "Connect", exact: true }).click();
      await expect.poll(() => sent(page, "otherComputerConnect")).toBe(2);
    });

    test("#6058: Add names a computer to reconnect to when cancelled devices cannot be saved", async ({
      page,
    }) => {
      await firstRun(page, "other=waiting");
      await page.getByRole("button", { name: "Use studio" }).click();
      const connect = { state: "removals-full", waiting: "workshop" };
      await adding(page, { status: "stopped", results: { connect } }, false);
      const shown = page.getByTestId("machine-run");
      await expect(
        shown.getByRole("heading", { name: "Clawtrate can't add a computer right now." }),
      ).toBeVisible();
      await expect(
        shown.getByText(
          "It still has to remove devices from connections you cancelled, and it can't save that list on this computer. Connect to workshop again so Clawtrate can finish removing them, then try again.",
          { exact: true },
        ),
      ).toBeVisible();
      await expect(shown.getByRole("button", { name: "Try again" })).toBeVisible();
      await picture(page, `join-wait-ssh-removals-full-dark-${size.name}.png`);
    });

    test("#4124: with nobody there to say yes, an add over SSH says what helps, with Try again", async ({
      page,
    }) => {
      await firstRun(page, "other=waiting");
      await page.getByRole("button", { name: "Use studio" }).click();
      await adding(
        page,
        { status: "stopped", results: { connect: { state: "join-nobody" } } },
        false,
      );
      const shown = page.getByTestId("machine-run");
      await expect(shown.getByRole("heading", { name: /^This app/ })).toHaveText(
        "This app can't be let in yet",
      );
      await expect(shown.getByText(nobodyThere("studio", "press Try again"))).toBeVisible();
      await expect(shown.getByRole("button", { name: "Try again" })).toBeVisible();
      await picture(page, `join-wait-ssh-nobody-dark-${size.name}.png`);
    });

    test("#4124: with nobody to say yes, the window and this Mac's card say what helps, with the buttons of a wait that ended", async ({
      page,
    }) => {
      const [title, line] = NOBODY;
      await openFixture(page, `${ON}&background=nobody`);
      const cover = page.getByTestId("background-screen").getByTestId("background-engine");
      await expect(cover.getByText(title, { exact: true })).toBeVisible();
      await expect(cover.locator("small")).toHaveText(line);
      await expect(cover.getByRole("button")).toHaveText(["Open without them", "Connect again"]);
      await picture(page, `join-wait-cover-nobody-dark-${size.name}.png`);
      await firstRun(page, "background=nobody-beside");
      const card = page.getByTestId("where-bots-live").getByTestId("background-engine");
      await expect(card.getByText(title, { exact: true })).toBeVisible();
      await expect(card.locator("small")).toHaveText(line);
      await expect(card.getByRole("button")).toHaveText(["Connect again"]);
      await picture(page, `join-wait-first-run-nobody-dark-${size.name}.png`);
    });

    test("#4124: with nobody to say yes, this Mac's card says what helps in Settings › Computers, light", async ({
      page,
    }) => {
      await openFixture(page, `${ON}&background=nobody-beside`, "light");
      const card = (await computers(page)).getByTestId("background-engine");
      await expect(card.getByText(NOBODY[0], { exact: true })).toBeVisible();
      await expect(card.getByRole("button")).toHaveText(["Connect again"]);
      await picture(page, `join-wait-computers-nobody-light-${size.name}.png`);
    });

    test("#4124: an add over SSH waits for a yes in its last step, and Cancel goes back to the computers", async ({
      page,
    }) => {
      await firstRun(page, "other=waiting");
      await page.getByRole("button", { name: "Use studio" }).click();
      await holdClock(page);
      await adding(page, {}, true);
      const shown = page.getByTestId("machine-run");
      await expect(shown.getByTestId("join-wait").getByText(WAITING).first()).toBeVisible();
      await expect(
        shown.getByText("No other device? Run this in Terminal on studio:"),
      ).toBeVisible();
      await expect(shown.locator("code")).toHaveText(`${COMMAND} --here`);
      await picture(page, `join-wait-ssh-dark-${size.name}.png`);
      await cancel(page, shown, "otherComputerCancel");
      await adding(
        page,
        { status: "stopped", results: { connect: { state: "join-cancelled" } } },
        false,
      );
      await expect(shown).toHaveCount(0);
      await expect(page.getByTestId("where-bots-live")).toBeVisible();
      await expect(page.getByRole("alert")).toHaveCount(0);
      // Another window adds one: the computer whose add was cancelled isn't shown under way again.
      await adding(page, { name: "mini" }, false);
      await expect(shown).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Use studio" })).toBeVisible();
    });

    for (const [ended, line] of ENDS)
      test(`#4124: an add over SSH says how a wait ended, with Try again: ${ended}`, async ({
        page,
      }) => {
        await firstRun(page, "other=waiting");
        await page.getByRole("button", { name: "Use studio" }).click();
        await adding(
          page,
          { status: "stopped", results: { connect: { state: `join-${ended}` } } },
          false,
        );
        const shown = page.getByTestId("machine-run");
        await expect(shown.getByRole("heading", { name: /^Couldn't connect/ })).toHaveText(
          "Couldn't connect this Mac to studio.",
        );
        await expect(shown.getByText(line)).toBeVisible();
        await expect(shown.getByRole("button", { name: "Try again" })).toBeVisible();
        await picture(page, `join-wait-ssh-${ended}-dark-${size.name}.png`);
      });

    test("#4124: this Mac's card waits for a yes on the first-run page, with Cancel", async ({
      page,
    }) => {
      await firstRun(page, "background=waiting-beside");
      const card = page.getByTestId("where-bots-live").getByTestId("background-engine");
      await expect(card.getByText("Run this in Terminal on this Mac:")).toBeVisible();
      await expect(card.locator("code")).toHaveText(`${COMMAND} --here`);
      // One under the other, never side by side.
      const [title, line] = await Promise.all(
        [WAITING, "No other device?"].map((text) => card.getByText(text).first().boundingBox()),
      );
      expect(line!.x).toBe(title!.x);
      expect(line!.y).toBeGreaterThanOrEqual(title!.y + title!.height);
      await expect(card.getByRole("button")).toHaveText(["", "Cancel", "Enter link"]);
      await picture(page, `join-wait-first-run-dark-${size.name}.png`);
      // The wait again, from a moment the test knows.
      const was = await page.evaluate(
        () =>
          (
            window as unknown as { clawtrateFixture: { getState(): ClawtrateState } }
          ).clawtrateFixture.getState().connection.backgroundEngine!,
      );
      const { join: _, ...without } = was;
      await connection(page, { backgroundEngine: without });
      await expect(card.getByRole("button", { name: "Cancel" })).toHaveCount(0);
      await holdClock(page);
      await connection(page, { backgroundEngine: was });
      await cancel(page, card, "backgroundEngineCancel");
    });

    test("#4124: this Mac's card waits for a yes in Settings › Computers", async ({ page }) => {
      await openFixture(page, `${ON}&background=waiting-beside&other=not-reached`);
      await holdClock(page);
      const card = (await computers(page)).getByTestId("background-engine");
      await expect(card.getByText(WAITING).first()).toBeVisible();
      await picture(page, `join-wait-computers-dark-${size.name}.png`);
      await enterLink(page, card, "backgroundEngineCancel");
    });

    test("#4124: the window waits for a yes in place of a chat", async ({ page }) => {
      await openFixture(page, `${ON}&background=waiting`);
      const card = page.getByTestId("background-screen").getByTestId("background-engine");
      await expect(card.getByText(WAITING).first()).toBeVisible();
      await expect(card.getByRole("button", { name: "Open without them" })).toHaveCount(0);
      await picture(page, `join-wait-cover-dark-${size.name}.png`);
    });

    for (const [ended, line] of ENDS)
      test(`#4124: the window says how this Mac's wait ended: ${ended}`, async ({ page }) => {
        await openFixture(page, `${ON}&background=${ended}`);
        const card = page.getByTestId("background-screen").getByTestId("background-engine");
        await expect(card.locator("small")).toHaveText(line);
        await expect(card.getByRole("button")).toHaveText(["Open without them", "Connect again"]);
        await picture(page, `join-wait-cover-${ended}-dark-${size.name}.png`);
      });

    test("#4124: the setup code's sheet waits for a yes, light", async ({ page }) => {
      const { sheet, connect } = await codeSheet(page, "waiting", "light");
      await connect();
      await expect(sheet.getByTestId("join-wait")).toBeVisible();
      await picture(page, `join-wait-code-light-${size.name}.png`);
    });
  });
}

test.describe("a wait for a yes", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("#4124: a setup code's wait goes on with its sheet closed, and the next sheet says how it ended, once", async ({
    page,
  }) => {
    const { sheet, field, connect, open } = await codeSheet(page, "waiting");
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
      clawtrateFixture.invoke = (command) =>
        command.type === "otherComputerConnect"
          ? Promise.race([
              invoke(command),
              new Promise((resolve) => {
                (window as unknown as { end: () => void }).end = () =>
                  resolve({ kind: "not-let-in", ended: "declined" });
              }),
            ])
          : invoke(command);
    });
    await connect();
    await expect(sheet.getByTestId("join-wait")).toBeVisible();
    await sheet.getByRole("button", { name: "Close" }).click();
    await open();
    await expect(sheet.getByTestId("join-wait")).toBeVisible();
    await sheet.getByRole("button", { name: "Close" }).click();
    await page.evaluate(() => (window as unknown as { end: () => void }).end());
    // One opened for a link from another app is about that link: it doesn't say it, nor use it up.
    await openLink(page, LINK);
    await expect(sheet.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
    await expect(sheet.getByRole("alert")).toHaveCount(0);
    await sheet.getByRole("button", { name: "Close" }).click();
    await open();
    await expect(sheet.getByRole("alert")).toContainText("The request to connect was turned down.");
    await sheet.getByRole("button", { name: "Close" }).click();
    await open();
    await expect(field).toBeVisible();
    await expect(sheet.getByRole("alert")).toHaveCount(0);
  });

  // Which of the two is the command's own link, for the wait on screen.
  for (const [order, first, second] of [
    ["the command's link last", OTHER_LINK, HERE_LINK],
    ["the command's link first", HERE_LINK, OTHER_LINK],
    ["both a command's", OTHER_HERE_LINK, HERE_LINK],
  ] as const)
    for (const gap of GAPS) {
      test(`#5518: two links opened ${gap} while the setup code's sheet waits, ${order}: the one opened last is in the field`, async ({
        page,
      }) => {
        const { sheet, field, connect } = await codeSheet(page, "waiting");
        await connect();
        await expect(sheet.getByText(PRINTS)).toBeVisible();
        await openTwo(page, first, second, gap);
        await expect(field).toHaveValue(second);
        await expect(field).toBeFocused();
        await expect(sheet.getByTestId("join-wait")).toHaveCount(0);
      });

      test(`#5518: two links opened ${gap} while an add over SSH waits, ${order}: the sheet opens with the one opened last`, async ({
        page,
      }) => {
        await firstRun(page, "other=waiting");
        await page.getByRole("button", { name: "Use studio" }).click();
        await adding(page, {}, true);
        await expect(page.getByTestId("machine-run").getByText(PRINTS)).toBeVisible();
        await openTwo(page, first, second, gap);
        const field = page
          .getByTestId("other-computer")
          .getByRole("textbox", { name: "Setup code" });
        await expect(field).toHaveValue(second);
        // Nothing that ends later puts another link there.
        await passesAll(page);
        await expect(field).toHaveValue(second);
      });
    }

  test("#5518: Enter link pressed twice at once while an add over SSH waits still opens the sheet", async ({
    page,
  }) => {
    await firstRun(page, "other=waiting");
    await page.getByRole("button", { name: "Use studio" }).click();
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
      let ends = true;
      // As the app answers: the first press ends the wait, and for the second there is none.
      clawtrateFixture.invoke = (command) => {
        if (command.type !== "otherComputerCancel") return invoke(command);
        const answer = ends;
        ends = false;
        return invoke(command).then(() => answer);
      };
    });
    await holdClock(page);
    await adding(page, {}, true);
    await passes(page, 500);
    const press = page.getByTestId("machine-run").getByRole("button", { name: "Enter link" });
    await press.evaluate((button) => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    });
    const field = page.getByTestId("other-computer").getByRole("textbox", { name: "Setup code" });
    await expect(field).toHaveValue("");
  });

  test("#4124: Cancel in Add a computer brings it back with the name kept", async ({ page }) => {
    await openFixture(page, `${ON}&other=waiting`);
    await connection(page, { engine: true, computer: "this Mac" });
    const settings = await computers(page);
    await settings.getByRole("button", { name: /^Add computer/ }).click();
    await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
    const add = page.getByTestId("add-machine");
    await add.getByRole("textbox").fill("studio");
    await add.getByRole("textbox").press("Enter");
    await adding(page, {}, true);
    await expect(page.getByTestId("machine-run").getByTestId("join-wait")).toBeVisible();
    await adding(
      page,
      { status: "stopped", results: { connect: { state: "join-cancelled" } } },
      false,
    );
    await expect(add.getByRole("textbox")).toHaveValue("studio");
    await expect(add.getByRole("alert")).toHaveCount(0);
    await adding(page, { name: "mini" }, false);
    await expect(add.getByRole("textbox")).toHaveValue("studio");
    await expect(page.getByTestId("machine-run")).toHaveCount(0);
  });
});
