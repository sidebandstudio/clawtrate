import { test } from "@playwright/test";
import { contextFor, expect, SIZES } from "./fixture.ts";
import { agentRow, agents, answers, calls, firstRun, picture, row } from "./first-run-helpers.ts";

const stamp = expect.objectContaining({ target: expect.any(Number), hello: expect.any(Number) });

test.use(contextFor(SIZES[0]!));

test("#8546: Get Claude Code opens only the maker's page and checks once on return", async ({
  page,
}) => {
  const missing = row("claude", "not-found", { canInstall: false, installCommand: null });
  await firstRun(page, [missing], "this PC");
  await page.evaluate(() => {
    const opened: string[] = [];
    Object.assign(window, { opened });
    window.open = (url) => {
      opened.push(String(url));
      return null;
    };
  });
  const claude = agentRow(page, "claude");
  const get = claude.getByRole("button", { name: "Get Claude Code" });
  await get.click();
  await get.click();
  const opened = await page.evaluate(() => (window as unknown as { opened: string[] }).opened);
  expect(opened).toEqual(Array(2).fill("https://code.claude.com/docs/en/setup"));
  expect(await calls(page)).toEqual([]);
  const back = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await back();
  await back();
  const check = { type: "refreshAccounts", fresh: true };
  expect(await calls(page)).toEqual([check]);
  await expect(get).toBeVisible();
  await get.click();
  await agents(page, [row("claude", "not-signed-in")], "this PC");
  await expect(claude.getByRole("button", { name: "Sign in" })).toBeVisible();
  await back();
  expect(await calls(page)).toEqual([check]);
});

test("#8546: an unsupported install offers the download instead of retrying the installer", async ({
  page,
}) => {
  await firstRun(page, [row("codex", "not-found")]);
  await answers(page, { installAgent: { result: "failed", reason: "not-supported" } });
  const codex = agentRow(page, "codex");
  await codex.getByRole("button", { name: "Set up Codex" }).click();
  await expect(codex.getByRole("button")).toHaveText(["Get Codex", "Check again"]);
  await expect(codex.locator("code")).toBeHidden();
  await codex.getByText("Other ways").click();
  await expect(codex.locator("code")).toBeVisible();
  expect(await calls(page)).toEqual([{ type: "installAgent", agent: "codex", stamp }]);
});

test("#8546: an old package manager copy offers Get OpenCode with its command folded", async ({
  page,
}) => {
  const copy = row("opencode", "ready", {
    programNeeds: "runs",
    updateCommand: "pnpm remove -g opencode-ai",
  });
  await firstRun(page, [copy]);
  const openCode = agentRow(page, "opencode");
  await expect(openCode.getByRole("button")).toHaveText(["Get OpenCode", "Check again"]);
  await expect(openCode.locator("code")).toBeHidden();
  await openCode.getByText("Other ways").click();
  await expect(openCode.locator("code")).toHaveText("pnpm remove -g opencode-ai");
  expect(await calls(page)).toEqual([]);
});

test("#8546: a second failed install keeps the reason and opens Get help without another install", async ({
  page,
}) => {
  await firstRun(page, [row("codex", "not-found")]);
  await answers(page, { installAgent: { result: "failed", reason: "download-failed" } });
  const codex = agentRow(page, "codex");
  await codex.getByRole("button", { name: "Set up Codex" }).click();
  await codex.getByRole("button", { name: "Try again" }).click();
  await expect(codex.getByText("The download didn't finish.")).toBeVisible();
  await expect(codex.locator("code")).toBeHidden();
  await codex.getByRole("button", { name: "Get help" }).click();
  await expect(page.getByTestId("get-help-panel")).toBeVisible();
  expect(await calls(page)).toEqual(Array(2).fill({ type: "installAgent", agent: "codex", stamp }));
});

test("#9077: a Copy button keeps its name while its check shows", async ({ page }) => {
  const signInCommand = "opencode auth login";
  const byHand = { canInstall: false, canSignIn: false, signInCommand };
  await firstRun(page, [row("opencode", "not-signed-in", byHand)]);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {};
  });
  const openCode = agentRow(page, "opencode");
  await openCode.getByText("Other ways").click();
  const copy = openCode.getByRole("button", { name: "Copy", exact: true });
  await copy.click();
  // Both at once: found by its name, with the check in place of the words.
  await expect(copy.locator(".copy-face-check")).toBeVisible();
  await expect(copy.locator(".copy-face-was")).toHaveCSS("opacity", "0");
  await expect(copy.locator(".copy-face-check")).toHaveCount(0, { timeout: 3_000 });
  await expect(copy).toBeVisible();
});

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`on Windows at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#8657: OpenCode's row leads with npm's command and copies it, and a Check again that finds nothing says to open Clawtrate again", async ({
      page,
    }) => {
      const byHand = { canInstall: false, canSignIn: false };
      const command = "npm.cmd install -g --allow-scripts=opencode-ai opencode-ai@1";
      const rows = [
        row("claude", "not-found", { installCommand: "irm https://claude.ai/install.ps1 | iex" }),
        row("opencode", "not-found", { ...byHand, installCommand: command }),
        row("copilot", "not-found", {
          ...byHand,
          installCommand: "npm.cmd install -g @github/copilot@1",
        }),
      ];
      const shown = await firstRun(page, rows, "this PC");
      await page.evaluate(() => {
        Object.assign(window, { copied: [] });
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: async (text: string) => {
              (window as unknown as { copied: string[] }).copied.push(text);
            },
          },
        });
      });
      await shown.getByRole("button", { name: "More agents" }).click();
      const openCode = agentRow(page, "opencode");
      await expect(openCode).toContainText("Install OpenCode");
      await expect(openCode.getByRole("button")).toHaveText(["Copy", "Check again"]);
      await expect(openCode.getByRole("link", { name: "nodejs.org" })).toHaveAttribute(
        "href",
        "https://nodejs.org",
      );
      await openCode.getByRole("button", { name: "Copy" }).click();
      const copied = () => page.evaluate(() => (window as unknown as { copied: string[] }).copied);
      expect(await copied()).toEqual([command]);
      await expect(openCode.getByRole("button", { name: "Copy" })).toBeVisible();
      const copilot = agentRow(page, "copilot");
      await expect(copilot.getByRole("button")).toHaveText(["Get GitHub Copilot", "Check again"]);
      await copilot.getByText("Other ways").click();
      const again = "If you just installed it, quit Clawtrate and open it again.";
      await expect(page.getByText(again)).toHaveCount(0);
      await openCode.getByRole("button", { name: "Check again" }).click();
      await expect(openCode.getByText(again)).toBeVisible();
      await expect(copilot.getByText(again)).toHaveCount(0);
      expect(await calls(page)).toEqual([{ type: "refreshAccounts", fresh: true }]);
      await openCode.scrollIntoViewIfNeeded();
      await picture(page, "npm-on-windows", size.name);
    });
  });
}

const LONG = [
  ["opencode", 'cmd /c "set NoDefaultCurrentDirectoryInExePath=1& opencode auth login"'],
  ["copilot", 'cmd /c "set NoDefaultCurrentDirectoryInExePath=1& copilot login"'],
] as const;

// The smallest window the desktop app lets a person make (`windowBounds` in the main process).
const SMALLEST = { name: "smallest", width: 900, height: 560 };
for (const size of [SMALLEST, SIZES.find(({ name }) => name === "phone")!]) {
  test.describe(`Windows' sign-in line at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#8657: the long sign-in line wraps inside its box, all of it in view, and Copy takes it as one line", async ({
      page,
    }) => {
      const signedOut = { canInstall: false, canSignIn: false } as const;
      await firstRun(
        page,
        LONG.map(([agent, signInCommand]) =>
          row(agent, "not-signed-in", { ...signedOut, signInCommand }),
        ),
        "this PC",
      );
      await page.evaluate(() => {
        Object.assign(window, { copied: [] });
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: async (text: string) => {
              (window as unknown as { copied: string[] }).copied.push(text);
            },
          },
        });
      });
      for (const [agent, line] of LONG) {
        const shown = agentRow(page, agent);
        await shown.getByText("Other ways").click();
        const code = shown.locator("code");
        await code.scrollIntoViewIfNeeded();
        expect(await code.textContent()).toBe(line);
        await expect(code).toBeInViewport({ ratio: 1 });
        const drawn = await code.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const box = element.parentElement!.getBoundingClientRect();
          const lines = [...range.getClientRects()];
          return {
            lines: new Set(lines.map(({ top }) => Math.round(top))).size,
            inside: lines.every(
              ({ left, right, top, bottom }) =>
                left >= box.left && right <= box.right && top >= box.top && bottom <= box.bottom,
            ),
            cut: element.scrollWidth > element.clientWidth,
          };
        });
        expect(drawn).toMatchObject({ inside: true, cut: false });
        if (size.name === "phone") expect(drawn.lines).toBeGreaterThan(1);
        await shown.getByRole("button", { name: "Copy" }).click();
        const copied = await page.evaluate(
          () => (window as unknown as { copied: string[] }).copied,
        );
        expect(copied.at(-1)).toBe(line);
      }
      await agentRow(page, "copilot").scrollIntoViewIfNeeded();
      await picture(page, "windows-sign-in-line", size.name);
    });
  });
}
