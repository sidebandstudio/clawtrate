import { describe, expect, it } from "vitest";
import { OutcomeUnknownError } from "../src/errors.ts";
import { createRequests, EngineRefusal, NOT_CONNECTED, type Went } from "../src/requests.ts";

describe("a call that goes now or not at all", () => {
  it("fails at once when no socket is ready, and the next connection sends none of it", async () => {
    const requests = createRequests("client");
    const waiting = requests.add("call", "agents.look", {}, () => false);
    const went: Went = { id: null, sends: 0 };
    const code = { code: "made-up" };
    const now = requests.add("call", "agent.sign-in.code", code, () => false, went, true);
    await expect(now).rejects.toThrow(NOT_CONNECTED);
    expect(went).toEqual({ id: "client:2", sends: 0 });
    // What waits as before goes on the next connection; the one that had to go now does not.
    const resent: string[] = [];
    requests.resend((frame) => resent.push(frame.kind));
    expect(resent).toEqual(["agents.look"]);
    requests.fail();
    await expect(waiting).rejects.toBeInstanceOf(OutcomeUnknownError);
  });

  it("goes on the socket ready now, and when that drops before its answer, is never sent again", async () => {
    const requests = createRequests("client");
    let sent = 0;
    const went: Went = { id: null, sends: 0 };
    const send = () => ((sent += 1), true);
    const now = requests.add("call", "agent.sign-in.away", {}, send, went, true);
    expect(sent).toBe(1);
    requests.dropped();
    await expect(now).rejects.toBeInstanceOf(OutcomeUnknownError);
    requests.resend(() => (sent += 1));
    expect(sent).toBe(1);
    expect(went.sends).toBe(1);
  });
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
});
