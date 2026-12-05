// The gateway's own computer in the Computer tab against the run's development gateway (work-pane.md,
// section 15, "The gateway's own computer"). The instance's Host Desktop attaches only to the port
// its config names, which this file serves itself with the scripted desktop
// (tools/dev-gateway/src/scripted-desktop-server.ts), in both of the sign-ins real servers use: an
// Apple account, which the gateway does, and a VNC password, which the app does. It records the
// keys and pointer events it receives. The page gets admin as a person's device does, by asking
// and being approved; each first press switches Host Desktop on and signs in, and the rest is
// watched through what the scripted desktop received.
import { expect, test, type Page } from "@playwright/test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import { DESKTOP_PORT_OFFSET } from "../tools/dev-gateway/src/instance.ts";
import { startScriptedDesktop } from "../tools/dev-gateway/src/scripted-desktop-server.ts";
import { DESKTOP_ACCOUNT, type DesktopInput } from "../tools/dev-gateway/src/scripted-desktop.ts";
import {
  devGateway,
  FORBIDDEN_PORTS,
  listInstances,
  startHost,
  stopChild,
} from "./global-setup.ts";

const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;
const cleanups: Array<() => Promise<void>> = [];
/** The records' folder, made by the first check that serves the desktop. */
let scratch = "";
/** The record of the scripted desktop serving now. */
let RECORD = "";
/** The scripted desktop serving now, and the address of this file's host. */
let serving: { close(): Promise<void> } | null = null;
let hostUrl = "";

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
  hostUrl = url;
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

/** The instance's desktop port served by the scripted desktop, signing in the given way. */
async function serve(
  kind: "account" | "password",
  account: { username: string; password: string } = DESKTOP_ACCOUNT,
): Promise<void> {
  await serving?.close();
  const gatewayPort = listInstances().find((row) => row.name === INSTANCE)?.gatewayPort;
  if (!gatewayPort) throw new Error(`instance ${INSTANCE} has no gateway port`);
  if (!scratch) {
    const made = mkdtempSync(join(tmpdir(), "clawtrate-e2e-desktop-input-"));
    scratch = made;
    cleanups.push(async () => rmSync(made, { recursive: true, force: true }));
  }
  RECORD = join(scratch, `${kind}.jsonl`);
  serving = await startScriptedDesktop({
    port: gatewayPort + DESKTOP_PORT_OFFSET,
    account,
    record: RECORD,
    kind,
  });
}
cleanups.push(async () => {
  await serving?.close();
  serving = null;
});

/** Host Desktop off again, as this run's other checks find it, and as the next check starts. */
async function hostDesktopOff(): Promise<void> {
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
}
cleanups.push(hostDesktopOff);

/** One press fills the window; Watching sends nothing, Take control a key and a click; Back. */
async function watchTakeAndReturn(page: Page): Promise<void> {
  const row = page.locator("#work-tabpanel-computer").getByTestId("desktop-row");
  const word = row.getByTestId("desktop-word");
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
  const take = full.getByRole("button", { name: "Take control" });
  await take.click();
  await expect(take).toHaveAttribute("aria-pressed", "true");
  await expect(take).toBeEnabled({ timeout: 15_000 });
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
  await expect(take).toBeEnabled({ timeout: 15_000 });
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
}

test("F-141, F-142: a computer that signs in with an Apple account is set up on the first press, watched, taken and given back", async ({
  page,
}) => {
  await serve("account");
  await adminPage(page);
  await showComputer(page);
  const row = page.locator("#work-tabpanel-computer").getByTestId("desktop-row");
  const word = row.getByTestId("desktop-word");
  await expect(word).toHaveText("Not set up", { timeout: 30_000 });

  // The first press switches Host Desktop on; the computer asks for its account once.
  await row.getByRole("button", { name: /not set up/ }).click();
  await expect(word).toHaveText("Needs its login", { timeout: 30_000 });
  const form = row.getByRole("form", { name: /^Sign in to / });
  await form.getByLabel(/^Account name on /).fill(DESKTOP_ACCOUNT.username);
  await form.getByLabel("Password").fill(DESKTOP_ACCOUNT.password);
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(word).toHaveText("Awake", { timeout: 30_000 });
  await expect(form).toHaveCount(0);
  const thumb = row.locator(".desktop-screen canvas");
  await expect.poll(() => thumb.evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(0);

  await watchTakeAndReturn(page);

  // Another bot, and back: the row is watched again, with its word.
  await page.getByTestId("bot").filter({ hasText: "Pip" }).first().click();
  await page.getByTestId("bot").filter({ hasText: "Otto" }).first().click();
  await showComputer(page);
  await expect(word).toHaveText("Awake", { timeout: 30_000 });
  await expect.poll(() => thumb.evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(0);
});

test("F-141, F-142: a computer that signs in with a VNC password asks for the password alone, and is watched and taken", async ({
  page,
}) => {
  // Another password than the account's the first check signed in with: that one is tried,
  // refused and forgotten, and the form asks for the password alone.
  const vnc = { username: "", password: ["vnc", "only"].join("-") };
  await hostDesktopOff();
  await serve("password", vnc);
  await page.goto(hostUrl);
  await showComputer(page);
  const row = page.locator("#work-tabpanel-computer").getByTestId("desktop-row");
  const word = row.getByTestId("desktop-word");
  await expect(word).toHaveText("Not set up", { timeout: 30_000 });
  await row.getByRole("button", { name: /not set up/ }).click();
  await expect(word).toHaveText("Needs its login", { timeout: 30_000 });
  const form = row.getByRole("form", { name: /^Sign in to / });
  await expect(form.getByLabel(/^Account name on /)).toHaveCount(0);
  const password = form.getByLabel("Password");
  await expect(password).toHaveAttribute("aria-invalid", "true");
  // A wrong password is refused too, and the form asks again.
  await password.fill("not-the-password");
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(word).toHaveText("Needs its login", { timeout: 30_000 });
  await expect(password).toHaveAttribute("aria-invalid", "true");
  await password.fill(vnc.password);
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(word).toHaveText("Awake", { timeout: 30_000 });
  await watchTakeAndReturn(page);
});
