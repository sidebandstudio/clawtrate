// "Where your bots live": the first run's machines (panel 1) and Add a machine (4), with a name ssh
// can't use and a Windows machine said under its field. The host is the desktop app on this Mac's
// engine; the machines and a run's result are the test's, as the host would put them on the
// connection. Every name is made up.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineAgent, MachineRun } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, picture, SIZES, type Theme } from "./fixture.ts";

const FIRST = "scene=first-bot&access=admin&accounts=none&other=connected";

const FOUND = [
  { name: "studio", from: ["ssh", "tailscale"], windows: false, online: null },
  { name: "mac-mini", from: ["ssh"], windows: false, online: null },
  { name: "gamebox", from: ["tailscale"], windows: true, online: true },
];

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
async function setState(page: Page, change: Partial<ClawtrateState["connection"]>) {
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
    { change, agents: AGENTS },
  );
}

/** A run of the machine named `name`, as the host keeps it on the connection. */
const run = (
  name: string,
  step: string,
  status: MachineRun["status"],
  results: Record<string, unknown>,
): MachineRun => ({ name, step, status, results: results as MachineRun["results"] });

const machineRun = (page: Page, value: MachineRun) =>
  setState(page, { machine: { kept: null, run: value } });

/** The first run on this Mac's engine, owner's, with `found` listed; it opens on its machines. */
async function open(page: Page, found: unknown[] = FOUND, theme?: Theme) {
  await openFixture(page, FIRST, theme);
  await page.getByTestId("new-bot").waitFor();
  await page.keyboard.press("Escape");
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
      machineAdd: undefined,
      machineUse: undefined,
    };
    host.clawtrateFixture.invoke = (command) => {
      if (!(command.type in answers)) return invoke(command);
      host.machineCalls.push(command);
      return Promise.resolve(answers[command.type]);
    };
    host.clawtrateFixture.send = (command) => {
      if (!(command.type in answers)) return send(command);
      host.machineCalls.push(command);
      return Promise.resolve();
    };
  }, found);
  await setState(page, {
    engine: true,
    computer: "this Mac",
    scopes: ["read", "operate", "manage", "owner"],
  });
  const shown = page.getByTestId("where-bots-live");
  await expect(shown.getByRole("heading", { name: "Welcome to Clawtrate" })).toBeVisible();
  return shown;
}

const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as { machineCalls: unknown[] }).machineCalls);

/** Another machine ›, then a name in the field. */
async function addSheet(page: Page, name = "homelab") {
  await page.getByRole("button", { name: /^Another machine/ }).click();
  const sheet = page.getByTestId("add-machine");
  await expect(sheet.getByRole("heading", { name: "Add a machine" })).toBeVisible();
  await sheet.getByRole("textbox").fill(name);
  return sheet;
}

for (const theme of ["dark", "light"] as const) {
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
    const name = (scene: string) => `where-bots-live-${scene}-${theme}-${size.name}.png`;

    test.describe(`Where your bots live, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("1: the machines found, this Mac, Windows listed, and another machine", async ({
        page,
      }) => {
        const shown = await open(page, FOUND, theme);
        await expect(
          shown.getByText("Found on your Tailscale and in your SSH settings"),
        ).toBeVisible();
        await expect(shown.getByText("Found in your SSH settings")).toBeVisible();
        await expect(shown.getByRole("button", { name: "Use studio" })).toBeVisible();
        await expect(shown.getByRole("button", { name: "Use this Mac" })).toBeVisible();
        await expect(shown.getByText("Clawtrate can't run bots on Windows yet.")).toBeVisible();
        await expect(shown.getByRole("button", { name: "Use gamebox" })).toHaveCount(0);
        await expect(shown.getByRole("button", { name: "Start" })).toBeDisabled();
        // Listed only: nothing was dialled.
        expect(await calls(page)).toEqual([{ type: "machinesFound" }]);
        await picture(page, name("found"));
      });

      test("1: none found, this Mac and another machine", async ({ page }) => {
        const shown = await open(page, [], theme);
        await expect(shown.getByRole("button", { name: "Use this Mac" })).toBeVisible();
        await picture(page, name("none"));
      });

      test("4: Add a machine, and a name ssh can't use refused under its field", async ({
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
    });
  }
}

test.describe("Where your bots live, dark, at 1440", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("4: a Windows machine, said in plain words under the field; Add waits for a new name", async ({
    page,
  }) => {
    await open(page);
    const sheet = await addSheet(page, "gamebox");
    await sheet.getByRole("button", { name: "Add" }).click();
    expect(await calls(page)).toContainEqual({ type: "machineAdd", name: "gamebox" });
    await machineRun(
      page,
      run("gamebox", "connected", "stopped", {
        reach: { state: "reached", user: "sam", hostName: "gamebox.example.net", port: 22 },
        look: { state: "windows" },
      }),
    );
    const said = page.getByTestId("add-machine");
    await expect(said.getByRole("status")).toHaveText(
      "gamebox runs Windows. Clawtrate can't run bots on Windows yet.",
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

  test("Use this Mac goes on to the first run here", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Use this Mac" }).click();
    await expect(
      page.getByTestId("first-run").getByRole("heading", { name: "Welcome to Clawtrate" }),
    ).toBeVisible();
    expect(await calls(page)).toEqual([{ type: "machinesFound" }]);
  });
});
