import type * as ChildProcess from "node:child_process";
import { expect, it, vi } from "vitest";
import { pageRuntime } from "../pages/build.ts";
import { previewInChrome } from "../src/tools/page-preview.ts";
import { compilePage } from "../src/tools/page.ts";

const timing = vi.hoisted(() => ({ late: false }));

// Once late is set, the browser starts 15 s late, past the page's own 14 s, as a first start
// after boot can.
vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof ChildProcess>();
  return {
    ...original,
    spawn: (path: string, args: string[], options: ChildProcess.SpawnOptions) =>
      timing.late
        ? original.spawn("/bin/sh", ["-c", 'sleep 15; exec "$0" "$@"', path, ...args], options)
        : original.spawn(path, args, options),
  };
});

it.skipIf(process.platform === "win32")(
  "F-065 a private preview waits for a browser that is slow to start",
  async ({ skip }) => {
    const { frame, worker, preview } = await pageRuntime();
    const page = await compilePage({ html: "<p>Ready</p>" }, { botId: "example", botsRoot: "" });
    const input = { frame, worker, page, width: 360, offset: 0, dark: true, check: "" };
    const run = () =>
      previewInChrome(preview, input, new AbortController().signal).catch((error: Error) => {
        if (/Preview needs Chrome/.test(error.message)) skip();
        throw error;
      });
    // The browser's first read from a cold disk can take more than the 15 s the late start leaves
    // of its 30 on a loaded runner, so it starts once at its own pace before the late start.
    await run();
    timing.late = true;
    expect(await run()).toMatchObject({ png: expect.stringMatching(/^iVBOR/) });
  },
  100_000,
);
