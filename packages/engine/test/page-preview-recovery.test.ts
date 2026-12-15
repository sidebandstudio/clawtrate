import type * as ChildProcess from "node:child_process";
import type { Writable } from "node:stream";
import { beforeEach, expect, it, vi } from "vitest";
import { pageRuntime } from "../pages/build.ts";
import { previewInChrome } from "../src/tools/page-preview.ts";
import { compilePage } from "../src/tools/page.ts";

// Each temporary browser can be given one fault, injected when the preview asks the page for
// its report, the moment the logged CI failures happened:
// - exit: the browser's main process ends by SIGTRAP, as on freshly booted runners;
// - crash: the tab's renderer is killed, and the pending command never gets an answer. The
//   browser names its processes but not which tab each draws, so every renderer of this
//   temporary browser is ended, by the id it gives;
// - context: the command answers "Cannot find context with specified id";
// - throw: the preview's own function fails in the browser, so its report is empty.
type Fault = "exit" | "crash" | "context" | "throw";
/** The id of the test's own question to the browser, out of the preview's way. */
const PROCESSES = 1e6;
// What each browser said back, other than plain answers, printed when a check fails.
const browsers = vi.hoisted(() => ({
  started: 0,
  faults: [] as (Fault | undefined)[],
  heard: [] as string[][],
}));
vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof ChildProcess>();
  return {
    ...original,
    spawn: (path: string, args: string[], options: ChildProcess.SpawnOptions) => {
      const child = original.spawn(path, args, options);
      const fault = browsers.faults[browsers.started++];
      const heard: string[] = [];
      browsers.heard.push(heard);
      const begun = Date.now();
      const note = (line: string) => heard.push(`${Date.now() - begun} ms ${line}`);
      let buffer = "";
      child.stdio[4]!.on("data", (chunk) => {
        buffer += String(chunk);
        let at;
        while ((at = buffer.indexOf("\0")) !== -1) {
          const { id, method, params, error, result } = JSON.parse(buffer.slice(0, at));
          buffer = buffer.slice(at + 1);
          if (method) note(`${method} ${JSON.stringify(params).slice(0, 160)}`);
          else if (error) note(`answer ${id}: ${JSON.stringify(error)}`);
          else if (id === PROCESSES) {
            const renderers = (result.processInfo as { type: string; id: number }[])
              .filter((each) => each.type === "renderer")
              .map((each) => each.id)
              .filter((pid) => Number.isInteger(pid) && pid > 1 && pid !== child.pid);
            note(`killing renderers ${renderers.join(", ") || "(none listed)"}`);
            for (const pid of renderers) {
              try {
                process.kill(pid, "SIGKILL");
              } catch (error) {
                note(`renderer ${pid}: ${(error as Error).message}`);
              }
            }
          }
        }
      });
      child.on("exit", (code, signal) => note(`exit ${code ?? signal}`));
      const pipe = child.stdio[3] as Writable;
      const write = pipe.write.bind(pipe);
      pipe.write = ((chunk: string) => {
        if (!fault || !chunk.includes('"Runtime.callFunctionOn"')) return write(chunk);
        const command = JSON.parse(chunk.slice(0, -1));
        if (fault === "context") {
          delete command.params.objectId;
          command.params.executionContextId = 987654;
        }
        if (fault === "throw")
          command.params.functionDeclaration = "async () => { throw new Error('Lost.'); }";
        const written = write(JSON.stringify(command) + "\0");
        note(`fault ${fault}`);
        if (fault === "exit") child.kill("SIGTRAP");
        if (fault === "crash")
          write(JSON.stringify({ id: PROCESSES, method: "SystemInfo.getProcessInfo" }) + "\0");
        return written;
      }) as typeof pipe.write;
      return child;
    },
  };
});

beforeEach(({ onTestFailed }) => {
  browsers.started = 0;
  browsers.faults = [];
  browsers.heard = [];
  onTestFailed(() => {
    const lines = browsers.heard.map((heard, index) => [`Browser ${index + 1}:`, ...heard]);
    console.log(lines.flat().join("\n"));
  });
});

async function preview(html: string, skip: () => never) {
  const { frame, worker, preview } = await pageRuntime();
  const page = await compilePage({ html }, { botId: "example", botsRoot: "" });
  const input = { frame, worker, page, width: 360, offset: 0, dark: true, check: "" };
  return previewInChrome(preview, input, new AbortController().signal).catch((error: Error) => {
    if (/Preview needs Chrome/.test(error.message)) skip();
    throw error;
  });
}

it.skipIf(process.platform === "win32").for<Fault>(["exit", "crash", "context", "throw"])(
  "F-065 a preview survives a temporary browser that fails mid-capture (%s)",
  { timeout: 60_000 },
  async (fault, { skip }) => {
    browsers.faults = [fault];
    const result = await preview("<p>Ready</p>", skip);
    expect(result).toMatchObject({ png: expect.stringMatching(/^iVBOR/) });
    expect(browsers.started).toBe(2);
  },
);

it.skipIf(process.platform === "win32")(
  "F-065 a second failure is reported plainly, after one fresh browser and no more",
  async ({ skip }) => {
    browsers.faults = ["exit", "crash", "exit"];
    await expect(preview("<p>Ready</p>", skip)).rejects.toThrow(
      "The temporary browser crashed twice while capturing the page. Nothing was published.",
    );
    expect(browsers.started).toBe(2);
  },
  60_000,
);

it.skipIf(process.platform === "win32")(
  "F-065 a page's own error comes back from the first browser, with no second try",
  async ({ skip }) => {
    const result = await preview(`<script>throw new Error("Deck broke")</script>`, skip);
    expect(JSON.stringify(result)).toMatch(/Deck broke/);
    expect(result).not.toHaveProperty("png");
    expect(browsers.started).toBe(1);
  },
  60_000,
);
