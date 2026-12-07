// `pnpm scenarios`: the scenario check on an instance of its own.
//
// It starts an unseeded instance named like an end-to-end run's, `e2e-<run>`,
// and records it in the same run records as `pnpm e2e` before starting it, so
// a run killed outright is cleaned up by the next `pnpm e2e` or `pnpm
// scenarios` in this checkout. It never uses the default instance or its ports.
// Afterwards it resets exactly that instance, also on Ctrl-C or SIGTERM.
//
// The instance has the scripted provider accounts and the development
// sign-in plugin, so the account checks (account-checks.ts) run after the
// scenario checks, with an admin client and a read-only one of their own.
// The guide checks (guide-checks.ts) follow with the same admin client.
// Then the computer checks (computer-checks.ts) run on a second instance,
// `e2e-<run>-computer`, started with `--with-plugin clawtrate-computer`,
// whose bots Marlow and Pip have browsers of their own; and the rules checks
// (rules-checks.ts) on a third, `e2e-<run>-rules`, started with
// `--with-plugin clawtrate-tool-rules`; the image check on a fourth,
// `e2e-<run>-images`, started with `--with-images` (with the message tool and the T3 Code
// stand-in, whose checks run there too); and the bots checks
// (bots-checks.ts) on a fifth, `e2e-<run>-bots`, started with
// `--with-plugin clawtrate-bots`; and the computer node's check
// (e2e-packaged/computer/check.ts), whose hands are a double that captures and
// posts nothing, on a sixth, `e2e-<run>-node`, started with `--with-computer`.
// Each is recorded and reset the same way.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  browserPorts,
  instancePorts,
  lockMode,
  lockOrder,
  readDevConnection,
  openInstance,
  openOperator,
  orderBesideGateway,
} from "../tools/dev-gateway/src/cli.ts";
import { ACCOUNT_CLIENTS, runAccountChecks } from "../tools/dev-gateway/src/account-checks.ts";
import { runGuideChecks } from "../tools/dev-gateway/src/guide-checks.ts";
import { runPairingChecks } from "../tools/dev-gateway/src/pairing-checks.ts";
import { FULL_SCOPES } from "../packages/core/src/scopes.ts";
import {
  COMPUTER_CLIENTS,
  runComputerChecks,
  type ComputerClient,
} from "../tools/dev-gateway/src/computer-checks.ts";
import { loadDevPlugin } from "../tools/dev-gateway/src/dev-plugins.ts";
import {
  RULES_CLIENTS,
  runRulesChecks,
  type RulesClient,
} from "../tools/dev-gateway/src/rules-checks.ts";
import { PLUGIN_RULE } from "../tools/dev-gateway/src/cli.ts";
import {
  BOTS_CLIENTS,
  runBotsChecks,
  type BotsClient,
} from "../tools/dev-gateway/src/bots-checks.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import {
  openCheckClients,
  FAMILY_ROWS,
  IMAGE_CHECK,
  SEND_KEYED_CHECK,
  SEND_PICTURE_CHECK,
  T3_CODE_CHECKS,
  ownerAgent,
  runScenarioChecks,
  SEQ_GAP_NOTES,
  UNDECLARED_FIELDS,
} from "../tools/dev-gateway/src/scenario-check.ts";
import { newRunId, ownIdentity } from "../tools/dev-gateway/src/state-guard.ts";
import { FORBIDDEN_PORTS, devGateway, listInstances } from "./global-setup.ts";
import { cleanUp, recoverDeadRuns, saveRecord, type RunRecord } from "./run-record.ts";

const ROOT = join(import.meta.dirname, "..");
/** The checks that need the image instance, which offers the image and message tools. */
const MESSAGE_TOOL_CHECKS = [IMAGE_CHECK, SEND_PICTURE_CHECK, SEND_KEYED_CHECK];
const CLI = join(ROOT, "tools/dev-gateway/src/cli.ts");
const RECORDS = join(ROOT, "tools/dev-gateway/.run/e2e");
const reset = (name: string, runId: string) => void devGateway(name, "reset", "--run-id", runId);

async function main(): Promise<number> {
  recoverDeadRuns(RECORDS, reset);
  const run = randomBytes(4).toString("hex");
  const name = `e2e-${run}`;
  const runId = newRunId();
  const computerName = `${name}-computer`;
  const computerRunId = newRunId();
  const rulesName = `${name}-rules`;
  const rulesRunId = newRunId();
  const imagesName = `${name}-images`;
  const imagesRunId = newRunId();
  const botsName = `${name}-bots`;
  const botsRunId = newRunId();
  const nodeName = `${name}-node`;
  const nodeRunId = newRunId();
  const self = ownIdentity();
  const record: RunRecord = {
    run,
    runner: { pid: process.pid, identity: self },
    instances: [
      { name, runId },
      { name: computerName, runId: computerRunId },
      { name: rulesName, runId: rulesRunId },
      { name: imagesName, runId: imagesRunId },
      { name: botsName, runId: botsRunId },
      { name: nodeName, runId: nodeRunId },
    ],
    host: null,
    dirs: [],
  };
  saveRecord(RECORDS, record);
  let cleaned = false;
  const cleanUpOnce = () => {
    if (cleaned) return [];
    cleaned = true;
    return cleanUp(RECORDS, record, reset);
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      const problems = cleanUpOnce();
      if (problems.length > 0) console.error(problems.join("\n"));
      process.exit(signal === "SIGINT" ? 130 : 143);
    });
  }
  const startInstance = (instance: string, id: string, extra: string[] = []) =>
    new Promise<void>((resolve, reject) => {
      const env = { ...process.env };
      delete env.CLAWTRATE_DEV_INSTANCE;
      const child = spawn(
        process.execPath,
        [CLI, "start", "--no-seed", "--run-id", id, "--instance", instance, ...extra],
        { cwd: ROOT, env, stdio: ["ignore", "inherit", "inherit"] },
      );
      child.once("error", reject);
      child.once("exit", (code) =>
        code === 0 ? resolve() : reject(new Error(`start failed (${code})`)),
      );
    });
  try {
    console.log(`Starting instance ${name} for the scenario check`);
    await startInstance(name, runId, ["--with-accounts", "--with-plugin", "clawtrate-dev-signin"]);
    const mine = listInstances().find((row) => row.name === name);
    for (const port of [mine?.gatewayPort, mine?.providerPort]) {
      if (port === null || port === undefined || FORBIDDEN_PORTS.includes(port)) {
        throw new Error(`instance ${name} is on port ${port}, which the check never uses`);
      }
    }
    const inst = openInstance(name);
    // What a pending request's id binds, and who may decide it (pairing-checks.ts).
    const pairingFailed = await pairingChecks(inst);
    if (PAIRING_ONLY) return pairingFailed === 0 ? 0 : 1;
    const providerUrl = `http://127.0.0.1:${instancePorts(inst).providerPort}`;
    const clients = await openCheckClients((label, scopes, caps) =>
      openOperator(inst, label, scopes, caps),
    );
    let scenariosFailed = 0;
    try {
      const { passed, failed, notes } = await runScenarioChecks(clients, {
        ownerAgent: (botId, key, message) => ownerAgent(inst, botId, key, message),
        providerUrl,
        only: (check) =>
          !MESSAGE_TOOL_CHECKS.includes(check.name) && !T3_CODE_CHECKS.includes(check.name),
        gatewayLog: join(inst.runDir, "gateway.log"),
      });
      for (const row of FAMILY_ROWS) console.log(`family ${JSON.stringify(row)}`);
      for (const note of notes) console.log(`note  ${note}`);
      for (const [kind, fields] of [...UNDECLARED_FIELDS].sort()) {
        console.log(
          `note  ${kind} carries fields its schema does not declare: ${[...fields].sort().join(", ")}`,
        );
      }
      if (SEQ_GAP_NOTES.size > 0) {
        console.log(
          `note  agent error "seq gap", without the seq its schema requires, came for ${SEQ_GAP_NOTES.size} run(s) the gateway ran from its queue`,
        );
      }
      console.log(`${passed} of ${passed + failed} scenario checks passed`);
      scenariosFailed = failed;
    } finally {
      for (const op of Object.values(clients)) await op.close();
    }
    const admin = await openOperator(
      inst,
      "Clawtrate account check (admin)",
      [...ACCOUNT_CLIENTS.admin.scopes],
      [...ACCOUNT_CLIENTS.admin.caps],
    );
    const reader = await openOperator(
      inst,
      "Clawtrate account check (reader)",
      [...ACCOUNT_CLIENTS.reader.scopes],
      [...ACCOUNT_CLIENTS.reader.caps],
    );
    let accountsFailed = 0;
    let guidesFailed = 0;
    try {
      const mode = await lockMode(inst);
      console.log(
        `Account checks: lock and unlock ${mode === "live" ? "run the command beside the running gateway" : "stop the gateway, run the command and start it again"}`,
      );
      const accounts = await runAccountChecks(
        {
          admin,
          reader,
          providerUrl,
          stateDir: inst.stateDir,
          lock: (bot, provider, profileId) => lockOrder(inst, { bot, provider, profileId }),
          lockMode: mode,
          orderBeside: (bot, provider, profileId) =>
            orderBesideGateway(inst, { bot, provider, profileId }),
        },
        { gatewayLog: join(inst.runDir, "gateway.log") },
      );
      for (const note of accounts.notes) console.log(`note  ${note}`);
      for (const line of accounts.differences) console.log(`differs from the design  ${line}`);
      console.log(
        `${accounts.passed} of ${accounts.passed + accounts.failed} account checks passed`,
      );
      accountsFailed = accounts.failed;
      // Clawtrate's guides in a bot's AGENTS.md (guide-checks.ts), with the same admin client.
      const guides = await runGuideChecks({ admin, providerUrl });
      console.log(`${guides.passed} of ${guides.passed + guides.failed} guide checks passed`);
      guidesFailed = guides.failed;
    } finally {
      await admin.close();
      await reader.close();
    }
    const computer = await computerChecks(computerName, computerRunId, startInstance);
    const rules = await rulesChecks(rulesName, rulesRunId, startInstance);
    const images = await imageChecks(imagesName, imagesRunId, startInstance);
    const bots = await botsChecks(botsName, botsRunId, startInstance);
    const node = await nodeCheck(nodeName, nodeRunId, startInstance);
    return [
      pairingFailed,
      scenariosFailed,
      accountsFailed,
      guidesFailed,
      computer,
      rules,
      images,
      bots,
      node,
    ].every((n) => n === 0)
      ? 0
      : 1;
  } finally {
    const problems = cleanUpOnce();
    if (problems.length > 0) {
      console.error(problems.join("\n"));
      process.exitCode = 1;
    }
  }
}

/** `pnpm scenarios --pairing`: the pairing checks alone, on the first instance. */
const PAIRING_ONLY = process.argv.includes("--pairing");

/** The pairing checks, with an approver holding Clawtrate's six; how many failed. */
async function pairingChecks(inst: ReturnType<typeof openInstance>): Promise<number> {
  const connection = readDevConnection(inst.connectionFile);
  if (!connection) throw new Error("the instance has no connection file");
  const open = (label: string, scopes: string[]) => openOperator(inst, label, scopes, []);
  const admin = await open("Clawtrate pairing check (admin)", [...FULL_SCOPES]);
  try {
    const { passed, failed } = await runPairingChecks({
      admin,
      open,
      url: connection.url,
      token: connection.token,
    });
    console.log(
      `${passed} of ${passed + failed} pairing checks passed on OpenClaw ${admin.serverVersion}`,
    );
    return failed;
  } finally {
    await admin.close();
  }
}

/** Start the computer instance, run the computer checks on it, and return how many failed. */
async function computerChecks(
  name: string,
  runId: string,
  startInstance: (instance: string, id: string, extra: string[]) => Promise<void>,
): Promise<number> {
  const declaration = loadDevPlugin("clawtrate-computer", ROOT, PLUGIN_RULE).botBrowsers;
  if (!declaration) throw new Error("clawtrate-computer declares no bot browsers");
  console.log(`Starting instance ${name} for the computer checks`);
  await startInstance(name, runId, ["--with-plugin", "clawtrate-computer"]);
  const inst = openInstance(name);
  const ports = instancePorts(inst);
  const { pagesPort, botCdpPorts } = browserPorts(ports, declaration.bots);
  for (const port of [ports.gatewayPort, ports.providerPort, pagesPort, ...botCdpPorts]) {
    if (FORBIDDEN_PORTS.includes(port)) {
      throw new Error(`instance ${name} is on port ${port}, which the check never uses`);
    }
  }
  const clients: Partial<Record<ComputerClient, OperatorSession>> = {};
  try {
    for (const [client, { scopes, caps }] of Object.entries(COMPUTER_CLIENTS)) {
      clients[client as ComputerClient] = await openOperator(
        inst,
        `Clawtrate computer check (${client})`,
        [...scopes],
        [...caps],
      );
    }
    // Pip acts first; Marlow is the second bot whose browser Pip's session must not see.
    const order = ["pip", "marlow"].filter((bot) => declaration.bots.includes(bot));
    const { passed, failed } = await runComputerChecks({
      clients: clients as Record<ComputerClient, OperatorSession>,
      openExtra: (label) =>
        openOperator(inst, label, ["operator.read", "operator.write"], ["tool-events"]),
      gatewayPort: ports.gatewayPort,
      stateDir: inst.stateDir,
      pagesOrigin: `http://127.0.0.1:${pagesPort}`,
      bots: order.map((id) => ({ id, cdpPort: botCdpPorts[declaration.bots.indexOf(id)]! })),
      renewTimeoutMs: declaration.renewTimeoutMs,
      drainTimeoutMs: declaration.drainTimeoutMs,
    });
    console.log(`${passed} of ${passed + failed} computer checks passed`);
    return failed;
  } finally {
    for (const op of Object.values(clients)) await op.close();
  }
}

/** Start the instance with the stand-in image provider, run the image check on it, and return how many failed. */
async function imageChecks(
  name: string,
  runId: string,
  startInstance: (instance: string, id: string, extra: string[]) => Promise<void>,
): Promise<number> {
  console.log(`Starting instance ${name} for the image checks`);
  await startInstance(name, runId, ["--with-images", "--with-message-tool", "--with-t3-code"]);
  const inst = openInstance(name);
  const ports = instancePorts(inst);
  for (const port of [ports.gatewayPort, ports.providerPort]) {
    if (FORBIDDEN_PORTS.includes(port)) {
      throw new Error(`instance ${name} is on port ${port}, which the check never uses`);
    }
  }
  const clients = await openCheckClients((label, scopes, caps) =>
    openOperator(inst, label, scopes, caps),
  );
  try {
    const { passed, failed } = await runScenarioChecks(clients, {
      only: (check) =>
        MESSAGE_TOOL_CHECKS.includes(check.name) || T3_CODE_CHECKS.includes(check.name),
      images: true,
      messageTool: true,
      t3Code: true,
      gatewayLog: join(inst.runDir, "gateway.log"),
    });
    console.log(`${passed} of ${passed + failed} image checks passed`);
    return failed;
  } finally {
    for (const op of Object.values(clients)) await op.close();
  }
}

/** Start the rules instance, run the rules checks on it, and return how many failed. */
async function rulesChecks(
  name: string,
  runId: string,
  startInstance: (instance: string, id: string, extra: string[]) => Promise<void>,
): Promise<number> {
  console.log(`Starting instance ${name} for the rules checks`);
  await startInstance(name, runId, ["--with-plugin", "clawtrate-tool-rules"]);
  const inst = openInstance(name);
  const ports = instancePorts(inst);
  for (const port of [ports.gatewayPort, ports.providerPort]) {
    if (FORBIDDEN_PORTS.includes(port)) {
      throw new Error(`instance ${name} is on port ${port}, which the check never uses`);
    }
  }
  const clients: Partial<Record<RulesClient, OperatorSession>> = {};
  try {
    for (const [client, { scopes, caps }] of Object.entries(RULES_CLIENTS)) {
      clients[client as RulesClient] = await openOperator(
        inst,
        `Clawtrate rules check (${client})`,
        [...scopes],
        [...caps],
      );
    }
    const { passed, failed } = await runRulesChecks({
      clients: clients as Record<RulesClient, OperatorSession>,
      gatewayLog: join(inst.runDir, "gateway.log"),
      stateDir: inst.stateDir,
    });
    console.log(`${passed} of ${passed + failed} rules checks passed`);
    return failed;
  } finally {
    for (const op of Object.values(clients)) await op.close();
  }
}

/** Start the bots instance, run the bots checks on it, and return how many failed. */
async function botsChecks(
  name: string,
  runId: string,
  startInstance: (instance: string, id: string, extra: string[]) => Promise<void>,
): Promise<number> {
  console.log(`Starting instance ${name} for the bots checks`);
  await startInstance(name, runId, ["--with-plugin", "clawtrate-bots"]);
  const inst = openInstance(name);
  const ports = instancePorts(inst);
  for (const port of [ports.gatewayPort, ports.providerPort]) {
    if (FORBIDDEN_PORTS.includes(port)) {
      throw new Error(`instance ${name} is on port ${port}, which the check never uses`);
    }
  }
  const clients: Partial<Record<BotsClient, OperatorSession>> = {};
  try {
    for (const [client, { scopes, caps }] of Object.entries(BOTS_CLIENTS)) {
      clients[client as BotsClient] = await openOperator(
        inst,
        `Clawtrate bots check (${client})`,
        [...scopes],
        [...caps],
      );
    }
    const { passed, failed } = await runBotsChecks({
      clients: clients as Record<BotsClient, OperatorSession>,
      cli: (args) => inst.runner.run(args),
      stateDir: inst.stateDir,
    });
    console.log(`${passed} of ${passed + failed} bots checks passed`);
    return failed;
  } finally {
    for (const op of Object.values(clients)) await op.close();
  }
}

/** Start the node instance, run the computer node's check on it with a double for its hands, and return 1 if it failed. */
async function nodeCheck(
  name: string,
  runId: string,
  startInstance: (instance: string, id: string, extra: string[]) => Promise<void>,
): Promise<number> {
  console.log(`Starting instance ${name} for the computer node's check`);
  await startInstance(name, runId, ["--with-computer"]);
  const ports = instancePorts(openInstance(name));
  for (const port of [ports.gatewayPort, ports.providerPort]) {
    if (FORBIDDEN_PORTS.includes(port)) {
      throw new Error(`instance ${name} is on port ${port}, which the check never uses`);
    }
  }
  const env = { ...process.env };
  delete env.CLAWTRATE_DEV_INSTANCE;
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [join(ROOT, "e2e-packaged/computer/check.ts"), "--instance", name, "--hands", "double"],
      { cwd: ROOT, env, stdio: ["ignore", "inherit", "inherit"] },
    );
    child.once("error", reject);
    child.once("exit", resolve);
  });
  return code === 0 ? 0 : 1;
}

main().then(
  (code) => {
    process.exitCode ||= code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  },
);
