// First Run on the fixture's own engine. Its welcome and Kiro's installer line come from
// the same platform. Only the fixture sees Check again and the copy stays in the page.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineAgent } from "../packages/core/src/index.ts";
import { installLine } from "../packages/engine/src/agents/installers.ts";
import { computerOf } from "../packages/engine-client/src/fold/connection.ts";
import { contextFor, expect, openFixture, pictureOnly, settle, SIZES } from "./fixture.ts";

type SetupWindow = typeof window & {
  clawtrateFixture: {
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
    invoke(command: { type: string }): Promise<unknown>;
  };
  copies: string[];
  requests: unknown[];
};

async function openKiro(page: Page, platform: "win32" | "darwin") {
  const windows = platform === "win32";
  const computer = computerOf({
    scopes: ["owner"],
    computer: {
      host: "studio",
      os: windows ? "Windows 11" : "macOS",
      arch: windows ? "x64" : "arm64",
    },
  });
  const kiro: EngineAgent = {
    agent: "kiro",
    state: "not-found",
    canInstall: false,
    canSignIn: false,
    installCommand: installLine("kiro", platform) ?? null,
    installing: false,
    installUnfinished: false,
    signingIn: false,
    lastSignIn: null,
  };
  await page.addInitScript(
    (value) => {
      Object.defineProperty(navigator, "platform", { value });
      const host = window as SetupWindow;
      host.copies = [];
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (text: string) => {
            host.copies.push(text);
          },
        },
      });
      document.execCommand = () => false;
    },
    windows ? "Win32" : "MacIntel",
  );
  await openFixture(page, "scene=first-bot&access=admin&accounts=none&other=connected");
  await page.getByTestId("new-bot").waitFor();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("new-bot")).toHaveCount(0);
  await page.evaluate(
    ({ computer, kiro }) => {
      const host = window as SetupWindow;
      const fixture = host.clawtrateFixture;
      host.requests = [];
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        if (command.type === "machinesFound" || command.type === "importHomes") return [];
        if (!["refreshAccounts", "installAgent", "signInAgent"].includes(command.type))
          return invoke(command);
        host.requests.push(command);
      };
      fixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          engine: true,
          computer,
          scopes: ["read", "operate", "manage", "owner"],
        },
        engineAgents: [kiro],
      }));
    },
    { computer, kiro },
  );
  await page.getByRole("button", { name: `Use ${computer}`, exact: true }).click();
  const first = page.getByTestId("first-run");
  const row = first.locator('[data-agent="kiro"]');
  const more = first.getByRole("button", { name: "More agents" });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(row).toHaveCount(0);
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(row.getByText("Kiro", { exact: true })).toBeVisible();
  return row;
}

for (const size of SIZES.filter((size) => size.name === "1440" || size.phone)) {
  test.describe(size.name, () => {
    test.use(contextFor(size));

    test("#312: More agents names PowerShell for Kiro on Windows, copies its command and checks again", async ({
      page,
    }) => {
      const row = await openKiro(page, "win32");
      const command = "irm 'https://cli.kiro.dev/install.ps1' | iex";
      await expect(row).toContainText(
        "Clawtrate can't install it on this PC yet. Run Kiro's command in PowerShell, then press Check again.",
      );
      await expect(row.locator("code")).toHaveJSProperty("textContent", command);
      await expect(row.getByRole("button")).toHaveText(["Check again", "Copy"]);
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`windows-kiro-setup-dark-${size.name}.png`);

      await row.getByRole("button", { name: "Copy" }).click();
      await expect
        .poll(() => page.evaluate(() => (window as SetupWindow).copies))
        .toEqual([command]);
      const requests = () => page.evaluate(() => (window as SetupWindow).requests);
      expect(await requests()).toEqual([]);
      await row.getByRole("button", { name: "Check again" }).click();
      await expect.poll(requests).toEqual([{ type: "refreshAccounts", fresh: true }]);
    });

    test("#312: More agents keeps Kiro's POSIX instructions and command on a Mac", async ({
      page,
    }) => {
      const row = await openKiro(page, "darwin");
      await expect(row).toContainText(
        "Not on this Mac yet. Install it with this command, then press Check again.",
      );
      await expect(row).not.toContainText("PowerShell");
      await expect(row.locator("code")).toHaveText(
        "curl -fsSL https://cli.kiro.dev/install | bash",
      );
    });
  });
}
