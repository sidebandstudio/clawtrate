// A stand-in for T3 Code's `t3 thread` command, for the checks of the tools that hand a bot's work
// to T3 Code (#49). No T3 Code runs: its threads are in `t3-stand-in.json` in the HOME it is
// given, and each run is written to `t3-stand-in.log` there, as the values it read. It reads its
// arguments as T3 Code's command does (effect 4.2's command line: everything after `--` is a
// value, `--name=value` gives a flag its value, and any other argument that begins with `-` is an
// option), answers as T3 Code's command does with `--json`, and fails with one line on standard
// error and exit 1, as it does.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const home = process.env.HOME ?? "";
const statePath = join(home, "t3-stand-in.json");
const state = JSON.parse(readFileSync(statePath, "utf8"));
const save = () => writeFileSync(statePath, JSON.stringify(state));

function fail(line, code = 1) {
  process.stderr.write(`${line}\n`);
  process.exit(code);
}

// As effect's lexer: `--` ends the options, `--name=value` and `--name` are long options, a lone
// `-` and a negative number are values, and any other argument that begins with `-` is options.
const argv = process.argv.slice(2);
const end = argv.indexOf("--");
const before = end === -1 ? argv : argv.slice(0, end);
const after = end === -1 ? [] : argv.slice(end + 1);
const values = [];
const flags = {};
for (const arg of before) {
  if (!arg.startsWith("-") || arg === "-" || /^-\d/.test(arg)) values.push(arg);
  else if (arg.startsWith("--")) {
    const at = arg.indexOf("=");
    if (at === -1) flags[arg.slice(2)] = true;
    else flags[arg.slice(2, at)] = arg.slice(at + 1);
  } else fail(`Unknown option ${arg}.`);
}
const [group, command, ...positionals] = [...values, ...after];
for (const name of Object.keys(flags))
  if (!["json", "project", "messages"].includes(name)) fail(`Unknown option --${name}.`);

const stdin = positionals.includes("-") ? readFileSync(0, "utf8") : undefined;
appendFileSync(
  join(home, "t3-stand-in.log"),
  `${JSON.stringify({ argv, command, flags, positionals, stdin, env: Object.keys(process.env).sort(), cwd: process.cwd() })}\n`,
);

// `hang` is true for every command, or the one command that never answers.
if (state.hang === true || state.hang === command) setInterval(() => undefined, 1_000);
else run();

function run() {
  if (group !== "thread") fail("Unknown command.");
  if (state.running === false)
    fail(`No running T3 Code server uses ${join(home, ".t3")}. Start T3 Code, then retry.`);
  if (state.garbage) {
    process.stdout.write("this is not JSON\n");
    return;
  }
  if (state.flood) {
    process.stdout.write("x".repeat(3 * 1024 * 1024));
    return;
  }
  const link = (thread) =>
    `[${thread.title}](t3-thread://v2/${state.environment}/${thread.threadId})`;
  const threadOf = (id) => {
    const thread = state.threads.find((each) => each.threadId === id.trim());
    if (thread === undefined) fail(`Thread ${id} was not found.`);
    return thread;
  };
  const projectOf = (given) => {
    const project = state.projects.find((each) => each.id === given || each.path === given);
    if (project === undefined)
      fail(`No T3 Code project matches '${given}'. Pass a project id or a path inside a project.`);
    return project;
  };
  const message = (given) => {
    const text = given === "-" ? (stdin ?? "") : given;
    if (text.trim() === "") fail("The message is empty.");
    return text;
  };
  const print = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
  // As when the connection drops during the send: the line T3 Code writes then.
  if (state.failSend && (command === "send" || command === "start")) fail(state.failSend);
  switch (command) {
    case "list": {
      // Another line than today's, as a T3 Code of another day might write.
      if (state.failList) fail(state.failList);
      const project = projectOf(String(flags.project ?? "."));
      return print(
        state.threads
          .filter((each) => each.projectId === project.id)
          .map((each) => ({
            threadId: each.threadId,
            projectId: each.projectId,
            title: each.title,
            link: link(each),
            status: each.status,
            waitingForInput: each.waiting === true,
            updatedAt: each.updatedAt,
            ...(each.archived ? { archivedAt: each.updatedAt } : {}),
          })),
      );
    }
    case "show": {
      const thread = threadOf(positionals[0] ?? "");
      const count = Number(flags.messages ?? 10);
      return print({
        thread: {
          threadId: thread.threadId,
          projectId: thread.projectId,
          title: thread.title,
          link: link(thread),
          status: thread.status,
          pendingRequestCount: thread.waiting ? 1 : 0,
          archived: thread.archived === true,
          activeRunId: null,
          latestRunId: thread.latestRunId ?? null,
          updatedAt: thread.updatedAt,
        },
        messages: count === 0 ? [] : (thread.messages ?? []).slice(-count),
        error: thread.error ?? null,
      });
    }
    case "send": {
      const thread = threadOf(positionals[0] ?? "");
      const text = message(positionals[1] ?? "");
      if (thread.archived)
        fail(`Thread ${thread.threadId} is archived and cannot receive messages.`);
      // T3 Code began to wait between the engine's look and this send.
      if (state.waitBeforeSend) thread.waiting = true;
      if (thread.waiting) {
        thread.waiting = false;
        (thread.messages ??= []).push({ role: "user", runId: thread.latestRunId ?? null, text });
        thread.status = "running";
        save();
        return print({ threadId: thread.threadId, requestId: "request-1", delivery: "answered" });
      }
      // It has a run for it from now on, the thread's latest: under way, or queued behind the work
      // there. What waits isn't in the thread's messages yet. Once the run before it fails, is
      // stopped or reaches its limit, T3 Code holds it back and shows that earlier run as the
      // latest: a check says so by the thread's `status` and `latestRunId`.
      const busy = ["preparing", "queued", "starting", "running", "waiting"].includes(
        thread.status,
      );
      const delivery = state.delivery ?? (busy ? "queued" : "started");
      thread.sends = (thread.sends ?? 0) + 1;
      const runId = `run-${thread.sends}`;
      thread.latestRunId = runId;
      thread.status = delivery === "queued" ? "queued" : "running";
      if (delivery !== "queued") (thread.messages ??= []).push({ role: "user", runId, text });
      save();
      return print({
        threadId: thread.threadId,
        link: link(thread),
        messageId: `message-${thread.sends}`,
        runId,
        status: "queued",
        delivery,
      });
    }
    case "start": {
      const project = projectOf(positionals[0] ?? "");
      const text = message(positionals[1] ?? "");
      const threadId = `thread-${state.threads.length + 1}`;
      state.threads.push({
        threadId,
        projectId: project.id,
        title: text.split("\n")[0].slice(0, 80),
        status: "running",
        latestRunId: "run-2",
        updatedAt: "2026-12-22T12:00:00.000Z",
        messages: [{ role: "user", runId: "run-2", text }],
      });
      save();
      return print({ threadId, projectId: project.id, runId: "run-2" });
    }
    default:
      fail("Unknown command.");
  }
}
