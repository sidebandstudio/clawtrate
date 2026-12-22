// One case of the Windows upgrade trial (.github/workflows/windows-beta-trial.yml). Run only on a
// disposable GitHub-hosted Windows runner: it writes the hosts file and the machine's trusted
// roots, serves HTTPS on port 443, installs real installers and lets the app replace itself.
//
//   node e2e-packaged/windows-beta/trial.ts --case <case> --inputs <dir> --out <dir>
//
// <dir> holds `candidate.exe`, `predecessor.exe`, `builds.json` (their versions) and the signed
// staging feeds `<name>.json` and `<name>.json.sig` (apps/desktop/packaging/windows-trial.ts).
//
// The app is the real public build: it gets no key, no address and no switch from the trial. On
// this runner the Windows Beta feed's host name leads, through the hosts file, to a local server
// whose certificate comes from a throwaway root the trial puts in the machine's trusted roots. The
// app's own feed address and release keys do the rest. The app is started with a data folder of
// the trial's own and a debugging port, so its engine runs the scripted agent: no agent program
// runs. The case:
//
// - `idle-upgrade` and `busy-upgrade`: the predecessor, with a bot, its main task and a second task
//   with history, is offered the candidate, downloads it and restarts into it, idle or with a run
//   going. Then the candidate must run from the same place, on Beta with its engine at the same
//   version, with the same data folder, bot, tasks, messages and the run's final state.
// - `changed-installer-refused`, `bad-signature-refused`: the predecessor is offered the candidate
//   with other installer bytes, or with feed bytes its signature does not cover, and must refuse
//   before anything installs. `older-version-refused`: the candidate, installed, is offered the
//   predecessor and must offer nothing. Each then still runs as it was, with its data, and answers.
//
// It writes <out>/<case>.json; `outcome` is `passed` or `failed`. It exits 1 for `failed`.

import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { chromium, type Browser, type Page as PlaywrightPage } from "@playwright/test";
import { WINDOWS_BETA_FEED_URL } from "../../apps/desktop/packaging/windows-feed.ts";
import { stagingAddress, type StagingFeed } from "../../apps/desktop/packaging/windows-trial.ts";
import {
  facts,
  install,
  installation,
  launch,
  powershell,
  powershellAsync,
  stop,
  until,
  UPDATES,
  updates,
  type Running,
  type UpdateSnapshot,
} from "./app.ts";

export const CASES = [
  "idle-upgrade",
  "busy-upgrade",
  "changed-installer-refused",
  "bad-signature-refused",
  "older-version-refused",
] as const;
type Case = (typeof CASES)[number];

const { values } = parseArgs({
  options: { case: { type: "string" }, inputs: { type: "string" }, out: { type: "string" } },
});
const name = values.case as Case;
if (!CASES.includes(name) || !values.inputs || !values.out)
  throw new Error(`--case (${CASES.join(", ")}), --inputs and --out are required`);
const inputs = values.inputs;
const out = values.out;
mkdirSync(out, { recursive: true });
const builds = JSON.parse(readFileSync(join(inputs, "builds.json"), "utf8")) as {
  candidate: string;
  predecessor: string;
};
const FEED = new URL(WINDOWS_BETA_FEED_URL);
const BOT = "Fern";
const HELLO = "Hello from the scripted bot.";

const result: Record<string, unknown> & { steps: string[]; checks: Record<string, unknown> } = {
  case: name,
  candidate: builds.candidate,
  predecessor: builds.predecessor,
  startedAt: new Date().toISOString(),
  steps: [],
  checks: {},
};
const save = () => writeFileSync(join(out, `${name}.json`), JSON.stringify(result, null, 2) + "\n");
const log = (line: string) => {
  console.log(`[${new Date().toISOString()}] ${line}`);
  result.steps.push(line);
  save();
};
/** Records a check; a false one fails the case at the end, not at once, so the rest is recorded. */
const failures: string[] = [];
function check(what: string, ok: boolean, seen?: unknown) {
  result.checks[what] = seen === undefined ? ok : { ok, seen };
  if (!ok) failures.push(what);
  log(`${ok ? "ok" : "FAILED"}: ${what}${seen === undefined ? "" : ` (${JSON.stringify(seen)})`}`);
}

// --- The staging server, reached by the feed's own host name and trusted through the machine. ---

const routes = new Map<string, Buffer>();
const requests: string[] = [];

/** A throwaway root in the machine's trusted roots, and a certificate it signed for the feed's host. */
function certificate(): { pfx: Buffer; passphrase: string } {
  const pfx = join(out, "server.pfx");
  const passphrase = "trial";
  powershell(`
$ErrorActionPreference = 'Stop'
$root = New-SelfSignedCertificate -Type Custom -Subject 'CN=Clawtrate upgrade trial root (throwaway)' \`
  -KeyUsage CertSign, CRLSign, DigitalSignature -KeyUsageProperty Sign -KeyAlgorithm RSA -KeyLength 2048 \`
  -Extension @([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($true, $true, 0, $true)) \`
  -NotAfter (Get-Date).AddDays(1) \`
  -CertStoreLocation Cert:\\LocalMachine\\My -KeyExportPolicy Exportable
$leaf = New-SelfSignedCertificate -Type SSLServerAuthentication -DnsName '${FEED.hostname}' -Signer $root \`
  -KeyAlgorithm RSA -KeyLength 2048 -NotAfter (Get-Date).AddDays(1) -CertStoreLocation Cert:\\LocalMachine\\My \`
  -KeyExportPolicy Exportable
Export-Certificate -Cert $root -FilePath '${join(out, "root.cer")}' | Out-Null
Import-Certificate -FilePath '${join(out, "root.cer")}' -CertStoreLocation Cert:\\LocalMachine\\Root | Out-Null
$secret = ConvertTo-SecureString -String '${passphrase}' -Force -AsPlainText
Export-PfxCertificate -Cert $leaf -FilePath '${pfx}' -Password $secret -CryptoAlgorithmOption AES256_SHA256 | Out-Null
`);
  return { pfx: readFileSync(pfx), passphrase };
}

async function stage(): Promise<Server> {
  const server = createServer(certificate(), (request, response) => {
    const path = new URL(request.url ?? "/", FEED.origin).pathname;
    requests.push(path);
    const body = routes.get(path);
    if (!body) return response.writeHead(404).end();
    response.writeHead(200, { "content-length": body.length });
    response.end(body);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(443, "127.0.0.1", resolve);
  });
  appendFileSync(
    "C:\\Windows\\System32\\drivers\\etc\\hosts",
    `\r\n127.0.0.1 ${FEED.hostname}\r\n`,
  );
  spawnSync("ipconfig.exe", ["/flushdns"], { stdio: "ignore" });
  // The system's own client, as the system resolves and trusts: the server must answer it.
  routes.set("/windows-trial/ready", Buffer.from("ready"));
  // Not `powershell`: that blocks this process, and so the server it asks.
  const ready = await powershellAsync(
    // Windows PowerShell may start at TLS 1.0, which the server does not speak.
    `[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
(Invoke-WebRequest -UseBasicParsing -Uri 'https://${FEED.hostname}/windows-trial/ready').StatusCode`,
  );
  check(
    "the feed's host name reaches the staging server through the system's trust",
    ready === "200" && requests.includes("/windows-trial/ready"),
    { status: ready, requests: [...requests] },
  );
  requests.length = 0;
  return server;
}

const file = (path: string) => readFileSync(join(inputs, path));
const feed = (feedName: StagingFeed) => ({
  feed: file(`${feedName}.json`),
  signature: file(`${feedName}.json.sig`),
});

/** Serves `served` at the feed's address, its signature beside it, and `installer` where it says. */
function serve(served: { feed: Buffer; signature: Buffer }, at: string, installer: Buffer) {
  routes.clear();
  routes.set(FEED.pathname, served.feed);
  routes.set(`${FEED.pathname}.sig`, served.signature);
  routes.set(new URL(at).pathname, installer);
  requests.length = 0;
}

// --- The app, through its window. ---

interface Opened {
  running: Running;
  browser: Browser;
  page: PlaywrightPage;
}

const userData = join(process.env.RUNNER_TEMP ?? out, "clawtrate-trial-profile");

async function open(location: string): Promise<Opened> {
  const running = await launch(location, userData);
  const port = Number(readFileSync(join(userData, "DevToolsActivePort"), "utf8").split("\n")[0]);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const page = await until("the window's page", 60_000, () => {
    const pages = browser.contexts().flatMap((context) => context.pages());
    return pages.find((each) => !each.url().startsWith("devtools:")) ?? null;
  });
  return { running, browser, page };
}

async function close(opened: Opened) {
  await opened.browser.close().catch(() => {});
  stop(opened.running);
  await until("the app to stop", 60_000, () =>
    opened.running.child.exitCode !== null ? true : null,
  );
  await sleep(2000);
}

const transcript = (page: PlaywrightPage) => page.getByTestId("transcript");
const composer = (page: PlaywrightPage) => page.getByTestId("composer-input");

async function openTask(page: PlaywrightPage, task: "main" | string) {
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${BOT}(,|$)`) })
    .click();
  const tasks = page.getByRole("list", { name: `${BOT}'s tasks` });
  if (task === "main") await tasks.getByTestId("main-task").click();
  else await tasks.getByTestId("task").filter({ hasText: task }).click();
  await composer(page).waitFor({ timeout: 30_000 });
}

async function say(page: PlaywrightPage, text: string) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

async function replies(page: PlaywrightPage): Promise<number> {
  return transcript(page).getByText(HELLO, { exact: true }).count();
}

/** What the app holds: its bots and tasks by id, and each task's messages as the window shows them. */
async function holdings(page: PlaywrightPage) {
  const state = await page.evaluate(() =>
    (
      window as unknown as {
        clawtrateHost: {
          hello(): Promise<{
            state: {
              bots: { id: string; name: string }[];
              tasksByBot: Record<string, { key: string; label?: string; title?: string }[]>;
            };
          }>;
        };
      }
    ).clawtrateHost.hello(),
  );
  const bot = state.state.bots.find((each) => each.name === BOT);
  const tasks = bot ? (state.state.tasksByBot[bot.id] ?? []).map((task) => task.key).sort() : [];
  const messages: Record<string, { people: string[]; replies: number; text: string }> = {};
  for (const task of ["main", "Trial"]) {
    await openTask(page, task);
    await sleep(1500);
    messages[task] = {
      people: await transcript(page).locator('.msg[data-role="user"]').allInnerTexts(),
      replies: await replies(page),
      text: (await transcript(page).innerText()).slice(-2000),
    };
  }
  return { botId: bot?.id ?? null, bots: state.state.bots.length, tasks, messages };
}
type Holdings = Awaited<ReturnType<typeof holdings>>;

/** A bot, its main task and a second task, each with a message answered. */
async function setUp(page: PlaywrightPage): Promise<Holdings> {
  await page.evaluate(async (bot) => {
    const host = (
      window as unknown as {
        clawtrateHost: {
          hello(): Promise<{ state: { connection: { gatewayId: string; target: string } } }>;
          send(command: object): Promise<unknown>;
        };
      }
    ).clawtrateHost;
    const { gatewayId, target } = (await host.hello()).state.connection;
    await host.send({
      type: "createBot",
      name: bot,
      avatar: null,
      account: null,
      provider: "codex",
      model: "gpt-5",
      effort: null,
      job: "Keeps the upgrade trial company.",
      stamp: { gatewayId, target },
    });
  }, BOT);
  await openTask(page, "main");
  await say(page, "Say hello");
  await transcript(page).getByText(HELLO, { exact: true }).first().waitFor({ timeout: 60_000 });
  const botId = await page.evaluate(
    (bot) =>
      (
        window as unknown as {
          clawtrateHost: { hello(): Promise<{ state: { bots: { id: string; name: string }[] } }> };
        }
      ).clawtrateHost
        .hello()
        .then((hello) => hello.state.bots.find((each) => each.name === bot)!.id),
    BOT,
  );
  await page.evaluate(
    (id) =>
      (
        window as unknown as { clawtrateHost: { send(command: object): Promise<unknown> } }
      ).clawtrateHost.send({ type: "newTask", botId: id, label: "Trial" }),
    botId,
  );
  await openTask(page, "Trial");
  await say(page, "Say hello");
  await transcript(page).getByText(HELLO, { exact: true }).first().waitFor({ timeout: 60_000 });
  return holdings(page);
}

const snapshot = (page: PlaywrightPage) =>
  page.evaluate(`${UPDATES}.get()`) as Promise<UpdateSnapshot>;

/** A check on the running track, to its answer. */
async function checkForUpdate(page: PlaywrightPage): Promise<UpdateSnapshot> {
  const first = await snapshot(page);
  await page.evaluate(
    `${UPDATES}.check(${JSON.stringify(first.selectedTrack)}, ${first.revision})`,
  );
  return until("the check", 120_000, async () => {
    const now = await snapshot(page);
    return ["checking", "not-checked"].includes(now.state.kind) ? null : now;
  });
}

async function download(page: PlaywrightPage, offerId: string): Promise<UpdateSnapshot> {
  await page.evaluate(`${UPDATES}.download(${JSON.stringify(offerId)})`);
  return until("the download", 600_000, async () => {
    const now = await snapshot(page);
    return now.state.kind === "downloading" || now.state.kind === "offered" ? null : now;
  });
}

/** The version Windows says the installed app is, from its executable. */
const fileVersion = (location: string) =>
  powershell(
    `(Get-Item -LiteralPath '${join(location, "Clawtrate.exe")}').VersionInfo.ProductVersion`,
  );

/** Main processes of the app in `location`: not Electron's helpers, which carry `--type=`. */
function appMains(location: string): number[] {
  const said = powershell(`
@(Get-CimInstance Win32_Process | Where-Object {
  $_.ExecutablePath -eq '${join(location, "Clawtrate.exe")}' -and $_.CommandLine -notmatch '--type='
} | ForEach-Object { $_.ProcessId }) -join ','`);
  return said ? said.split(",").map(Number) : [];
}

/** After a refusal: the app as it was, its data there, and it still answers. */
async function stillWorks(opened: Opened, before: Holdings, version: string, location: string) {
  await close(opened);
  check(
    "nothing replaced the installed app",
    installation().displayVersion === version,
    installation(),
  );
  check(
    "the installed executable is still that version",
    fileVersion(location).startsWith(version),
    fileVersion(location),
  );
  const again = await open(location);
  const said = await facts(again.running.page);
  check(
    "it starts again at that version, with its engine at the same version",
    said.version === version && said.engineVersion === version,
    said,
  );
  const now = await holdings(again.page);
  check("its bot, tasks and messages are as they were", sameHoldings(before, now), now);
  await openTask(again.page, "main");
  await say(again.page, "Say hello");
  const answered = await until("a reply", 60_000, async () =>
    (await replies(again.page)) > before.messages.main!.replies ? true : null,
  ).catch(() => false);
  check("it still answers a message", answered === true);
  await close(again);
}

function sameHoldings(
  before: Holdings,
  now: Holdings,
  extra: Partial<Record<string, string[]>> = {},
) {
  return (
    now.botId === before.botId &&
    now.bots === before.bots &&
    JSON.stringify(now.tasks) === JSON.stringify(before.tasks) &&
    Object.keys(before.messages).every(
      (task) =>
        JSON.stringify(now.messages[task]!.people) ===
          JSON.stringify([...before.messages[task]!.people, ...(extra[task] ?? [])]) &&
        now.messages[task]!.replies >= before.messages[task]!.replies,
    )
  );
}

// --- The cases. ---

async function upgrade(busy: boolean) {
  const first = install(join(inputs, "predecessor.exe"));
  check("the predecessor installed", first.displayVersion === builds.predecessor, first);
  const opened = await open(first.location);
  const before = await facts(opened.running.page);
  check(
    "the predecessor runs on Beta at its version",
    before.version === builds.predecessor &&
      before.engineVersion === builds.predecessor &&
      before.track === "nightly",
    before,
  );
  const holdingsBefore = await setUp(opened.page);
  result.before = holdingsBefore;
  serve(feed("candidate"), stagingAddress("candidate", builds.candidate), file("candidate.exe"));
  const offered = await checkForUpdate(opened.page);
  check(
    "the candidate is offered",
    offered.state.kind === "offered" && offered.state.version === builds.candidate,
    offered.state,
  );
  if (busy) {
    await openTask(opened.page, "Trial");
    await say(opened.page, "Please wait");
    await transcript(opened.page).getByText("Working on it.").waitFor({ timeout: 60_000 });
  }
  const ready = await download(opened.page, offered.state.offerId!);
  check(
    "the candidate downloaded and checked out",
    ready.state.kind === "verified" && ready.install.kind === "restart-available",
    { state: ready.state, install: ready.install },
  );
  check(
    "the installer was fetched from the staging folder",
    requests.includes(new URL(stagingAddress("candidate", builds.candidate)).pathname),
    requests,
  );
  // The update, asked for from the window as a person asks: its button, then Restart.
  // The window has two update buttons for its two layouts: the one showing.
  await opened.page.locator(".update-button:visible").first().click();
  const panel = await opened.page
    .locator("[popover]:popover-open")
    .innerText()
    .catch(() => "");
  result.panel = panel;
  if (busy) {
    const running = await opened.page.getByRole("button", { name: `Stop ${BOT}` }).count();
    check("the run is going right before the update is asked for", running > 0, {
      stopButtons: running,
    });
  }
  await opened.page.getByRole("button", { name: "Restart", exact: true }).first().click();
  const confirm = opened.page.getByRole("dialog").filter({ hasText: "Restart to update?" });
  if (await confirm.isVisible({ timeout: 3000 }).catch(() => false)) {
    result.prompt = await confirm.innerText();
    await confirm.getByRole("button", { name: "Restart", exact: true }).click();
  } else result.prompt = null;
  log(
    `asked to restart; panel said ${JSON.stringify(panel)}, prompt ${JSON.stringify(result.prompt)}`,
  );
  await opened.browser.close().catch(() => {});
  await until("the predecessor to quit", 180_000, () =>
    opened.running.child.exitCode !== null ? true : null,
  );
  const replaced = await until("the installer to finish", 300_000, () => {
    try {
      return installation().displayVersion === builds.candidate ? installation() : null;
    } catch {
      return null;
    }
  });
  check("the candidate installed in the same place", replaced.location === first.location, {
    before: first.location,
    after: replaced.location,
  });
  check(
    "the installed executable is the candidate",
    fileVersion(replaced.location).startsWith(builds.candidate),
    fileVersion(replaced.location),
  );
  const reopened = await until("the updated app to reopen", 120_000, () => {
    const mains = appMains(replaced.location);
    return mains.length ? mains : null;
  }).catch(() => [] as number[]);
  check("the updated app reopened by itself", reopened.length > 0, reopened);
  await sleep(5000);
  const stayed = appMains(replaced.location).filter((pid) => reopened.includes(pid));
  check("the reopened app stayed open", stayed.length > 0, stayed);
  // A runner is discarded afterwards; still, stop only what this run started, by PID.
  for (const pid of reopened)
    spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  await sleep(3000);

  const after = await open(replaced.location);
  const said = await facts(after.running.page);
  check(
    "the candidate runs on Beta at its version, with its engine at the same version",
    said.version === builds.candidate &&
      said.engineVersion === builds.candidate &&
      said.track === "nightly",
    said,
  );
  const now = await holdings(after.page);
  result.after = now;
  check(
    "the same bot, tasks and messages are there",
    sameHoldings(holdingsBefore, now, busy ? { Trial: ["Please wait"] } : {}),
    now,
  );
  if (busy) {
    const trial = now.messages.Trial!.text;
    const state = /couldn't continue/.test(trial)
      ? "unable-to-continue"
      : /Working on it\./.test(trial)
        ? "working"
        : "unknown";
    result.runState = state;
    check(
      "the run that was going is in the task, with a state the engine gives it",
      state !== "unknown",
      state,
    );
  }
  const lastAttempt = (await updates(after.running.page)) as UpdateSnapshot & {
    lastAttempt?: unknown;
  };
  result.lastAttempt = lastAttempt.lastAttempt ?? null;
  await close(after);
}

async function refuse(kind: "changed-installer" | "bad-signature" | "older-version") {
  const installed = kind === "older-version" ? builds.candidate : builds.predecessor;
  const first = install(
    join(inputs, kind === "older-version" ? "candidate.exe" : "predecessor.exe"),
  );
  check("the version to be offered something installed", first.displayVersion === installed, first);
  const opened = await open(first.location);
  const before = await setUp(opened.page);
  result.before = before;
  let installerPath: string;
  if (kind === "changed-installer") {
    // The candidate's size, with one byte changed: only its SHA-512 can tell.
    const changed = Buffer.from(file("candidate.exe"));
    const middle = changed.length >> 1;
    changed[middle] = changed[middle]! ^ 0xff;
    installerPath = stagingAddress("changed-installer", builds.candidate);
    serve(feed("changed-installer"), installerPath, changed);
  } else if (kind === "bad-signature") {
    // The candidate's signed feed with bytes its signature does not cover.
    const signed = feed("candidate");
    const tampered = Buffer.concat([signed.feed, Buffer.from(" ")]);
    installerPath = stagingAddress("candidate", builds.candidate);
    serve({ feed: tampered, signature: signed.signature }, installerPath, file("candidate.exe"));
  } else {
    installerPath = stagingAddress("older-version", builds.predecessor);
    serve(feed("older-version"), installerPath, file("predecessor.exe"));
  }
  const checked = await checkForUpdate(opened.page);
  let final = checked;
  if (kind === "changed-installer") {
    check(
      "the candidate is offered from its signed feed",
      checked.state.kind === "offered",
      checked.state,
    );
    if (checked.state.kind === "offered")
      final = await download(opened.page, checked.state.offerId!);
    check(
      "the changed installer is refused for its digest",
      final.state.kind === "failed" && final.state.reason === "hash-mismatch",
      final.state,
    );
    check(
      "the changed installer was fetched, and nothing else after it",
      requests.at(-1) === new URL(installerPath).pathname,
      requests,
    );
  } else if (kind === "bad-signature") {
    check(
      "the feed is refused for its signature",
      checked.state.kind === "failed" && checked.state.reason === "feed-signature-refused",
      checked.state,
    );
    check(
      "no installer was fetched",
      !requests.includes(new URL(installerPath).pathname),
      requests,
    );
  } else {
    check("nothing older is offered", checked.state.kind === "nothing-newer", checked.state);
    check(
      "no installer was fetched",
      !requests.includes(new URL(installerPath).pathname),
      requests,
    );
  }
  check("no restart is offered", final.install.kind !== "restart-available", final.install);
  result.state = final.state;
  await stillWorks(opened, before, installed, first.location);
}

const server = await stage().catch((error: unknown) => {
  check("the staging server is up", false, String(error));
  return null;
});
try {
  if (server) {
    if (name === "idle-upgrade") await upgrade(false);
    else if (name === "busy-upgrade") await upgrade(true);
    else if (name === "changed-installer-refused") await refuse("changed-installer");
    else if (name === "bad-signature-refused") await refuse("bad-signature");
    else await refuse("older-version");
  }
} catch (error) {
  check("the case ran to its end", false, String(error));
} finally {
  server?.close();
  result.requests = requests;
  result.outcome = failures.length === 0 ? "passed" : "failed";
  result.failures = failures;
  result.endedAt = new Date().toISOString();
  save();
  log(`${name}: ${String(result.outcome)}`);
  process.exit(failures.length === 0 ? 0 : 1);
}
