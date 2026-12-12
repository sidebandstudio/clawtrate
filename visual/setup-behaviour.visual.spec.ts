// Setting up on this computer, on fixed state (docs/design/setup.md §3, §6,
// §7, §16): what the first screen asks, where each answer leads, the
// keyboard and the screen reader. The same walk runs against a real
// development gateway in e2e/setup.spec.ts.
import { expect, test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateBridge, ClawtrateState } from "../packages/core/src/index.ts";
import { SETUP_STATES } from "../apps/desktop/src/fixture/setup.ts";
import { contextFor, NOW, openFixture, pictureOnly, SIZES } from "./fixture.ts";

type SetupFixture = Pick<ClawtrateBridge, "getState" | "send"> & {
  sent: BridgeCommand[];
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
};

const WIDE = SIZES.find((size) => size.name === "1440")!;
test.use(contextFor(WIDE, "light"));

const sent = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
    ).clawtrateFixture.sent.map((command) => command.type),
  );

/** The commands about the gateway and setup alone: the app behind them sends its own. */
const gatewaySent = async (page: Page) =>
  (await sent(page)).filter((type) => /^(setup|connect|disconnect|retry|suspend)/.test(type));

const rows = (page: Page) =>
  page.getByRole("list", { name: "Where does OpenClaw run?" }).getByRole("button");

test("F-491: the first screen asks where OpenClaw runs, with two answers and Advanced, and no form", async ({
  page,
}) => {
  await openFixture(page, "setup=first", "light");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Clawtrate");
  await expect(page.getByText("Your agents, orchestrated.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Where does OpenClaw run?" })).toBeVisible();
  await expect(rows(page)).toHaveText([
    "This computerClawtrate looks for OpenClaw here.",
    "Another computerA server or a desktop at home, reached by its address and a token.",
  ]);
  await expect(page.getByRole("button", { name: "Advanced" })).toBeVisible();
  await expect(
    page.getByText(
      "New to OpenClaw? Choose This computer, and Clawtrate says what it finds there.",
    ),
  ).toBeVisible();
  await expect(page.getByPlaceholder("Gateway address")).toHaveCount(0);
  await expect(page.getByPlaceholder("Gateway token, for pairing")).toHaveCount(0);
});

test("F-491: Up, Down, Home and End move between the two answers", async ({ page }) => {
  await openFixture(page, "setup=first", "light");
  await rows(page).first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(rows(page).nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(rows(page).nth(0)).toBeFocused();
  await page.keyboard.press("End");
  await expect(rows(page).nth(1)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(rows(page).nth(0)).toBeFocused();
});

test("F-491 F-492: This computer starts the look at once; the steps run, then the gateway found is named, and its title takes focus", async ({
  page,
}) => {
  await openFixture(page, "setup=first", "light");
  await rows(page).first().click();
  expect(await sent(page)).toContain("setupLook");
  await expect(page.getByRole("heading", { name: "Looking on this computer" })).toBeVisible();
  const steps = page.getByRole("list", { name: "Steps" }).getByRole("listitem");
  await expect(steps).toHaveText([
    "Finding OpenClaw",
    "Checking its version",
    "Asking the gateway",
  ]);
  const title = page.getByRole("heading", { name: "On this computer" });
  await expect(title).toBeFocused();
  await expect(page.getByRole("heading", { name: "OpenClaw is running" })).toBeVisible();
  const facts = page.getByTestId("setup-found").locator("dl > div");
  await expect(facts).toHaveText([
    "Version2026.10.6",
    "Profiledefault",
    "ListensConfigured for loopback",
    "ServiceLaunchAgent",
  ]);
  await expect(page.getByRole("button", { name: "Connect" })).toBeVisible();
});

test("F-491: a screen reader hears each step's state, and the running step is the current one", async ({
  page,
}) => {
  await openFixture(page, "setup=looking", "light");
  const steps = page.getByRole("list", { name: "Steps" }).getByRole("listitem");
  await expect(steps.nth(0)).toHaveAttribute("aria-label", "Finding OpenClaw, done");
  await expect(steps.nth(1)).toHaveAttribute("aria-label", "Checking its version, running");
  await expect(steps.nth(1)).toHaveAttribute("aria-current", "step");
  await expect(steps.nth(2)).toHaveAttribute("aria-label", "Asking the gateway, waiting");
  await expect(page.locator("[aria-live=polite]").last()).toHaveText("Looking on this computer");
});

test("F-492: Connect asks the host and shows its steps; nothing in the page takes a token", async ({
  page,
}) => {
  await openFixture(page, "setup=found", "light");
  await expect(
    page.getByText(
      "Clawtrate asks for read access. The gateway may ask its owner to approve this device.",
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Connect read-only" }).click();
  expect(await sent(page)).toEqual(["setupConnect"]);
  await expect(page.getByRole("heading", { name: "Connecting" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Steps" }).getByRole("listitem")).toHaveText([
    "Making a one-time code",
    "Requesting read access",
    "Loading your bots",
  ]);
  await expect(page.locator("input")).toHaveCount(0);
  // The app opens, read-only.
  await expect(page.getByTestId("bot-list")).toBeVisible();
});

test("F-492: Back during Connect, and Escape, return to what the look found", async ({ page }) => {
  await openFixture(page, "setup=connecting", "light");
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("heading", { name: "OpenClaw is running" })).toBeVisible();
  expect(await sent(page)).toEqual(["setupCancel"]);
  await openFixture(page, "setup=looking", "light");
  await page.getByRole("heading", { name: "Looking on this computer" }).focus();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Where does OpenClaw run?" })).toBeVisible();
  expect(await sent(page)).toEqual(["setupCancel"]);
});

test("F-492: each failure of Connect is its own titled note, with its own next step", async ({
  page,
}) => {
  const cases: Array<[string, RegExp, string]> = [
    ["code-failed", /Couldn't make a one-time code\. OpenClaw exited with code 1\./, "Try again"],
    ["code-refused", /The one-time code didn't work\. Clawtrate makes a new one/, "Try again"],
    [
      "grant",
      /The gateway granted something other than read access, so Clawtrate disconnected\./,
      "Back",
    ],
    [
      "unreachable",
      /Nothing answered on port 18789\. The gateway may have just stopped\./,
      "Look again",
    ],
    ["changed", /This changed since you looked\. Look again\./, "Look again"],
  ];
  for (const [state, text, next] of cases) {
    await openFixture(page, `setup=${state}`, "light");
    const note = page.getByRole("alert");
    await expect(note).toHaveText(text);
    await expect(page.getByRole("button", { name: next, exact: true }).last()).toBeVisible();
  }
});

test("F-515: another version is named with a route to Advanced and no Terminal command", async ({
  page,
}) => {
  await openFixture(page, "setup=untested", "light");
  // A version that differs is a plain line on the screen, not a note, and it is said with the
  // screen's title in the polite announcement.
  const line =
    "OpenClaw 2026.9.37 isn't the version this Clawtrate is tested with (2026.10.6). Use Advanced to try connecting.";
  await expect(page.locator(".s-lede").filter({ hasText: "2026.9.37" })).toHaveText(line);
  await expect(page.getByTestId("setup-announced")).toHaveText(`On this computer. ${line}`);
  await expect(page.getByRole("button", { name: "Connect" })).toHaveCount(0);
  await expect(page.getByText("How to update")).toHaveCount(0);
  await expect(page.locator(".command code")).toHaveCount(0);
  await page.getByRole("button", { name: "Use Advanced" }).click();
  await expect(page.getByPlaceholder("Gateway address")).toBeVisible();
  expect(await sent(page)).toEqual(["setupReset"]);
  await openFixture(page, "setup=too-old", "light");
  await expect(
    page.getByRole("heading", { name: "This OpenClaw is too old for automatic setup" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect" })).toHaveCount(0);
});

test("F-516: other services and profiles are named, and Advanced is offered for them", async ({
  page,
}) => {
  await openFixture(page, "setup=found-others", "light");
  await expect(page.getByRole("status").filter({ hasText: "reported here" })).toHaveText(
    "Other OpenClaw services or profile folders reported here: service com.example.openclaw-gateway, profile work.",
  );
  await page.getByRole("button", { name: "Advanced" }).click();
  await expect(page.getByPlaceholder("Gateway address")).toBeVisible();
});

test("F-515: a Connect the gateway refuses for its protocol ends on the protocol notice, with no bots", async ({
  page,
}) => {
  await openFixture(page, "setup=found-protocol", "light");
  await page.getByRole("button", { name: "Connect read-only" }).click();
  const notice = page.getByTestId("protocol-notice");
  await expect(notice.getByRole("heading")).toHaveText("This gateway speaks another protocol");
  await expect(notice).toContainText("Update the one that is older, then retry.");
  await expect(page.getByTestId("bot-list")).toHaveCount(0);
});

test("F-515: a gateway that refuses the handshake for its protocol is not connected to, and says what to do", async ({
  page,
}) => {
  await openFixture(page, "scene=protocol-mismatch", "light");
  const notice = page.getByTestId("protocol-notice");
  await expect(notice.getByRole("heading")).toHaveText("This gateway speaks another protocol");
  await expect(notice).toContainText("Update the one that is older, then retry.");
  await expect(page.getByTestId("bot-list")).toHaveCount(0);
});

test("F-493: Advanced is the address-and-token form as it was, and Back returns to the question", async ({
  page,
}) => {
  await openFixture(page, "setup=first", "light");
  await page.getByRole("button", { name: "Advanced" }).click();
  await expect(page.getByPlaceholder("Gateway address")).toBeVisible();
  await expect(page.getByPlaceholder("Gateway token, for pairing")).toHaveAttribute(
    "type",
    "password",
  );
  await expect(page.getByRole("button", { name: "Connect a gateway" })).toBeVisible();
  await page.getByPlaceholder("Gateway address").fill("ws://127.0.0.1:18789");
  await page.getByRole("button", { name: "Connect a gateway" }).click();
  expect(await sent(page)).toEqual(["connect"]);
  await openFixture(page, "setup=first", "light");
  await page.getByRole("button", { name: "Advanced" }).click();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("heading", { name: "Where does OpenClaw run?" })).toBeVisible();
});

test("F-491: Another computer opens the address and token form at once, until reaching it over SSH is built", async ({
  page,
}) => {
  await openFixture(page, "setup=first", "light");
  await rows(page).nth(1).click();
  await expect(page.getByRole("heading", { name: "Another computer" })).toHaveCount(0);
  await expect(page.getByPlaceholder("Gateway address")).toBeFocused();
  await expect(page.getByPlaceholder("Gateway address")).toHaveValue("");
  await expect(page.getByPlaceholder("Gateway token, for pairing")).toBeVisible();
  expect(await sent(page)).toEqual([]);
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("heading", { name: "Where does OpenClaw run?" })).toBeFocused();
});

// No trace for F-517: a failing run's trace keeps the full address of each refused request.
const untraced = test.extend({ trace: "off" });

untraced(
  "F-517: until Clawtrate sets OpenClaw up on Windows, the Windows card offers no install, says why, links OpenClaw's own instructions, and its Advanced starts nothing",
  async ({ page, context, baseURL }) => {
    // The first hop of any HTTP request from this context to an origin other than the fixture's
    // (scheme, host and port) is refused and counted. Routing doesn't see a redirect's next hop or
    // WebSockets, nor anything the host does. What the host is asked to do shows in its commands.
    const fixture = new URL(baseURL!).origin;
    let refused = 0;
    await context.route(
      (url) => url.origin !== fixture,
      (route) => {
        refused += 1;
        return route.abort();
      },
    );
    await openFixture(page, "setup=windows", "light");
    const panel = page.getByTestId("setup");
    await expect(panel.getByRole("heading", { name: "Use Advanced on Windows" })).toBeVisible();
    await expect(panel.getByRole("button")).toHaveText([
      "Back",
      "Use Advanced",
      "Use another computer",
    ]);
    const why = panel.getByText(/doesn't set OpenClaw up on Windows/);
    await expect(why).toBeVisible();
    await expect(why).toContainText("Node.js");
    await expect(why).toContainText("PATH");
    await expect(why).toContainText(/global/);
    // The one link, read and not followed.
    await expect(panel.getByRole("link")).toHaveCount(1);
    await expect(
      panel.getByRole("link", { name: "OpenClaw's own install instructions" }),
    ).toHaveAttribute("href", "https://docs.openclaw.ai/install");
    expect(await sent(page)).toEqual([]);
    await panel.getByRole("button", { name: "Use Advanced" }).click();
    await expect(page.getByPlaceholder("Gateway address")).toHaveValue("");
    expect(await sent(page)).toEqual(["setupReset"]);
    expect(refused).toBe(0);
  },
);

test("F-492: a device with a saved pairing is told it has one for this address, and Connect still asks for read", async ({
  page,
}) => {
  await openFixture(page, "setup=found-paired", "light");
  await expect(
    page.getByText(
      "This device has a saved pairing for this address. Clawtrate asks for read access.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect read-only" })).toBeVisible();
  await expect(page.getByText(/can also send|already paired/)).toHaveCount(0);
});

test("F-516: a bind or a service the look didn't establish is not reported", async ({ page }) => {
  await openFixture(page, "setup=found-not-reported", "light");
  const facts = page.getByTestId("setup-found").locator("dl > div");
  await expect(facts.nth(2)).toHaveText("ListensNot reported");
  await expect(facts.nth(3)).toHaveText("ServiceNot reported");
  await openFixture(page, "setup=stopped-by-hand", "light");
  await expect(page.getByTestId("setup-found").locator("dl > div").nth(1)).toHaveText(
    "ServiceNo matching service reported",
  );
  await expect(page.getByText(/started by hand/)).toHaveCount(0);
});

test("a program that couldn't be started has its own card", async ({ page }) => {
  await openFixture(page, "setup=cant-run", "light");
  await expect(
    page.getByRole("heading", { name: "Clawtrate couldn't run OpenClaw here" }),
  ).toBeVisible();
  await expect(page.getByText(/answered in a way/)).toHaveCount(0);
});

test("F-516 F-492: a gateway whose answer Clawtrate couldn't place is not offered, and leads to Advanced", async ({
  page,
}) => {
  await openFixture(page, "setup=endpoint", "light");
  await expect(page.getByText(/couldn't confirm where this gateway answers/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Use Advanced" })).toBeVisible();
});

test("F-515: the too-old card speaks of the version it read, and of no protocol", async ({
  page,
}) => {
  await openFixture(page, "setup=too-old", "light");
  await expect(
    page.getByText(
      "Automatic setup requires OpenClaw 2026.7.0 or later. Clawtrate found 2026.6.2.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByText(/protocol/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Use Advanced" })).toBeVisible();
});

test("a refused sandbox says why it was refused", async ({ page }) => {
  const lead = "This run can only look in a sandbox. Clawtrate couldn't use this sandbox because";
  for (const [state, why] of [
    [
      "refused",
      "its description isn't in a private folder of yours under the system's temporary root, reached without links, or has the wrong shape.",
    ],
    ["refused-home", "its home and working folder must be outside the account's home."],
    ["refused-state", "its state folder or config didn't pass the run's checks."],
    ["refused-missing", "none was given to this run."],
  ] as const) {
    await openFixture(page, `setup=${state}`, "light");
    await expect(page.getByText(`${lead} ${why} Use Advanced.`)).toBeVisible();
  }
  await expect(page.getByText(/would reach/)).toHaveCount(0);
});

test("connected, with bots that couldn't be read, says so and doesn't open the app", async ({
  page,
}) => {
  await openFixture(page, "setup=bots", "light");
  await expect(page.getByRole("alert")).toHaveText(
    /Connected, but Clawtrate couldn't read your bots\./,
  );
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(page.getByTestId("bot-list")).toHaveCount(0);
});

test("F-516: each card says only what the look established", async ({ page }) => {
  const lead = (text: string) => page.getByText(text, { exact: true });
  await openFixture(page, "setup=found-profile-only", "light");
  await expect(page.getByRole("status").filter({ hasText: "reported here" })).toHaveText(
    "Other OpenClaw services or profile folders reported here: profile work.",
  );
  await expect(page.getByText(/connects only to|and its own/)).toHaveCount(0);
  await openFixture(page, "setup=cant-tell", "light");
  await expect(lead("The look didn't finish in time.")).toBeVisible();
  await openFixture(page, "setup=cant-tell-shape", "light");
  await expect(lead("Clawtrate couldn't read the OpenClaw result.")).toBeVisible();
  await openFixture(page, "setup=cant-tell-not-set-up", "light");
  await expect(lead("OpenClaw didn't report a config file for this profile.")).toBeVisible();
  await openFixture(page, "setup=cant-tell-no-answer", "light");
  await expect(lead("The gateway didn't answer in time.")).toBeVisible();
  await expect(page.getByText(/runs on its port|as its service/)).toHaveCount(0);
  await openFixture(page, "setup=stopped-by-hand", "light");
  const facts = page.getByTestId("setup-found").locator("dl > div");
  await expect(facts).toHaveText([
    "Installed program2026.10.6",
    "ServiceNo matching service reported",
    "PortNo gateway answered on port 18789",
  ]);
  await openFixture(page, "setup=code-failed-shape", "light");
  await expect(page.getByText("OpenClaw didn't return a usable setup code.")).toBeVisible();
  await expect(page.getByText(/exited with code 0|OpenClaw stopped/)).toHaveCount(0);
});

test("F-494: the setup screens take no token; only Advanced's form has a token field", async ({
  page,
}) => {
  for (const state of ["first", "found", "confirming", "connecting", "code-refused"]) {
    await openFixture(page, `setup=${state}`, "light");
    await expect(page.locator("input"), state).toHaveCount(0);
  }
  await openFixture(page, "setup=first", "light");
  await page.getByRole("button", { name: "Advanced" }).click();
  await expect(page.getByPlaceholder("Gateway token, for pairing")).toHaveAttribute(
    "type",
    "password",
  );
});

test("F-515: with the tested version everything is offered: its facts and Connect read-only", async ({
  page,
}) => {
  await openFixture(page, "setup=found", "light");
  await expect(page.getByTestId("setup-found").locator("dl > div")).toHaveCount(4);
  await page.getByRole("button", { name: "Connect read-only" }).click();
  expect(await sent(page)).toEqual(["setupConnect"]);
});

test("F-491: a step's elapsed time counts time the window spent suspended, and the step under way is announced without it", async ({
  page,
}) => {
  // A clock this test moves: the time jumps, as after a suspend, while no timer ran.
  await page.clock.install({ time: NOW });
  await page.goto("/?setup=looking&theme=light");
  await page.locator(".app").waitFor();
  const running = page.getByRole("list", { name: "Steps" }).getByRole("listitem").nth(1);
  await expect(running.locator(".s-step-time")).toHaveText("");
  await expect(page.getByTestId("setup-step-live")).toHaveText("Checking its version");
  await page.clock.setSystemTime(NOW.getTime() + 15_000);
  await page.clock.runFor(1_000);
  await expect(running.locator(".s-step-time")).toHaveText("16 s");
  await expect(page.getByTestId("setup-step-live")).toHaveText("Checking its version");
});

test("Escape on the refused sandbox's screen does what its Back does: the first question", async ({
  page,
}) => {
  await openFixture(page, "setup=refused", "light");
  await page.getByRole("heading", { name: "On this computer", exact: true }).focus();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Where does OpenClaw run?" })).toBeVisible();
  expect(await sent(page)).toEqual(["setupReset"]);
});

test("a look this window couldn't ask for shows no progress: back to the first question", async ({
  page,
}) => {
  await openFixture(page, "setup=first", "light");
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { send: (command: { type: string }) => Promise<void> };
      }
    ).clawtrateFixture;
    fixture.send = async () => {
      throw new Error("too many commands are waiting for this window");
    };
  });
  await rows(page).first().click();
  await expect(page.getByRole("heading", { name: "Where does OpenClaw run?" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Looking on this computer" })).toHaveCount(0);
});

test("F-493: from the keyboard, Advanced puts focus in the address field, and Back on the question's title", async ({
  page,
}) => {
  await openFixture(page, "setup=first", "light");
  await page.getByRole("button", { name: "Advanced" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByPlaceholder("Gateway address")).toBeFocused();
  await page.getByRole("button", { name: "Back" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Where does OpenClaw run?" })).toBeFocused();
});

test("F-602: on a Mac whose OpenClaw profile the host matched, the first screen offers it first: one Connect, nothing to type", async ({
  page,
}) => {
  await openFixture(page, "setup=local-first", "light");
  const title = page.getByRole("heading", { name: "Found your OpenClaw settings on this Mac" });
  await expect(title).toBeVisible();
  await expect(page.locator("[aria-live=polite]").last()).toHaveText(
    "Found your OpenClaw settings on this Mac",
  );
  await expect(page.getByTestId("full-control-consent")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Where does OpenClaw run?" })).toHaveCount(0);
  await expect(page.locator("input")).toHaveCount(0);
  await expect(page.getByText(/ws:\/\/|18789|openclaw devices|read-only/)).toHaveCount(0);
  // From the keyboard: what full control means, Connect, then the other ways.
  await title.focus();
  for (const name of ["What this means", "Connect", "Another computer", "Advanced"]) {
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name, exact: true })).toBeFocused();
  }
  await page.getByRole("button", { name: "What this means" }).click();
  expect(await sent(page)).toEqual([]);
  // Past the moment in which Connect ignores presses aimed at what was there before.
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  expect(await sent(page)).toEqual(["setupConnect"]);
  await expect(page.getByRole("heading", { name: "Connecting" })).toBeFocused();
  await expect(page.getByRole("list", { name: "Steps" }).getByRole("listitem")).toHaveText([
    "Checking it matches OpenClaw's settings",
    "Pairing this Mac",
    "Loading your bots",
  ]);
  await expect(page.getByTestId("bot-list")).toBeVisible();
});

test("F-602: a startup look without settings opens the local setup card", async ({ page }) => {
  await openFixture(page, "setup=local-empty-wait", "dark");
  const card = page.getByTestId("setup-found");
  await expect(card.getByRole("heading")).toHaveText("Clawtrate didn't find OpenClaw here");
  await expect(page.getByRole("heading", { name: "Where does OpenClaw run?" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "On this computer" })).toBeFocused();
  expect(await sent(page)).toEqual([]);
  await page.getByRole("button", { name: "It runs on another computer" }).click();
  await expect(page.getByPlaceholder("Gateway address")).toBeFocused();
  await expect(page.getByPlaceholder("Gateway address")).toHaveValue("");
});

test("F-602: simulated Start offers Connect for the same selected profile and port", async ({
  page,
}) => {
  await page.clock.install({ time: NOW });
  await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
  await page.goto("/?setup=local-stopped-two-profiles&theme=dark");
  const port = 19321;
  await expect(page.getByTestId("setup-found").getByText("clawtrate")).toBeVisible();
  await page.evaluate((port) => {
    const fixture = (window as unknown as { clawtrateFixture: SetupFixture }).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      setup: { ...state.setup!, look: { ...state.setup!.look!, port } },
    }));
  }, port);
  await page.getByRole("button", { name: "Start OpenClaw", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Starting OpenClaw" })).toBeFocused();
  const selected = () =>
    page.evaluate(() => {
      const fixture = (window as unknown as { clawtrateFixture: SetupFixture }).clawtrateFixture;
      return fixture.getState().setup?.look;
    });
  const facts = { profile: "clawtrate", port, others: ["profile default"] };
  expect(await selected()).toMatchObject({ ...facts, outcome: "stopped" });
  await page.clock.runFor(900);
  await expect(
    page.getByRole("heading", { name: "Found your OpenClaw settings on this Mac" }),
  ).toBeVisible();
  await expect(page.getByTestId("full-control-consent")).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
  await expect(page.getByText("Using the clawtrate profile.")).toBeVisible();
  expect(await selected()).toMatchObject({ ...facts, outcome: "running" });
  expect(await sent(page)).toEqual(["setupStart"]);
});

test("F-602: Advanced opens after a local token refusal or an unfinished handshake", async ({
  page,
}) => {
  for (const state of ["local-token-refused", "local-unanswered"]) {
    await openFixture(page, `setup=${state}`, "dark");
    await page.getByRole("button", { name: "Use Advanced" }).click();
    await expect(page.getByPlaceholder("Gateway address")).toBeFocused();
    expect(await sent(page)).toEqual(["setupReset"]);
  }
});

test("F-602: Advanced keeps a failed submission's address, error, and only that address's token", async ({
  page,
}) => {
  await openFixture(page, "setup=local-refused-token", "dark");
  const address = page.getByPlaceholder("Gateway address");
  const token = page.getByPlaceholder("Gateway token, for pairing");
  const remote = "wss://remote.example.test";
  const local = "ws://127.0.0.1:18789";
  await expect(address).toHaveValue(remote);
  await page.getByRole("button", { name: "Use This computer" }).click();
  const connect = page.getByRole("button", { name: "Connect", exact: true });
  await connect.waitFor();
  await page.waitForTimeout(600);
  await connect.click();
  await expect(page.getByText("OpenClaw refused the token from its settings.")).toBeVisible();
  await page.getByRole("button", { name: "Use Advanced" }).click();
  await expect(address).toHaveValue(local);

  const submitted = "wss://another.example.test/";
  await page.evaluate(() => {
    const fixture = (window as unknown as { clawtrateFixture: SetupFixture }).clawtrateFixture;
    const send = fixture.send;
    fixture.send = async (command) => {
      if (command.type !== "connect") return send(command);
      fixture.sent.push(command);
      fixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          status: "connecting",
          gatewayUrl: command.url.replace(/\/$/, ""),
          error: null,
        },
      }));
    };
  });
  await token.fill("a-local-fixture-token");
  await address.fill(submitted);
  await expect(token).toHaveValue("");
  await token.fill("another-fixture-token");
  await page.getByRole("button", { name: "Connect a gateway" }).click();
  await expect(page.getByTestId("setup-steps")).toBeVisible();
  await expect(address).toHaveCount(0);
  const connection = await page.evaluate(() => {
    const fixture = (window as unknown as { clawtrateFixture: SetupFixture }).clawtrateFixture;
    return fixture.sent.find((command) => command.type === "connect");
  });
  expect(connection).toEqual({ type: "connect", url: submitted, token: "another-fixture-token" });
  await page.evaluate(() => {
    const fixture = (window as unknown as { clawtrateFixture: SetupFixture }).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        status: "error",
        error: {
          code: "REFUSED",
          message: "The submitted gateway refused the connection.",
          hint: null,
        },
      },
    }));
  });
  await expect(address).toHaveValue(submitted);
  await expect(page.getByRole("alert")).toContainText(
    "The submitted gateway refused the connection.",
  );
  await expect(token).toHaveValue("another-fixture-token");
  await address.fill(local);
  await expect(token).toHaveValue("");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await address.fill(submitted);
  await expect(token).toHaveValue("");
});

test("F-602: Try again sends a token typed after a failure, and retries an unchanged form", async ({
  page,
}) => {
  await openFixture(page, "setup=local-refused-token", "dark");
  const address = page.getByPlaceholder("Gateway address");
  const token = page.getByPlaceholder("Gateway token, for pairing");
  const remote = "wss://remote.example.test";
  await expect(address).toHaveValue(remote);
  await page.evaluate(() => {
    const fixture = (window as unknown as { clawtrateFixture: SetupFixture }).clawtrateFixture;
    fixture.sent.length = 0;
    fixture.send = async (command) => {
      fixture.sent.push(command);
      if (command.type !== "connect") return;
      fixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, status: "connecting", error: null },
      }));
    };
  });
  const fail = () =>
    page.evaluate(() => {
      const fixture = (window as unknown as { clawtrateFixture: SetupFixture }).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          status: "error",
          error: { code: "REFUSED", message: "The gateway refused this token.", hint: null },
        },
      }));
    });
  const commands = () =>
    page.evaluate(
      () => (window as unknown as { clawtrateFixture: SetupFixture }).clawtrateFixture.sent,
    );
  await token.fill("first-fixture-token");
  await page.getByRole("button", { name: "Connect a gateway" }).click();
  await expect(address).toHaveCount(0);
  await fail();
  await expect(page.getByRole("alert")).toContainText("The gateway refused this token.");
  await expect(token).toHaveValue("first-fixture-token");

  // Unchanged since it failed: the same connection again.
  await page.getByRole("button", { name: "Try again" }).click();
  expect(await commands()).toEqual([
    { type: "connect", url: remote, token: "first-fixture-token" },
    { type: "retry" },
  ]);

  // A replacement token: Try again submits the form as it is now.
  await token.fill("second-fixture-token");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(address).toHaveCount(0);
  expect((await commands()).slice(2)).toEqual([
    { type: "connect", url: remote, token: "second-fixture-token" },
  ]);
});

test("F-602: a named profile goes straight to its card and Advanced", async ({ page }) => {
  await openFixture(page, "setup=local-named-profile", "dark");
  await expect(
    page.getByRole("heading", { name: "OpenClaw settings found for work" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Set up OpenClaw here" })).toHaveCount(0);
  await page.getByRole("button", { name: "Use Advanced" }).click();
  await expect(page.getByPlaceholder("Gateway address")).toHaveValue("");
});

test("F-602: a gateway local connect couldn't prove isn't offered: it says so, with Advanced and Look again", async ({
  page,
}) => {
  await openFixture(page, "setup=local-unverified", "light");
  await expect(page.getByRole("heading", { name: "OpenClaw settings found" })).toBeVisible();
  await expect(
    page.getByText(
      "Clawtrate couldn't match what is listening at port 18789 to this account's OpenClaw profile.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Use Advanced" }).click();
  await expect(page.getByPlaceholder("Gateway address")).toBeFocused();
});

test("F-602: while the host looks at start, the first screen waits with nothing to press; Connect then ignores a press in its first moment", async ({
  page,
}) => {
  // The page's clock stands still unless the test moves it: Connect's first half-second
  // (`CONNECT_ARM_MS`, 500 ms) is counted on that clock from Connect's appearance, so how long
  // the runner takes between the checks moves neither click into or out of it.
  await page.clock.install({ time: NOW });
  await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
  await page.goto("/?setup=local-start&theme=light");
  await page.locator(".app").waitFor();
  await expect(
    page.getByRole("heading", { name: "Looking for OpenClaw on this Mac" }),
  ).toBeVisible();
  await expect(page.getByRole("button")).toHaveCount(0);
  // The fixture's host matches the gateway 1 s after the page first listens.
  await page.clock.runFor(1_100);
  const connect = page.getByRole("button", { name: "Connect", exact: true });
  await connect.waitFor();
  // A click as it appears, with no time gone on the page's clock, was aimed at what was there
  // before: nothing is sent.
  await connect.click();
  expect(await sent(page)).toEqual([]);
  await page.clock.runFor(600);
  await connect.click();
  expect(await sent(page)).toEqual(["setupConnect"]);
});

test("F-602: a look at start that ends after the first screen's wait doesn't replace the question", async ({
  page,
}) => {
  await openFixture(page, "setup=local-start-slow", "light");
  await expect(page.getByRole("heading", { name: "Where does OpenClaw run?" })).toBeVisible({
    timeout: 6_000,
  });
  // The fixture's host finds the gateway at 4.5 s: the question stays where it is.
  await page.waitForTimeout(2_500);
  await expect(page.getByRole("heading", { name: "Where does OpenClaw run?" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toHaveCount(0);
});

test("F-602: a gateway offered within the first screen's wait stays offered after the wait would have ended", async ({
  page,
}) => {
  await openFixture(page, "setup=local-start", "light");
  const connect = page.getByRole("button", { name: "Connect", exact: true });
  await connect.waitFor();
  // The fixture's host matched the gateway at 1 s; the wait would have ended at 3 s.
  await page.waitForTimeout(3_200);
  await expect(connect).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Found your OpenClaw settings on this Mac" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Where does OpenClaw run?" })).toHaveCount(0);
});

for (const key of ["Enter", "Space"])
  test(`F-602: ${key} held as Connect appears presses nothing`, async ({ page }) => {
    await openFixture(page, "setup=local-start", "light");
    await page.keyboard.down(key);
    const connect = page.getByRole("button", { name: "Connect", exact: true });
    await connect.waitFor();
    await page.waitForTimeout(300);
    await page.keyboard.up(key);
    expect(await sent(page)).toEqual([]);
    // The new screen's title took focus, not Connect.
    await expect(
      page.getByRole("heading", { name: "Found your OpenClaw settings on this Mac" }),
    ).toBeFocused();
  });

test("F-602: Use This computer on the form stages a look; Back returns to the saved gateway, with its ways on", async ({
  page,
}) => {
  await openFixture(page, "setup=local-refused", "light");
  const thisComputer = page.getByRole("button", { name: "Use This computer" });
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await thisComputer.click();
  // The look, over the saved gateway: nothing forgotten (no "disconnect" goes).
  await expect(
    page.getByRole("heading", { name: "Found your OpenClaw settings on this Mac" }),
  ).toBeVisible();
  expect(await sent(page)).toEqual(["setupLook"]);
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(thisComputer).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  expect(await sent(page)).toEqual(["setupLook", "setupReset", "retry"]);
});

test("F-602: Use This computer in Settings stages a look over the app; Back returns to it, and Connect there replaces the gateway", async ({
  page,
}) => {
  await openFixture(page, "setup=local-refused-bots", "light");
  await expect(page.getByTestId("bot-list")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Gateway", exact: true }).click();
  await settings.getByRole("button", { name: "Use This computer" }).click();
  await expect(settings).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Found your OpenClaw settings on this Mac" }),
  ).toBeVisible();
  expect(await gatewaySent(page)).toEqual(["setupLook"]);
  // Back: the app, with the saved gateway, and nothing forgotten.
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByTestId("bot-list")).toBeVisible();
  expect(await gatewaySent(page)).toEqual(["setupLook", "setupReset"]);
  // Again, and Connect: only that replaces the gateway, and the app opens on it.
  await page.keyboard.press("ControlOrMeta+,");
  await settings.getByRole("button", { name: "Gateway", exact: true }).click();
  await settings.getByRole("button", { name: "Use This computer" }).click();
  const connect = page.getByRole("button", { name: "Connect", exact: true });
  await connect.waitFor();
  await page.waitForTimeout(600);
  await connect.click();
  await expect(page.getByTestId("bot-list")).toBeVisible();
  expect(await gatewaySent(page)).toEqual(["setupLook", "setupReset", "setupLook", "setupConnect"]);
});

test("F-602: Use This computer in Settings, over the Advanced form's local-route error, shows the look on that screen", async ({
  page,
}) => {
  await openFixture(page, "setup=local-first", "light");
  await page.getByRole("button", { name: "Advanced" }).click();
  const address = page.getByPlaceholder("Gateway address");
  await expect(address).toBeVisible();
  // The typed address's pairing belongs to This computer, as the client says it.
  await page.evaluate(() =>
    (
      window as unknown as {
        clawtrateFixture: {
          setState(change: (state: { connection: object }) => { connection: object }): void;
        };
      }
    ).clawtrateFixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        status: "error",
        gatewayUrl: "ws://127.0.0.1:18789",
        retryAt: null,
        error: {
          code: "LOCAL_ROUTE_ONLY",
          message:
            "This device is paired for This computer, so it doesn't use that pairing at a typed address. No credential was sent.",
          hint: "Choose This computer to connect to it.",
        },
      },
    })),
  );
  await expect(page.getByText("This device is paired for This computer")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Gateway", exact: true }).click();
  await settings.getByRole("button", { name: "Use This computer" }).click();
  await expect(settings).toHaveCount(0);
  // The look's result is what this screen shows now, not the form it was opened over.
  await expect(
    page.getByRole("heading", { name: "Found your OpenClaw settings on this Mac" }),
  ).toBeVisible();
  await expect(address).toHaveCount(0);
  expect(await gatewaySent(page)).toEqual(["setupLook"]);
});

for (const size of SIZES.filter((size) => size.name === "1440" || size.phone)) {
  test.describe(`Saved gateway at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-602: Another computer after a Settings look keeps the saved gateway and its error", async ({
      page,
    }) => {
      await openFixture(page, "setup=local-first", "dark");
      await page.getByRole("button", { name: "Advanced" }).click();
      await page.evaluate(() => {
        const fixture = (window as unknown as { clawtrateFixture: SetupFixture }).clawtrateFixture;
        fixture.setState((state) => ({
          ...state,
          connection: {
            ...state.connection,
            status: "error",
            gatewayUrl: "ws://127.0.0.1:18789",
            error: {
              code: "LOCAL_ROUTE_ONLY",
              message:
                "This device is paired for This computer, so it doesn't use that pairing at a typed address. No credential was sent.",
              hint: "Choose This computer to connect to it.",
            },
          },
        }));
      });
      await page.keyboard.press("ControlOrMeta+,");
      const settings = page.getByRole("dialog", { name: "Settings" });
      await settings.getByRole("button", { name: "Gateway", exact: true }).click();
      await settings.getByRole("button", { name: "Use This computer" }).click();
      await expect(
        page.getByRole("heading", { name: "Found your OpenClaw settings on this Mac" }),
      ).toBeVisible();
      await page.evaluate(
        (setup) => {
          const fixture = (window as unknown as { clawtrateFixture: SetupFixture })
            .clawtrateFixture;
          fixture.setState((state) => ({ ...state, setup }));
        },
        { ...SETUP_STATES["local-not-found"]!, unasked: false },
      );
      await page.getByRole("button", { name: "It runs on another computer" }).click();
      await expect(page.getByPlaceholder("Gateway address")).toHaveValue("ws://127.0.0.1:18789");
      await expect(page.getByRole("alert")).toContainText(
        "This device is paired for This computer",
      );
      expect(await gatewaySent(page)).toEqual(["setupLook", "setupReset"]);
      await pictureOnly(page).toHaveScreenshot(`1881-saved-gateway-dark-${size.name}.png`);
    });
  });
}

test("F-602: the host's late result for its look at start isn't put over a look and Connect the person started since", async ({
  page,
}) => {
  // On the page's clock alone: the question at 3 s, the person's own look, and Connect pressed
  // before the fixture's host answers its look at start, at 4.5 s.
  await page.clock.install({ time: NOW });
  await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
  await page.goto("/?setup=local-start-slow&theme=light");
  await page.locator(".app").waitFor();
  await page.clock.runFor(3_000);
  await expect(page.getByRole("heading", { name: "Where does OpenClaw run?" })).toBeVisible();
  await rows(page).first().click();
  await page.clock.runFor(900);
  const connect = page.getByRole("button", { name: "Connect", exact: true });
  await connect.waitFor();
  await page.clock.runFor(500);
  await connect.click();
  expect(await gatewaySent(page)).toEqual(["setupLook", "setupConnect"]);
  // Past 4.5 s, and past Connect's steps: Connect ends with the app open.
  await page.clock.runFor(1_000);
  await expect(page.getByTestId("bot-list")).toBeVisible();
});

test("F-514: About says OpenClaw is removed from Settings, with its data kept if wanted", async ({
  page,
}) => {
  await openFixture(page, "setup=install-ready", "light");
  await page.getByRole("button", { name: "About setting up OpenClaw" }).focus();
  const about = page.getByRole("note");
  await expect(about).toContainText(
    "Removing the Clawtrate app doesn't remove OpenClaw. To remove OpenClaw later, choose Remove OpenClaw… in Settings, under Gateway.",
  );
  await expect(about).toContainText("You can keep the gateway's settings, bots and conversations.");
  await expect(about).not.toContainText("uninstall");
});
