// One case of the Linux upgrade trial on one processor (.github/workflows/linux-beta-trial.yml).
// Run only on a discarded GitHub-hosted Linux runner: it writes /etc/hosts and the system's trusted
// roots, serves HTTPS on port 443 and installs real packages with apt.
//
//   xvfb-run -a node e2e-packaged/linux-beta/trial.ts --case <case> --arch <amd64|arm64> --inputs <dir> --out <dir>
//
// <dir> holds `builds.json` (the two versions), the candidate's and the predecessor's packages in
// `candidate/` and `predecessor/`, and the signed staging feeds `<name>.json` and `<name>.json.sig`
// (apps/desktop/packaging/linux-trial.ts).
//
// The app is the real public build: it gets no key, no address and no switch from the trial. On
// this runner the Linux Beta feed's host name leads, through /etc/hosts, to a local server whose
// certificate comes from a throwaway root the trial adds to the system's trusted roots with
// update-ca-certificates. The app's own feed address and release keys do the rest. The trial starts
// the app with a data folder of its own and a debugging port, so its engine runs the scripted
// agent: no agent program runs. A Linux build only says that a new version exists, so the person's
// part, installing the package, is apt's here. The case:
//
// - `upgrade`: the predecessor, with a bot, its main task and a second task with history, is offered
//   the candidate and offers no download. Once it has quit, apt installs the candidate over it. The
//   app then starts as the candidate on Beta, with its engine at the same version, the same bot,
//   tasks and messages, and the bot still answers.
// - `bad-signature-refused`: the predecessor is offered the candidate's feed with a byte its
//   signature does not cover, and refuses it. `older-version-refused`: the candidate, installed, is
//   offered the predecessor and offers nothing. Each then still runs as it was, with its data, and
//   answers.
//
// In every case the app reads the feed and its signature from the one file, as from the site.
// Before it changes anything, it requires a GitHub-hosted Linux runner of the processor named, its
// folders inside the runner's temporary folder, and no Clawtrate package or data on the runner.
//
// It writes <out>/<case>-<arch>.json; `outcome` is `passed` or `failed`. It exits 1 for `failed`.
// That record and the log are public: they hold no command line and no path, and no window text or
// error that could hold one or an address.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:https";
import { isAbsolute, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { chromium, type Browser, type Page as PlaywrightPage } from "@playwright/test";
import {
  LINUX_ARCHITECTURES,
  type LinuxArchitecture,
} from "../../apps/desktop/packaging/linux-feed.ts";
import { LINUX_CASES, type LinuxCase } from "../../apps/desktop/packaging/linux-trial.ts";
import { kept } from "../windows-beta/first-window.ts";
import { stoppable, until, UPDATES, type UpdateSnapshot } from "../windows-beta/app.ts";
import { FEED, feedReadBy, READY, staging, uncovered, type SignedFeed } from "./staging.ts";

/** Where the package installs the app, and the package's name (docs/decisions.md, "Linux"). */
export const PROGRAM = "/opt/Clawtrate/clawtrate";
export const PACKAGE = "clawtrate";
/** Node's name for each processor, by Debian's. */
const NODE_ARCH: Record<LinuxArchitecture, string> = { amd64: "x64", arm64: "arm64" };

/**
 * Why this computer is not a discarded GitHub-hosted Linux runner of `arch` a trial may change, in
 * fixed words, or null when it is. `paths`, the folders the trial reads and writes, must be inside
 * the runner's temporary folder.
 */
export function runnerRefusal(
  platform: NodeJS.Platform,
  nodeArch: string,
  arch: LinuxArchitecture,
  env: NodeJS.ProcessEnv,
  paths: readonly string[],
): string | null {
  if (platform !== "linux") return "not Linux";
  if (nodeArch !== NODE_ARCH[arch]) return `not an ${arch} computer`;
  if (env.GITHUB_ACTIONS !== "true") return "not GitHub Actions";
  if (env.RUNNER_ENVIRONMENT !== "github-hosted") return "not a GitHub-hosted runner";
  if (env.RUNNER_OS !== "Linux") return "not a Linux runner";
  const temp = env.RUNNER_TEMP ?? "";
  if (!isAbsolute(temp)) return "the runner's temporary folder is not an absolute path";
  const inside = (path: string) => {
    const rest = relative(temp, path);
    return isAbsolute(path) && rest !== "" && !rest.startsWith("..") && !isAbsolute(rest);
  };
  if (!paths.every(inside)) return "its folders are not inside the runner's temporary folder";
  return null;
}

if (import.meta.main) await trial();

async function trial(): Promise<void> {
  const { values } = parseArgs({
    options: {
      case: { type: "string" },
      arch: { type: "string" },
      inputs: { type: "string" },
      out: { type: "string" },
    },
  });
  const name = values.case as LinuxCase;
  const arch = values.arch as LinuxArchitecture;
  if (
    !LINUX_CASES.includes(name) ||
    !LINUX_ARCHITECTURES.includes(arch) ||
    !values.inputs ||
    !values.out
  )
    throw new Error(
      `--case (${LINUX_CASES.join(", ")}), --arch (${LINUX_ARCHITECTURES.join(", ")}), --inputs and --out are required`,
    );
  const inputs = values.inputs;
  const out = values.out;
  // Before anything is written: only a discarded GitHub-hosted Linux runner, in its own folders.
  const refused = runnerRefusal(process.platform, process.arch, arch, process.env, [inputs, out]);
  if (refused !== null) {
    console.error(`The upgrade trial runs only on a GitHub-hosted Linux runner: ${refused}.`);
    process.exit(1);
  }
  mkdirSync(out, { recursive: true });
  const builds = JSON.parse(readFileSync(join(inputs, "builds.json"), "utf8")) as {
    candidate: string;
    predecessor: string;
  };
  const BOT = "Fern";
  const HELLO = "Hello from the scripted bot.";
  const userData = join(process.env.RUNNER_TEMP!, "clawtrate-trial-profile");

  const result: Record<string, unknown> & { steps: string[]; checks: Record<string, unknown> } = {
    case: name,
    arch,
    candidate: builds.candidate,
    predecessor: builds.predecessor,
    startedAt: new Date().toISOString(),
    steps: [],
    checks: {},
  };
  const save = () =>
    writeFileSync(join(out, `${name}-${arch}.json`), JSON.stringify(result, null, 2) + "\n");
  const log = (line: string) => {
    console.log(`[${new Date().toISOString()}] ${line}`);
    result.steps.push(line);
    save();
  };
  const errorWords = (error: unknown) =>
    kept(String(error).split("\n")[0]!) ?? "an error whose words could hold a path or an address";
  /** Records a check; a false one fails the case at the end, not at once, so the rest is recorded. */
  const failures: string[] = [];
  const check = (what: string, ok: boolean, seen?: unknown) => {
    result.checks[what] = seen === undefined ? ok : { ok, seen };
    if (!ok) failures.push(what);
    log(
      `${ok ? "ok" : "FAILED"}: ${what}${seen === undefined ? "" : ` (${JSON.stringify(seen)})`}`,
    );
  };
  /** Runs a command to its end; one that fails throws, naming only the command's first word. */
  const run = (command: string, args: readonly string[]): string => {
    const ran = spawnSync(command, args, { encoding: "utf8", timeout: 600_000 });
    if (ran.status !== 0) throw new Error(`${command} ended with ${ran.status ?? ran.signal}`);
    return ran.stdout.trim();
  };

  // --- The staging server, reached by the feed's own host name and trusted through the system. ---

  const { routes, requests, listen, serve } = staging();

  /** A throwaway root in the system's trusted roots, and a certificate it signed for the feed's host. */
  function certificate(): { key: Buffer; cert: Buffer } {
    const dir = join(out, "certificate");
    mkdirSync(dir, { recursive: true });
    const file = (each: string) => join(dir, each);
    const curve = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"];
    run("openssl", [
      "req",
      "-x509",
      ...curve,
      "-keyout",
      file("root.key"),
      "-out",
      file("root.crt"),
      "-days",
      "1",
      "-subj",
      "/CN=Clawtrate upgrade trial root (throwaway)",
      "-addext",
      "basicConstraints=critical,CA:TRUE,pathlen:0",
      "-addext",
      "keyUsage=critical,keyCertSign,cRLSign",
    ]);
    run("openssl", [
      "req",
      ...curve,
      "-keyout",
      file("server.key"),
      "-out",
      file("server.csr"),
      "-subj",
      `/CN=${FEED.hostname}`,
    ]);
    writeFileSync(
      file("server.ext"),
      `subjectAltName=DNS:${FEED.hostname}\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n`,
    );
    run("openssl", [
      "x509",
      "-req",
      "-in",
      file("server.csr"),
      "-CA",
      file("root.crt"),
      "-CAkey",
      file("root.key"),
      "-CAcreateserial",
      "-days",
      "1",
      "-extfile",
      file("server.ext"),
      "-out",
      file("server.crt"),
    ]);
    // The root alone goes into the system's store, which Node reads in the app (system-trust.test.ts).
    run("sudo", [
      "install",
      "-m",
      "0644",
      file("root.crt"),
      "/usr/local/share/ca-certificates/clawtrate-upgrade-trial.crt",
    ]);
    run("sudo", ["update-ca-certificates"]);
    const pair = { key: readFileSync(file("server.key")), cert: readFileSync(file("server.crt")) };
    rmSync(dir, { recursive: true, force: true });
    return pair;
  }

  async function stage(): Promise<Server> {
    const server = await listen(certificate(), 443);
    const hosts = spawnSync("sudo", ["tee", "-a", "/etc/hosts"], {
      input: `\n127.0.0.1 ${FEED.hostname}\n`,
      stdio: ["pipe", "ignore", "ignore"],
    });
    if (hosts.status !== 0) throw new Error("the hosts file could not be written");
    // The system's own client, as the system resolves and trusts: the server must answer it.
    routes.set(READY, Buffer.from("ready"));
    const ready = await new Promise<string>((resolve) => {
      const curl = spawn(
        "curl",
        [
          "--silent",
          "--output",
          "/dev/null",
          "--write-out",
          "%{http_code}",
          `https://${FEED.hostname}${READY}`,
        ],
        { stdio: ["ignore", "pipe", "ignore"] },
      );
      let said = "";
      curl.stdout.on("data", (chunk: Buffer) => (said += chunk.toString()));
      curl.on("close", () => resolve(said.trim()));
    });
    check(
      "the feed's host name reaches the staging server through the system's trust",
      ready === "200" && requests.includes(READY),
      { status: ready, requests: [...requests] },
    );
    requests.length = 0;
    return server;
  }

  const feed = (feedName: "candidate" | "older-version"): SignedFeed => ({
    feed: readFileSync(join(inputs, `${feedName}.json`)),
    signature: readFileSync(join(inputs, `${feedName}.json.sig`)),
  });

  // --- The package, as apt installs it. ---

  /** The version dpkg says the installed package is, or null when it is not installed. */
  const installedVersion = (): string | null => {
    const ran = spawnSync("dpkg-query", ["--show", "--showformat=${Status} ${Version}", PACKAGE], {
      encoding: "utf8",
    });
    const said = /^install ok installed (\S+)$/.exec(ran.stdout.trim());
    return ran.status === 0 && said ? said[1]! : null;
  };

  /** Installs `which` build's package for this processor with apt, as a person does. */
  function install(which: "candidate" | "predecessor"): string | null {
    const dir = join(inputs, which);
    const file = readdirSync(dir).find((each) => each.endsWith(`_${arch}.deb`));
    if (!file) throw new Error(`the ${which} has no package for ${arch}`);
    // apt reads a path, not a name, only when it starts with a slash or a dot.
    run("sudo", ["apt-get", "install", "--yes", join(dir, file)]);
    return installedVersion();
  }

  // --- The app, through its window. ---

  interface Opened {
    child: ChildProcess;
    browser: Browser;
    page: PlaywrightPage;
  }
  /** An app this run started, with its page once it is open. */
  type Started = Pick<Opened, "child"> & Partial<Opened>;

  /** The app this run started and has not stopped yet, so that a case that throws still stops it. */
  let running = null as Started | null;

  /** Starts the installed app with the trial's data folder and a debugging port, and opens its page. */
  async function open(): Promise<Opened> {
    // A port file left from an earlier start would name that start's port.
    rmSync(join(userData, "DevToolsActivePort"), { force: true });
    // In a process group of its own, so that stopping it by its ID stops its helpers too.
    const child = spawn(PROGRAM, [`--user-data-dir=${userData}`, "--remote-debugging-port=0"], {
      stdio: "ignore",
      detached: true,
    });
    if (child.pid === undefined) throw new Error("the app did not start");
    running = { child };
    const port = await until("the debugging port", 60_000, () => {
      if (child.exitCode !== null) throw new Error(`the app exited with ${child.exitCode}`);
      try {
        const text = readFileSync(join(userData, "DevToolsActivePort"), "utf8");
        return text.includes("\n") ? Number(text.split("\n")[0]) : null;
      } catch {
        return null;
      }
    });
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    running = { child, browser };
    const page = await until("the window's page", 60_000, () => {
      const pages = browser.contexts().flatMap((context) => context.pages());
      return pages.find((each) => !/^(devtools|data):/u.test(each.url())) ?? null;
    });
    await until("the app's bridge", 120_000, () =>
      page
        .evaluate(
          `typeof window.clawtrateHost?.desktopUpdates?.get === "function" && typeof window.clawtrateHost?.hello === "function"`,
        )
        .then((ok) => (ok ? true : null)),
    );
    const opened = { child, browser, page };
    running = opened;
    return opened;
  }

  /** Stops the app this run started, by its process group, while its ID is still its own. */
  async function close(opened: Started) {
    await opened.browser?.close().catch(() => {});
    const signal = (which: NodeJS.Signals) => {
      if (stoppable(opened.child)) process.kill(-opened.child.pid!, which);
    };
    signal("SIGTERM");
    const ended = await until("the app to stop", 30_000, () =>
      opened.child.exitCode !== null || opened.child.signalCode !== null ? true : null,
    ).catch(() => false);
    if (!ended) {
      signal("SIGKILL");
      await until("the app to stop", 30_000, () =>
        opened.child.exitCode !== null || opened.child.signalCode !== null ? true : null,
      );
    }
    if (running === opened) running = null;
    await sleep(2000);
  }

  const transcript = (page: PlaywrightPage) => page.getByTestId("transcript");
  const composer = (page: PlaywrightPage) => page.getByTestId("composer-input");

  async function openTask(page: PlaywrightPage, task: string) {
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

  const replies = (page: PlaywrightPage) =>
    transcript(page).getByText(HELLO, { exact: true }).count();

  interface HostState {
    bots: { id: string; name: string }[];
    tasksByBot: Record<string, { key: string }[]>;
    connection: { gatewayId: string; target: string; serverVersion?: string };
  }
  const hello = (page: PlaywrightPage) =>
    page.evaluate(() =>
      (
        globalThis as unknown as { clawtrateHost: { hello(): Promise<{ state: HostState }> } }
      ).clawtrateHost
        .hello()
        .then((said) => said.state),
    );
  const send = (page: PlaywrightPage, command: object) =>
    page.evaluate(
      (each) =>
        (
          globalThis as unknown as { clawtrateHost: { send(command: object): Promise<unknown> } }
        ).clawtrateHost.send(each),
      command,
    );

  /** What the app holds: its bots and tasks by id, and each task's messages as the window shows them. */
  async function holdings(page: PlaywrightPage) {
    const state = await hello(page);
    const bot = state.bots.find((each) => each.name === BOT);
    const tasks = bot ? (state.tasksByBot[bot.id] ?? []).map((task) => task.key).sort() : [];
    const messages: Record<string, { people: string[]; replies: number }> = {};
    for (const task of ["main", "Trial"]) {
      await openTask(page, task);
      await sleep(1500);
      messages[task] = {
        people: await transcript(page).locator('.msg[data-role="user"]').allInnerTexts(),
        replies: await replies(page),
      };
    }
    return { botId: bot?.id ?? null, bots: state.bots.length, tasks, messages };
  }
  type Holdings = Awaited<ReturnType<typeof holdings>>;

  const sameHoldings = (before: Holdings, now: Holdings) =>
    now.botId === before.botId &&
    now.bots === before.bots &&
    JSON.stringify(now.tasks) === JSON.stringify(before.tasks) &&
    Object.keys(before.messages).every(
      (task) =>
        JSON.stringify(now.messages[task]!.people) ===
          JSON.stringify(before.messages[task]!.people) &&
        now.messages[task]!.replies >= before.messages[task]!.replies,
    );

  /** A bot, its main task and a second task, each with a message answered. */
  async function setUp(page: PlaywrightPage): Promise<Holdings> {
    const { gatewayId, target } = (await hello(page)).connection;
    await send(page, {
      type: "createBot",
      name: BOT,
      avatar: null,
      account: null,
      provider: "codex",
      model: "gpt-5",
      effort: null,
      job: "Keeps the upgrade trial company.",
      stamp: { gatewayId, target },
    });
    await openTask(page, "main");
    await say(page, "Say hello");
    await transcript(page).getByText(HELLO, { exact: true }).first().waitFor({ timeout: 60_000 });
    const botId = (await hello(page)).bots.find((each) => each.name === BOT)!.id;
    await send(page, { type: "newTask", botId, label: "Trial" });
    await openTask(page, "Trial");
    await say(page, "Say hello");
    await transcript(page).getByText(HELLO, { exact: true }).first().waitFor({ timeout: 60_000 });
    return holdings(page);
  }

  const snapshot = (page: PlaywrightPage) =>
    page.evaluate(`${UPDATES}.get()`) as Promise<UpdateSnapshot>;

  /** A check on the running track, to its answer, read from the one file as from the site. */
  async function checkForUpdate(page: PlaywrightPage): Promise<UpdateSnapshot> {
    const first = await until("the update service", 120_000, () =>
      snapshot(page).catch((error: unknown) => {
        if (/No handler registered/.test(String(error))) return null;
        throw error;
      }),
    );
    check("the app runs on Beta", first.runningTrack === "nightly", first.runningTrack);
    // The app's own quiet check shows no Checking and may still be reading: a check waits for it,
    // and it reads the same one file. If it changed the snapshot meanwhile, the check answers
    // `stale` and changes nothing, so the trial asks again from the new snapshot. Only a check the
    // app accepted answers, and its reply holds the state that check left.
    const ask = async () => {
      const now = await snapshot(page);
      requests.length = 0;
      return (await page.evaluate(
        `${UPDATES}.check(${JSON.stringify(now.selectedTrack)}, ${now.revision})`,
      )) as { outcome: string; snapshot: UpdateSnapshot };
    };
    let reply = await ask();
    for (let tries = 1; reply.outcome === "stale" && tries < 3; tries += 1) reply = await ask();
    check("the app accepts the trial's check", reply.outcome === "accepted", reply.outcome);
    const checked = reply.snapshot;
    const read = feedReadBy(requests);
    result.feedRead = read.read;
    check("the app read the feed and its signature from the one file", read.ok, read.read);
    check(
      "the app offers no download and no restart: a person installs the package",
      checked.install.kind === "unavailable-in-this-build" &&
        checked.install.reason === "linux-package",
      checked.install,
    );
    return checked;
  }

  /** What the running app says of itself: its version and track, and its engine's version. */
  async function facts(page: PlaywrightPage) {
    const now = await snapshot(page);
    const engineVersion = await until(
      "the engine's welcome",
      120_000,
      async () => (await hello(page)).connection.serverVersion ?? null,
    );
    return { version: now.runningVersion, track: now.runningTrack, engineVersion };
  }

  /** The app as it was after a refusal, or as the new version after an upgrade: its data there, and it answers. */
  async function stillWorks(before: Holdings, version: string) {
    const again = await open();
    const said = await facts(again.page);
    check(
      `it starts at ${version} on Beta, with its engine at the same version`,
      said.version === version && said.track === "nightly" && said.engineVersion === version,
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

  // --- The cases. ---

  async function upgrade() {
    check("the predecessor installed", install("predecessor") === builds.predecessor);
    const opened = await open();
    const before = await setUp(opened.page);
    result.before = before;
    serve(feed("candidate"));
    const checked = await checkForUpdate(opened.page);
    check(
      "the candidate is offered from its signed feed",
      checked.state.kind === "offered" && checked.state.version === builds.candidate,
      checked.state,
    );
    await close(opened);
    check(
      "apt installs the candidate over the predecessor",
      install("candidate") === builds.candidate,
    );
    await stillWorks(before, builds.candidate);
  }

  async function refuse(kind: "bad-signature" | "older-version") {
    const installed = kind === "older-version" ? builds.candidate : builds.predecessor;
    check(
      "the version to be offered something installed",
      install(kind === "older-version" ? "candidate" : "predecessor") === installed,
    );
    const opened = await open();
    const before = await setUp(opened.page);
    result.before = before;
    // The candidate's signed feed with bytes its signature does not cover, in the one file too.
    serve(kind === "bad-signature" ? uncovered(feed("candidate")) : feed("older-version"));
    const checked = await checkForUpdate(opened.page);
    if (kind === "bad-signature")
      check(
        "the feed is refused for its signature",
        checked.state.kind === "failed" && checked.state.reason === "feed-signature-refused",
        checked.state,
      );
    else check("nothing older is offered", checked.state.kind === "nothing-newer", checked.state);
    result.state = checked.state;
    await close(opened);
    check("the package is still that version", installedVersion() === installed);
    await stillWorks(before, installed);
  }

  /** Whether this runner holds no Clawtrate package, program or data before the trial changes anything. */
  function fresh(): boolean {
    const found: string[] = [];
    if (installedVersion() !== null) found.push("an installed Clawtrate package");
    if (spawnSync("test", ["-e", PROGRAM]).status === 0) found.push("a Clawtrate program");
    if (spawnSync("test", ["-e", userData]).status === 0) found.push("the trial's data folder");
    check("the runner holds no Clawtrate package, program or data", found.length === 0, found);
    return found.length === 0;
  }

  // Nothing changes on a runner that already holds something of Clawtrate's.
  const server = fresh()
    ? await stage().catch((error: unknown) => {
        check("the staging server is up", false, errorWords(error));
        return null;
      })
    : null;
  try {
    if (server) {
      if (name === "upgrade") await upgrade();
      else if (name === "bad-signature-refused") await refuse("bad-signature");
      else await refuse("older-version");
    }
  } catch (error) {
    check("the case ran to its end", false, errorWords(error));
  } finally {
    if (running) await close(running).catch(() => {});
    server?.close();
    result.requests = requests;
    result.outcome = failures.length === 0 ? "passed" : "failed";
    result.failures = failures;
    result.endedAt = new Date().toISOString();
    save();
    log(`${name} (${arch}): ${String(result.outcome)}`);
    process.exit(failures.length === 0 ? 0 : 1);
  }
}
