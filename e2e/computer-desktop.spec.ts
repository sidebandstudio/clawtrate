// The gateway's own computer in the Computer tab against the run's development gateway (work-pane.md,
// section 15, "The gateway's own computer"). The instance's Host Desktop attaches only to its own
// scripted desktop (tools/dev-gateway/src/scripted-desktop-server.ts, on the port the instance's
// config names), which signs the gateway in with an invented account and records the keys and
// pointer events it receives. The page gets admin as a person's device does, by asking and being
// approved; the first press switches Host Desktop on and signs in, and the rest is watched through
// what the scripted desktop received.
import { expect, test, type Page } from "@playwright/test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import {
  DESKTOP_ACCOUNT,
  DESKTOP_RECORD_FILE,
  type DesktopInput,
} from "../tools/dev-gateway/src/scripted-desktop.ts";
import { devGateway, FORBIDDEN_PORTS, startHost, stopChild } from "./global-setup.ts";

const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;
const RECORD = join(openInstance(INSTANCE).runDir, DESKTOP_RECORD_FILE);
const cleanups: Array<() => Promise<void>> = [];

test.describe.configure({ mode: "serial", timeout: 180_000 });

test.afterAll(async () => {
  for (const each of cleanups.splice(0).reverse()) await each();
});

/** What the scripted desktop received so far. */
function received(): DesktopInput[] {
  if (!existsSync(RECORD)) return [];
  return readFileSync(RECORD, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as DesktopInput);
}

const approve = () =>
  expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);

/** A command on the host's bridge, as the interface sends one. */
const bridge = (page: Page, command: object) =>
  page.evaluate(
    (command) =>
      new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(`ws://${location.host}/bridge`);
        const timer = setTimeout(() => reject(new Error("the bridge did not reply")), 10_000);
        socket.onmessage = (event) => {
          const message = JSON.parse(String(event.data)) as { type: string; id?: string };
          if (message.type === "hello")
            socket.send(JSON.stringify({ type: "command", id: "ask", command }));
          else if (message.type === "result" && message.id === "ask") {
            clearTimeout(timer);
            socket.close();
            resolve();
          }
        };
      }),
    command,
  );

async function adminPage(page: Page): Promise<void> {
  const data = mkdtempSync(join(tmpdir(), "clawtrate-e2e-desktop-"));
  const started = startHost(INSTANCE, process.env.CLAWTRATE_E2E_STATIC!, data);
  started.gated.release();
  cleanups.push(async () => {
    await stopChild(started.host);
    rmSync(data, { recursive: true, force: true });
  });
  const url = await started.url;
  expect(FORBIDDEN_PORTS).not.toContain(Number(new URL(url).port));
  await page.goto(url);
  await page.getByRole("button", { name: "Use the development gateway" }).click();
  await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
    timeout: 20_000,
  });
  await approve();
  await expect(page.getByTestId("bot").first()).toBeVisible({ timeout: 30_000 });
  await bridge(page, { type: "requestAccess", tier: "admin" });
  await approve();
}

async function showComputer(page: Page): Promise<void> {
  await page.getByTestId("bot").filter({ hasText: "Otto" }).first().click();
  await page
    .getByRole("list", { name: "Otto's tasks" })
    .getByTestId("task")
    .filter({ hasText: "Disk almost full on the media box" })
    .click();
  if ((await page.locator(".shell").getAttribute("data-panel")) !== "open")
    await page.getByRole("button", { name: "Show work panel" }).click();
  await page.getByRole("tab", { name: /^Computer/ }).click();
}

test("F-141, F-142: the gateway's computer is set up on the first press, watched, taken and given back", async ({
  page,
}) => {
  // Host Desktop goes back off afterwards, as this run's other checks found it.
  cleanups.push(async () => {
    const admin = await openOperator(
      openInstance(INSTANCE),
      "Clawtrate desktop check (admin)",
      ["operator.read", "operator.admin"],
      [],
    );
    try {
      const read = await admin.request<{ hash: string }>("config.get", {});
      await admin.request("config.patch", {
        raw: JSON.stringify({ desktop: { host: { enabled: false } } }),
        baseHash: read.hash,
      });
    } finally {
      await admin.close();
    }
  });
  await adminPage(page);
  await showComputer(page);
  const row = page.locator("#work-tabpanel-computer").getByTestId("desktop-row");
  const word = row.getByTestId("desktop-word");
  await expect(word).toHaveText("Not set up", { timeout: 30_000 });

  // The first press switches Host Desktop on; the computer asks for its account once.
  await row.getByRole("button", { name: /not set up/ }).click();
  await expect(word).toHaveText("Sign in", { timeout: 30_000 });
  const form = row.getByRole("form", { name: /^Sign in to / });
  await form.getByPlaceholder("Account name").fill(DESKTOP_ACCOUNT.username);
  await form.getByPlaceholder("Password").fill(DESKTOP_ACCOUNT.password);
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(word).toHaveText("Awake", { timeout: 30_000 });
  await expect(form).toHaveCount(0);
  const thumb = row.locator(".desktop-screen canvas");
  await expect.poll(() => thumb.evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(0);

  // One press fills the window with the same picture; Watching sends nothing of the person's.
  const before = received().length;
  await row.getByRole("button", { name: /awake/ }).click();
  const full = page.getByRole("dialog");
  await expect(full.getByRole("button", { name: "Watching" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const picture = full.locator(".desktop-screen canvas");
  await picture.click({ position: { x: 40, y: 40 } });
  await page.keyboard.press("KeyA");
  await page.waitForTimeout(1_500);
  expect(received().slice(before)).toEqual([]);

  // Take control: a key and a click reach the computer.
  await full.getByRole("button", { name: "Take control" }).click();
  await expect(full.getByRole("button", { name: "Take control" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect.poll(() => picture.evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(0);
  await picture.click({ position: { x: 60, y: 50 } });
  await page.keyboard.press("KeyA");
  await expect
    .poll(
      () => {
        const sent = received().slice(before);
        return {
          key: sent.some((each) => each.kind === "key" && each.down && each.keysym === 0x61),
          click: sent.some((each) => each.kind === "pointer" && each.buttons === 1),
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({ key: true, click: true });

  // Watching again: nothing more goes.
  await full.getByRole("button", { name: "Watching" }).click();
  await expect(full.getByRole("button", { name: "Watching" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect.poll(() => picture.evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  const watched = received().length;
  await picture.click({ position: { x: 80, y: 60 } });
  await page.keyboard.press("KeyB");
  await page.waitForTimeout(1_500);
  expect(received().slice(watched)).toEqual([]);

  // Back returns to the row, still live.
  await full.getByRole("button", { name: "Back" }).click();
  await expect(full).toHaveCount(0);
  await expect(word).toHaveText("Awake");
  await expect(row.getByRole("button", { name: /awake/ })).toBeFocused();
});
