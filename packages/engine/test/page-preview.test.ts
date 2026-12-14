import type * as ChildProcess from "node:child_process";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pageRuntime } from "../pages/build.ts";
import { previewInChrome } from "../src/tools/page-preview.ts";
import { compilePage } from "../src/tools/page.ts";

// The real browser, started late or failing as it starts, as a machine's browser can.
const browser = vi.hoisted(() => ({ starts: 0, failing: 0, delay: 0 }));
vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof ChildProcess>();
  return {
    ...original,
    spawn: (path: string, args: string[], options: ChildProcess.SpawnOptions) =>
      original.spawn(
        "/bin/sh",
        [
          "-c",
          ++browser.starts <= browser.failing ? "exit 1" : `sleep ${browser.delay}; exec "$0" "$@"`,
          path,
          ...args,
        ],
        options,
      ),
  };
});

beforeEach(() => Object.assign(browser, { starts: 0, failing: 0, delay: 0 }));

async function preview(skip: () => never) {
  const { frame, worker, preview } = await pageRuntime();
  const page = await compilePage({ html: "<p>Ready</p>" }, { botId: "example", botsRoot: "" });
  const input = { frame, worker, page, width: 360, offset: 0, dark: true, check: "" };
  return previewInChrome(preview, input, new AbortController().signal).catch((error: Error) => {
    if (/Preview needs Chrome/.test(error.message)) skip();
    throw error;
  });
}

describe.skipIf(process.platform === "win32")("F-065 a private preview's browser", () => {
  it("F-065 a private preview waits for a browser that is slow to start", async ({ skip }) => {
    browser.delay = 15;
    expect(await preview(skip)).toMatchObject({ png: expect.stringMatching(/^iVBOR/) });
  }, 60_000);

  it("F-065 a private preview starts a fresh browser once when one fails as it starts", async ({
    skip,
  }) => {
    browser.failing = 1;
    expect(await preview(skip)).toMatchObject({ png: expect.stringMatching(/^iVBOR/) });
    expect(browser.starts).toBe(2);
  });

  it("F-065 a private preview gives up on a browser that fails to start twice", async ({
    skip,
  }) => {
    browser.failing = 2;
    await expect(preview(skip)).rejects.toThrow(
      "Could not capture the page in a temporary browser. Nothing was published.",
    );
    expect(browser.starts).toBe(2);
  });
});
