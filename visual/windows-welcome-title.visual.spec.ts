import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, SIZES } from "./fixture.ts";

const desktop = SIZES.find((size) => size.name === "1440")!;
test.use(contextFor(desktop));

// One machine in the fixture's list. Leave setup on its first step after the selection.
async function showMachines(page: Page) {
  await page.getByTestId("new-bot").waitFor();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("new-bot")).toHaveCount(0);
  await page.evaluate(() => {
    const { clawtrateFixture: fixture } = window as unknown as {
      clawtrateFixture: {
        invoke(command: { type: string }): Promise<unknown>;
        send(command: { type: string }): Promise<unknown>;
        setState(change: (state: ClawtrateState) => ClawtrateState): void;
      };
    };
    const invoke = fixture.invoke.bind(fixture);
    const send = fixture.send.bind(fixture);
    fixture.invoke = (command) =>
      command.type === "machinesFound"
        ? Promise.resolve([
            { name: "studio", names: ["studio"], from: ["ssh"], windows: false, online: null },
          ])
        : invoke(command);
    fixture.send = (command) => (command.type === "machineAdd" ? Promise.resolve() : send(command));
    fixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        engine: true,
        computer: "this computer",
        scopes: ["read", "operate", "manage", "owner"],
      },
      engineAgents: [
        {
          agent: "codex",
          state: "not-signed-in",
          canInstall: true,
          canSignIn: true,
          installCommand: null,
          installing: false,
          installUnfinished: false,
          signingIn: false,
          lastSignIn: null,
        },
      ],
    }));
  });
}

async function headingPositions(dialog: Locator) {
  const top = (name: string) =>
    dialog
      .getByRole("heading", { name, exact: true })
      .evaluate((el) => el.getBoundingClientRect().top);
  return {
    welcome: await top("Welcome to Clawtrate"),
    machines: await top("Where your bots live"),
  };
}

for (const host of ["windows", "mac"]) {
  for (const zoom of [1, 1.25]) {
    test(`#312: choosing a machine keeps the welcome headings in place on ${host} at ${zoom * 100}%`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: desktop.width / zoom, height: desktop.height / zoom });
      await openFixture(
        page,
        `scene=first-bot&access=admin&accounts=none&engine=on&host=${host}&zoom=${zoom}`,
      );
      await showMachines(page);
      const list = page.getByTestId("where-bots-live");
      const use = list.getByRole("button", { name: "Use studio" });
      await expect(use).toBeVisible();
      const offset = host === "windows" ? 40 / zoom : 0;
      expect((await list.boundingBox())!.y).toBe(offset);
      const before = await headingPositions(list);

      await use.click();
      const run = page.getByTestId("machine-run");
      await expect(run.getByText("Step 1 of 4")).toBeVisible();
      expect((await run.boundingBox())!.y).toBe(offset);
      expect(await headingPositions(run)).toEqual(before);
    });
  }
}
