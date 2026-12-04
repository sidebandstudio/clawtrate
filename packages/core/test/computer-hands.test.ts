// The helper's process (node/computer-hands.ts): its end, when nobody closed it, is told at once.
// The "helper" here is a shell that reads its input and exits; nothing captures or posts.

import { describe, expect, it, vi } from "vitest";
import { helperHands } from "../src/node/computer-hands.ts";

describe("the helper's end", () => {
  it("is told when the helper ends by itself", async () => {
    const hands = helperHands("/bin/sh", ["-c", "exit 3"]);
    const gone = vi.fn();
    hands.onGone(gone);
    await expect(hands.status()).rejects.toThrow("the computer helper ended");
    await vi.waitFor(() => expect(gone).toHaveBeenCalledTimes(1));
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
