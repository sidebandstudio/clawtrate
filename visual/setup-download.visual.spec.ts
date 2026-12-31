import { test } from "@playwright/test";
import { contextFor, expect, SIZES } from "./fixture.ts";
import { agentRow, agents, answers, calls, firstRun, row } from "./first-run-helpers.ts";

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
