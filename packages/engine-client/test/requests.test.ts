import type * as Wire from "@clawtrate/engine/wire";
import { describe, expect, it, vi } from "vitest";
import { decodeServerFrame } from "../src/socket.ts";
import { createRequests, EngineRefusal } from "../src/requests.ts";

// A client that knows question codes but predates the program and effort endings. The current
// client's full list is exercised over the socket in ask.test.ts.
vi.mock("@clawtrate/engine/wire", async (original) => {
  const wire = await original<typeof Wire>();
  return {
    ...wire,
    ASK_END_KINDS: wire.ASK_END_KINDS.filter(
      (kind) =>
        !["declined", "incomplete", "program-limit", "effort-not-offered", "unsupported"].includes(
          kind,
        ),
    ),
  };
});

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

describe("F-787: a refused question", () => {
  it("keeps the first-reply timeout on the answer frame", async () => {
    const requests = createRequests("client");
    let id = "";
    const answer = requests.add("call", "agent.ask", {}, (frame) => {
      id = frame.id;
      return true;
    });
    const reason = "Codex didn't start a reply within 10 minutes.";
    const kind = "timed-out-first-reply";
    const frame = decodeServerFrame(JSON.stringify({ t: "answer", id, ok: false, reason, kind }));
    if (frame?.t !== "answer") throw new Error("The client dropped the answer.");
    requests.settle(frame);
    await expect(answer).rejects.toMatchObject({ reason, kind });
  });

  it("settles with the sentence even when the code is missing, unknown or malformed", async () => {
    const requests = createRequests("client");
    for (const kind of [
      "wrong-shape",
      "declined",
      "incomplete",
      "program-limit",
      "effort-not-offered",
      "unsupported",
      undefined,
      "something-newer",
      "active-run",
      7,
      null,
      ["stopped"],
    ]) {
      let id = "";
      const answer = requests.add("call", "agent.ask", {}, (frame) => {
        id = frame.id;
        return true;
      });
      const reason = "The answer wasn't in the shape asked for.";
      const frame = decodeServerFrame(JSON.stringify({ t: "answer", id, ok: false, reason, kind }));
      if (frame?.t !== "answer") throw new Error("The client dropped the answer.");
      requests.settle(frame);
      await expect(answer).rejects.toMatchObject({
        reason,
        kind: kind === "wrong-shape" ? kind : undefined,
      });
    }
  });
});
