// This Mac's background engine (#4124), as the desktop app on a Mac draws it: the cover in place of
// a chat while the app is on its bots and they can't be shown, each state at 1440 and at phone
// width; the card that offers to connect beside the app's own engine, on the first-run page and in
// Settings › Computers; and what each button sends and each answer shows. The host is the
// fixture's (`?background=`, `background-engine.ts`); every version here is made up.
import { test, type Locator, type Page } from "@playwright/test";
import {
  BACKGROUND_ENGINE_SAYS,
  type BridgeCommand,
  type ClawtrateState,
  type EngineAgent,
} from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  hold,
  openFixture,
  OTTO_DISK,
  picture,
  release,
  reloadFixture,
  settingsPage,
  showList,
  SIZES,
  type Theme,
} from "./fixture.ts";

const ON = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;
const FIRST = "scene=first-bot&access=admin&accounts=none";
const NO_FEED =
  "Couldn't reach the update server. Check your internet connection, then press Try again.";
const LONG_LINE =
  "This is taking longer than usual. With a long chat history it can take up to 25 minutes. Your chats are safe.";
/** What stands at the message box while they are away: on a restart, and otherwise. */
const AFTER_RESTART = "You can keep writing. Sending works again after the restart.";
const AWAY = "Can't reach this bot's computer right now.";
const PORT_TAKEN =
  "Another program on this Mac is in the way (port 4790). Quit it, or restart this Mac, then press Try again.";

type Fixture = {
  sent: BridgeCommand[];
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  getState(): ClawtrateState;
  hold(): void;
};
/** The background engine commands the window sent, in order. */
const sent = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter((command) =>
      command.type.startsWith("backgroundEngine"),
    ),
  );
/** How often the window asked the host to try its connection now. */
const retries = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
        ({ type }) => type === "retry",
      ).length,
  );
const presses = async (page: Page) =>
  (await sent(page)).filter((command) => command.type !== "backgroundEngineCheck");

/** Changes what the host told the window of the background engine. */
const tell = (page: Page, engine: NonNullable<ClawtrateState["connection"]["backgroundEngine"]>) =>
  page.evaluate((engine) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, backgroundEngine: engine },
    }));
  }, engine);

/** What every press ends in from now on. */
const answers = (page: Page, kind: "working" | "busy" | "failed" | "done") =>
  page.evaluate(
    ({ kind, message }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      };
      const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
      clawtrateFixture.invoke = async (command) => {
        const said = await invoke(command);
        return command.type === "backgroundEngineConnect" ? { kind, message } : said;
      };
    },
    { kind, message: BACKGROUND_ENGINE_SAYS.pressing },
  );

/** The rail's foot: this Mac, and what is so of the engine there. */
const foot = (page: Page) => page.locator(".gateway-pill");

/**
 * The host's connection to the engine there went, as it tells the window: each try there is a new
 * target. `change`: what else is so of it.
 */
const drop = (
  page: Page,
  engine: NonNullable<ClawtrateState["connection"]["backgroundEngine"]>,
  change: Partial<ClawtrateState["connection"]> = {},
) =>
  page.evaluate(
    ({ engine, change }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          status: "reconnecting",
          target: state.connection.target + 1,
          ...change,
          backgroundEngine: engine,
        },
      }));
    },
    { engine, change },
  );

/** The app on the background bots, read in this window, with Otto's chat open. */
async function ready(page: Page, answer?: string) {
  await openFixture(page, `${ON}&${query("ready", answer)}`);
  const field = page.getByTestId("composer-input");
  await expect(field).toBeVisible();
  return field;
}

const query = (background: string, answer?: string) =>
  `background=${background}${answer ? `&backgroundanswer=${answer}` : ""}`;

/** The app on the background bots, with what the host found there: the cover. */
async function cover(page: Page, background: string, theme?: Theme, answer?: string) {
  await openFixture(page, `${ON}&${query(background, answer)}`, theme);
  const screen = page.getByTestId("background-screen");
  await expect(screen).toBeVisible();
  return screen;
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

/**
 * The first run on the app's own engine, as its owner, with no machines found (the fixture's host
 * answers no such read of its own) and the agents it may set up.
 */
async function startFirstRun(page: Page) {
  await page.evaluate((agents) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: Fixture & { invoke(command: { type: string }): Promise<unknown> };
    };
    const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
    clawtrateFixture.invoke = (command) =>
      command.type === "machinesFound" ? Promise.resolve([]) : invoke(command);
    clawtrateFixture.setState((state) => ({
      ...state,
      engineAgents: agents,
      connection: {
        ...state.connection,
        engine: true,
        computer: "this Mac",
        scopes: ["read", "operate", "manage", "owner"],
      },
    }));
  }, AGENTS);
}

/** The app on an empty engine of its own, beside the background one: the first-run page. */
async function firstRun(page: Page, background: string, theme?: Theme, answer?: string) {
  await openFixture(page, `${FIRST}&${query(`${background}-beside`, answer)}`, theme);
  await startFirstRun(page);
  const shown = page.getByTestId("where-bots-live");
  await expect(shown.getByRole("heading", { name: "Welcome to Clawtrate" })).toBeVisible();
  return shown;
}

/** The app on its own engine with its bots, beside the background one: Settings › Computers. */
async function computers(page: Page, background: string, theme?: Theme, answer?: string) {
  await openFixture(page, `${ON}&${query(`${background}-beside`, answer)}`, theme);
  await expect(page.getByTestId("background-screen")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Computers/ })
    .first()
    .click();
  await expect(settings.getByTestId("machines")).toBeVisible();
  return settings;
}

const NOT_STARTED = "The new version didn't start. Your data was put back.";

/**
 * Each state the cover shows, its words and buttons, and what the rail's foot says.
 * `alert`: why the update didn't go through.
 */
const STATES: {
  name: string;
  foot: string;
  title: string;
  line: string | null;
  alert?: string;
  buttons: string[];
}[] = [
  {
    name: "starting",
    foot: "Connecting…",
    title: "Loading your bots",
    line: "They're starting on this Mac.",
    buttons: [],
  },
  {
    name: "loading",
    foot: "Connecting…",
    title: "Loading your bots",
    line: "They're starting on this Mac.",
    buttons: [],
  },
  {
    name: "no-answer",
    foot: "Connecting…",
    title: "Your bots on this Mac aren't responding",
    line: "Clawtrate keeps trying. If this goes on, restart this Mac.",
    buttons: ["Try now", "Open without them"],
  },
  {
    name: "stopped-both",
    foot: "Not running",
    title: "Your bots on this Mac aren't running",
    line: null,
    buttons: ["Start", "Open without them"],
  },
  {
    name: "stopped-launcher",
    foot: "Not running",
    title: "Your bots on this Mac aren't running",
    line: null,
    buttons: ["Start", "Open without them"],
  },
  {
    name: "stopped-service",
    foot: "Not running",
    title: "Your bots on this Mac aren't running",
    line: "To start them, restart this Mac.",
    buttons: ["Try again", "Open without them"],
  },
  {
    name: "stopped-neither",
    foot: "Not running",
    title: "Your bots on this Mac aren't running",
    line: "Clawtrate can't start them from here. Start them the way they were set up, then press Try again.",
    buttons: ["Try again", "Open without them"],
  },
  {
    name: "held",
    foot: "Not connected",
    title: "Your bots on this Mac couldn't finish updating",
    line: `${NOT_STARTED} You can go back to version 1.4.0.`,
    buttons: ["Go back to 1.4.0", "Open without them"],
  },
  {
    name: "held-by-hand",
    foot: "Not connected",
    title: "Your bots on this Mac couldn't finish updating",
    line: `${NOT_STARTED} Restart this Mac, then press Try again.`,
    buttons: ["Try again", "Open without them"],
  },
  {
    name: "held-no-copy",
    foot: "Not connected",
    title: "Your bots on this Mac couldn't finish updating",
    line: "Your data couldn't be backed up first, so the update wasn't installed. You can go back to version 1.4.0. To try the update again, make room on this Mac, then restart it.",
    buttons: ["Go back to 1.4.0", "Open without them"],
  },
  {
    name: "held-copy-gone",
    foot: "Not connected",
    title: "Your bots on this Mac couldn't finish updating",
    line: "Restart this Mac, then press Try again.",
    buttons: ["Try again", "Open without them"],
  },
  {
    name: "held-blocked",
    foot: "Not connected",
    title: "Your bots on this Mac couldn't finish updating",
    line: "Another program is using ~/.clawtrate-engine/engine-start.json. Your data is safe. The update tries again by itself every five minutes. If this keeps happening, restart this Mac.",
    buttons: ["Try again", "Open without them"],
  },
  {
    name: "going-back",
    foot: "Going back…",
    title: "Your bots on this Mac couldn't finish updating",
    line: "This can take a few minutes.",
    buttons: ["Going back…", "Open without them"],
  },
  {
    name: "back-failed",
    foot: "Not connected",
    title: "Your bots on this Mac couldn't finish updating",
    line: NOT_STARTED,
    alert: "The version before didn't start either. Restart this Mac, then press Try again.",
    buttons: ["Try again", "Open without them"],
  },
  {
    name: "too-old",
    foot: "Not connected",
    title: "Your bots on this Mac need an update",
    line: "They run version 1.4.0, which is too old for this Clawtrate.",
    buttons: ["Update", "Open without them"],
  },
  {
    name: "too-old-by-hand",
    foot: "Not connected",
    title: "Your bots on this Mac need an update",
    line: "They run version 1.4.0, which is too old for this Clawtrate. Update them the way they were set up, then press Try again.",
    buttons: ["Try again", "Open without them"],
  },
  {
    name: "updating",
    foot: "Updating…",
    title: "Your bots on this Mac need an update",
    line: "This can take a few minutes.",
    buttons: ["Updating…", "Open without them"],
  },
  {
    name: "restarting",
    foot: "Restarting…",
    title: "Restarting your bots on this Mac…",
    line: "This can take a few minutes.",
    buttons: ["Open without them"],
  },
  {
    name: "restarting-long",
    foot: "Restarting…",
    title: "Restarting your bots on this Mac…",
    line: LONG_LINE,
    buttons: ["Open without them"],
  },
  {
    name: "update-waits",
    foot: "Updating…",
    title: "Your bots on this Mac need an update",
    line: "Bots are still working, so the update waits until they finish.",
    buttons: ["Updating…", "Open without them"],
  },
  {
    name: "update-failed",
    foot: "Not connected",
    title: "Your bots on this Mac need an update",
    line: "They run version 1.4.0, which is too old for this Clawtrate.",
    alert: NO_FEED,
    buttons: ["Try again", "Open without them"],
  },
  {
    name: "too-new",
    foot: "Not connected",
    title: "Clawtrate needs an update",
    line: "Your bots on this Mac run version 1.6.0. This app is ",
    buttons: ["Check for updates", "Open without them"],
  },
  {
    name: "gone",
    foot: "Not connected",
    title: "Your bots on this Mac can't be found",
    line: "The folder they were in was removed or replaced.",
    buttons: ["Open without them"],
  },
];

const OFFER = "Clawtrate also runs in the background on this Mac";
const SHARING =
  "Sharing is off there. Connecting turns it on, so phones and other apps can connect with a setup code.";

const LET_IN =
  "You're let in. When you're done here, press Connect. Clawtrate then restarts and shows those bots.";

const WORKING =
  "Something here isn't finished, or hasn't been sent. Finish it or close it, then press Connect.";
const SENDING = "Your message is still on its way. Wait until it's sent, then press Connect.";
const NOW_BESIDE = "You're let in. Those bots are now beside yours.";

/** The yes came: the host lists the background bots beside the app's own, and shows the same ones. */
const letInBeside = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => {
      const { join: _over, ...engine } = state.connection.backgroundEngine!;
      const { bots, tasksByBot } = state;
      const wren = { ...bots[0]!, id: "wren", name: "Wren" };
      const home = { connected: true, gatewayId: state.connection.gatewayId };
      return {
        ...state,
        botHomeId: "own",
        botHomes: [
          { ...home, id: "own", name: "Clawtrate", kind: "here", current: true, bots, tasksByBot },
          {
            ...home,
            id: "background",
            gatewayId: "background",
            name: "This Mac",
            kind: "code",
            thisMac: true,
            current: false,
            bots: [wren],
            tasksByBot: {},
          },
        ],
        connection: { ...state.connection, backgroundEngine: engine },
      };
    });
  });

/** Each offer the card shows: its grey line and its one button. */
const OFFERS: { name: string; line: string | null; button: string }[] = [
  {
    name: "device-removed",
    line: "This app's connection to it has ended, so you can't see its bots here.",
    button: "Connect again",
  },
  { name: "computer-removed", line: "You removed it from this app.", button: "Connect again" },
  { name: "opened-without", line: "You opened Clawtrate without it.", button: "Connect again" },
  { name: "unfinished", line: "The last connection didn't work.", button: "Connect again" },
  {
    name: "session-unreadable",
    line: "The last connection didn't work.",
    button: "Connect again",
  },
  { name: "sharing-off", line: SHARING, button: "Turn on sharing and connect" },
  { name: "device-removed-sharing-off", line: SHARING, button: "Turn on sharing and connect" },
  {
    name: "no-secure-storage",
    line: "This Mac's keychain isn't available, so the connection can't be saved.",
    button: "Try again",
  },
  { name: "bare", line: "Connect to see its bots here.", button: "Connect" },
  { name: "let-in", line: LET_IN, button: "Connect" },
];

/** A row's buttons, by their names, in the order the keyboard reaches them. */
const buttonNames = (where: Locator) =>
  where
    .getByRole("button")
    .evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute("aria-label") ?? button.textContent?.trim()),
    );

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`This Mac's background engine at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const state of STATES)
      test(`#4124: the cover says ${state.name}, with its words and its buttons`, async ({
        page,
      }) => {
        const screen = await cover(page, state.name);
        await expect(screen.getByRole("heading")).toHaveText(state.title);
        const status = screen.getByRole("status").first();
        if (state.line === null) await expect(status).toHaveText(state.title);
        else await expect(status).toContainText(state.line);
        if (state.alert) await expect(screen.getByRole("alert")).toHaveText(state.alert);
        expect(await buttonNames(screen)).toEqual(state.buttons);
        await expect(foot(page)).toContainText(state.foot);
        // The app's frame stays, and the keyboard stays where it was.
        await expect(page.getByRole("button", { name: /^Settings/ })).toBeVisible();
        await expect(screen.locator(":focus")).toHaveCount(0);
        await picture(page, `background-${state.name}-dark-${size.name}.png`);
      });

    test("#4124: the cover says that Start runs", async ({ page }) => {
      const screen = await cover(page, "stopped-both");
      await hold(page);
      await screen.getByRole("button", { name: "Start", exact: true }).click();
      await expect(screen.getByRole("button", { name: "Starting…" })).toBeVisible();
      await picture(page, `background-start-running-dark-${size.name}.png`);
    });

    test("#4124: the cover says why they didn't start", async ({ page }) => {
      const screen = await cover(page, "stopped-both", undefined, "port-in-use");
      await screen.getByRole("button", { name: "Start", exact: true }).click();
      await expect(screen.getByRole("alert")).toHaveText(PORT_TAKEN);
      expect(await buttonNames(screen)).toEqual(["Try again", "Open without them"]);
      await picture(page, `background-start-failed-dark-${size.name}.png`);
    });

    test("#4124: where Login Items may have them off, the cover opens it beside why", async ({
      page,
    }) => {
      const screen = await cover(page, "stopped-both", undefined, "login-items");
      await screen.getByRole("button", { name: "Start", exact: true }).click();
      await expect(screen.getByRole("alert")).toHaveText(
        "They didn't start. Check that Clawtrate is on in Login Items, then press Try again.",
      );
      expect(await buttonNames(screen)).toEqual([
        "Try again",
        "Open without them",
        "Open Login Items",
      ]);
      await picture(page, `background-start-login-items-dark-${size.name}.png`);
      await screen.getByRole("button", { name: "Open Login Items" }).click();
      await expect
        .poll(async () => (await presses(page)).map((sent) => sent.type))
        .toEqual(["backgroundEngineStart", "backgroundEngineLoginItems"]);
      // It says why until the next press.
      await expect(screen.getByRole("alert")).toBeVisible();
    });

    test("#4124: the cover says it isn't running, light", async ({ page }) => {
      await cover(page, "stopped-both", "light");
      await picture(page, `background-stopped-both-light-${size.name}.png`);
    });

    test("#4124: the cover says the bots are starting, light", async ({ page }) => {
      await cover(page, "starting", "light");
      await picture(page, `background-starting-light-${size.name}.png`);
    });

    for (const offer of OFFERS)
      test(`#4124: the first-run page offers to connect: ${offer.name}`, async ({ page }) => {
        const shown = await firstRun(page, offer.name);
        const card = shown.getByTestId("background-engine");
        await expect(card.locator(".settings-card-title")).toHaveText(OFFER);
        if (offer.line === null) await expect(card.locator("small")).toHaveCount(0);
        else await expect(card.locator("small")).toHaveText(offer.line);
        expect(await buttonNames(card)).toEqual([offer.button]);
        // The card asks for its one thing: this Mac in the list under it isn't picked too.
        await expect(shown.locator("[data-variant='primary']")).toHaveText([offer.button]);
        await picture(page, `background-offer-${offer.name}-dark-${size.name}.png`);
      });

    test("#4124: the first-run page offers to connect, light", async ({ page }) => {
      await firstRun(page, "device-removed", "light");
      await picture(page, `background-offer-device-removed-light-${size.name}.png`);
    });

    test("#4124: the first-run page says it was let in, and how to go on, light", async ({
      page,
    }) => {
      await firstRun(page, "let-in", "light");
      await picture(page, `background-offer-let-in-light-${size.name}.png`);
    });

    for (const [answer, words] of [
      ["working", WORKING],
      ["sending", SENDING],
    ] as const)
      test(`#4124: the first-run page says why Connect waits, and what to do: ${answer}`, async ({
        page,
      }) => {
        const shown = await firstRun(page, "let-in", undefined, answer);
        const card = shown.getByTestId("background-engine");
        await card.getByRole("button", { name: "Connect" }).click();
        await expect(card.getByRole("alert")).toHaveText(words);
        await expect(card.locator("small")).toHaveText(LET_IN);
        await expect(card.getByRole("button", { name: "Connect" })).toBeEnabled();
      });

    test("#4124: the first-run page says why when the bots there aren't running", async ({
      page,
    }) => {
      const shown = await firstRun(page, "stopped-both");
      const card = shown.getByTestId("background-engine");
      await expect(card.locator(".settings-card-title")).toHaveText(
        "Your bots on this Mac aren't running",
      );
      await expect(card.locator("code")).toHaveCount(0);
      // Beside the app's own engine, Open without them is already so.
      expect(await buttonNames(card)).toEqual(["Start"]);
      await picture(page, `background-first-run-stopped-both-dark-${size.name}.png`);
    });

    test("#4124: the cover offers to connect once this app was removed there", async ({ page }) => {
      const screen = await cover(page, "device-removed");
      const card = screen.getByTestId("background-engine");
      await expect(card.locator(".settings-card-title")).toHaveText(OFFER);
      expect(await buttonNames(card)).toEqual(["Open without them", "Connect again"]);
      await expect(foot(page)).toContainText("Not connected");
      // The keyboard starts on the card: on its button; at phone width, where the cover moves into
      // the one pane as the window first draws, on its title, as the ended cover's hook does then.
      if (size.phone) await expect(card.locator(":focus")).toHaveCount(1);
      else await expect(card.getByRole("button", { name: "Connect again" })).toBeFocused();
      // On the title it shows no box: nobody used the keyboard.
      await card.locator(".settings-card-title").focus();
      await expect(card.locator(".settings-card-title")).toHaveCSS("outline-style", "none");
      await picture(page, `background-cover-device-removed-dark-${size.name}.png`);
    });

    test("#4124: the cover offers to connect once this app was removed there, light", async ({
      page,
    }) => {
      await cover(page, "device-removed", "light");
      await picture(page, `background-cover-device-removed-light-${size.name}.png`);
    });

    test("#4124: Settings › Computers offers to connect beside the app's own bots", async ({
      page,
    }) => {
      const settings = await computers(page, "sharing-off");
      const card = settings.getByTestId("background-engine");
      await expect(card.locator("small")).toHaveText(SHARING);
      await picture(page, `background-computers-sharing-off-dark-${size.name}.png`);
    });

    test("#4124: Settings › Computers, let in beside the app's own bots, says Connect lists the others", async ({
      page,
    }) => {
      const settings = await computers(page, "let-in");
      const card = settings.getByTestId("background-engine");
      await expect(card.locator("small")).toHaveText(
        "You're let in. When you're done here, press Connect. Those bots are then listed beside yours.",
      );
    });

    test("#4124: a yes that comes while the card still waits says where those bots are, and opens nothing", async ({
      page,
    }) => {
      const settings = await computers(page, "waiting");
      const card = settings.getByTestId("background-engine");
      const cancel = card.getByRole("button", { name: "Cancel" });
      await cancel.focus();
      await letInBeside(page);
      await expect(card.locator("small")).toHaveText(NOW_BESIDE);
      expect(await buttonNames(card)).toEqual([]);
      // The keyboard's place stays on the card, and the page is the one the person is on.
      await expect(card.locator(":focus")).toHaveCount(1);
      await expect(settings.getByTestId("machines")).toBeVisible();
      await picture(page, `background-computers-now-beside-dark-${size.name}.png`);
      // Another section opened, it has said it.
      if (size.phone) await settings.getByRole("button", { name: "Back to settings" }).click();
      await settings.getByRole("button", { name: "General", exact: true }).click();
      await expect(page.getByText(NOW_BESIDE)).toHaveCount(0);
    });

    test("#4124: Settings › Computers offers to connect beside the app's own bots, light", async ({
      page,
    }) => {
      await computers(page, "sharing-off", "light");
      await picture(page, `background-computers-sharing-off-light-${size.name}.png`);
    });
  });
}

/** What the engine there can be in while its bots are on screen, and what the foot says. */
const CHAT_STAYS: {
  engine: NonNullable<ClawtrateState["connection"]["backgroundEngine"]>;
  foot: string;
}[] = [
  { engine: { state: "starting", app: "on" }, foot: "Connecting…" },
  { engine: { state: "no-answer", app: "on" }, foot: "Connecting…" },
  { engine: { state: "stopped", service: true, launcher: true, app: "on" }, foot: "Not running" },
  { engine: { state: "held", why: "failing", app: "on" }, foot: "Not connected" },
  { engine: { state: "too-old", version: "1.4.0", app: "on" }, foot: "Not connected" },
  { engine: { state: "too-new", version: "1.6.0", app: "on" }, foot: "Not connected" },
  { engine: { state: "gone", app: "on" }, foot: "Not connected" },
];
const OPEN = { state: "open", version: "1.5.0", sharing: true, app: "on" } as const;
const ENDED = {
  status: "error",
  error: { code: "DEVICE_SESSION_ENDED", message: "This device was removed.", hint: null },
} as const;

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`This Mac's background bots on screen at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#4124: a chat stays through a restart of the engine, with what was typed", async ({
      page,
    }) => {
      const field = await ready(page);
      await field.fill("Half a question");
      // The same field all along: a chat drawn again would have another.
      await field.evaluate((element) => ((element as HTMLElement).dataset.kept = "yes"));
      for (const { engine, foot: words } of CHAT_STAYS) {
        await drop(page, engine);
        // At phone width the foot is in the list, behind the chat.
        await expect(foot(page)).toContainText(words);
        // Grey while the app looks for it, red once nothing does (#5515).
        await expect(foot(page).locator(".status-dot")).toHaveAttribute(
          "data-status",
          engine.state === "starting" || engine.state === "no-answer" ? "busy" : "error",
        );
        await expect(page.getByTestId("background-screen")).toHaveCount(0);
        await expect(field).toBeVisible();
        await expect(field).toHaveValue("Half a question");
        await expect(field).toHaveAttribute("data-kept", "yes");
        if (engine.state === "starting")
          await picture(page, `background-chat-stays-dark-${size.name}.png`);
      }
      await drop(page, OPEN, { status: "connected" });
      await expect(page.getByTestId("background-screen")).toHaveCount(0);
      await expect(field).toHaveValue("Half a question");
      await expect(field).toHaveAttribute("data-kept", "yes");
    });

    test("#4124: a connection the engine ended covers the chat, and keeps what was typed for the next one", async ({
      page,
    }) => {
      const field = await ready(page);
      await field.fill("Half a question");
      await drop(page, { ...OPEN, offer: "device-removed" }, ENDED);
      const card = page.getByTestId("background-screen").getByTestId("background-engine");
      await expect(card.locator("small")).toHaveText(
        "This app's connection to it has ended, so you can't see its bots here.",
      );
      // None of its bots shows any more.
      await expect(field).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Otto" })).toHaveCount(0);
      await expect(foot(page)).toContainText("Not connected");
      await card.getByRole("button", { name: "Connect again" }).click();
      await expect
        .poll(async () => (await presses(page)).at(-1)?.type)
        .toBe("backgroundEngineConnect");
      // Clawtrate restarts on it.
      await reloadFixture(page);
      await expect(page.getByTestId("composer-input")).toHaveValue("Half a question");
    });
  });
}

/** A device of this Mac's background engine, which no phone can reach: what the app can't do shows. */
const NOT_YET: Partial<ClawtrateState["connection"]> = {
  status: "connected",
  scopes: ["read", "operate", "manage"],
  googleAccounts: false,
  phoneCodes: true,
  tunnel: { on: false, available: true },
  lan: { on: false, listening: false },
};

/**
 * Settings on this Mac's background bots, at the section named `name`. `unpaired`: its devices are
 * read as none until the page calls `listed()`.
 */
async function notYet(page: Page, name: string, theme?: Theme, unpaired = false) {
  await openFixture(page, `${ON}&${query("ready")}`, theme);
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await drop(page, OPEN, NOT_YET);
  if (unpaired)
    await page.evaluate(() => {
      type Host = { invoke(command: { type: string }): Promise<unknown> };
      const fixture = (window as unknown as { clawtrateFixture: Host }).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      let onList = true;
      (window as unknown as { listed: () => void }).listed = () => (onList = false);
      fixture.invoke = async (command) => {
        const answer = await invoke(command);
        return command.type === "pairedDevices" && onList
          ? { ...(answer as object), devices: [] }
          : answer;
      };
    });
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: new RegExp(`^${name}`) })
    .first()
    .click();
  return settings;
}

/** This Mac's page while no phone can reach its background bots (`background`), and the card that lets them in. */
async function phonesOut(page: Page, background: string, answer?: string) {
  await openFixture(page, `${ON}&${query(background, answer)}`);
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Computers/ })
    .first()
    .click();
  await settings.getByTestId("settings-your-phone").click();
  const card = settings.getByTestId("let-phones-in");
  await expect(card).toBeVisible();
  return { settings, card };
}

/** What the engine says now of its ways in for phones, on the same connection. */
const waysNow = (page: Page, ways: Pick<ClawtrateState["connection"], "tunnel" | "lan">) =>
  page.evaluate((ways) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, ...ways },
    }));
  }, ways);

/** What `card` says of a key that is gone, and Make a new key there, which asks and then makes the code. */
async function lostKey(page: Page, card: Locator, shot: string) {
  await expect(card.getByRole("alert")).toHaveText(
    "This computer lost the key your devices check. To add a device or use the local network, make a new key. Devices that check the old one must then be connected again.",
  );
  await expect(card.getByRole("button")).toHaveText(["Make a new key"]);
  await picture(page, shot);
  await card.getByRole("button", { name: "Make a new key" }).click();
  const ask = page.getByTestId("new-key");
  await expect(ask.getByRole("heading")).toHaveText("Make a new key?");
  await ask.getByRole("button", { name: "Make a new key" }).click();
  await expect(ask).toHaveCount(0);
  await expect
    .poll(() => presses(page))
    .toEqual([{ type: "backgroundEngineNewKey", drawn: { state: "open", app: "on" } }]);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`What the app can't do yet on this Mac's background bots at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const theme of ["dark", "light"] as const)
      test(`#4124: after a lost key this Mac's page makes a new one, and then the code, ${theme}`, async ({
        page,
      }) => {
        const settings = await notYet(page, "Computers", theme, true);
        await drop(page, OPEN, { ...NOT_YET, tunnel: { on: true, available: true } });
        await page.evaluate(() => {
          type Host = { invoke(command: { type: string }): Promise<unknown> };
          const fixture = (window as unknown as { clawtrateFixture: Host }).clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          let lost = true;
          fixture.invoke = async (command) => {
            if (command.type !== "otherComputerPhoneCode") return invoke(command);
            if (!lost)
              return {
                kind: "made",
                link: "clawtrate://pair?host=homelab.example.com&code=PICTURESONLYABCDEFGH",
                expiresAtMs: Date.now() + 5 * 60_000,
              };
            lost = false;
            return { kind: "no-key", why: "gone" };
          };
        });
        await page.evaluate(() => (window as unknown as { listed: () => void }).listed());
        await settings.getByTestId("settings-your-phone").click();
        const phone = settings.getByTestId("other-phone");
        // Your iPhone asks for a code itself, which a lost key stops.
        await lostKey(page, phone, `background-lost-key-${theme}-${size.name}.png`);
        // The code comes without another press.
        await expect(phone.getByRole("button", { name: "Copy code" })).toBeVisible();
        await expect(phone.getByRole("alert")).toHaveCount(0);
        await expect(phone.locator(".command")).toHaveCount(1);
      });

    test("#5752: a key that can't be read has Try again as the main button on this Mac's page, and the next try makes the code", async ({
      page,
    }) => {
      const settings = await notYet(page, "Computers", "dark", true);
      await drop(page, OPEN, { ...NOT_YET, tunnel: { on: true, available: true } });
      await page.evaluate(() => {
        type Host = { invoke(command: { type: string }): Promise<unknown> };
        const fixture = (window as unknown as { clawtrateFixture: Host }).clawtrateFixture;
        const invoke = fixture.invoke.bind(fixture);
        let asks = 0;
        fixture.invoke = async (command) => {
          if (command.type !== "otherComputerPhoneCode") return invoke(command);
          if (++asks <= 2) return { kind: "no-key", why: "unreadable" };
          return {
            kind: "made",
            link: "clawtrate://pair?host=homelab.example.com&code=PICTURESONLYABCDEFGH",
            expiresAtMs: Date.now() + 5 * 60_000,
          };
        };
      });
      await page.evaluate(() => (window as unknown as { listed: () => void }).listed());
      await settings.getByTestId("settings-your-phone").click();
      // Your iPhone asks for a code itself, which the key stops.
      const phone = settings.getByTestId("other-phone");
      await expect(phone.getByRole("button")).toHaveText(["Try again", "Make a new key"]);
      await expect(phone.getByRole("alert")).toHaveText(/^Clawtrate can't read the key/);
      await picture(page, `background-key-unreadable-dark-${size.name}.png`);
      const again = phone.getByRole("button", { name: "Try again" });
      await again.click();
      await expect(phone.getByRole("alert")).toHaveText(/^Tried again, with the same result\./);
      await expect(again).toBeFocused();
      await again.click();
      await expect(phone.getByRole("button", { name: "Copy code" })).toBeVisible();
      expect(await presses(page)).toEqual([]);
    });

    for (const theme of ["dark", "light"] as const)
      test(`#5146: this Mac's page names the port another program is using, and Try again makes the code once it is free, ${theme}`, async ({
        page,
      }) => {
        const settings = await notYet(page, "Computers", theme, true);
        await drop(page, OPEN, {
          ...NOT_YET,
          tunnel: { on: false, available: false },
          lan: { on: true, listening: false },
        });
        await page.evaluate(() => {
          type Host = { invoke(command: { type: string }): Promise<unknown> };
          const fixture = (window as unknown as { clawtrateFixture: Host }).clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          let taken = true;
          fixture.invoke = async (command) => {
            if (command.type !== "otherComputerPhoneCode") return invoke(command);
            if (!taken)
              return {
                kind: "made",
                link: "clawtrate://pair?host=homelab.example.com&code=PICTURESONLYABCDEFGH",
                expiresAtMs: Date.now() + 5 * 60_000,
              };
            taken = false;
            return { kind: "port-taken", port: 4791 };
          };
        });
        await page.evaluate(() => (window as unknown as { listed: () => void }).listed());
        await settings.getByTestId("settings-your-phone").click();
        // Your iPhone asks for a code itself, which the port stops.
        const phone = settings.getByTestId("other-phone");
        await expect(phone.getByRole("alert")).toHaveText(
          "Another program on this Mac is in the way (port 4791). Quit it, or restart this Mac, then press Try again.",
        );
        await expect(phone.getByRole("button")).toHaveText(["Try again"]);
        await picture(page, `background-port-taken-${theme}-${size.name}.png`);
        await phone.getByRole("button", { name: "Try again" }).click();
        await expect(phone.getByRole("button", { name: "Copy code" })).toBeVisible();
        await expect(phone.getByRole("alert")).toHaveCount(0);
      });

    for (const theme of ["dark", "light"] as const)
      test(`#4124: after a lost key Add a computer on this Mac's bots makes a new one, and then the code, ${theme}`, async ({
        page,
      }) => {
        const settings = await notYet(page, "Computers", theme);
        await page.evaluate(() => {
          type Host = { invoke(command: { type: string }): Promise<unknown> };
          const fixture = (window as unknown as { clawtrateFixture: Host }).clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          let lost = true;
          fixture.invoke = async (command) => {
            if (command.type !== "workCode") return invoke(command);
            if (!lost)
              return {
                kind: "made",
                code: "MADEUPCODEABCDEFGHIJ",
                host: "studio.example.net",
                engineId: "12345678-1234-4567-8901-123456789abc",
                key: "A".repeat(43),
                expiresAt: Date.now() + 60_000,
              };
            lost = false;
            return { kind: "no-key", why: "gone" };
          };
        });
        await settings.getByRole("button", { name: /^Add computer/ }).click();
        const card = settings.getByTestId("work-code");
        await card.getByRole("button", { name: "Make a code" }).click();
        await lostKey(page, card, `background-lost-key-add-${theme}-${size.name}.png`);
        await expect(card.getByRole("button", { name: "Copy code" })).toBeVisible();
        await expect(card).not.toContainText("MADEUPCODEABCDEFGHIJ");
      });

    for (const theme of ["dark", "light"] as const)
      test(`#4124: Connections says its bots can't use Google accounts yet, ${theme}`, async ({
        page,
      }) => {
        const settings = await notYet(page, "Connections", theme);
        await expect(settings.getByTestId("access-not-yet")).toHaveText(
          "Bots that run in the background can't use Google accounts yet.",
        );
        await expect(settings.getByRole("combobox")).toHaveCount(0);
        await picture(page, `background-connections-${theme}-${size.name}.png`);
      });

    test("#4124: Connections goes with its line once the engine can use accounts, and Settings shows Providers", async ({
      page,
    }) => {
      const settings = await notYet(page, "Connections");
      await expect(settings.getByTestId("access-not-yet")).toBeVisible();
      await drop(page, OPEN, { ...NOT_YET, googleAccounts: true });
      await expect(settings.getByTestId("access-not-yet")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Providers" }).first()).toBeVisible();
    });

    test("#4124: Connections offers Slack and Discord to background bots, not the line on Google accounts", async ({
      page,
    }) => {
      const settings = await notYet(page, "Connections");
      await expect(settings.getByTestId("access-not-yet")).toBeVisible();
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          serviceLinks: {
            reviewed: 1,
            offered: ["slack", "discord"],
            reachable: true,
            links: [],
            cannotLink: [],
            linking: null,
          },
        }));
      });
      await expect(settings.getByTestId("access-not-yet")).toHaveCount(0);
      await page.getByRole("button", { name: "Add app", exact: true }).click();
      const apps = page.getByTestId("connections-add");
      await expect(
        apps.getByRole("button", { name: "Discord Connect", exact: true }),
      ).toBeVisible();
      await apps.getByRole("button", { name: "Slack Connect", exact: true }).click();
      await expect(settings.locator("#b-section-title")).toHaveText("Slack");
      await expect(settings.getByRole("button", { name: "Add to Slack" })).toBeVisible();
    });

    test("#4124: this Mac's page has a button that lets phones in, then one that removes all phones and apps", async ({
      page,
    }) => {
      const settings = await notYet(page, "Computers", undefined, true);
      // With nothing paired, Your iPhone opens this Mac's page, to make a code there.
      await expect(settings.getByTestId("settings-your-phone")).toContainText("Your iPhone");
      await page.evaluate(() => (window as unknown as { listed: () => void }).listed());
      await settings.getByTestId("settings-your-phone").click();
      const card = settings.getByTestId("let-phones-in");
      await expect(card.locator("small")).toHaveText(
        "Once you let devices in, they can connect from anywhere with Tailscale.",
      );
      await expect(card.getByRole("button", { name: "Let devices in" })).toBeVisible();
      await expect(
        settings.getByTestId("remove-all").getByRole("button", {
          name: "Remove all phones and apps",
        }),
      ).toBeVisible();
      await picture(page, `background-phones-no-way-in-dark-${size.name}.png`);
      // Without Tailscale, the Wi-Fi.
      await drop(page, OPEN, { ...NOT_YET, tunnel: { on: false, available: false } });
      await expect(card.locator("small")).toHaveText(
        "Once you let devices in, they can connect on the same Wi-Fi as this Mac.",
      );
      await picture(page, `background-phones-wifi-dark-${size.name}.png`);
      // Let in: the engine says so, and the code's row takes the button's place.
      await drop(page, OPEN, { ...NOT_YET, tunnel: { on: true, available: true } });
      await expect(card).toHaveCount(0);
      await expect(settings.getByRole("button", { name: "Make a code" })).toBeVisible();
      // The press from before there was a way in makes no code now.
      const asked = await page.evaluate(() =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
          ({ type }) => type === "otherComputerPhoneCode",
        ),
      );
      expect(asked).toEqual([]);
      await picture(page, `background-phones-dark-${size.name}.png`);
    });

    test("#4124: Let devices in says that it runs, is one press, and gives its place to the code's row once phones can get in", async ({
      page,
    }) => {
      const { settings, card } = await phonesOut(page, "phones-out");
      await hold(page);
      await card.getByRole("button", { name: "Let devices in" }).click();
      const under = card.getByRole("button", { name: "Letting devices in…" });
      await expect(under).toHaveAttribute("aria-disabled", "true");
      await under.click({ force: true });
      await expect
        .poll(() => presses(page))
        .toEqual([
          {
            type: "backgroundEngineLetIn",
            drawn: { state: "open", app: "on" },
            way: "tailscale",
          },
        ]);
      await picture(page, `background-phones-letting-in-dark-${size.name}.png`);
      await release(page);
      // Answered, and the engine's own word of it still to come.
      await expect(under).toHaveAttribute("aria-disabled", "true");
      await waysNow(page, { tunnel: { on: true, available: true } });
      await expect(card).toHaveCount(0);
      await expect(settings.getByRole("button", { name: "Make a code" })).toBeVisible();
      await expect(settings.locator("#b-section-title")).toBeFocused();
      await expect(
        settings.getByRole("status").filter({ hasText: "Devices can connect now." }),
      ).toHaveCount(1);
    });

    test("#4124: with Tailscale closed the page says so and stays on it, Try again asks for it again, and Use Wi-Fi instead lets phones in", async ({
      page,
    }) => {
      const { settings, card } = await phonesOut(page, "phones-out", "tailscale-not-running");
      await card.getByRole("button", { name: "Let devices in" }).click();
      await expect(card.getByRole("alert")).toHaveText(
        "Tailscale isn't running on this Mac. Open it, then press Try again.",
      );
      // The engine found it closed, and says so of itself too.
      await waysNow(page, { tunnel: { on: false, available: false } });
      await expect(card.getByRole("alert")).toBeVisible();
      await expect(card.locator("small")).toContainText("with Tailscale");
      await picture(page, `background-phones-tailscale-closed-dark-${size.name}.png`);
      await card.getByRole("button", { name: "Try again" }).click();
      await expect
        .poll(async () => (await presses(page)).map((each) => "way" in each && each.way))
        .toEqual(["tailscale", "tailscale"]);
      await expect(card.getByRole("alert")).toBeVisible();
      await hold(page);
      await card.getByRole("button", { name: "Use Wi-Fi instead" }).click();
      const under = card.getByRole("button", { name: "Letting devices in…" });
      await expect(under).toBeFocused();
      await expect(card.getByRole("alert")).toHaveCount(0);
      await expect(card.locator("small")).toContainText("on the same Wi-Fi");
      expect((await presses(page)).at(-1)).toMatchObject({ way: "wifi" });
      await release(page);
      await waysNow(page, { lan: { on: true, listening: true } });
      await expect(card).toHaveCount(0);
      await expect(settings.getByRole("button", { name: "Make a code" })).toBeVisible();
    });

    for (const [answer, name, words] of [
      [
        "wifi-port-taken",
        "port-taken",
        "Another program on this Mac is in the way (port 4791). Quit it, or restart this Mac, then press Try again.",
      ],
      [
        "wifi-key-gone",
        "key-gone",
        "This Mac lost the key your devices check. To let devices in, make a new key.",
      ],
      [
        "wifi-key-unreadable",
        "key-unreadable",
        "Clawtrate can't read the key your devices check. Restart this Mac, then press Try again.",
      ],
    ] as const)
      test(`#4124: on the Wi-Fi, the page says why phones weren't let in and what to do next, until it is opened again (${name})`, async ({
        page,
      }) => {
        const { settings, card } = await phonesOut(page, "phones-out-wifi", answer);
        await card.getByRole("button", { name: "Let devices in" }).click();
        await expect(card.getByRole("alert")).toHaveText(words);
        await expect(card.getByRole("button", { name: "Try again" })).toBeVisible();
        await expect(card.locator("code")).toHaveCount(0);
        await picture(page, `background-phones-${name}-dark-${size.name}.png`);
        await settings.getByRole("button", { name: "Back to Computers" }).click();
        await settings.getByTestId("settings-your-phone").click();
        await expect(card.getByRole("button", { name: "Let devices in" })).toBeVisible();
        await expect(card.getByRole("alert")).toHaveCount(0);
      });

    test("#4124: with its key lost the page asks before it makes a new one, and then lets phones in", async ({
      page,
    }) => {
      const { settings, card } = await phonesOut(page, "phones-out-wifi", "wifi-key-gone");
      await card.getByRole("button", { name: "Let devices in" }).click();
      await card.getByRole("button", { name: "Make a new key" }).click();
      const ask = page.getByTestId("new-key");
      await expect(ask.getByRole("heading")).toHaveText("Make a new key?");
      await picture(page, `background-phones-new-key-dark-${size.name}.png`);
      await hold(page);
      await ask.getByRole("button", { name: "Make a new key" }).click();
      await expect(ask.getByRole("button", { name: "Making a new key…" })).toBeVisible();
      await release(page);
      await expect(ask).toHaveCount(0);
      await expect
        .poll(async () => (await presses(page)).map(({ type }) => type))
        .toEqual(["backgroundEngineLetIn", "backgroundEngineNewKey", "backgroundEngineLetIn"]);
      await waysNow(page, { lan: { on: true, listening: true } });
      await expect(card).toHaveCount(0);
      await expect(settings.getByRole("button", { name: "Make a code" })).toBeVisible();
    });

    test("#4124: Remove all phones and apps asks first, by name, says that it runs, and then what is left to do", async ({
      page,
    }) => {
      const { settings } = await phonesOut(page, "phones-out", "failed");
      const button = settings.getByRole("button", { name: "Remove all phones and apps" });
      await button.click();
      const ask = page.getByTestId("remove-all-asks");
      await expect(ask.getByRole("heading")).toHaveText("Remove all phones and apps?");
      await expect(ask).toContainText(
        "This disconnects iPhone from your bots on this Mac, and this app too.",
      );
      await expect(ask).toContainText(
        "Each phone or app needs a new setup code to connect again. To bring this app back, press “Turn on sharing and connect” in it on this Mac.",
      );
      await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
      await picture(page, `background-remove-all-dark-${size.name}.png`);
      await page.keyboard.press("Escape");
      await expect(ask).toHaveCount(0);
      expect(await presses(page)).toEqual([]);
      await button.click();
      await hold(page);
      await ask.getByRole("button", { name: "Remove all" }).click();
      const under = ask.getByRole("button", { name: "Removing…" });
      await expect(under).toHaveAttribute("aria-disabled", "true");
      await under.click({ force: true });
      await expect
        .poll(() => presses(page))
        .toEqual([{ type: "backgroundEngineSharingOff", drawn: { state: "open", app: "on" } }]);
      await picture(page, `background-remove-all-running-dark-${size.name}.png`);
      await release(page);
      await expect(ask.getByRole("alert")).toHaveText(
        "Couldn't remove them. They may still be connected. Press Try again.",
      );
      await expect(ask.getByRole("button", { name: "Try again" })).toBeVisible();
      await picture(page, `background-remove-all-failed-dark-${size.name}.png`);
    });

    test("#4124: with Tailscale not there and the Wi-Fi already on, no button offers to let devices in", async ({
      page,
    }) => {
      const { settings, card } = await phonesOut(page, "phones-out");
      await waysNow(page, {
        tunnel: { on: false, available: false },
        lan: { on: true, listening: false },
      });
      await expect(settings.getByRole("button", { name: "Make a code" })).toBeVisible();
      await expect(card).toHaveCount(0);
    });
  });
}

test.describe("When this Mac's background bots count as on screen", () => {
  test.use(contextFor(SIZES[0]!));

  test("#4124: an engine with no bots keeps its page through a restart", async ({ page }) => {
    await ready(page);
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      // Another engine than the one whose chat is open: that chat would stay (#7283).
      clawtrateFixture.setState((state) => {
        const connection = { ...state.connection, gatewayId: "engine-without-bots" };
        const { gatewayId, target, connectedAt } = connection;
        const read = { gatewayId, target, connectedAt };
        return {
          ...state,
          ...{ connection, bots: [], tasksByBot: {} },
          discovery: { ...state.discovery, tasksRead: read, botsRead: read },
        };
      });
    });
    const first = page.getByRole("heading", { name: "Set up your first bot" });
    await expect(first).toBeVisible();
    // Nothing is tried while it is stopped: the target stays until the host connects again.
    const target = await page.evaluate(
      () =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.getState().connection
          .target,
    );
    await drop(page, { state: "stopped", app: "on" }, { target });
    await expect(foot(page)).toContainText("Not running");
    await expect(first).toBeVisible();
    await expect(page.getByTestId("background-screen")).toHaveCount(0);
    // It connects again, its bots not read yet: neither a cover nor the connection's own screen.
    await drop(page, OPEN, { status: "connecting" });
    await expect(foot(page)).toContainText("Connecting…");
    await expect(page.getByTestId("background-screen")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Conversation" })).toBeVisible();
  });

  test("#4124: a window opened while the engine is stopped says so, whatever another window read", async ({
    page,
  }) => {
    const screen = await cover(page, "stopped-both");
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const { gatewayId, target, connectedAt } = state.connection;
        const read = { gatewayId, target, connectedAt };
        return {
          ...state,
          bots: [
            {
              id: "otto",
              name: "Otto",
              emoji: null,
              avatarUrl: null,
              theme: null,
              model: null,
              isDefault: false,
            },
          ],
          discovery: { ...state.discovery, tasksRead: read, botsRead: read },
        };
      });
    });
    await expect(screen.getByRole("heading")).toHaveText("Your bots on this Mac aren't running");
    // Read here once it runs, they stay when it stops again.
    await drop(page, OPEN, { status: "connected" });
    await expect(screen).toHaveCount(0);
    await drop(page, { state: "stopped", app: "on" });
    await expect(foot(page)).toContainText("Not running");
    await expect(screen).toHaveCount(0);
  });

  test("#4124: a start on a view kept of the bots is covered until it was on screen", async ({
    page,
  }) => {
    await ready(page);
    const saved = { at: 0, url: null, engineId: "kept", tasks: [], covers: [] };
    const keep = (engine: Parameters<typeof drop>[1]) =>
      drop(page, engine, { saved } as unknown as Partial<ClawtrateState["connection"]>);
    // As a window that starts on it has it: nothing read live.
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        discovery: { ...state.discovery, tasksRead: null, botsRead: null },
        connection: {
          ...state.connection,
          status: "reconnecting",
          backgroundEngine: { state: "stopped", app: "beside" },
        },
      }));
    });
    await keep({ state: "stopped", app: "on" });
    const screen = page.getByTestId("background-screen");
    await expect(screen).toBeVisible();
    await keep(OPEN);
    await expect(screen).toHaveCount(0);
    await expect(page.getByTestId("composer-input")).toBeVisible();
    await keep({ state: "stopped", app: "on" });
    await expect(foot(page)).toContainText("Not running");
    await expect(screen).toHaveCount(0);
    await expect(page.getByTestId("composer-input")).toBeVisible();
  });

  test("#4124: bots left for another computer's stay when they are back, stopped meanwhile", async ({
    page,
  }) => {
    await ready(page);
    const other = { name: "studio", host: "studio.example.com", current: true, here: "this Mac" };
    await drop(page, OPEN, { status: "connected", otherComputer: other });
    await drop(page, { state: "stopped", app: "on" }, { ...ENDED, otherComputer: other });
    await drop(
      page,
      { state: "stopped", app: "on" },
      { otherComputer: { ...other, current: false }, error: null },
    );
    await expect(foot(page)).toContainText("Not running");
    await expect(page.getByTestId("background-screen")).toHaveCount(0);
    await expect(page.getByTestId("composer-input")).toBeVisible();
  });
});

test.describe("Where the card for this Mac's background engine stands", () => {
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
    test.describe(size.name, () => {
      test.use(contextFor(size));

      test("#4124: the first-run page keeps its own space above the card, and its button size", async ({
        page,
      }) => {
        const shown = await firstRun(page, "device-removed");
        const box = async (of: Locator) => (await of.boundingBox())!;
        const hero = await box(shown.locator(".fr-hero"));
        const card = await box(shown.getByTestId("background-engine"));
        const part = await box(shown.locator(".fr-part").first());
        expect(card.y - hero.y - hero.height).toBeCloseTo(part.y - card.y - card.height, 0);
        if (size.phone)
          expect((await box(shown.getByRole("button", { name: "Connect again" }))).height).toBe(
            (await box(shown.getByRole("button", { name: "Use this Mac" }))).height,
          );
      });

      test("#4124: in Settings › Computers the card is as far from the heading as the first card is without it", async ({
        page,
      }) => {
        const settings = await computers(page, "bare");
        const top = async (card: Locator) => {
          const heading = (await settings
            .getByRole("heading", { name: "Computers" })
            .last()
            .boundingBox())!;
          return (await card.boundingBox())!.y - heading.y - heading.height;
        };
        const card = settings.getByTestId("background-engine");
        const above = await top(card);
        await tell(page, { ...OPEN, app: "on" });
        await expect(card).toHaveCount(0);
        // Without it, the first thing on the page is the computers' group, its heading first.
        const today = await top(settings.getByRole("group", { name: "Where your bots live" }));
        expect(above).toBe(today);
      });
    });
});

test.describe("What this Mac's background engine's buttons do", () => {
  test.use(contextFor(SIZES[0]!));

  test("#4124: a screen looks once as it opens, and a press never sends that look", async ({
    page,
  }) => {
    const screen = await cover(page, "stopped-service");
    await expect.poll(() => sent(page)).toEqual([{ type: "backgroundEngineCheck" }]);
    await screen.getByRole("button", { name: "Try again" }).click();
    await expect
      .poll(() => sent(page))
      .toEqual([{ type: "backgroundEngineCheck" }, { type: "backgroundEngineLook" }]);
  });

  test("#4124: Try now and Try again look again, and Open without them sends what was drawn", async ({
    page,
  }) => {
    let screen = await cover(page, "no-answer", undefined, "changed");
    await screen.getByRole("button", { name: "Try now" }).click();
    await expect.poll(() => presses(page)).toEqual([{ type: "backgroundEngineLook" }]);
    await screen.getByRole("button", { name: "Open without them" }).click();
    await expect
      .poll(() => presses(page))
      .toEqual([
        { type: "backgroundEngineLook" },
        { type: "backgroundEngineWithout", drawn: { state: "no-answer", app: "on" } },
      ]);
    screen = await cover(page, "held-by-hand", undefined, "changed");
    await screen.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => presses(page)).toEqual([{ type: "backgroundEngineLook" }]);
  });

  for (const [background, button, running, type, state] of [
    ["stopped-both", "Start", "Starting…", "backgroundEngineStart", "stopped"],
    ["too-old", "Update", "Updating…", "backgroundEngineUpdate", "too-old"],
    ["held", "Go back to 1.4.0", "Going back…", "backgroundEngineBack", "held"],
  ] as const) {
    const to = type === "backgroundEngineBack" ? { to: "1.4.0" } : {};
    test(`#4124: ${button} sends one command with what was drawn, says that it runs, and is one press`, async ({
      page,
    }) => {
      const screen = await cover(page, background, undefined, "changed");
      await hold(page);
      await screen.getByRole("button", { name: button, exact: true }).click();
      const under = screen.getByRole("button", { name: running });
      await expect(under).toHaveAttribute("aria-disabled", "true");
      await under.click({ force: true });
      await expect
        .poll(() => presses(page))
        .toEqual([{ type, drawn: { state, app: "on" }, ...to }]);
      await release(page);
      await expect(screen.getByRole("button", { name: button, exact: true })).toBeVisible();
      await expect(page.getByRole("alert")).toHaveCount(0);
    });

    test(`#4124: ${button} that failed says why in a sentence, and Try again sends it again`, async ({
      page,
    }) => {
      const screen = await cover(page, background, undefined, "failed");
      await screen.getByRole("button", { name: button, exact: true }).click();
      await expect(screen.getByRole("alert")).toHaveText(
        button === "Start"
          ? "They didn't start. If this goes on, restart this Mac."
          : button === "Update"
            ? "The update didn't go through. Try again in a minute."
            : "They couldn't go back. Restart this Mac, then press Try again.",
      );
      await screen.getByRole("button", { name: "Try again" }).click();
      await expect
        .poll(async () => (await presses(page)).map((sent) => sent.type))
        .toEqual([type, type]);
    });
  }

  test("#4124: an update that goes on can't be pressed again, and its page turns with it", async ({
    page,
  }) => {
    const screen = await cover(page, "updating");
    await screen.getByRole("button", { name: "Updating…" }).click({ force: true });
    const old = { state: "too-old", version: "1.4.0", launcher: true, app: "on" } as const;
    await tell(page, { ...old, update: { state: "waiting" } });
    await expect(screen).toContainText(
      "Bots are still working, so the update waits until they finish.",
    );
    // Its restart stops the engine for a moment.
    await tell(page, { ...old, state: "stopped", update: { state: "running" } });
    await expect(screen).toContainText("This can take a few minutes.");
    await expect(screen.getByRole("heading")).toHaveText("Your bots on this Mac need an update");
    await tell(page, { ...old, update: { state: "failed", why: "rolled-back" } });
    await expect(screen.getByRole("alert")).toHaveText(
      "The new version didn't start, so they went back to the one before. Try again later.",
    );
    expect(await presses(page)).toEqual([]);
    await screen.getByRole("button", { name: "Try again" }).click();
    await expect
      .poll(() => presses(page))
      .toEqual([{ type: "backgroundEngineUpdate", drawn: { state: "too-old", app: "on" } }]);
  });

  test("#4124: going back can't be pressed again while it goes on, and its page turns with it", async ({
    page,
  }) => {
    const screen = await cover(page, "going-back");
    await screen.getByRole("button", { name: "Going back…" }).click({ force: true });
    const held = {
      state: "held",
      why: "failing",
      launcher: true,
      back: "1.4.0",
      app: "on",
    } as const;
    const title = "Your bots on this Mac couldn't finish updating";
    // Its restart stops the engine for a moment.
    await tell(page, { ...held, state: "stopped", update: { state: "running", back: true } });
    await expect(screen.getByRole("heading")).toHaveText(title);
    await expect(screen).toContainText("This can take a few minutes.");
    await tell(page, { ...held, update: { state: "failed", back: true, why: "no-previous" } });
    await expect(screen.getByRole("alert")).toHaveText(
      "The version before isn't on this Mac any more. Restart this Mac, then press Try again.",
    );
    expect(await presses(page)).toEqual([]);
    await screen.getByRole("button", { name: "Try again" }).click();
    await expect
      .poll(() => presses(page))
      .toEqual([
        { type: "backgroundEngineBack", drawn: { state: "held", app: "on" }, to: "1.4.0" },
      ]);
  });

  test("#4124: Check for updates opens Settings › Updates and sends nothing", async ({ page }) => {
    const screen = await cover(page, "too-new");
    await screen.getByRole("button", { name: "Check for updates" }).click();
    const settings = settingsPage(page);
    await expect(settings.getByRole("heading", { name: "Updates" }).first()).toBeVisible();
    expect(await presses(page)).toEqual([]);
  });

  test("#4124: Connect again and Turn on sharing and connect send what the card drew", async ({
    page,
  }) => {
    let shown = await firstRun(page, "opened-without", undefined, "changed");
    await shown.getByRole("button", { name: "Connect again" }).click();
    await expect
      .poll(() => presses(page))
      .toEqual([
        {
          type: "backgroundEngineConnect",
          drawn: { state: "open", offer: "opened-without", app: "beside" },
          sharing: false,
        },
      ]);
    shown = await firstRun(page, "device-removed-sharing-off", undefined, "changed");
    await shown.getByRole("button", { name: "Turn on sharing and connect" }).click();
    await expect
      .poll(() => presses(page))
      .toEqual([
        {
          type: "backgroundEngineConnect",
          drawn: { state: "open", offer: "device-removed", app: "beside" },
          sharing: true,
        },
      ]);
  });

  test("#4124: the keychain's Try again and the bare offer's Connect look again", async ({
    page,
  }) => {
    let shown = await firstRun(page, "no-secure-storage", undefined, "changed");
    await shown.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => presses(page)).toEqual([{ type: "backgroundEngineLook" }]);
    shown = await firstRun(page, "bare", undefined, "changed");
    await shown.getByRole("button", { name: "Connect", exact: true }).click();
    await expect.poll(() => presses(page)).toEqual([{ type: "backgroundEngineLook" }]);
  });

  test("#4124: while a press runs its button shows it, and a second press does nothing", async ({
    page,
  }) => {
    const shown = await firstRun(page, "device-removed", undefined, "failed");
    const button = shown.getByRole("button", { name: "Connect again" });
    await hold(page);
    await button.click();
    await expect(button).toHaveAttribute("aria-disabled", "true");
    // Pressed anyway: an aria-disabled button still takes a click.
    await button.click({ force: true });
    expect(await presses(page)).toHaveLength(1);
    await release(page);
    await expect(shown.getByRole("button", { name: "Try again" })).not.toHaveAttribute(
      "aria-disabled",
    );
  });

  test("#4124: done keeps the button pressed until the window goes, and nothing flashes", async ({
    page,
  }) => {
    const shown = await firstRun(page, "device-removed", undefined, "done");
    const button = shown.getByRole("button", { name: "Connect again" });
    await button.click();
    await expect.poll(() => presses(page)).toHaveLength(1);
    // Joined: the host takes the offer away, and the restart follows.
    await tell(page, { state: "open", version: "1.5.0", sharing: true, app: "beside" });
    await expect(shown.getByTestId("background-engine").locator("small")).toHaveText(
      "This app's connection to it has ended, so you can't see its bots here.",
    );
    await expect(button).toHaveAttribute("aria-disabled", "true");
    // Pressed anyway: an aria-disabled button still takes a click.
    await button.click({ force: true });
    expect(await presses(page)).toHaveLength(1);
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("#4124: changed draws the new state and says nothing more", async ({ page }) => {
    const shown = await firstRun(page, "device-removed", undefined, "changed");
    await hold(page);
    await shown.getByRole("button", { name: "Connect again" }).click();
    await tell(page, { state: "stopped", service: true, launcher: false, app: "beside" });
    await release(page);
    const card = shown.getByTestId("background-engine");
    await expect(card.locator(".settings-card-title")).toHaveText(
      "Your bots on this Mac aren't running",
    );
    await expect(card.locator("small")).toHaveText("To start them, restart this Mac.");
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("#4124: let in while something goes on here, Connect stays on the card and says why, however often it is pressed", async ({
    page,
  }) => {
    const shown = await firstRun(page, "device-removed", undefined, "changed");
    const card = shown.getByTestId("background-engine");
    await hold(page);
    await shown.getByRole("button", { name: "Connect again" }).click();
    await tell(page, { ...OPEN, app: "beside", offer: "let-in" });
    await release(page);
    await expect(card.locator("small")).toHaveText(LET_IN);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await answers(page, "working");
    const connect = card.getByRole("button", { name: "Connect", exact: true });
    for (const count of [2, 3]) {
      await connect.click();
      await expect.poll(() => presses(page)).toHaveLength(count);
      await expect(connect).not.toHaveAttribute("aria-disabled");
      await expect(card.getByRole("alert")).toHaveText(WORKING);
    }
    expect((await presses(page)).at(-1)).toEqual({
      type: "backgroundEngineConnect",
      drawn: { state: "open", offer: "let-in", app: "beside" },
      sharing: false,
    });
  });

  test("#4124: sharing-off turns the card into Turn on sharing and connect", async ({ page }) => {
    const shown = await firstRun(page, "unfinished", undefined, "sharing-off");
    await shown.getByRole("button", { name: "Connect again" }).click();
    const card = shown.getByTestId("background-engine");
    await expect(card.locator("small")).toHaveText(SHARING);
    await card.getByRole("button", { name: "Turn on sharing and connect" }).click();
    await expect
      .poll(async () => (await presses(page)).at(-1))
      .toEqual({
        type: "backgroundEngineConnect",
        drawn: { state: "open", offer: "unfinished", app: "beside" },
        sharing: true,
      });
  });

  test("#4124: failed says to try again, and Try again sends the same press", async ({ page }) => {
    const shown = await firstRun(page, "computer-removed", undefined, "failed");
    await shown.getByRole("button", { name: "Connect again" }).click();
    await expect(page.getByRole("alert")).toHaveText("Couldn't connect. Press Try again.");
    await shown.getByRole("button", { name: "Try again" }).click();
    const connect = {
      type: "backgroundEngineConnect",
      drawn: { state: "open", offer: "computer-removed", app: "beside" },
      sharing: false,
    };
    await expect.poll(() => presses(page)).toEqual([connect, connect]);
  });

  test("#4124: a press after one that failed says how it ended too, and keeps its button", async ({
    page,
  }) => {
    const shown = await firstRun(page, "device-removed", undefined, "failed");
    const card = shown.getByTestId("background-engine");
    const alert = page.getByRole("alert");
    const again = card.getByRole("button", { name: "Try again" });
    const failed = "Couldn't connect. Press Try again.";
    await card.getByRole("button", { name: "Connect again" }).click();
    await expect(alert).toHaveText(failed);
    // The words go while it runs, and its button stays.
    await hold(page);
    await again.click();
    await expect(alert).toHaveCount(0);
    await expect(again).toHaveAttribute("aria-disabled", "true");
    await release(page);
    await expect(alert).toHaveText(failed);
    for (const [answer, says] of [
      ["working", WORKING],
      ["busy", BACKGROUND_ENGINE_SAYS.pressing],
      ["failed", failed],
    ] as const) {
      await answers(page, answer);
      await again.click();
      await expect(alert).toHaveText(says);
      await expect(again).not.toHaveAttribute("aria-disabled");
    }
    // Done: the button stays pressed until Clawtrate restarts.
    await answers(page, "done");
    await again.click();
    await expect(alert).toHaveCount(0);
    await expect(again).toHaveAttribute("aria-disabled", "true");
  });

  test("#4124: Turn on sharing and connect that fails says so, and Try again still turns it on", async ({
    page,
  }) => {
    const shown = await firstRun(page, "unfinished", undefined, "sharing-off");
    const card = shown.getByTestId("background-engine");
    await card.getByRole("button", { name: "Connect again" }).click();
    const turnOn = card.getByRole("button", { name: "Turn on sharing and connect" });
    await expect(turnOn).toBeVisible();
    await answers(page, "busy");
    await turnOn.click();
    await expect(page.getByRole("alert")).toHaveText(BACKGROUND_ENGINE_SAYS.pressing);
    await answers(page, "failed");
    await turnOn.click();
    await expect(page.getByRole("alert")).toHaveText("Couldn't connect. Press Try again.");
    await expect(card.locator("small")).toHaveText(SHARING);
    await card.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => presses(page)).toHaveLength(4);
    expect((await presses(page)).at(-1)).toMatchObject({ sharing: true });
    await expect(page.getByRole("alert")).toHaveText("Couldn't connect. Press Try again.");
  });

  test("#4124: busy and refused say the host's words for why nothing was done", async ({
    page,
  }) => {
    const screen = await cover(page, "stopped-service", undefined, "busy");
    await screen.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("alert")).toHaveText(BACKGROUND_ENGINE_SAYS.pressing);
    const shown = await firstRun(page, "device-removed", undefined, "refused");
    const button = shown.getByRole("button", { name: "Connect again" });
    await button.click();
    await expect(page.getByRole("alert")).toHaveText(BACKGROUND_ENGINE_SAYS["not-offered"]);
    await expect(button).not.toHaveAttribute("aria-disabled");
  });

  test("#4124: Open without them that failed says so, and stays the one button that sends it", async ({
    page,
  }) => {
    const screen = await cover(page, "no-answer", undefined, "failed");
    await screen.getByRole("button", { name: "Open without them" }).click();
    await expect(page.getByRole("alert")).toHaveText("That didn't work. Try again.");
    expect(await buttonNames(screen)).toEqual(["Try now", "Open without them"]);
    await screen.getByRole("button", { name: "Try now" }).click();
    await expect
      .poll(async () => (await presses(page)).map(({ type }) => type))
      .toEqual(["backgroundEngineWithout", "backgroundEngineLook"]);
    const gone = await cover(page, "gone", undefined, "failed");
    await gone.getByRole("button", { name: "Open without them" }).click();
    await expect(page.getByRole("alert")).toHaveText("That didn't work. Try again.");
    expect(await buttonNames(gone)).toEqual(["Open without them"]);
  });

  test("#4124: done on the cover keeps its button pressed until the window goes", async ({
    page,
  }) => {
    const screen = await cover(page, "device-removed", undefined, "done");
    await screen.getByRole("button", { name: "Open without them" }).click();
    await expect.poll(() => presses(page)).toHaveLength(1);
    // The host notes the choice before it restarts.
    await tell(page, { ...OPEN, offer: "opened-without" });
    await expect(foot(page)).toContainText("Not connected");
    await expect(screen.locator("small")).toHaveText(
      "This app's connection to it has ended, so you can't see its bots here.",
    );
    await expect(screen.getByRole("button", { name: "Open without them" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  test("#4124: working says a bot works, and the button can be pressed again", async ({ page }) => {
    const shown = await firstRun(page, "device-removed", undefined, "working");
    const button = shown.getByRole("button", { name: "Connect again" });
    await button.click();
    await expect.poll(() => presses(page)).toHaveLength(1);
    await expect(button).not.toHaveAttribute("aria-disabled");
    await expect(page.getByRole("alert")).toHaveText(WORKING);
  });

  test("#4124: the cover closes by itself when the bots answer", async ({ page }) => {
    const screen = await cover(page, "stopped-both");
    await tell(page, { state: "open", version: "1.5.0", sharing: true, app: "on" });
    // Open, its bots not read yet: still the cover, loading.
    await expect(screen.getByRole("heading")).toHaveText("Loading your bots");
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        bots: [
          {
            id: "otto",
            name: "Otto",
            emoji: null,
            avatarUrl: null,
            theme: null,
            model: null,
            isDefault: false,
          },
        ],
        connection: { ...state.connection, status: "connected" },
        discovery: { ...state.discovery, status: "ready" },
      }));
    });
    await expect(page.getByTestId("background-screen")).toHaveCount(0);
    await expect(page.getByText("Otto").first()).toBeVisible();
  });

  test("#4124: the offer's cover takes the keyboard, and Escape leaves it as it is", async ({
    page,
  }) => {
    const screen = await cover(page, "computer-removed");
    await expect(screen.getByRole("button", { name: "Connect again" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(screen.getByRole("button", { name: "Connect again" })).toBeFocused();
    await expect(screen).toBeVisible();
  });

  test("#4124: a state's cover leaves the keyboard where it was, and Escape leaves it as it is", async ({
    page,
  }) => {
    const screen = await cover(page, "held");
    await expect(screen.locator(":focus")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(screen).toBeVisible();
    // The keyboard reaches the filled button, then the grey one.
    expect(await buttonNames(screen)).toEqual(["Go back to 1.4.0", "Open without them"]);
  });

  test("#4124: beside the app's own bots there's no cover, and a listed engine has no card", async ({
    page,
  }) => {
    await openFixture(page, `${ON}&background=stopped-both-beside`);
    await expect(page.getByTestId("background-screen")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Otto" }).first()).toBeVisible();
    const settings = await computers(page, "bare");
    await expect(settings.getByTestId("background-engine")).toBeVisible();
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        botHomes: [
          {
            id: "here",
            kind: "here",
            name: "this Mac",
            current: true,
            connected: true,
            bots: state.bots,
            tasksByBot: state.tasksByBot,
          } as unknown as NonNullable<ClawtrateState["botHomes"]>[number],
        ],
      }));
    });
    await expect(settings.getByTestId("background-engine")).toHaveCount(0);
  });

  test("#4124: with nothing found here, nothing of it shows and nothing is asked", async ({
    page,
  }) => {
    await openFixture(page, `${FIRST}&other=connected`);
    await startFirstRun(page);
    await expect(
      page.getByTestId("where-bots-live").getByRole("heading", { name: "Welcome to Clawtrate" }),
    ).toBeVisible();
    await expect(page.getByTestId("background-engine")).toHaveCount(0);
    expect(await sent(page)).toEqual([]);
  });
});

const OWN = "This Mac, while Clawtrate is open";
const KEEPS = "Bots here keep working after you quit Clawtrate.";

/**
 * Both sides have bots: the app on its own engine with Otto, and This Mac's background engine
 * listed beside it with Pip, named as the host names them. `own-empty-beside`: the app's own has
 * none, and both are the background engine's.
 */
async function both(page: Page, theme?: Theme, more = "", background = "both-beside") {
  await openFixture(page, `${ON}&background=${background}${more}`, theme);
  // At phone width the chat is open over the list.
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

/** Settings › Computers as it stands. */
async function openComputers(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Computers/ })
    .first()
    .click();
  await expect(settings.getByTestId("machines")).toBeVisible();
  return settings;
}

/** A row of Settings › Computers by its kind. */
const row = (settings: Locator, kind: "here" | "code") =>
  settings.getByTestId("machines").locator(`.mh-row[data-machine="${kind}"]`);

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Both sides of this Mac at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#4124: Settings › Computers has a row for each side, with their names and words", async ({
      page,
    }) => {
      await both(page);
      const settings = await openComputers(page);
      const own = row(settings, "here");
      const background = row(settings, "code");
      await expect(own.locator(".sp-title")).toHaveText(`${OWN}Your bots`);
      await expect(background.locator(".sp-title")).toHaveText("This Mac");
      // Its bots follow, in place of the full stop.
      await expect(background.locator(".sp-line")).toContainText(`${KEEPS.slice(0, -1)} · Pip`);
      await expect(background).toContainText("Connected");
      // The long name breaks only between words.
      await expect(own.locator(".sp-title")).toHaveCSS("word-break", "normal");
      // The background side's state starts a line of its own at phone width, with no "·" before it.
      await expect(background.locator(".mh-sub")).not.toContainText("·");
      if (size.name === "phone")
        await expect(background.locator(".mh-sub")).toHaveCSS("display", "block");
      await picture(page, `this-mac-both-computers-dark-${size.name}.png`);
      // The laptop on both rows and both pages of this Mac.
      const laptop = await own.locator(".sp-icon").innerHTML();
      expect(await background.locator(".sp-icon").innerHTML()).toBe(laptop);
      for (const side of [own, background]) {
        await side.locator(".mh-open").click();
        expect(await settings.locator(".mh-head .other-mark").innerHTML()).toBe(laptop);
        await settings.getByRole("button", { name: "Back to Computers" }).click();
      }
    });

    test("#4124: Settings › Computers has a row for each side, light", async ({ page }) => {
      await both(page, "light");
      await openComputers(page);
      await picture(page, `this-mac-both-computers-light-${size.name}.png`);
    });

    test("#4124: with the background bots alone it is simply This Mac", async ({ page }) => {
      await openFixture(page, `${ON}&background=ready`);
      await expect(page.getByTestId("composer-input")).toBeVisible();
      const settings = await openComputers(page);
      await expect(row(settings, "here").locator(".sp-title")).toHaveText("This MacYour bots");
      await expect(row(settings, "code")).toHaveCount(0);
      await picture(page, `this-mac-background-alone-dark-${size.name}.png`);
    });

    test("#4124: with the app's own bots alone it is simply This Mac", async ({ page }) => {
      await openFixture(page, `${ON}&background=ready-beside`);
      await expect(page.getByTestId("background-screen")).toHaveCount(0);
      const settings = await openComputers(page);
      await expect(row(settings, "here").locator(".sp-title")).toHaveText("This MacYour bots");
      await expect(row(settings, "code")).toHaveCount(0);
      await picture(page, `this-mac-own-alone-dark-${size.name}.png`);
    });

    /** Whether every word of `element` is drawn: nothing of it is past its edge. */
    const whole = (element: Locator) =>
      element.evaluate((node) => node.scrollWidth <= node.clientWidth + 1);

    test("#4124: the sidebar says each bot's side, with while Clawtrate is open on a line of its own, never cut", async ({
      page,
    }) => {
      await both(page);
      await showList(page);
      const otto = page.getByTestId("bot").filter({ hasText: "Otto" }).first();
      const pip = page.getByTestId("bot").filter({ hasText: "Pip" }).first();
      const until = otto.locator(".bot-until");
      await expect(otto.locator(".bot-machine")).toHaveText("This Mac");
      await expect(until).toHaveText("while Clawtrate is open");
      await expect(pip.locator(".bot-machine")).toHaveText("This Mac");
      await expect(pip.locator(".bot-until")).toHaveCount(0);
      await expect(otto).toHaveAttribute("title", new RegExp(`, ${OWN}$`));
      await expect(otto).toHaveAttribute("aria-label", new RegExp(`, ${OWN}`));
      const [name, line] = [await otto.locator(".bot-machine").boundingBox(), until];
      expect((await line.boundingBox())!.y).toBeGreaterThanOrEqual(name!.y + name!.height - 1);
      await picture(page, `this-mac-both-sidebar-dark-${size.name}.png`);
      // The narrowest sidebar with names, where the line has the least room.
      if (!size.phone) await page.locator(".rail").evaluate((rail) => (rail.style.width = "208px"));
      expect(await whole(until)).toBe(true);
      await expect(until).toHaveCSS("white-space", "normal");
    });

    test("#4124: the chat's title says while Clawtrate is open whole, on another line where one is too short", async ({
      page,
    }) => {
      await both(page);
      const pill = page.locator(".title-pill");
      const computer = pill.locator(".title-pill-machine");
      await expect(computer).toHaveText(OWN);
      expect(await whole(computer)).toBe(true);
      const [box, drawn] = [await pill.boundingBox(), await computer.boundingBox()];
      expect(drawn!.x + drawn!.width).toBeLessThanOrEqual(box!.x + box!.width);
      expect(drawn!.y + drawn!.height).toBeLessThanOrEqual(box!.y + box!.height);
    });

    test("#4124: the app's own engine with no bots isn't in the sidebar, and the bots there don't say which computer", async ({
      page,
    }) => {
      await both(page, undefined, "", "own-empty-beside");
      const title = page.locator(".title-pill");
      await expect(title).toContainText("Otto");
      await expect(title).not.toContainText("This Mac");
      await showList(page);
      await expect(page.getByTestId("bot")).toHaveCount(2);
      await expect(page.locator(".bot-machine")).toHaveCount(0);
      await expect(page.getByRole("list", { name: "Bot list" })).not.toContainText("This Mac");
      await expect(page.getByRole("button", { name: /^Pip, .*This Mac/ })).toHaveCount(0);
      await expect(foot(page)).toContainText("This Mac");
      await picture(page, `this-mac-own-empty-sidebar-dark-${size.name}.png`);
    });

    test("#4124: on the background bots, this Mac's row says this Mac, and the sheet that marks it its network name", async ({
      page,
    }) => {
      await ready(page);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: Fixture & { invoke(command: BridgeCommand): Promise<unknown> };
        };
        const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
        clawtrateFixture.invoke = (command) => {
          if (command.type === "ownMark")
            return Promise.resolve({ kind: "offered", by: "terminal" });
          if (command.type === "ownMarkCode")
            return Promise.resolve({
              ...{ kind: "made", id: "code-1", code: "KRWX27QM", by: "terminal", opens: true },
              expiresAt: Date.now() + 5 * 60_000,
              command: { line: "sudo -k …", reaches: true },
            });
          return command.type === "ownMarkEnd" ? new Promise(() => {}) : invoke(command);
        };
      });
      const settings = await openComputers(page);
      await expect(row(settings, "here").locator(".sp-title")).toHaveText("This MacYour bots");
      await row(settings, "here").locator(".mh-open").click();
      await expect(page.getByTestId("settings")).not.toContainText("studio");
      await settings.getByRole("button", { name: "Mark this Mac as yours" }).click();
      const sheet = page.getByTestId("own-mark-sheet");
      await expect(sheet.getByRole("heading")).toHaveText("Mark studio as yours");
      await expect(sheet).toContainText("enter the password of studio's administrator");
      await picture(page, `this-mac-mark-sheet-dark-${size.name}.png`);
    });

    test("#4124: the sidebar with both, light", async ({ page }) => {
      await both(page, "light");
      await showList(page);
      await picture(page, `this-mac-both-sidebar-light-${size.name}.png`);
    });

    test("#4124: with nobody to say yes, a setup code pasted on This Mac's own page gets the words for this Mac", async ({
      page,
    }) => {
      await both(page, undefined, "&other=not-let-in-nobody");
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          botHomes: state.botHomes!.map((home) =>
            home.thisMac ? { ...home, connected: false, ended: true as const } : home,
          ),
        }));
      });
      const settings = await openComputers(page);
      await row(settings, "code").locator(".mh-open").click();
      await settings.getByRole("button", { name: "Paste a setup code" }).click();
      const sheet = page.getByTestId("other-computer");
      await sheet
        .getByRole("textbox", { name: "Setup code" })
        .fill("clawtrate://pair?host=studio.example.net&code=PICTURESONLYABCDEFGH");
      await sheet.getByRole("button", { name: "Connect", exact: true }).click();
      await expect(sheet.getByRole("alert")).toContainText(
        "This app can't be let back in yet.It needs a yes on another device, and there isn't one. An administrator of this Mac can",
      );
    });

    test("#4124: Remove beside the app's own bots asks in its own words and removes it from the list", async ({
      page,
    }) => {
      await both(page);
      const settings = await openComputers(page);
      await row(settings, "code").locator(".mh-open").click();
      await settings.getByRole("button", { name: "Remove this Mac from this app…" }).click();
      const sheet = page.getByTestId("machine-remove");
      await expect(sheet.getByRole("heading")).toHaveText("Remove this Mac from this app?");
      await expect(sheet).toContainText(
        "Its bots keep working. This app stops showing them and notifying you.",
      );
      expect(await buttonNames(sheet)).toEqual(["Cancel", "Remove"]);
      await picture(page, `this-mac-remove-beside-dark-${size.name}.png`);
      await sheet.getByRole("button", { name: "Remove" }).click();
      await expect
        .poll(() =>
          page.evaluate(() =>
            (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent
              .map(({ type }) => type)
              .filter(
                (type) => type === "otherComputerForget" || type === "backgroundEngineRemove",
              ),
          ),
        )
        .toEqual(["otherComputerForget"]);
    });

    test("#4124: Remove while the app is on the background bots asks in its own words and sends what was drawn", async ({
      page,
    }) => {
      await ready(page);
      const settings = await openComputers(page);
      await row(settings, "here").locator(".mh-open").click();
      await settings.getByRole("button", { name: "Remove this Mac from this app…" }).click();
      const sheet = page.getByTestId("machine-remove");
      await expect(sheet.getByRole("heading")).toHaveText("Remove this Mac from this app?");
      await expect(sheet).toContainText(
        "Its bots keep working. This app stops showing them and notifying you.",
      );
      await picture(page, `this-mac-remove-dark-${size.name}.png`);
      await sheet.getByRole("button", { name: "Remove" }).click();
      await expect
        .poll(() => presses(page))
        .toEqual([{ type: "backgroundEngineRemove", drawn: { state: "open", app: "on" } }]);
      // Done: Clawtrate restarts, and the sheet stays as it was meanwhile.
      await expect(sheet.getByRole("button", { name: "Removing…" })).toBeVisible();
    });

    test("#4124: Remove while the app is on the background bots, light", async ({ page }) => {
      await openFixture(page, `${ON}&${query("ready")}`, "light");
      await expect(page.getByTestId("composer-input")).toBeVisible();
      const settings = await openComputers(page);
      await row(settings, "here").locator(".mh-open").click();
      await settings.getByRole("button", { name: "Remove this Mac from this app…" }).click();
      await expect(page.getByTestId("machine-remove")).toBeVisible();
      await picture(page, `this-mac-remove-light-${size.name}.png`);
    });

    test("#4124: where a device waits for a yes, Remove says beforehand what lets this app back in", async ({
      page,
    }) => {
      await ready(page);
      await page.evaluate(() =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState((state) => ({
          ...state,
          joining: { letIn: false, requests: [] },
        })),
      );
      const settings = await openComputers(page);
      await row(settings, "here").locator(".mh-open").click();
      await settings.getByRole("button", { name: "Remove this Mac from this app…" }).click();
      await expect(page.getByTestId("machine-remove")).toContainText(
        "To come back, it needs a yes on another device, or the administrator's command on this Mac.",
      );
      await picture(page, `this-mac-remove-way-back-dark-${size.name}.png`);
    });

    test("#4124: the strip over the chat says the bots stopped, and Start starts them", async ({
      page,
    }) => {
      await ready(page, "port-in-use");
      await drop(page, { state: "stopped", service: true, launcher: true, app: "on" });
      const strip = page.getByTestId("status-strip");
      await expect(strip).toContainText("Your bots on this Mac aren't running");
      await expect(strip.getByRole("button")).toHaveText("Start");
      await expect(page.getByRole("button", { name: "Restart engine" })).toHaveCount(0);
      await picture(page, `this-mac-strip-stopped-dark-${size.name}.png`);
      await hold(page);
      await strip.getByRole("button", { name: "Start" }).click();
      const running = strip.getByRole("button", { name: "Starting…" });
      await expect(running).toHaveAttribute("aria-disabled", "true");
      await running.click({ force: true });
      await expect
        .poll(() => presses(page))
        .toEqual([{ type: "backgroundEngineStart", drawn: { state: "stopped", app: "on" } }]);
      await release(page);
      await expect(strip.getByRole("button")).toHaveText("Try again");
      const why = page.getByTestId("status-strip-failed");
      await expect(why).toHaveText(PORT_TAKEN);
      // Whole at every width.
      expect(await why.locator("p").evaluate((line) => line.scrollWidth <= line.clientWidth)).toBe(
        true,
      );
      await picture(page, `this-mac-strip-start-failed-dark-${size.name}.png`);
      // They run after all: it goes, and says nothing of it the next time they stop.
      await drop(page, OPEN, { status: "connected" });
      await expect(strip).toHaveCount(0);
      await drop(page, { state: "stopped", service: true, launcher: true, app: "on" });
      await expect(strip.getByRole("button")).toHaveText("Start");
      await expect(why).toHaveCount(0);
    });

    test("#6007: the strip over the chat says that an update restarts the bots, then that it may take a while, and offers Start only once it ended without them", async ({
      page,
    }) => {
      await ready(page);
      const stopped = { state: "stopped", service: true, launcher: true, app: "on" } as const;
      const update = { state: "running", restarting: true } as const;
      await drop(page, { ...stopped, update });
      const strip = page.getByTestId("status-strip");
      await expect(strip.locator("strong")).toHaveText("Restarting your bots on this Mac…");
      await expect(strip).not.toContainText("longer than usual");
      await expect(strip.getByRole("button")).toHaveCount(0);
      await picture(page, `this-mac-strip-restarting-dark-${size.name}.png`);
      await drop(page, { ...stopped, update: { ...update, long: true } });
      await expect(strip).toContainText(LONG_LINE);
      await expect(strip.getByRole("button")).toHaveCount(0);
      await picture(page, `this-mac-strip-restarting-long-dark-${size.name}.png`);
      // At the message box the same restart, and why Send waits.
      const box = page.getByTestId("composer");
      await page.getByTestId("composer-input").fill("Is the backup done?");
      await expect(box.getByText(AFTER_RESTART).filter({ visible: true })).toHaveCount(1);
      await expect(page.getByTestId("send")).toBeDisabled();
      await expect(page.getByTestId("send")).toHaveAccessibleDescription(AFTER_RESTART);
      await expect(page.getByText(AWAY)).toHaveCount(0);
      await page.getByTestId("composer-input").fill("");
      await drop(page, stopped);
      await expect(strip).toContainText("Your bots on this Mac aren't running");
      await expect(strip.getByRole("button")).toHaveText("Start");
      await expect(box.getByText(AWAY).filter({ visible: true })).toHaveCount(1);
      await expect(page.getByText(AFTER_RESTART)).toHaveCount(0);
    });

    test("#4124: where the app can't start the bots, the strip has Try again, which looks at once", async ({
      page,
    }) => {
      await ready(page);
      await drop(page, { state: "stopped", service: true, launcher: false, app: "on" });
      const strip = page.getByTestId("status-strip");
      await expect(strip.getByRole("button")).toHaveText("Try again");
      // Each press looks at once, also while the last look is still out.
      await page.evaluate(() =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.hold(),
      );
      for (const times of [1, 2]) {
        await strip.getByRole("button", { name: "Try again" }).click();
        await expect.poll(() => retries(page)).toBe(times);
      }
    });

    test("#4124: Loading your bots offers Open without them once it has taken long", async ({
      page,
    }) => {
      await page.clock.install();
      const screen = await cover(page, "starting");
      await page.clock.runFor(LONG);
      await expect(screen.getByRole("button", { name: "Open without them" })).toBeVisible();
      await picture(page, `this-mac-loading-long-dark-${size.name}.png`);
    });

    test("#4124: Loading your bots offers Open without them once it has taken long, light", async ({
      page,
    }) => {
      await page.clock.install();
      const screen = await cover(page, "starting", "light");
      await page.clock.runFor(LONG);
      await expect(screen.getByRole("button", { name: "Open without them" })).toBeVisible();
      await picture(page, `this-mac-loading-long-light-${size.name}.png`);
    });
  });
}

/** How long the bots load before Open without them is offered beside it. */
const LONG = 15_000;

test.describe("Loading this Mac's background bots for long", () => {
  test("#4124: Open without them comes after 15 seconds from when the cover showed, not again after each look, and the loading goes on", async ({
    page,
  }) => {
    await page.clock.install();
    const screen = await cover(page, "starting");
    const without = screen.getByRole("button", { name: "Open without them" });
    await page.clock.runFor(LONG - 1_000);
    await expect(without).toHaveCount(0);
    // A look meanwhile that found it starting again doesn't start the count again.
    await tell(page, { state: "no-answer", app: "on" });
    await tell(page, { state: "starting", app: "on" });
    await expect(screen.getByRole("heading")).toHaveText("Loading your bots");
    await page.clock.runFor(1_000);
    await expect(without).toBeVisible();
    await expect(screen.getByRole("heading")).toHaveText("Loading your bots");
    await expect(screen.getByTestId("background-engine")).toHaveAttribute("data-stage", "opening");
    // Its bots come after all: they are shown, and the button goes with the cover.
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        bots: [
          {
            id: "otto",
            name: "Otto",
            emoji: null,
            avatarUrl: null,
            theme: null,
            model: null,
            isDefault: false,
          },
        ],
        connection: {
          ...state.connection,
          status: "connected",
          backgroundEngine: { state: "open", version: "1.5.0", sharing: true, app: "on" },
        },
        discovery: { ...state.discovery, status: "ready" },
      }));
    });
    await expect(page.getByTestId("background-screen")).toHaveCount(0);
    await expect(without).toHaveCount(0);
  });

  test("#4124: Open without them on Loading your bots sends what was drawn", async ({ page }) => {
    await page.clock.install();
    const screen = await cover(page, "starting");
    await page.clock.runFor(LONG);
    await screen.getByRole("button", { name: "Open without them" }).click();
    await expect
      .poll(() => presses(page))
      .toEqual([{ type: "backgroundEngineWithout", drawn: { state: "starting", app: "on" } }]);
  });
});
