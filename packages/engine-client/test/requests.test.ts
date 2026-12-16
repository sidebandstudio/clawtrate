import { describe, expect, it } from "vitest";
import { createRequests, EngineRefusal } from "../src/requests.ts";

describe("a refused command", () => {
  it("is the engine's sentence, with the one linked task it was refused for", async () => {
    const requests = createRequests("client");
    let sent = "";
    const answer = requests.add("command", "message.send", { taskId: "t1" }, (frame) => {
      sent = frame.id;
      return true;
    });
    // A refusal for one linked task names it in a field of its own, which the error keeps.
    requests.settle({
      t: "result",
      id: sent,
      ok: false,
      reason: "That thread is archived.",
      taskId: "t2",
    });
    const refused = await answer.catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(EngineRefusal);
    expect(refused).toMatchObject({ reason: "That thread is archived." });
    expect((refused as Error).message).toBe("That thread is archived.");
    expect(refused).toMatchObject({ taskId: "t2", linkState: "archived" });
  });

  it("F-770: keeps the refusal's kind when it is one this client knows, and drops any other", async () => {
    const refusedWith = async (kind: unknown) => {
      const requests = createRequests("client");
      let sent = "";
      const answer = requests.add("command", "task.archive", { taskId: "t1" }, (frame) => {
        sent = frame.id;
        return true;
      });
      const frame = { t: "result", id: sent, ok: false, reason: "Not now.", kind } as const;
      requests.settle(frame as Parameters<typeof requests.settle>[0]);
      return (await answer.catch((error: unknown) => error)) as EngineRefusal;
    };
    expect((await refusedWith("active-run")).kind).toBe("active-run");
    for (const kind of [undefined, "something-newer", 7, null])
      expect((await refusedWith(kind)).kind, String(kind)).toBeUndefined();
  });
});
