// The temporary browser's tab answers before its blank page is there (#6955). The stand-in browser
// runs what the engine sends it in a small document of its own, as that document is at the time.
import type * as ChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createContext, runInContext } from "node:vm";
import { beforeEach, expect, it, vi } from "vitest";
import { inTab } from "../src/tools/page-preview.ts";

/** What each question about the page finds, in order; the last one stays. */
type Finds = "blank" | "refused" | "no body" | "loading" | "whole";
interface Params {
  expression?: string;
  functionDeclaration?: string;
  arguments?: { value: object }[];
}
type End = "exit" | "crash" | "detach" | "refuse" | "throw";

const stand = vi.hoisted(() => ({
  finds: [] as Finds[],
  /** How each browser ends when it is asked to run the engine's function; undefined: it runs it. */
  ends: [] as (End | undefined)[],
  started: 0,
  asked: 0,
}));

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof ChildProcess>();
  const spawn = () => {
    const end = stand.ends[stand.started++];
    const commands = new PassThrough();
    const replies = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
      exitCode: null as number | null,
      signalCode: null as string | null,
      killed: false,
      stderr: null,
      stdio: [null, null, null, commands, replies],
      kill() {
        child.killed = true;
        gone("SIGKILL");
        return true;
      },
    });
    const gone = (signal: string) => {
      child.signalCode = signal;
      queueMicrotask(() => {
        child.emit("exit", null, signal);
        child.emit("close");
      });
    };
    const say = (message: object) => void replies.write(JSON.stringify(message) + "\0");
    const document = { body: null as object | null, readyState: "loading" };
    const page = createContext({
      ...{ document, location: { protocol: "about:" } },
      ...{ crypto, performance, setTimeout },
      window: { addEventListener() {} },
    });
    const become = (now: Finds) => {
      page.location.protocol = now === "blank" ? "about:" : "data:";
      document.body = now === "no body" ? null : { style: {} };
      document.readyState = now === "loading" || now === "no body" ? "loading" : "complete";
    };
    // Main asks for the tab's address first, which is the page's as soon as it takes over.
    const frame = { frameTree: { frame: { url: "data:text/html," } } };
    const refusal = { code: -32000, message: "Inspected target navigated or closed" };
    const run = async (source: string, input: object) => {
      try {
        const value = await runInContext(`(${source})`, page)(input);
        return { result: { value } };
      } catch (error) {
        const { name } = error as Error;
        return { result: {}, exceptionDetails: { exception: { className: name } } };
      }
    };
    const answer = async (id: number, method: string, params: Params) => {
      if (method === "Runtime.evaluate" || method === "Page.getFrameTree") {
        const now = stand.finds.length > 1 ? stand.finds.shift()! : stand.finds[0]!;
        stand.asked += 1;
        become(now);
        if (now === "refused") return say({ id, error: refusal });
        if (method === "Page.getFrameTree") return say({ id, result: frame });
        const found: unknown = runInContext(params.expression!, page);
        const result = found === null ? { value: null } : { objectId: "1" };
        return say({ id, result: { result } });
      }
      if (method !== "Runtime.callFunctionOn")
        return say({ id, result: { targetId: "tab", sessionId: "session" } });
      if (end === "exit") return gone("SIGTRAP");
      if (end === "crash") return say({ method: "Inspector.targetCrashed", params: {} });
      if (end === "detach") return say({ method: "Inspector.detached", params: {} });
      if (end === "refuse") return say({ id, error: refusal });
      if (end === "throw") return say({ id, result: { result: {}, exceptionDetails: {} } });
      say({ id, result: await run(params.functionDeclaration!, params.arguments![0]!.value) });
    };
    commands.on("data", (chunk: Buffer) => {
      const { id, method, params } = JSON.parse(chunk.toString().slice(0, -1));
      void answer(id, method, params);
    });
    return child;
  };
  return { ...original, spawn };
});

beforeEach(() => {
  Object.assign(stand, { finds: ["whole"], ends: [], started: 0, asked: 0 });
});

const HOST = readFileSync(join(import.meta.dirname, "../pages/check-host.js"), "utf8");
/** An app looked at with the engine's own function and no view, so only its start is run. */
const look = () =>
  inTab(
    "/browser",
    { width: 360, height: 780, dark: false },
    new AbortController().signal,
    ({ run }) =>
      run<{ errors: string[] }>(
        HOST,
        { views: [], records: [], collections: [], canvas: {} },
        "errors",
      ),
  );

it.each<[string, Finds[]]>([
  ["the browser refuses a question as the page takes over", ["blank", "refused", "whole"]],
  ["the page has its address and no body yet", ["blank", "no body", "whole"]],
  ["the page is still loading", ["loading", "loading", "whole"]],
])("#6955: an app is looked at in the first browser, though %s", async (_, finds) => {
  const all = finds.length;
  stand.finds = finds;
  expect((await look()).errors).toEqual([]);
  expect(stand.started).toBe(1);
  expect(stand.asked).toBe(all);
});

const CRASHED =
  "The temporary browser crashed twice while capturing the page. Nothing was published.";
const AFTER =
  "The temporary browser crashed while capturing the page, and a fresh one could not finish it. Nothing was published.";
const NOT = "Could not capture the page in a temporary browser. Nothing was published.";

it.each<[End, End, string]>([
  ["exit", "crash", CRASHED],
  ["exit", "refuse", AFTER],
  ["refuse", "exit", NOT],
  ["refuse", "throw", NOT],
  ["throw", "detach", NOT],
])(
  "#6955: a page's look says the browser crashed only when it did: %s, then %s",
  async (first, second, words) => {
    stand.ends = [first, second];
    await expect(look()).rejects.toMatchObject({ name: "ToolRefusal", message: words });
    expect(stand.started).toBe(2);
  },
);

it("#6955: a tab that never gets its page ends at the page's own limit, with no fresh browser", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    stand.finds = ["refused"];
    const said = look().then(
      () => "",
      (error: Error) => error.message,
    );
    await vi.waitFor(() => expect(stand.asked).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(14_000);
    expect(await said).toBe(NOT);
    expect(stand.started).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});
