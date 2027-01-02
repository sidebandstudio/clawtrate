// "Where your bots live": the first run's machines (panel 1), Add a machine (4), a machine's setup a
// step at a time (2), what stopped it (5), and the first run going on there (3, and 6 for a Linux
// machine whose bots would stop at sign-out). The host is the desktop app on this Mac's engine; the
// machines and each step's result are the test's, as the host would put them on the connection.
// Every name and command is made up.
import { test, type Locator, type Page } from "@playwright/test";
import type {
  ClawtrateState,
  EngineAgent,
  GatewayBefore,
  MachineRun,
} from "../packages/core/src/index.ts";
import { foundMachines } from "../packages/machines/src/found.ts";
import type { Transport } from "../packages/machines/src/transport.ts";
import {
  contextFor,
  expect,
  openFixture,
  picture,
  settingsPage,
  settle,
  SIZES,
  type Theme,
} from "./fixture.ts";
import { reconnect } from "./link-chips-helpers.ts";

const FIRST = "scene=first-bot&access=admin&accounts=none&other=connected";

const FOUND = [
  { name: "studio", names: ["studio"], from: ["ssh", "tailscale"], windows: false, online: null },
  { name: "mac-mini", names: ["mac-mini"], from: ["ssh"], windows: false, online: null },
  { name: "gamebox", names: ["gamebox"], from: ["tailscale"], windows: true, online: true },
];

/**
 * Made-up SSH settings and `tailscale status --json`, grouped by the machines package itself:
 * one machine under three names, a code host, one no longer online, a Windows PC under its name
 * and its address, the gateway's machine under two names, a phone, and a shared device named attic.
 */
const SETTINGS = `Host studio
Host work studio.tailnet-example.ts.net
  HostName studio.tailnet-example.ts.net
Host github.com
  User git
Host old-mini old-mini.tailnet-example.ts.net
Host garden-pc
Host pc
  HostName 198.51.100.9
Host attic
Host loft
  HostName attic.tailnet-example.ts.net
Host *
  ServerAliveInterval 30
`;
const device = (short: string, address: string, OS: string, Online: boolean) => ({
  DNSName: `${short}.tailnet-example.ts.net.`,
  TailscaleIPs: [address],
  OS,
  Online,
});
const STATUS = JSON.stringify({
  MagicDNSSuffix: "tailnet-example.ts.net",
  Self: device("this-mac", "198.51.100.1", "macOS", true),
  Peer: {
    "nodekey:1": device("studio", "198.51.100.2", "macOS", true),
    "nodekey:2": device("old-mini", "198.51.100.3", "macOS", false),
    "nodekey:3": device("garden-pc", "198.51.100.9", "windows", true),
    "nodekey:6": {
      ...device("attic", "198.51.100.6", "linux", true),
      DNSName: "attic.elsewhere.ts.net.",
    },
    "nodekey:4": device("attic", "198.51.100.4", "linux", true),
    "nodekey:5": device("pocket", "198.51.100.5", "iOS", true),
  },
});
const grouped = (settings = SETTINGS, status: string | null = STATUS) =>
  foundMachines({
    settingsText: async () => [{ path: "/made-up/ssh/config", text: settings }],
    peersText: async () => status,
  } as unknown as Transport);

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
  {
    agent: "codex",
    state: "not-found",
    canInstall: true,
    canSignIn: true,
    installCommand: null,
    installing: false,
    installUnfinished: false,
    signingIn: false,
    lastSignIn: null,
  },
];

/** The fixture's state, changed in the page. */
async function setState(
  page: Page,
  change: Partial<ClawtrateState["connection"]>,
  agents = AGENTS,
) {
  await page.evaluate(
    ({ change, agents }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, ...change },
        engineAgents: agents,
      }));
    },
    { change, agents },
  );
}

/** The filled buttons in the list of machines. */
const mainButtons = (page: Page) =>
  page.getByTestId("where-bots-live").locator("ul [data-variant='primary']");

/** A run of the machine named `name`, as the host keeps it on the connection. */
const run = (
  name: string,
  step: string,
  status: MachineRun["status"],
  results: Record<string, unknown>,
): MachineRun => ({ name, step, status, results: results as MachineRun["results"] });

const machineRun = (page: Page, value: MachineRun) =>
  setState(page, { machine: { kept: null, run: value } });

/**
 * The first run on this Mac's engine, owner's, with `found` listed; it opens on its machines.
 * `looking`: the look for them never ends. `before`: the install connected to an OpenClaw gateway there, as the host read it.
 */
async function open(
  page: Page,
  found: unknown[] | "looking" = FOUND,
  theme?: Theme,
  before?: GatewayBefore,
) {
  await openFixture(page, FIRST, theme);
  await expect(page.getByTestId("new-bot")).toHaveCount(0);
  await page.evaluate((found) => {
    const host = window as unknown as {
      clawtrateFixture: {
        invoke(command: { type: string }): Promise<unknown>;
        send(command: { type: string }): Promise<unknown>;
      };
      machineCalls: unknown[];
    };
    const invoke = host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
    const send = host.clawtrateFixture.send.bind(host.clawtrateFixture);
    host.machineCalls = [];
    const answers: Record<string, unknown> = {
      machinesFound: found,
      machineAdd: { state: "started" },
      machineUse: undefined,
    };
    host.clawtrateFixture.invoke = (command) => {
      if (!(command.type in answers)) return invoke(command);
      host.machineCalls.push(command);
      if (answers[command.type] === "looking") return new Promise(() => {});
      return Promise.resolve(answers[command.type]);
    };
    host.clawtrateFixture.send = (command) => {
      if (!(command.type in answers)) return send(command);
      host.machineCalls.push(command);
      return Promise.resolve();
    };
  }, found);
  if (before)
    await page.evaluate((before) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { info: { gatewayBefore?: GatewayBefore } };
      };
      clawtrateFixture.info.gatewayBefore = before;
    }, before);
  await setState(page, {
    engine: true,
    computer: "this Mac",
    scopes: ["read", "operate", "manage", "owner"],
  });
  const shown = page.getByTestId("where-bots-live");
  const title = before ? "Clawtrate now runs your bots itself" : "Welcome to Clawtrate";
  await expect(shown.getByRole("heading", { name: title })).toBeVisible();
  return shown;
}

const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as { machineCalls: unknown[] }).machineCalls);

/** Another machine ›, then a name in the field. */
async function addSheet(page: Page, name = "homelab") {
  await page.getByRole("button", { name: /^Another computer/ }).click();
  const sheet = page.getByTestId("add-machine");
  await expect(sheet.getByRole("heading", { name: "Add a computer" })).toBeVisible();
  await sheet.getByRole("textbox").fill(name);
  return sheet;
}

/** Add pressed for `name`: the run's page. */
async function added(page: Page, name = "homelab") {
  const sheet = await addSheet(page, name);
  await sheet.getByRole("button", { name: "Add" }).click();
  await expect(page.getByTestId("machine-run")).toBeVisible();
  return page.getByTestId("machine-run");
}

/** A setup code's sheet as a Windows machine's: where to get a code from the start, and no way back to SSH. */
async function codeWithoutSsh(page: Page) {
  const sheet = page.getByTestId("other-computer");
  await expect(sheet.getByRole("textbox", { name: "Setup code" })).toBeFocused();
  await expect(sheet).toContainText("use Connect a phone or computer to make and copy a code.");
  await expect(sheet).toContainText("No Clawtrate there yet? Get it at clawtrate.dev.");
  await expect(sheet).not.toContainText(/ssh|clawtrate-engine|other ways/i);
  return sheet;
}

const REACHED = { state: "reached", user: "sam", hostName: "studio.example.net", port: 22 };
const LOOKED = {
  state: "ready-to-install",
  system: "linux",
  arch: "x64",
  user: "sam",
  home: "/srv/sam",
  engine: null,
};
const INSTALLED = { state: "installed", version: "0.9.0" };
const RUNNING = {
  state: "running",
  lingering: null,
  lingerCommand: null,
  phone: { host: "studio.example.net", port: 8443 },
};

/** Each step running, with the results before it. */
const STEPS: [number, string, Record<string, unknown>, string][] = [
  [1, "connected", {}, "Connecting over SSH…"],
  [2, "installing", { reach: REACHED, look: LOOKED }, "Installing Clawtrate on studio…"],
  [
    3,
    "keep-running",
    { reach: REACHED, look: LOOKED, install: INSTALLED },
    "Setting it to keep running…",
  ],
  [
    4,
    "connect",
    { reach: REACHED, look: LOOKED, install: INSTALLED, keepRunning: RUNNING },
    "Connecting this Mac…",
  ],
];

/** Each stopped state the desk has words for, by the results it stopped with. */
const STOPS: [string, Record<string, unknown>, string][] = [
  ["unreachable", { reach: { state: "unreachable" } }, "Can't reach homelab."],
  ["ssh-failed", { reach: { state: "ssh-failed" } }, "Clawtrate couldn't use your SSH setup."],
  ["root", { reach: { state: "root" } }, "Clawtrate doesn't run bots as root."],
  ["key-not-kept", { reach: { state: "key-not-kept" } }, "Can't check homelab's key"],
  [
    "unsupported-system",
    { reach: REACHED, look: { state: "unsupported-system" } },
    "Clawtrate can't run bots on homelab's system yet.",
  ],
  [
    "look-failed",
    { reach: REACHED, look: { state: "look-failed" } },
    "Couldn't tell what homelab runs.",
  ],
  [
    "no-download",
    { reach: REACHED, look: LOOKED, install: { state: "no-download" } },
    "homelab can't reach Clawtrate's download.",
  ],
  [
    "checksum-mismatch",
    { reach: REACHED, look: LOOKED, install: { state: "checksum-mismatch" } },
    "The download on homelab wasn't the right file, so Clawtrate didn't install it.",
  ],
  [
    "install-failed",
    { reach: REACHED, look: LOOKED, install: { state: "install-failed", at: "unpack" } },
    "Couldn't install Clawtrate on homelab.",
  ],
  [
    "no-package",
    { reach: REACHED, look: LOOKED, install: { state: "no-package" } },
    "This build of Clawtrate can't set up other computers.",
  ],
  [
    "keep-running-failed",
    {
      reach: REACHED,
      look: LOOKED,
      install: INSTALLED,
      keepRunning: { state: "keep-running-failed", at: "service" },
    },
    "Clawtrate is on homelab but won't start again by itself after a restart.",
  ],
  [
    "keep-running-not-running",
    {
      reach: REACHED,
      look: LOOKED,
      install: INSTALLED,
      keepRunning: { state: "keep-running-failed", at: "not-running" },
    },
    "Check that homelab has finished starting up, then press Try again.",
  ],
  [
    "keep-running-port-in-use",
    {
      reach: REACHED,
      look: LOOKED,
      install: INSTALLED,
      keepRunning: { state: "port-in-use", port: 4790 },
    },
    "Something else on homelab is using port 4790.",
  ],
  [
    "not-installed",
    { reach: REACHED, look: LOOKED, install: INSTALLED, keepRunning: { state: "not-installed" } },
    "Clawtrate isn't installed on homelab any more.",
  ],
  [
    "not-running",
    {
      reach: REACHED,
      look: LOOKED,
      install: INSTALLED,
      keepRunning: RUNNING,
      connect: { state: "not-running" },
    },
    "Press Try again to start it there.",
  ],
  [
    "not-running-mac",
    {
      reach: REACHED,
      look: LOOKED,
      install: INSTALLED,
      keepRunning: { state: "no-session" },
      connect: { state: "not-running" },
    },
    "It starts when you sign in on homelab. Sign in there, then press Try again.",
  ],
  [
    "connect-failed",
    {
      reach: REACHED,
      look: LOOKED,
      install: INSTALLED,
      keepRunning: RUNNING,
      connect: { state: "connect-failed", at: "pair" },
    },
    "Couldn't connect this Mac to homelab.",
  ],
  [
    "unknown",
    { reach: REACHED, look: LOOKED, install: { state: "a-state-the-table-has-not" } },
    "Couldn't set up homelab.",
  ],
];

/** The app on the machine `name` once its run is done: the first run goes on there. */
async function onMachine(page: Page, lingerCommand: string | null, name = "homelab") {
  const keepRunning = lingerCommand
    ? { state: "running", lingering: "off", lingerCommand, phone: null }
    : RUNNING;
  await setState(page, {
    computer: name,
    scopes: ["read", "operate", "manage"],
    machine: {
      kept: { name, current: true, revoked: false, removal: null },
      run: run(name, "connect", "done", {
        reach: REACHED,
        look: LOOKED,
        install: INSTALLED,
        keepRunning,
      }),
    },
  });
  const shown = page.getByTestId("first-run");
  await expect(shown.getByRole("heading", { name: "Where your bots live" })).toBeVisible();
  return shown;
}

for (const size of SIZES) {
  test.describe(`Choosing an agent at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6640: More agents lists the free option first and explains each account before setup", async ({
      page,
    }) => {
      await openFixture(page, "scene=first-bot&access=admin&accounts=none", "dark");
      await expect(page.getByTestId("new-bot")).toHaveCount(0);
      const names = ["claude", "codex", "kiro", "copilot", "opencode"] as const;
      await page.evaluate(() => {
        const host = window as unknown as {
          clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
          machineCalls: unknown[];
        };
        host.machineCalls = [];
        const invoke = host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
        host.clawtrateFixture.invoke = (command) => {
          if (["installAgent", "signInAgent", "useFreeModels"].includes(command.type))
            host.machineCalls.push(command);
          return invoke(command);
        };
      });
      await setState(
        page,
        { engine: true, computer: "this Mac", scopes: ["read", "operate", "manage", "owner"] },
        names.map((agent) => ({ ...AGENTS[1]!, agent, canSignIn: agent !== "opencode" })),
      );
      const shown = page.getByTestId("first-run");
      const agentRow = (agent: string) => shown.locator(`[data-agent="${agent}"]`);
      const more = shown.getByRole("button", { name: "More agents" });
      await more.click();
      await expect(shown.locator(".fr-agent[data-agent] .fr-name")).toHaveText([
        "Claude Code",
        "Codex",
        "OpenCode",
        "Kiro",
        "GitHub Copilot",
      ]);
      await expect(agentRow("opencode")).toContainText(
        "Use OpenCode without an account or with your own provider. Not on this Mac.",
      );
      await expect(agentRow("kiro")).toContainText("Needs a Kiro account, free or paid.");
      await expect(agentRow("copilot")).toContainText(
        "Needs a GitHub account with Copilot, free or paid.",
      );
      await expect(shown.getByRole("button", { name: "Set up your first bot" })).toBeDisabled();
      expect(await calls(page)).toEqual([]);
      await picture(page, `engine-first-run-setup-choices-dark-${size.name}.png`);
    });
  });
}

for (const size of SIZES.filter(({ name }) => name === "1100" || name === "800")) {
  test.describe(`Welcome at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6640: Welcome mentions free models before choosing a computer", async ({ page }) => {
      const shown = await open(page, [], "dark");
      await expect(shown.getByText(/your own plan or free models/)).toBeVisible();
      await picture(page, `where-bots-live-none-dark-${size.name}.png`);
    });
  });
}

for (const theme of ["dark", "light"] as const) {
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
    const name = (scene: string) => `where-bots-live-${scene}-${theme}-${size.name}.png`;

    test.describe(`Where your bots live, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("the page stays as it was while the connection comes back", async ({ page }) => {
        const shown = await open(page, FOUND, theme);
        // Held from the drop until the bots are read again, never closed and opened anew (#2416).
        for (const step of ["dropped", "greeted", "read"] as const) {
          await reconnect(page, step);
          await settle(page);
          await expect(shown).toHaveCount(1);
          await expect(shown.getByRole("button", { name: "Use this Mac" })).toBeVisible();
          if (step === "dropped") await picture(page, name("reconnecting"));
        }
      });

      test("F-697: 1: the machines found, this Mac, Windows listed, and another machine", async ({
        page,
      }) => {
        const shown = await open(page, FOUND, theme);
        await expect(
          shown.getByText("Found on your Tailscale and in your SSH settings"),
        ).toBeVisible();
        await expect(shown.getByText("Found in your SSH settings")).toBeVisible();
        await expect(shown.getByRole("button", { name: "Use studio" })).toBeVisible();
        await expect(shown.getByRole("button", { name: "Use this Mac" })).toBeVisible();
        await expect(
          shown.getByText("Needs a setup code from Clawtrate on that computer."),
        ).toBeVisible();
        await expect(shown.getByRole("button", { name: "Use gamebox" })).toHaveCount(0);
        // Several to choose from: none is picked for the person.
        await expect(mainButtons(page)).toHaveCount(0);
        await expect(shown.getByRole("button", { name: /^Another computer/ })).toBeVisible();
        // Each machine's own button goes on, so the page has no main button that could never turn on.
        await expect(shown.getByRole("button", { name: "Set up your first bot" })).toHaveCount(0);
        // Rule 8: Skip for now, alone, is the page's lesser choice, centred under the card.
        const middle = async (box: Locator) => {
          const { x, width } = (await box.boundingBox())!;
          return x + width / 2;
        };
        const skip = await middle(shown.getByRole("button", { name: "Skip for now" }));
        expect(Math.abs(skip - (await middle(shown.locator(".fr-card"))))).toBeLessThan(1);
        // Listed only: nothing was dialled.
        expect(await calls(page)).toEqual([{ type: "machinesFound" }]);
        await picture(page, name("found"));
      });

      test("F-697: 1: none found, this Mac and another machine", async ({ page }) => {
        const shown = await open(page, [], theme);
        await expect(shown.getByRole("button", { name: "Use this Mac" })).toBeVisible();
        // The one there is to use: the page's main button.
        await expect(mainButtons(page)).toHaveText(["Use this Mac"]);
        // Another machine stays offered when nothing was found, and listing dialled nothing.
        await expect(shown.getByRole("button", { name: /^Another computer/ })).toBeVisible();
        expect(await calls(page)).toEqual([{ type: "machinesFound" }]);
        await picture(page, name("none"));
      });

      test("#5255: with only a Windows computer found, this Mac is the button to press", async ({
        page,
      }) => {
        const shown = await open(
          page,
          FOUND.filter((each) => each.windows),
          theme,
        );
        await expect(shown.locator('[data-machine="gamebox"]')).toBeVisible();
        await expect(mainButtons(page)).toHaveText(["Use this Mac"]);
      });

      test("#8835: a Windows computer connects with a setup code, from its own row", async ({
        page,
      }) => {
        const shown = await open(page, FOUND, theme);
        const row = shown.locator('[data-machine="gamebox"]');
        const way = row.getByRole("button", { name: "Connect with a code to gamebox" });
        if (size.name === "phone") {
          // Beside the button, its line would be squeezed to a few words a line.
          const words = (await row.locator(".fr-grow").boundingBox())!;
          expect((await way.boundingBox())!.y).toBeGreaterThanOrEqual(words.y + words.height);
        }
        await way.click();
        const sheet = await codeWithoutSsh(page);
        // Nothing was dialled.
        expect(await calls(page)).toEqual([{ type: "machinesFound" }]);
        await picture(page, name("windows-code"));
        await page.keyboard.press("Escape");
        await expect(sheet).toHaveCount(0);
        await expect(way).toBeFocused();
      });

      test("#8835: a Windows computer added over SSH gets a setup code's sheet without SSH, another name the usual one", async ({
        page,
      }) => {
        await open(page, FOUND, theme);
        await added(page, "gamebox");
        await machineRun(
          page,
          run("gamebox", "connected", "stopped", { reach: REACHED, look: { state: "windows" } }),
        );
        const add = page.getByTestId("add-machine");
        await expect(add.getByRole("status")).toHaveText(
          "gamebox runs Windows, so it needs a setup code instead of SSH.",
        );
        const way = add.getByRole("button", { name: "Have a setup code?" });
        await way.click();
        const sheet = await codeWithoutSsh(page);
        await page.keyboard.press("Escape");
        await expect(sheet).toHaveCount(0);
        await add.getByRole("textbox").fill("homelab");
        await way.click();
        await sheet.getByRole("button", { name: "Where do I get one?" }).click();
        await expect(sheet.getByRole("button", { name: "Connect over SSH" })).toBeVisible();
      });

      test("#5255: while it still looks for machines, this Mac isn't picked yet", async ({
        page,
      }) => {
        const shown = await open(page, "looking", theme);
        await expect(shown.getByRole("button", { name: "Use this Mac" })).toBeVisible();
        await expect(mainButtons(page)).toHaveCount(0);
      });

      test("F-698: 4: Add a machine, and a name ssh can't use refused under its field", async ({
        page,
      }) => {
        await open(page, FOUND, theme);
        const sheet = await addSheet(page);
        await expect(
          sheet.getByText("Clawtrate uses your own SSH setup and keeps no keys or passwords."),
        ).toBeVisible();
        await picture(page, name("add"));
        await sheet.getByRole("textbox").fill("-o proxy");
        await sheet.getByRole("button", { name: "Add" }).click();
        await machineRun(
          page,
          run("-o proxy", "connected", "stopped", { reach: { state: "bad-name" } }),
        );
        const refused = page.getByTestId("add-machine");
        await expect(refused.getByRole("alert")).toHaveText(
          "That isn't a name ssh can use. Try one like homelab or you@server.example.com.",
        );
        const field = refused.getByRole("textbox");
        await expect(field).toHaveValue("-o proxy");
        await expect(field).toHaveAttribute("aria-invalid", "true");
        await expect(field).toBeFocused();
        await expect(refused.getByRole("button", { name: "Add" })).toHaveAttribute(
          "aria-disabled",
          "true",
        );
        await picture(page, name("bad-name"));
        // The first edit clears the ring and the words, and Add comes back.
        await field.press("End");
        await field.press("x");
        await expect(refused.getByRole("alert")).toHaveCount(0);
        await expect(field).not.toHaveAttribute("aria-invalid");
        await expect(refused.getByRole("button", { name: "Add" })).not.toHaveAttribute(
          "aria-disabled",
        );
      });

      for (const [n, step, results, title] of STEPS)
        test(`2: step ${n} of 4 running`, async ({ page }) => {
          await open(page, FOUND, theme);
          await page.getByRole("button", { name: "Use studio" }).click();
          expect(await calls(page)).toContainEqual({
            type: "machineAdd",
            name: "studio",
            by: expect.any(String),
          });
          await machineRun(page, run("studio", step, "running", results));
          const shown = page.getByTestId("machine-run");
          await expect(shown.getByText(`Step ${n} of 4`)).toBeVisible();
          await expect(shown.getByText(title, { exact: true })).toBeVisible();
          await expect(shown.getByText("You can leave this page. Setup carries on.")).toBeVisible();
          await picture(page, name(`step-${n}`));
        });

      test("F-698: a host address typed under Another machine is what Add sets up", async ({
        page,
      }) => {
        await open(page, FOUND, theme);
        await added(page, "sam@server.example.com");
        expect(
          (await calls(page)).filter((call) => (call as { type: string }).type === "machineAdd"),
        ).toEqual([{ type: "machineAdd", name: "sam@server.example.com", by: expect.any(String) }]);
      });

      test("F-698: 5: a computer not known yet asks whether you trust it, its key behind Show its key, and Connect sets it up", async ({
        page,
      }) => {
        await open(page, FOUND, theme);
        const shown = await added(page);
        const [{ by }] = (await calls(page)).filter(
          (call) => (call as { type: string }).type === "machineAdd",
        ) as [{ by: string }];
        const key = { type: "ssh-ed25519", fingerprint: `SHA256:${"mK4x7Qe".repeat(6)}w` };
        const reach = { state: "host-unknown", key };
        await machineRun(page, { ...run("homelab", "connected", "stopped", { reach }), by });
        const dialog = page.getByTestId("trust-computer");
        await expect(dialog.getByRole("heading")).toHaveText("Connect to homelab?");
        await expect(dialog.getByRole("button")).toHaveText(["Cancel", "Connect"]);
        await expect(dialog.getByText(key.fingerprint)).toBeHidden();
        // It opened by itself: no key on its way presses anything.
        await expect(dialog).toBeFocused();
        await picture(page, name("trust"));
        await dialog.getByText("Show its key").click();
        await expect(dialog.getByText(key.fingerprint)).toBeVisible();
        await picture(page, name("trust-key"));
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await expect(dialog).toHaveCount(0);
        await expect(
          shown.getByRole("heading", { name: "homelab isn't connected yet." }),
        ).toBeVisible();
        await picture(page, name("trust-cancelled"));

        // Connect asks anew, and the window's own says yes to the key shown.
        await shown.getByRole("button", { name: "Connect", exact: true }).click();
        await machineRun(page, { ...run("homelab", "connected", "running", {}), by });
        await machineRun(page, { ...run("homelab", "connected", "stopped", { reach }), by });
        await dialog.getByRole("button", { name: "Connect" }).click();
        await machineRun(page, { ...run("homelab", "connected", "running", {}), by });
        await expect(dialog).toHaveCount(0);
        expect(
          (await calls(page)).filter((call) => (call as { type: string }).type === "machineAdd"),
        ).toEqual([
          { type: "machineAdd", name: "homelab", by },
          { type: "machineAdd", name: "homelab", by },
          { type: "machineAdd", name: "homelab", by, trust: key.fingerprint },
        ]);
      });

      test("#5442: 5: a computer that shows another key than the one known is a clear stop, with nothing to trust", async ({
        page,
      }) => {
        await open(page, FOUND, theme);
        const shown = await added(page);
        await machineRun(
          page,
          run("homelab", "connected", "stopped", {
            reach: { state: "ssh-failed", hostKey: true, forget: "ssh-keygen -R homelab" },
          }),
        );
        await expect(
          shown.getByRole("heading", { name: "This may not be homelab." }),
        ).toBeVisible();
        await expect(page.getByTestId("trust-computer")).toHaveCount(0);
        await expect(shown.getByRole("button")).toHaveText(["Back", "Try again"]);
        await expect(shown.getByText("ssh-keygen -R homelab")).toBeHidden();
        await picture(page, name("other-key"));
        await shown.getByText("Other ways").click();
        await expect(shown.getByText("ssh-keygen -R homelab")).toBeVisible();
        await picture(page, name("other-key-ways"));
      });

      test("#7174: after a refused sign-in, check the name or use a code without retrying", async ({
        page,
      }) => {
        await open(page, FOUND, theme);
        const shown = await added(page);
        await machineRun(
          page,
          run("homelab", "connected", "stopped", { reach: { state: "sign-in-failed" } }),
        );
        await expect(
          shown.getByRole("heading", { name: "homelab refused the sign-in." }),
        ).toBeVisible();
        await expect(
          shown.getByText("Clawtrate has to be running on that computer already."),
        ).toBeVisible();
        const command = shown.locator(".command code");
        await expect(command).toBeHidden();
        await picture(page, name("sign-in-failed"));
        await shown.getByText("Other ways").click();
        await expect(command).toHaveText("ssh homelab");
        await expect(command).toBeVisible();
        const before = await calls(page);
        await shown.getByRole("button", { name: "Connect with a code" }).click();
        await expect(page.getByTestId("other-computer").getByRole("textbox")).toBeVisible();
        await page.keyboard.press("Escape");
        await shown.getByRole("button", { name: "Check name and user" }).click();
        const field = page.getByTestId("add-machine").getByRole("textbox");
        await expect(field).toHaveValue("homelab");
        await field.fill("sam@homelab");
        expect(await calls(page)).toEqual(before);
        await page.getByTestId("add-machine").getByRole("button", { name: "Add" }).click();
        await expect.poll(() => calls(page)).toHaveLength(before.length + 1);
        expect((await calls(page)).at(-1)).toMatchObject({
          type: "machineAdd",
          name: "sam@homelab",
        });
      });

      test("6: ready on a Linux machine whose bots would stop at sign-out", async ({ page }) => {
        await open(page, FOUND, theme);
        const shown = await onMachine(page, "sudo loginctl enable-linger sam");
        await expect(shown.getByText("homelab is ready")).toBeVisible();
        await expect(shown.getByText("sudo loginctl enable-linger sam")).toBeVisible();
        await picture(page, name("linger"));
      });

      test("3: the first run goes on on the machine", async ({ page }) => {
        await open(page, FOUND, theme);
        const shown = await onMachine(page, null);
        await expect(shown.getByText("On homelab", { exact: true })).toBeVisible();
        await expect(shown.getByTestId("machine-linger")).toHaveCount(0);
        await picture(page, name("on-machine"));
      });
    });
  }
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Where your bots live, on a PC, dark, at ${size.name}`, () => {
    test.use(contextFor(size));

    /** An add that stopped as `reach` says, on a Windows PC. */
    const stoppedOnPc = async (page: Page, reach: Record<string, unknown>) => {
      await open(page);
      await setState(page, { computer: "this PC" });
      const shown = await added(page);
      await machineRun(page, run("homelab", "connected", "stopped", { reach }));
      return shown;
    };

    test("#5657: 5: a PC without OpenSSH says so, and how to add it in Windows' settings", async ({
      page,
    }) => {
      const shown = await stoppedOnPc(page, { state: "ssh-failed", why: "no-ssh" });
      await expect(
        shown.getByRole("heading", { name: "Clawtrate couldn't find OpenSSH on this PC." }),
      ).toBeVisible();
      await expect(shown.getByRole("button", { name: "Try again" })).toBeVisible();
      await expect(shown.getByRole("button", { name: "Connect with a code" })).toBeVisible();
      await picture(page, `where-bots-live-no-ssh-windows-dark-${size.name}.png`);
      await shown.getByRole("button", { name: "Connect with a code" }).click();
      await expect(page.getByTestId("other-computer").getByRole("textbox")).toBeVisible();
    });

    test("#7501: 5: a locked key on a PC offers a code first, with the commands only behind Other ways", async ({
      page,
    }) => {
      const shown = await stoppedOnPc(page, { state: "sign-in-failed", why: "passphrase" });
      await expect(
        shown.getByRole("heading", { name: "Your SSH key for homelab is locked" }),
      ).toBeVisible();
      await expect(
        shown.getByText("Clawtrate has to be running on that computer already."),
      ).toBeVisible();
      await expect(shown.locator(".fr-acts").getByRole("button")).toHaveText([
        "Connect with a code",
        "Check again",
      ]);
      await expect(shown.getByText("Get-Service ssh-agent")).toBeHidden();
      await picture(page, `where-bots-live-passphrase-windows-dark-${size.name}.png`);
      await shown.getByText("Other ways").click();
      await expect(shown.getByText("Get-Service ssh-agent")).toBeVisible();
    });

    test("#8738: Add shows the public key to copy, explains where it goes and checks once", async ({
      page,
    }) => {
      await open(page);
      const shown = await added(page, "studio");
      const identity = {
        line: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB",
        file: "studio.pub",
      };
      const reach = { state: "sign-in-failed", why: "keys-only", user: "maria", identity };
      await machineRun(page, run("studio", "connected", "stopped", { reach }));
      const copy = shown.getByRole("button", { name: "Copy this Mac's key" });
      await expect(copy).toBeVisible();
      await expect(shown.getByText("Public key file: studio.pub")).toBeVisible();
      await expect(shown).not.toContainText(identity.line);
      await expect(shown.getByText("Other ways")).toHaveCount(0);
      await picture(page, `where-bots-live-ssh-key-dark-${size.name}.png`);
      const before = await calls(page);
      await shown.getByText("Where does it go?").click();
      await expect(
        shown.getByText(
          "On its own line in the file .ssh/authorized_keys in maria's home folder on studio.",
        ),
      ).toBeVisible();
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (line: string) => {
              (window as unknown as { copied: string }).copied = line;
            },
          },
        });
      });
      await copy.click();
      // Its words are hidden while the check shows.
      await expect(shown.locator(".fr-acts [data-copied]")).toBeVisible();
      expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe(
        identity.line,
      );
      expect(await calls(page)).toEqual(before);
      await shown.getByRole("button", { name: "Check again" }).click();
      await expect.poll(() => calls(page)).toHaveLength(before.length + 1);
      expect((await calls(page)).at(-1)).toMatchObject({ type: "machineAdd", name: "studio" });
      await machineRun(page, run("studio", "installing", "running", { reach: REACHED }));
      await expect(shown.getByText("Installing Clawtrate on studio…")).toBeVisible();
    });

    test("#8738: a PC names its own key and keeps the SSH name editable", async ({ page }) => {
      const identity = {
        line: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB",
      };
      const shown = await stoppedOnPc(page, {
        state: "sign-in-failed",
        why: "keys-only",
        user: "maria",
        identity,
      });
      await expect(shown.getByRole("button", { name: "Copy this PC's key" })).toBeVisible();
      await expect(
        shown.getByRole("heading", { name: "homelab doesn't know this PC yet" }),
      ).toBeVisible();
      await shown.getByRole("button", { name: "Check name and user" }).click();
      await expect(page.getByTestId("add-machine").getByRole("textbox")).toHaveValue("homelab");
    });

    test("#8738: without a key, a setup code opens without another SSH attempt", async ({
      page,
    }) => {
      await open(page);
      const shown = await added(page, "studio");
      const reach = { state: "sign-in-failed", why: "keys-only", identity: "none" };
      await machineRun(page, run("studio", "connected", "stopped", { reach }));
      await expect(shown.getByRole("button", { name: /Copy/ })).toHaveCount(0);
      await expect(
        shown.getByRole("heading", { name: "This Mac has no SSH key for studio yet." }),
      ).toBeVisible();
      await picture(page, `where-bots-live-no-ssh-key-dark-${size.name}.png`);
      const before = await calls(page);
      await shown.getByRole("button", { name: "Connect with a code" }).click();
      await expect(page.getByTestId("other-computer").getByRole("textbox")).toBeVisible();
      expect(await calls(page)).toEqual(before);
    });

    test("#7863: 5: a locked key on a Mac offers a code first and no command", async ({ page }) => {
      await open(page);
      const shown = await added(page);
      const reach = { state: "sign-in-failed", why: "passphrase" };
      await machineRun(page, run("homelab", "connected", "stopped", { reach }));
      await expect(
        shown.getByRole("heading", { name: "Your SSH key for homelab is locked" }),
      ).toBeVisible();
      await expect(
        shown.getByText("Clawtrate has to be running on that computer already."),
      ).toBeVisible();
      await expect(shown.locator("code")).toHaveCount(0);
      await expect(shown.getByText("Other ways")).toHaveCount(0);
      await picture(page, `where-bots-live-passphrase-dark-${size.name}.png`);
      await shown.getByRole("button", { name: "Connect with a code" }).click();
      await expect(page.getByTestId("other-computer").getByRole("textbox")).toBeVisible();
    });
  });
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Where your bots live, a long machine name, dark, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("3: the ready state beside the title keeps the whole name within the page", async ({
      page,
    }) => {
      const long = "Studio-Upstairs-Office-Beside-The-Window";
      await open(page);
      const shown = await onMachine(page, null, long);
      const part = shown.locator(".fr-part.wbl-first");
      const state = part.locator(".fr-state");
      await expect(state).toHaveText(long);
      // Its settle slides in from the side: measured where it comes to rest.
      await state.evaluate((element) =>
        Promise.all(element.getAnimations().map((animation) => animation.finished)),
      );
      const [partBox, stateBox] = [(await part.boundingBox())!, (await state.boundingBox())!];
      expect(stateBox.x + stateBox.width).toBeLessThanOrEqual(partBox.x + partBox.width);
      expect(await state.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      await picture(page, `where-bots-live-long-name-dark-${size.name}.png`);
    });
  });
}

test.describe("Where your bots live: each other stopped state, dark, at 1440", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  for (const [scene, results, words] of STOPS)
    test(`5: ${scene}`, async ({ page }) => {
      await open(page);
      const shown = await added(page);
      await machineRun(page, run("homelab", "connect", "stopped", results));
      await expect(shown.getByText(words)).toBeVisible();
      await picture(page, `where-bots-live-${scene}-dark-1440.png`);
      if (scene === "key-not-kept" || scene === "look-failed") {
        await shown.getByRole("button", { name: "Connect with a code" }).click();
        await expect(page.getByTestId("other-computer").getByRole("textbox")).toBeVisible();
      }
    });

  test("5: a Tailscale name says to check Tailscale", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Use studio" }).click();
    await machineRun(
      page,
      run("studio", "connected", "stopped", { reach: { state: "unreachable" } }),
    );
    await expect(
      page.getByText("Check that studio is on and connected to Tailscale. Then press Try again."),
    ).toBeVisible();
    await picture(page, "where-bots-live-unreachable-tailscale-dark-1440.png");
  });

  test("4: a Windows machine, said in plain words under the field; Add waits for a new name", async ({
    page,
  }) => {
    await open(page);
    await added(page, "gamebox");
    await machineRun(
      page,
      run("gamebox", "connected", "stopped", { reach: REACHED, look: { state: "windows" } }),
    );
    const said = page.getByTestId("add-machine");
    await expect(said.getByRole("status")).toHaveText(
      "gamebox runs Windows, so it needs a setup code instead of SSH.",
    );
    await expect(said.getByRole("alert")).toHaveCount(0);
    await expect(said.getByRole("textbox")).not.toHaveAttribute("aria-invalid");
    await expect(said.getByRole("button", { name: "Add" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await picture(page, "where-bots-live-windows-dark-1440.png");
    await said.getByRole("textbox").press("Enter");
    expect(
      (await calls(page)).filter((call) => (call as { type: string }).type === "machineAdd"),
    ).toHaveLength(1);
    await said.getByRole("textbox").fill("homelab");
    await expect(said.getByRole("status")).toHaveCount(0);
    await expect(said.getByRole("button", { name: "Add" })).not.toHaveAttribute("aria-disabled");
  });

  test("2: Back goes to the machines and setup carries on; Use on another shows the one running", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Use studio" }).click();
    await machineRun(page, run("studio", "installing", "running", STEPS[1]![2]));
    await page.getByTestId("machine-run").getByRole("button", { name: "Back" }).click();
    await expect(page.getByTestId("machine-run")).toHaveCount(0);
    // Still in the first run, which goes on to studio once it's set up.
    await page.getByTestId("where-bots-live").getByRole("button", { name: "Use mac-mini" }).click();
    await expect(
      page.getByTestId("machine-run").getByText("Installing Clawtrate on studio…"),
    ).toBeVisible();
    // Nothing is sent to stop studio, and nothing for mac-mini the host wouldn't start.
    expect(await calls(page)).toEqual([
      { type: "machinesFound" },
      { type: "machineAdd", name: "studio", by: expect.any(String) },
    ]);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("where-bots-live")).toBeVisible();
  });

  test("5: Back or Escape goes back to the machines, where another is used", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Use studio" }).click();
    await machineRun(
      page,
      run("studio", "connected", "stopped", { reach: { state: "unreachable" } }),
    );
    await page.getByTestId("machine-run").getByRole("button", { name: "Back" }).click();
    await page.getByTestId("where-bots-live").getByRole("button", { name: "Use studio" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("machine-run")).toHaveCount(0);
    await page.getByTestId("where-bots-live").getByRole("button", { name: "Use mac-mini" }).click();
    await expect(page.getByTestId("machine-run")).toBeVisible();
    expect(
      (await calls(page)).filter((call) => (call as { type: string }).type === "machineAdd"),
    ).toEqual([
      { type: "machineAdd", name: "studio", by: expect.any(String) },
      { type: "machineAdd", name: "studio", by: expect.any(String) },
      { type: "machineAdd", name: "mac-mini", by: expect.any(String) },
    ]);
  });

  test("F-697: Use this Mac goes on to the first run here", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Use this Mac" }).click();
    await expect(
      page.getByTestId("first-run").getByRole("heading", { name: "Welcome to Clawtrate" }),
    ).toBeVisible();
    expect(await calls(page)).toEqual([{ type: "machinesFound" }]);
  });
});

/** What the page's size and place are read by: where its welcome, label and card sit, and its sizes. */
const measured = (shown: Locator) =>
  shown.evaluate((root) => {
    const one = (selector: string) => root.querySelector<HTMLElement>(selector)!;
    const at = (selector: string) => {
      const { x, y, width } = one(selector).getBoundingClientRect();
      return { x: Math.round(x), y: Math.round(y), width: Math.round(width) };
    };
    const font = (selector: string) => getComputedStyle(one(selector)).fontSize;
    // Layout sizes, so a tick still settling in reads at its size.
    const size = (selector: string) => [one(selector).offsetWidth, one(selector).offsetHeight];
    return {
      welcome: at(".fr-hero"),
      title: { ...at(".fr-hero h2"), font: font(".fr-hero h2") },
      label: { ...at(".fr-part"), font: font(".fr-part :is(h2, h3)") },
      card: at(".fr-card"),
      row: { height: one(".fr-row").offsetHeight, name: font(".fr-name"), line: font(".fr-line") },
      mark: size(".fr-mark"),
    };
  });

test.describe("Where your bots live: the steps keep the list's place and size, dark", () => {
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "800")) {
    test.describe(`at ${size.name}`, () => {
      test.use(contextFor(size));

      test("the list, then step 2 where it was", async ({ page }) => {
        const list = await open(page);
        const listed = await measured(list);
        expect(listed.title.font).toBe("24px");
        expect(listed.label.font).toBe("14px");
        expect(listed.row).toEqual({ height: 68, name: "17px", line: "14px" });
        expect(listed.mark).toEqual([40, 40]);
        expect(listed.card.width).toBe(648);
        // Centred: the card's middle is the window's.
        expect(Math.abs(listed.card.x + listed.card.width / 2 - size.width / 2)).toBeLessThan(1);
        await picture(page, `where-bots-live-scale-list-dark-${size.name}.png`);

        await page.getByRole("button", { name: "Use studio" }).click();
        await machineRun(page, run("studio", "installing", "running", STEPS[1]![2]));
        const steps = page.getByTestId("machine-run");
        await expect(steps.getByText("Step 2 of 4")).toBeVisible();
        const stepped = await measured(steps);
        // Nothing moved: the welcome, its title, the label and the card are where the list had them.
        expect(stepped.welcome).toEqual(listed.welcome);
        expect(stepped.title).toEqual(listed.title);
        expect(stepped.label).toEqual(listed.label);
        expect(stepped.card).toEqual(listed.card);
        expect(stepped.row).toEqual(listed.row);
        expect(stepped.mark).toEqual(listed.mark);
        // Each step is a row of the list: its title and line, and its number as large as a mark.
        const step = steps.locator(".fr-step").first();
        await expect(step.locator(".fr-title")).toHaveCSS("font-size", "17px");
        await expect(step.locator(".fr-line")).toHaveCSS("font-size", "14px");
        for (const number of await steps.locator(".fr-num").all())
          expect(
            await number.evaluate((element: HTMLElement) => [
              element.offsetWidth,
              element.offsetHeight,
            ]),
          ).toEqual(listed.mark);
        await picture(page, `where-bots-live-scale-step-2-dark-${size.name}.png`);
      });
    });
  }

  test.describe("at phone width", () => {
    test.use(contextFor(SIZES.find(({ name }) => name === "phone")!));

    test("the list, then step 2 where it was", async ({ page }) => {
      const where = async (shown: Locator) => {
        const { welcome, title, label, card } = await measured(shown);
        return { welcome: welcome.y, title: title.y, label: label.y, card: card.y };
      };
      const listed = await where(await open(page));
      await page.getByRole("button", { name: "Use studio" }).click();
      await machineRun(page, run("studio", "installing", "running", STEPS[1]![2]));
      const steps = page.getByTestId("machine-run");
      await expect(steps.getByText("Step 2 of 4")).toBeVisible();
      const stepped = await where(steps);
      // Nothing moved, and no sheet's margin above it: the page starts at its own padding, or a
      // little lower where it is short enough to be centred.
      expect(stepped).toEqual(listed);
      expect(listed.welcome).toBeGreaterThanOrEqual(32);
      expect(listed.welcome).toBeLessThan(64);
    });
  });

  test.describe("at 1440", () => {
    test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

    test("2: the running step's light, halfway across", async ({ page }) => {
      await open(page);
      await page.getByRole("button", { name: "Use studio" }).click();
      await machineRun(page, run("studio", "installing", "running", STEPS[1]![2]));
      const shown = page.getByTestId("machine-run");
      const light = shown.locator(".fr-shim");
      // Only the running step carries the light; the one done and the ones to come are still.
      await expect(light).toHaveCount(1);
      await expect(shown.locator('.fr-step[data-at="now"] .fr-shim')).toHaveText(
        "Installing Clawtrate on studio…",
      );
      await expect(light).toHaveCSS("animation-name", "shimmer");
      // In this picture only, the light stops halfway across.
      await light.evaluate((element) => {
        element.style.animation = "none";
        element.style.backgroundPosition = "50% 0";
      });
      await picture(page, "where-bots-live-step-2-shimmer-dark-1440.png");
      // With less motion asked for, the words are plain.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await light.evaluate((element) => element.removeAttribute("style"));
      await expect(light).toHaveCSS("background-image", "none");
      await expect(light).toHaveCSS("animation-name", "none");
    });
  });
});

test.describe("Where your bots live, after an OpenClaw gateway", () => {
  const firstRow = (page: Page) =>
    page.getByTestId("where-bots-live").locator("li[data-machine]").first();

  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
    test.describe(`at ${size.name}`, () => {
      test.use(contextFor(size));

      test("on this Mac: the welcome block, and This Mac first, ready to press", async ({
        page,
      }) => {
        const shown = await open(page, FOUND, "dark", { at: "here" });
        await expect(
          shown.getByText("Bring your bots over with their chats. Your OpenClaw stays as it is."),
        ).toBeVisible();
        await expect(firstRow(page)).toHaveAttribute("data-machine", "here");
        await expect(firstRow(page)).toContainText("Your OpenClaw gateway is here.");
        await expect(mainButtons(page)).toHaveText(["Use this Mac"]);
        await picture(page, `where-bots-live-gateway-here-dark-${size.name}.png`);
      });

      test("each machine once: its names in one row, the gateway's under either, no code host", async ({
        page,
      }) => {
        const shown = await open(page, await grouped(), "dark", { at: "host", host: "loft" });
        await expect(shown.locator("li[data-machine]")).toHaveCount(6);
        const rows = await shown
          .locator("li[data-machine]")
          .evaluateAll((items) => items.map((item) => item.getAttribute("data-machine")));
        expect(rows).toEqual([
          "attic",
          "studio",
          "attic.elsewhere.ts.net",
          "old-mini",
          "here",
          "garden-pc",
        ]);
        await expect(firstRow(page)).toContainText("Your OpenClaw gateway is here.");
        await expect(mainButtons(page)).toHaveText(["Use attic"]);
        const offline = shown.locator('[data-machine="old-mini"]');
        await expect(offline).toContainText("Not online right now.");
        await expect(offline.getByRole("button", { name: "Use old-mini" })).toBeVisible();
        await expect(shown.locator('[data-machine="garden-pc"]')).toContainText(
          "Needs a setup code from Clawtrate on that computer.",
        );
        await expect(shown.getByText("attic.elsewhere.ts.net", { exact: true })).toBeVisible();
        if (size.name === "phone") {
          // Beside its long name, "Use attic.elsewhere.ts.net" would squeeze the name to a few letters a line.
          const shared = shown.locator('[data-machine="attic.elsewhere.ts.net"]');
          const words = (await shared.locator(".fr-grow").boundingBox())!;
          const use = (await shared.getByRole("button").boundingBox())!;
          expect(use.y).toBeGreaterThanOrEqual(words.y + words.height);
        }
        await picture(page, `where-bots-live-gateway-grouped-dark-${size.name}.png`);
      });

      test("without Tailscale, the short name and full name have separate rows", async ({
        page,
      }) => {
        const found = await grouped("Host attic attic.tailnet-example.ts.net", null);
        const shown = await open(page, found, "dark");
        await expect(shown.getByRole("button", { name: "Use attic", exact: true })).toBeVisible();
        await expect(
          shown.getByRole("button", { name: "Use attic.tailnet-example.ts.net", exact: true }),
        ).toBeVisible();
        await picture(page, `where-bots-live-no-tailnet-dark-${size.name}.png`);
      });

      test("a Tailscale device with no MagicDNS name: under the alias that names its address, else by its address", async ({
        page,
      }) => {
        const unnamed = (address: string) => ({
          ...device("", address, "linux", true),
          DNSName: "",
        });
        const status = JSON.stringify({
          MagicDNSSuffix: "tailnet-example.ts.net",
          Self: device("this-mac", "198.51.100.1", "macOS", true),
          Peer: { "nodekey:7": unnamed("198.51.100.7"), "nodekey:8": unnamed("198.51.100.254") },
        });
        const shown = await open(
          page,
          await grouped("Host shed\n  HostName 198.51.100.7\n", status),
          "dark",
        );
        await expect(shown.locator('[data-machine="shed"]')).toBeVisible();
        await expect(shown.getByRole("button", { name: "Use shed", exact: true })).toBeVisible();
        await expect(
          shown.getByRole("button", { name: "Use 198.51.100.254", exact: true }),
        ).toBeVisible();
        await picture(page, `where-bots-live-no-dns-name-dark-${size.name}.png`);
      });
    });
  }

  test.describe("at 1440", () => {
    test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

    test("on a machine found: that machine first, by its name", async ({ page }) => {
      await open(page, FOUND, "dark", { at: "host", host: "studio.tailnet.example" });
      await expect(firstRow(page)).toHaveAttribute("data-machine", "studio");
      await expect(firstRow(page)).toContainText("Your OpenClaw gateway is here.");
      await expect(mainButtons(page)).toHaveText(["Use studio"]);
      await picture(page, "where-bots-live-gateway-there-dark-1440.png");
    });

    test("on a host not found: named by it, and Use goes to Add a machine with it", async ({
      page,
    }) => {
      await open(page, FOUND, "dark", { at: "host", host: "2001:db8::9" });
      await expect(firstRow(page)).toHaveAttribute("data-machine", "2001:db8::9");
      await expect(mainButtons(page)).toHaveText(["Use 2001:db8::9"]);
      await picture(page, "where-bots-live-gateway-unmatched-dark-1440.png");
      await mainButtons(page).click();
      await expect(page.getByTestId("add-machine").getByRole("textbox")).toHaveValue("2001:db8::9");
      expect(await calls(page)).toEqual([{ type: "machinesFound" }]);
    });

    test("#5578: one long Enter on a host not found opens Add a machine with it and sets up nothing, and a new Enter does", async ({
      page,
    }) => {
      await open(page, FOUND, "dark", { at: "host", host: "bots.tailnet.example" });
      await mainButtons(page).focus();
      await page.keyboard.down("Enter");
      const field = page.getByTestId("add-machine").getByRole("textbox");
      await expect(field).toBeFocused();
      await expect(field).toHaveValue("bots.tailnet.example");
      for (let repeat = 0; repeat < 3; repeat++) await page.keyboard.down("Enter");
      await page.keyboard.up("Enter");
      await settle(page);
      const added = async () =>
        ((await calls(page)) as { type: string }[]).filter(({ type }) => type === "machineAdd");
      expect(await added()).toEqual([]);
      await expect(field).toBeFocused();
      await page.keyboard.press("Enter");
      await expect.poll(added).toHaveLength(1);
    });

    test('the welcome\'s "i" open: the way back, and Download ‹version›', async ({ page }) => {
      const shown = await open(page, FOUND, "dark", { at: "here" });
      await shown
        .getByRole("button", { name: "About Clawtrate now runs your bots itself" })
        .click();
      const card = shown.locator(".info-tip-card");
      await expect(card).toBeVisible();
      await expect(card).toContainText(
        /Clawtrate \S+ still connects to an OpenClaw gateway, and stays available until /,
      );
      await expect(card.getByRole("link", { name: /^Download / })).toHaveAttribute(
        "href",
        /^https:\/\/github\.com\/sidebandstudio\/clawtrate\/releases\/tag\/v/,
      );
      await picture(page, "where-bots-live-gateway-info-dark-1440.png");
    });

    test("on a Windows machine: This Mac first and ready to press, the Windows row as it is", async ({
      page,
    }) => {
      const shown = await open(page, FOUND, "dark", { at: "host", host: "gamebox" });
      await expect(firstRow(page)).toHaveAttribute("data-machine", "here");
      await expect(mainButtons(page)).toHaveText(["Use this Mac"]);
      const windows = shown.locator('[data-machine="gamebox"]');
      await expect(windows).toContainText("Needs a setup code from Clawtrate on that computer.");
      await expect(shown.getByText("Your OpenClaw gateway is here.")).toHaveCount(0);
      await picture(page, "where-bots-live-gateway-windows-dark-1440.png");
    });
  });
});

// Settings opened during the first run comes first: the first run waits out of sight, as it was,
// and is back where it was once Settings closes, never dismissed by it.
test.describe("Where your bots live, with Settings opened over it, dark, at 1440", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("Settings shown, Machines used, then closed: the first run is back at Add a machine, the name kept", async ({
    page,
  }) => {
    await open(page);
    const sheet = await addSheet(page, "homelab");
    const dialogs = await page.locator("dialog[open]").count();
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await expect(settings.first()).toBeVisible();
    await expect(sheet).toBeHidden();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await settings
      .getByRole("button", { name: /^Computers/ })
      .first()
      .click();
    const title = page.getByTestId("settings").locator("#b-section-title");
    await expect(title).toHaveText("Computers");
    await expect(title).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("textbox")).toHaveValue("homelab");
    await expect(page.locator("dialog[open]")).toHaveCount(dialogs);
  });

  test("#5715: with no other computer found, Another computer starts with the code, and Over SSH goes on to its name and back to the page", async ({
    page,
  }) => {
    const shown = await open(page, []);
    // The look is over: this computer's own button is the main one.
    await expect(shown.getByRole("button", { name: "Use this Mac" })).toHaveAttribute(
      "data-variant",
      "primary",
    );
    await page.getByRole("button", { name: /^Another computer/ }).click();
    const code = page.getByTestId("other-computer");
    await expect(code.getByRole("heading", { name: "Add a computer" })).toBeVisible();
    await expect(code.getByText("Where to get the code")).toBeVisible();
    await expect(page.getByTestId("add-machine")).toHaveCount(0);
    await code.getByRole("button", { name: /^Over SSH/ }).click();
    await expect(code).toHaveCount(0);
    const add = page.getByTestId("add-machine");
    await expect(add.getByRole("textbox")).toBeFocused();
    await add.getByRole("textbox").fill("homelab");
    await add.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByTestId("machine-run")).toBeVisible();
    expect(await calls(page)).toContainEqual({
      type: "machineAdd",
      name: "homelab",
      by: expect.any(String),
    });
  });

  test("#4446: a setup code's sheet hides Add a computer, and the page stays behind it", async ({
    page,
  }) => {
    const shown = await open(page);
    const sheet = await addSheet(page, "homelab");
    await sheet.getByRole("button", { name: /^Have a setup code/ }).click();
    const code = page.getByTestId("other-computer");
    await expect(code).toBeVisible();
    await expect(sheet).toBeHidden();
    await expect(shown.getByRole("heading", { name: "Welcome to Clawtrate" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(code).toHaveCount(0);
    await expect(sheet.getByRole("textbox")).toHaveValue("homelab");
    await expect(sheet.getByRole("button", { name: /^Have a setup code/ })).toBeFocused();
  });

  test("#5452: Connect over SSH in a link's sheet over Settings opens Add a computer, not the first run's own behind it", async ({
    page,
  }) => {
    await open(page);
    await addSheet(page, "homelab");
    await page.keyboard.press("ControlOrMeta+,");
    await expect(settingsPage(page).first()).toBeVisible();
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { openLink(link: string): void };
      };
      clawtrateFixture.openLink(
        "clawtrate://pair?host=studio.example.net&code=PICTURESONLYABCDEFGH",
      );
    });
    const code = page.getByTestId("other-computer");
    await code.getByRole("button", { name: "Where do I get one?" }).click();
    await code.getByRole("button", { name: "Connect over SSH" }).click();
    await expect(code).toHaveCount(0);
    const add = page.locator('dialog[open][data-testid="add-machine"]');
    await expect(add.getByRole("textbox")).toBeFocused();
    await expect(add.getByRole("textbox")).toHaveValue("");
    // Settings closed, too: the first run's own is as it was.
    await page.keyboard.press("Escape");
    await expect(add).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(settingsPage(page)).toHaveCount(0);
    await expect(add.getByRole("textbox")).toHaveValue("homelab");
  });

  test("F-033: Cmd/Ctrl+K opens search over Settings while the first run waits behind it", async ({
    page,
  }) => {
    await open(page);
    await page.keyboard.press("ControlOrMeta+K");
    await expect(page.getByTestId("search-palette")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+,");
    await expect(settingsPage(page).first()).toBeVisible();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+K");
    const field = page.getByTestId("search-palette").getByRole("combobox", { name: "Search" });
    await expect(field).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("search-palette")).toHaveCount(0);
    await expect(settingsPage(page).first()).toBeVisible();
  });
});
