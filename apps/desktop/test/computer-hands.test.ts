// The helper's process (node/computer-hands.ts): its end, when nobody closed it, is told at once.
// The "helper" here is a shell that reads its input and exits; nothing captures or posts.

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { helperHands } from "@clawtrate/core/node";

describe("the helper's end", () => {
  it("is told when the helper ends by itself", async () => {
    const hands = helperHands("/bin/sh", ["-c", "exit 3"]);
    const gone = vi.fn();
    hands.onGone(gone);
    await expect(hands.status()).rejects.toThrow("the computer helper ended");
    await vi.waitFor(() => expect(gone).toHaveBeenCalledTimes(1));
  });

  it("fails calls at once when the helper has stopped reading, before it ends", async () => {
    // It closes its input, says so in a file, and lives on: a write after that fails with EPIPE.
    const dir = mkdtempSync(join(tmpdir(), "helper-closed-"));
    const closed = join(dir, "closed");
    const hands = helperHands("/bin/sh", ["-c", 'exec 0<&-; : > "$0"; sleep 10', closed]);
    try {
      const first = hands.status().catch((error: Error) => error.message);
      // However long a loaded runner takes to start the shell.
      await vi.waitFor(() => expect(existsSync(closed)).toBe(true), { timeout: 4000 });
      const second = hands.displays().catch((error: Error) => error.message);
      expect(await second).toBe("the computer helper ended");
      expect(await first).toBe("the computer helper ended");
    } finally {
      hands.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails only its own calls: an old helper's end after a new one was asked fails nothing new", async () => {
    // Answers each request after 0.6 s; once its input is closed it ends 0.3 s later.
    const answers = [
      "-c",
      'while IFS= read -r line; do sleep 0.6; id=$(printf %s "$line" | sed -E \'s/.*"id":([0-9]+).*/\\1/\'); printf \'{"id":%s,"result":{"screen":true}}\\n\' "$id"; done; sleep 0.3',
    ];
    const hands = helperHands("/bin/sh", answers);
    try {
      expect(await hands.status()).toEqual({ screen: true });
      // Set-up closes the helper it asked and asks a new one at once; the old one ends meanwhile.
      hands.close();
      expect(await hands.status()).toEqual({ screen: true });
    } finally {
      hands.close();
    }
  });

  it("is not told when the app closed it on purpose", async () => {
    const hands = helperHands("/bin/sh", ["-c", "cat > /dev/null"]);
    const gone = vi.fn();
    hands.onGone(gone);
    const asked = hands.status().catch((error: Error) => error.message);
    hands.close();
    expect(await asked).toBe("the computer helper ended");
    expect(gone).not.toHaveBeenCalled();
  });
});
