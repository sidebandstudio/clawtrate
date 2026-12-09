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
});
