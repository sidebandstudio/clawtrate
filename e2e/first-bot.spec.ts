// F-504: the preview host has a writable, admin connection before the walk.
// The gateway and the provider's sign-in page both belong to this test.
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  newRunId,
  ownIdentity,
  processIdentity,
  readMarker,
} from "../tools/dev-gateway/src/state-guard.ts";
import { callGateway, openInstance, restartGateway } from "../tools/dev-gateway/src/cli.ts";
import type { BridgeServerMessage } from "../packages/core/src/bridge.ts";
import { STARTER_BOTS } from "../packages/core/src/starter-bots.ts";
import type { ClawtrateState } from "../packages/core/src/types.ts";
import {
  devGateway,
  FORBIDDEN_PORTS,
  listInstances,
  resetInstance,
  startHost,
} from "./global-setup.ts";
import { cleanUp, saveRecord, TEMP_PREFIX, type RunRecord } from "./run-record.ts";

const RECORDS = join(import.meta.dirname, "../tools/dev-gateway/.run/e2e");

type FirstRun = {
  instance: string;
  dev: ReturnType<typeof openInstance>;
  provider: string;
  gatewayPid: number | null;
  dialog: Locator;
  /** The newest state the host sent. */
  latest: () => ClawtrateState | null;
};

/**
 * A fresh skip-auth gateway, the preview host paired to it with full control, and first setup's
 * "Connect an account" open on its provider tiles. `onState` sees every state the host sends.
 */
async function openFirstRun(
  page: Page,
  record: RunRecord,
  onState: (state: ClawtrateState) => void = () => {},
): Promise<FirstRun> {
  const instance = record.instances[0]!.name;
  process.stdout.write(
    devGateway(
      instance,
      "start",
      "--run-id",
      record.instances[0]!.runId,
      "--first-bot",
      "--with-plugin",
      "clawtrate-dev-signin",
    ),
  );
  const running = listInstances().find((row) => row.name === instance);
  expect(running?.gatewayRunning).toBe(true);
  const { providerPort, gatewayPort } = running!;
  for (const port of [providerPort, gatewayPort]) {
    if (port === null || FORBIDDEN_PORTS.includes(port)) throw new Error("Unsafe test port");
  }
  const dev = openInstance(instance);
  const roster = await callGateway<{ agents: { id: string }[] }>(dev, "agents.list", {});
  expect(roster.agents.map((agent) => agent.id)).toEqual(["main"]);
  const freshConfig = await callGateway<{
    path: string;
    config: { agents: { entries: { main: { agentDir?: string } } } };
  }>(dev, "config.get", {});
  expect(freshConfig.path).toBe(dev.configPath);
  expect(freshConfig.config.agents.entries.main.agentDir).toBe(
    join(dev.stateDir, "agents", "main", "agent"),
  );
  for (const scope of [{ agentId: "main" }, {}]) {
    const auth = await callGateway<{
      providers: { profiles: unknown[]; apiKey?: unknown }[];
      providerCapabilities: unknown[];
      unavailable?: unknown;
    }>(dev, "models.authStatus", { ...scope, refresh: true });
    expect(auth.unavailable).toBeUndefined();
    expect(auth.providers.flatMap((provider) => provider.profiles)).toEqual([]);
    expect(auth.providers.some((provider) => provider.apiKey !== undefined)).toBe(false);
    expect(auth.providerCapabilities.length).toBeGreaterThan(0);
  }
  let latest: ClawtrateState | null = null;
  // What the sheet decides from, written when it changes, so a failed run says where it stood.
  let said = "";
  const sayAccounts = (state: ClawtrateState) => {
    const { accounts, connection } = state;
    const line = JSON.stringify({
      connection: [
        connection.status,
        connection.connectedAt,
        connection.gatewayId !== null,
        connection.canAdmin,
      ],
      accounts: [
        accounts.status,
        accounts.modelsStatus,
        accounts.readOn?.connectedAt ?? null,
        accounts.readOn?.gatewayId !== null,
      ],
      rows: accounts.accounts.map((a) => [a.id, a.status, a.keptBy]),
      firstBotModels: accounts.firstBotModels ?? null,
      signIn: accounts.signIn?.stage ?? null,
      bots: state.bots.length,
    });
    if (line !== said) process.stdout.write(`first-run state ${line}\n`);
    said = line;
  };
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/bridge") return;
    socket.on("framereceived", ({ payload }) => {
      const message = JSON.parse(payload.toString()) as BridgeServerMessage;
      if (message.type !== "state") return;
      latest = message.state;
      sayAccounts(message.state);
      onState(message.state);
    });
  });

  record.hostPending = true;
  saveRecord(RECORDS, record);
  const started = startHost(instance, process.env.CLAWTRATE_E2E_STATIC!, record.dirs[0]!);
  const found = processIdentity(started.host.pid!);
  if (found.state !== "alive") {
    started.url.catch(() => {});
    started.gated.abort();
    throw new Error("Could not record the preview host");
  }
  record.host = { pid: started.host.pid!, identity: found.identity };
  delete record.hostPending;
  saveRecord(RECORDS, record);
  started.gated.release();

  await page.goto(await started.url);
  const approve = () =>
    expect.poll(() => devGateway(instance, "approve"), { timeout: 60_000 }).toMatch(/^Approved /m);
  await page.getByRole("button", { name: "Use the development gateway" }).click();
  await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
    timeout: 30_000,
  });
  await approve();
  await expect(page.getByTestId("bot")).toHaveCount(1, { timeout: 30_000 });
  // The web host has no secure credential storage. Grant the needed scopes before the walk.
  await hostCommand(page, { type: "requestAccess", tier: "admin" });
  await approve();

  const dialog = page.getByTestId("new-bot");
  await expect(dialog.getByRole("heading", { name: "Connect an account" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(dialog.getByRole("radio", { name: /^Let the gateway choose/ })).toHaveCount(0);
  return {
    instance,
    dev,
    provider: `http://127.0.0.1:${providerPort}`,
    gatewayPid: running!.gatewayPid,
    dialog,
    latest: () => latest,
  };
}

/**
 * One command to the preview host on a bridge socket of the test's own, answered before it
 * returns. A command the host refuses fails here, with the host's words; one it doesn't answer
 * within 15 seconds fails too, so a loop that sends it can't hang.
 */
function hostCommand(page: Page, command: Record<string, unknown>) {
  return page.evaluate(
    (command) =>
      new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(`ws://${location.host}/bridge`);
        const timer = setTimeout(() => {
          socket.close();
          reject(new Error(`The preview host didn't answer ${String(command.type)} in 15 s`));
        }, 15_000);
        socket.onmessage = (event) => {
          const message = JSON.parse(String(event.data)) as {
            type: string;
            id?: string;
            ok?: boolean;
            error?: string;
          };
          if (message.type === "hello")
            socket.send(JSON.stringify({ type: "command", id: "test", command }));
          else if (message.id === "test") {
            clearTimeout(timer);
            socket.close();
            if (message.ok === false)
              reject(
                new Error(`The preview host refused ${String(command.type)}: ${message.error}`),
              );
            else resolve();
          }
        };
        socket.onerror = () => {
          clearTimeout(timer);
          reject(new Error("Could not reach the preview host"));
        };
      }),
    command,
  );
}

/** A run record for one test: its instance, and the preview host's data folder. */
function newRecord(): RunRecord {
  const run = randomBytes(4).toString("hex");
  const record: RunRecord = {
    run,
    runner: { pid: process.pid, identity: ownIdentity() },
    instances: [{ name: `e2e-${run}-setup`, runId: newRunId() }],
    host: null,
    dirs: [mkdtempSync(join(tmpdir(), TEMP_PREFIX))],
  };
  saveRecord(RECORDS, record);
  return record;
}

/**
 * Keeps the gateway's log with a failed test's results. The clean-up that follows removes the
 * instance, and only its log says what the gateway did with a request the app saw no answer to.
 */
function keepGatewayLog(record: RunRecord, testInfo: TestInfo): void {
  try {
    const log = join(openInstance(record.instances[0]!.name).runDir, "gateway.log");
    copyFileSync(log, testInfo.outputPath("gateway.log"));
  } catch (error) {
    // The test's own failure is the news, so a log that could not be kept is only said.
    process.stdout.write(`the gateway's log was not kept: ${String(error)}\n`);
  }
}

/** Answer the scripted provider's device-code page for the code the sheet shows. */
async function answerCode(
  dialog: Locator,
  provider: string,
  outcome: "approve" | "refuse",
  account: string,
) {
  const code = dialog.locator(".b-code code");
  await expect(code).toBeVisible({ timeout: 30_000 });
  const response = await fetch(`${provider}/scripted/signin/answer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userCode: await code.textContent(), outcome, account }),
  });
  expect(response.ok).toBe(true);
}

async function chooseAcmeDeviceCode(dialog: Locator) {
  await dialog.getByRole("button", { name: "Show more" }).click();
  await dialog.getByRole("button", { name: /^Acme \(scripted\)/ }).click();
  await dialog.getByRole("button", { name: /^Acme \(scripted\)/ }).click();
}

/** Create the offered bot, send one message, and check which account answered it. */
async function createAndReply(page: Page, dialog: Locator, provider: string, account: string) {
  await dialog.getByRole("button", { name: "Create bot" }).click();
  const composer = page.getByTestId("composer-input");
  await expect(composer).toBeFocused({ timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Send a message to start" })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await composer.fill("Hello from my first conversation.");
  await composer.press("Enter");
  await expect(
    page
      .getByTestId("transcript")
      .getByText("This is the scripted development model.", { exact: false }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("turn-error")).toHaveCount(0);
  const receipt = (await (await fetch(`${provider}/scripted/requests`)).json()) as {
    requests: { account: string | null; model: string; session: string | null; status: number }[];
  };
  expect(receipt.requests).toContainEqual(
    expect.objectContaining({
      account,
      model: "dev-1",
      session: "agent:juniper:main",
      status: 200,
    }),
  );
}

/**
 * The gateway has said the sheet's sign-in is done (its credential is saved), or the account is
 * already read back: the stages can go by between two looks.
 */
async function signInDone(run: FirstRun) {
  await expect
    .poll(
      () => {
        const accounts = run.latest()?.accounts;
        return (
          /^(checking|connected|several|refreshed|unverified)$/.test(
            accounts?.signIn?.stage ?? "",
          ) || (accounts?.accounts.length ?? 0) > 0
        );
      },
      { timeout: 60_000 },
    )
    .toBe(true);
}

/**
 * Restart the gateway for real while the sheet watches, optionally saving an account by the
 * gateway's own command while it is down. The sheet shows its waiting line, the gateway comes back
 * as a new process, and the app reconnects as soon as it can, during the gateway's startup, as the
 * installed app does.
 *
 * The development host proves its gateway again before each attempt; while the gateway is stopped
 * that proof fails and ends the retries (GATEWAY_NOT_ALLOWED). An installed gateway has no such
 * proof and the app keeps retrying by itself. So, once the new gateway process is on record, the
 * host's own retry command, sent on a socket of the test's, stands in for those automatic attempts.
 * Nothing on the page is pressed: the sheet is modal, and the person in the packaged app pressed
 * nothing either.
 */
async function restartWhileOpen(run: FirstRun, page: Page, account?: string) {
  let restarted = false;
  // Only a connection made after the restart began counts: the last frame of the old one can
  // still say connected once the new process is on record.
  const before = run.latest()?.connection.connectedAt ?? null;
  const restarting = restartGateway(run.dev, account).finally(() => {
    restarted = true;
  });
  // Its own deadline, and stopped before the test's clean-up either way.
  const deadline = Date.now() + 120_000;
  let stopped = false;
  const reconnectEarly = async () => {
    while (!stopped) {
      if (Date.now() > deadline) throw new Error("never reconnected");
      const connection = run.latest()?.connection;
      const pid = readMarker(run.dev.stateDir)?.gatewayPid;
      const newProcess = pid !== undefined && pid !== run.gatewayPid;
      if (
        newProcess &&
        connection?.status === "connected" &&
        connection.connectedAt !== null &&
        connection.connectedAt !== before
      ) {
        process.stdout.write(
          `reconnected ${restarted ? "after" : "before"} the gateway admitted requests\n`,
        );
        return;
      }
      if (newProcess && connection?.error?.code === "GATEWAY_NOT_ALLOWED")
        await hostCommand(page, { type: "retry" });
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  };
  const reconnecting = reconnectEarly();
  try {
    await Promise.all([
      restarting,
      expect(
        run.dialog.getByText("Waiting for your gateway to reconnect.", { exact: false }),
      ).toBeVisible({ timeout: 60_000 }),
      reconnecting,
    ]);
  } finally {
    // Both settle before the clean-up: its reset waits for the lock the restart holds.
    stopped = true;
    await Promise.allSettled([reconnecting, restarting]);
  }
  const after = listInstances().find((row) => row.name === run.instance)?.gatewayPid;
  expect(after).not.toBeNull();
  expect(after).not.toBe(run.gatewayPid);
  await expect(page.getByTestId("bot")).toHaveCount(1);
}

test("F-504: a gateway nobody has used goes from connected to a bot's first answer", async ({
  page,
}, testInfo) => {
  test.setTimeout(420_000);
  const record = newRecord();
  try {
    let measuring = false;
    let disconnectedAt: number | null = null;
    let disconnectedMs = 0;
    let disconnects = 0;
    let firstAccounts: { shared: boolean; count: number } | null = null;
    const run = await openFirstRun(page, record, (state) => {
      const accounts = state.accounts;
      if (accounts.status === "ready" && accounts.modelsStatus === "ready")
        firstAccounts ??= { shared: accounts.mainShared, count: accounts.accounts.length };
      if (!measuring) return;
      if (state.connection.status !== "connected" && disconnectedAt === null) {
        disconnects += 1;
        disconnectedAt = Date.now();
      } else if (state.connection.status === "connected" && disconnectedAt !== null) {
        disconnectedMs += Date.now() - disconnectedAt;
        disconnectedAt = null;
      }
    });
    const { dev, dialog, provider, instance } = run;
    const mainDir = join(dev.stateDir, "agents", "main", "agent");
    expect(firstAccounts).toEqual({ shared: true, count: 0 });
    await chooseAcmeDeviceCode(dialog);

    await answerCode(dialog, provider, "refuse", "first");
    await expect(dialog.getByText("Couldn't connect", { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await dialog.getByRole("button", { name: "Try again", exact: true }).click();
    const configBefore = readFileSync(dev.configPath, "utf8");
    const stores = [
      join(mainDir, "auth-profiles.json"),
      join(mainDir, "openclaw-agent.sqlite"),
      join(mainDir, "openclaw-agent.sqlite-wal"),
      join(dev.stateDir, "state", "openclaw.sqlite"),
      join(dev.stateDir, "state", "openclaw.sqlite-wal"),
    ];
    const storeTimes = () =>
      stores.map((file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs);
    const storeBefore = storeTimes();
    const logPath = join(dev.runDir, "gateway.log");
    const logBefore = readFileSync(logPath, "utf8").length;
    const approvedAt = Date.now();
    measuring = true;
    await answerCode(dialog, provider, "approve", "first");

    await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible({
      timeout: 45_000,
    });
    await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Juniper");
    await expect(dialog.getByText("Uses Acme.")).toBeVisible();
    measuring = false;
    const reloadLog = readFileSync(logPath, "utf8").slice(logBefore);
    const storeAfter = storeTimes();
    process.stdout.write(
      `Sign-in measurement ${JSON.stringify({
        accountStoreChanges: stores
          .filter((_, i) => storeBefore[i] !== storeAfter[i])
          .map((file) => file.slice(dev.stateDir.length + 1)),
        configChanged: readFileSync(dev.configPath, "utf8") !== configBefore,
        hotReload: reloadLog.includes("config hot reload applied"),
        dynamicConfig: reloadLog.includes("config change applied (dynamic reads"),
        gatewayPidChanged:
          listInstances().find((row) => row.name === instance)?.gatewayPid !== run.gatewayPid,
        disconnects,
        disconnectedMs,
        approvalToCreateMs: Date.now() - approvedAt,
      })}\n`,
    );
    await createAndReply(page, dialog, provider, "acme:first");
  } catch (error) {
    keepGatewayLog(record, testInfo);
    throw error;
  } finally {
    expect(cleanUp(RECORDS, record, resetInstance)).toEqual([]);
  }
});

test("F-504: an account saved on the gateway while first setup is open moves it on after a real restart", async ({
  page,
}, testInfo) => {
  test.setTimeout(480_000);
  const record = newRecord();
  try {
    const run = await openFirstRun(page, record);
    const { dialog, provider } = run;
    await expect(dialog.getByRole("button", { name: "Show more" })).toBeVisible();
    // The gateway's own command saves a named account in the shared store while it is down.
    await restartWhileOpen(run, page, "acme:work");
    // Moves on by itself: never back to the provider tiles with a usable account present.
    await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible({
      timeout: 45_000,
    });
    await expect(dialog.getByRole("button", { name: "Show more" })).toHaveCount(0);
    // A gateway still starting may take a while to answer the account read.
    await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled({
      timeout: 45_000,
    });
    await createAndReply(page, dialog, provider, "acme:work");
  } catch (error) {
    keepGatewayLog(record, testInfo);
    throw error;
  } finally {
    expect(cleanUp(RECORDS, record, resetInstance)).toEqual([]);
  }
});

test("F-504: first setup reaches its bot when the gateway restarts right after a device-code sign-in", async ({
  page,
}, testInfo) => {
  test.setTimeout(480_000);
  const record = newRecord();
  try {
    const run = await openFirstRun(page, record);
    const { dialog, provider } = run;
    await chooseAcmeDeviceCode(dialog);
    await answerCode(dialog, provider, "approve", "first");
    // Right after the gateway finishes the sign-in, before or while the sheet reads it back.
    await signInDone(run);
    await restartWhileOpen(run, page);
    await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible({
      timeout: 45_000,
    });
    // A gateway still starting may take a while to answer the account read.
    await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled({
      timeout: 45_000,
    });
    await createAndReply(page, dialog, provider, "acme:first");
  } catch (error) {
    keepGatewayLog(record, testInfo);
    throw error;
  } finally {
    expect(cleanUp(RECORDS, record, resetInstance)).toEqual([]);
  }
});

test("F-504: first setup reaches its bot when the gateway restarts right after an API key is saved", async ({
  page,
}, testInfo) => {
  test.setTimeout(480_000);
  const record = newRecord();
  try {
    const run = await openFirstRun(page, record);
    const { dialog, provider } = run;
    await dialog.locator("details.b-disclosure summary").click();
    await dialog.getByRole("combobox", { name: "Provider" }).selectOption("acme");
    await dialog.getByTestId("api-key").fill("clawtrate-dev-key.acme.typed");
    await dialog.getByRole("button", { name: "Save key" }).click();
    await expect(dialog.getByTestId("api-key")).toHaveCount(0, { timeout: 30_000 });
    await signInDone(run);
    await restartWhileOpen(run, page);
    await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible({
      timeout: 45_000,
    });
    // A gateway still starting may take a while to answer the account read.
    await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled({
      timeout: 45_000,
    });
    await createAndReply(page, dialog, provider, "acme:typed");
  } catch (error) {
    keepGatewayLog(record, testInfo);
    throw error;
  } finally {
    expect(cleanUp(RECORDS, record, resetInstance)).toEqual([]);
  }
});

test("F-676: first setup with two starter bots ends with three bots, each starter's job saved and nothing run", async ({
  page,
}, testInfo) => {
  test.setTimeout(420_000);
  const record = newRecord();
  try {
    const run = await openFirstRun(page, record);
    const { dev, dialog, provider } = run;
    await chooseAcmeDeviceCode(dialog);
    await answerCode(dialog, provider, "approve", "first");
    await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible({
      timeout: 45_000,
    });
    const starters = dialog.getByRole("group", { name: "Add starter bots too" });
    await starters.getByRole("checkbox", { name: /^Sol/ }).check();
    await starters.getByRole("checkbox", { name: /^Keeper/ }).check();
    await dialog.getByRole("button", { name: "Create 3 bots" }).click();
    await expect(page.getByTestId("composer-input")).toBeFocused({ timeout: 120_000 });
    await expect(dialog).toHaveCount(0);

    const roster = await callGateway<{ agents: { id: string; name?: string }[] }>(
      dev,
      "agents.list",
      {},
    );
    const idOf = (name: string) => roster.agents.find((agent) => agent.name === name)?.id;
    expect(roster.agents.map((agent) => agent.name ?? agent.id).sort()).toEqual(
      expect.arrayContaining(["Juniper", "Keeper", "Sol"]),
    );
    expect(roster.agents.filter((agent) => agent.id !== "main")).toHaveLength(3);
    const requests = (
      (await (await fetch(`${provider}/scripted/requests`)).json()) as {
        requests: { session: string | null }[];
      }
    ).requests;
    for (const starter of STARTER_BOTS.filter((each) => ["sol", "keeper"].includes(each.id))) {
      const id = idOf(starter.name);
      expect(id).toBeTruthy();
      const agents = await callGateway<{ file: { content: string } }>(dev, "agents.files.get", {
        agentId: id,
        name: "AGENTS.md",
      });
      expect(agents.file.content).toContain(`# Agent purpose\n\n${starter.job}\n`);
      // No first message: the model was never asked anything in the starter's conversation.
      const history = await callGateway<{ messages: unknown[] }>(dev, "chat.history", {
        sessionKey: `agent:${id}:main`,
        limit: 50,
      });
      expect(history.messages).toEqual([]);
      expect(requests.filter((each) => each.session === `agent:${id}:main`)).toEqual([]);
    }
    // Its job read back from the gateway is the starter's, so its empty conversation says what to ask.
    await page.getByTestId("bot").filter({ hasText: "Keeper" }).first().click();
    await expect(
      page.getByText("Ask Keeper about its machine’s disks, logs and backups.", { exact: true }),
    ).toBeVisible({ timeout: 30_000 });
  } catch (error) {
    keepGatewayLog(record, testInfo);
    throw error;
  } finally {
    expect(cleanUp(RECORDS, record, resetInstance)).toEqual([]);
  }
});
