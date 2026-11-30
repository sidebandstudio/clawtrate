// An answer bound to the gateway its card was shown on (`answerQuestion`'s `stamp`, #57): it never
// goes to another gateway, even one with the same task and question ids at the same address, nor
// across an opening of the task, and an earlier answer whose reply was lost is settled on the
// gateway before another goes. Without a stamp nothing changes (the desktop's answers).

import { describe, expect, it } from "vitest";
import { createBridgeSession, parseBridgeCommand } from "../src/bridge.ts";
import { gatewayStamp, type GatewayStamp } from "../src/types.ts";
import { QUESTIONS_SCOPE, INTERACTIVE_SCOPES } from "../src/scopes.ts";
import { KEY, openTask, questionRecord } from "./client-harness.ts";
import { deferred, GatewayError, sleep, until, type FakeGateway } from "./fake-gateway.ts";

const ASK = "ask_1";

/** A task whose run asks, on a gateway that lists what is open and takes one answer for each. */
async function asked() {
  const opened = await openTask();
  const { gateway } = opened;
  const open = new Map<string, unknown>([[ASK, questionRecord(ASK, "run-1")]]);
  gateway.handlers["question.list"] = () => ({ questions: [...open.values()] });
  gateway.handlers["question.resolve"] = (params) => {
    const sent = params as { id: string; cancel?: boolean; answers?: unknown };
    open.delete(sent.id);
    return sent.cancel ? { status: "cancelled" } : { status: "answered", answers: sent.answers };
  };
  gateway.emit("question.requested", questionRecord(ASK, "run-1"));
  await until(() => opened.transcript().questions[0]?.status === "pending");
  await until(() => opened.client.state.connection.gatewayId === "gateway-test");
  const card = () => opened.transcript().questions[0]!;
  const stamp = (): GatewayStamp => gatewayStamp(opened.client.state.connection);
  return { ...opened, open, card, stamp };
}

/** The connection drops and comes back to the gateway that names itself `id` now. */
async function reconnectTo(
  gateway: FakeGateway,
  client: { state: { connection: { gatewayId: string | null; status: string } } },
  id: string,
) {
  gateway.handlers["gateway.identity.get"] = () => ({ deviceId: id });
  gateway.dropAll();
  await until(
    () =>
      client.state.connection.status === "connected" && client.state.connection.gatewayId === id,
  );
}

describe("an answer stamped with the gateway its card was shown on (#57)", () => {
  it("is refused at once on another gateway with the same task and question ids, and that gateway's card is left as it is", async () => {
    const { client, gateway, card, stamp } = await asked();
    const shown = stamp();
    await reconnectTo(gateway, client, "gateway-b");
    await until(() => card().status === "pending" && !card().submitting);
    await expect(
      client.answerQuestion(KEY, ASK, { color: ["Blue, typed"] }, { stamp: shown }),
    ).rejects.toThrow("made for another gateway");
    await expect(client.dismissQuestion(KEY, ASK, { stamp: shown })).rejects.toThrow(
      "made for another gateway",
    );
    expect(card()).toMatchObject({ submitting: false, error: null });
    await sleep(20);
    expect(gateway.calls("question.resolve")).toEqual([]);
    client.stop();
  });

  it("is refused at once while not connected, and nothing goes once the connection is back", async () => {
    const { client, gateway, card, stamp } = await asked();
    const shown = stamp();
    gateway.refuseConnections = true;
    gateway.dropAll();
    await until(() => client.state.connection.status !== "connected");
    await expect(
      client.answerQuestion(KEY, ASK, { color: [{ option: 0 }] }, { stamp: shown }),
    ).rejects.toThrow("Not connected to the gateway.");
    expect(card()).toMatchObject({ submitting: false, error: null });
    gateway.refuseConnections = false;
    await until(() => client.state.connection.status === "connected");
    await sleep(50);
    expect(gateway.calls("question.resolve")).toEqual([]);
    client.stop();
  });

  it("sends nothing once the task was closed and opened again while it read the options, and leaves the new opening's card as it is", async () => {
    const { client, gateway, open, card, stamp } = await asked();
    const listed = deferred<void>();
    let reads = 0;
    gateway.handlers["question.list"] = async () => {
      reads += 1;
      // The option's read: held until the task has been opened again.
      if (reads === 1) await listed.promise;
      return { questions: [...open.values()] };
    };
    const answering = client.answerQuestion(
      KEY,
      ASK,
      { color: [{ option: 0 }] },
      { stamp: stamp() },
    );
    await until(() => reads === 1);
    client.closeSession(KEY);
    client.openSession(KEY);
    await until(() => reads === 2 && card()?.status === "pending" && !card().submitting);
    listed.resolve();
    await expect(answering).rejects.toThrow("The connection changed");
    expect(card()).toMatchObject({ submitting: false, error: null });
    expect(gateway.calls("question.resolve")).toEqual([]);
    client.stop();
  });

  it("sends nothing when a listener of the card's sent mark closes the task and opens it again", async () => {
    const { client, gateway, card, stamp } = await asked();
    let reopened = false;
    const stop = client.store.subscribe(() => {
      if (reopened || !card()?.sent) return;
      reopened = true;
      client.closeSession(KEY);
      client.openSession(KEY);
    });
    await expect(
      client.answerQuestion(KEY, ASK, { color: ["Teal"] }, { stamp: stamp() }),
    ).rejects.toThrow("The connection changed");
    stop();
    expect(reopened).toBe(true);
    await sleep(20);
    expect(gateway.calls("question.resolve")).toEqual([]);
    await until(() => card()?.status === "pending");
    expect(card().sent ?? null).toBeNull();
    client.stop();
  });

  it("a reply that comes once the task was closed and opened again is not applied to the new opening's card", async () => {
    const { client, gateway, card, stamp } = await asked();
    const reply = deferred<void>();
    const take = gateway.handlers["question.resolve"]!;
    gateway.handlers["question.resolve"] = async (params) => {
      await reply.promise;
      return take(params);
    };
    const answering = client.answerQuestion(KEY, ASK, { color: ["Teal"] }, { stamp: stamp() });
    await until(() => gateway.calls("question.resolve").length === 1);
    client.closeSession(KEY);
    client.openSession(KEY);
    await until(() => card()?.status === "pending" && !card().submitting);
    reply.resolve();
    await expect(answering).rejects.toThrow(
      "The connection changed before Clawtrate could confirm",
    );
    expect(card()).toMatchObject({ status: "pending", submitting: false, error: null });
    client.stop();
  });

  it("after a typed answer's reply was lost, reads the gateway's list before Try again: taken, nothing more goes and the card closes, its outcome not known", async () => {
    const { client, gateway, open, card, stamp } = await asked();
    // The gateway takes the answer and the connection drops before its reply.
    gateway.handlers["question.resolve"] = (params) => {
      open.delete((params as { id: string }).id);
      gateway.dropAll();
      return new Promise(() => {});
    };
    await expect(
      client.answerQuestion(KEY, ASK, { color: ["Teal, typed"] }, { stamp: stamp() }),
    ).rejects.toThrow();
    expect(card().error).not.toBeNull();
    // The reconnect's own list reads are held, so Try again comes before them.
    const relisted = deferred<void>();
    let holding = true;
    gateway.handlers["question.list"] = async () => {
      if (holding) await relisted.promise;
      return { questions: [...open.values()] };
    };
    const reads = gateway.calls("question.list").length;
    await until(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId === "gateway-test" &&
        gateway.calls("question.list").length > reads,
    );
    expect(card()).toMatchObject({ status: "pending", submitting: false });
    holding = false;
    await expect(
      client.answerQuestion(KEY, ASK, { color: ["Teal, typed"] }, { stamp: stamp() }),
    ).rejects.toThrow("That question is no longer open.");
    relisted.resolve();
    expect(gateway.calls("question.resolve")).toHaveLength(1);
    expect(card().status).toBe("closed");
    client.stop();
  });

  it("the read before Try again leaves an answer that came meanwhile as it is", async () => {
    const { client, gateway, open, card, stamp } = await asked();
    const take = gateway.handlers["question.resolve"]!;
    gateway.handlers["question.resolve"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "Try later" });
    };
    await expect(
      client.answerQuestion(KEY, ASK, { color: ["Teal"] }, { stamp: stamp() }),
    ).rejects.toThrow();
    gateway.handlers["question.resolve"] = take;
    const listed = deferred<void>();
    gateway.handlers["question.list"] = async () => {
      await listed.promise;
      return { questions: [...open.values()] };
    };
    // The retry's own read of the list, not one made as the task opened.
    const reads = gateway.calls("question.list").length;
    const retry = client.answerQuestion(KEY, ASK, { color: ["Teal"] }, { stamp: stamp() });
    await until(() => gateway.calls("question.list").length > reads && card().submitting);
    // Another device answers while the list is read, and the list no longer has it.
    open.clear();
    gateway.emit("question.resolved", {
      id: ASK,
      status: "answered",
      answers: { answers: { color: ["Red"] } },
    });
    await until(() => card().status === "answered");
    listed.resolve();
    await expect(retry).rejects.toThrow("That question is no longer open.");
    expect(card()).toMatchObject({ status: "answered", answers: { color: ["Red"] } });
    expect(gateway.calls("question.resolve")).toHaveLength(1);
    client.stop();
  });

  it("a list read that brings no list is a failed read: the card stays open and nothing is sent", async () => {
    const { client, gateway, open, card, stamp } = await asked();
    const take = gateway.handlers["question.resolve"]!;
    gateway.handlers["question.resolve"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "Try later" });
    };
    await expect(
      client.answerQuestion(KEY, ASK, { color: ["Teal"] }, { stamp: stamp() }),
    ).rejects.toThrow();
    gateway.handlers["question.resolve"] = take;
    gateway.handlers["question.list"] = () => ({});
    await expect(
      client.answerQuestion(KEY, ASK, { color: ["Teal"] }, { stamp: stamp() }),
    ).rejects.toThrow("couldn't read the gateway's open questions");
    expect(card()).toMatchObject({ status: "pending", submitting: false });
    expect(card().error).toContain("couldn't read");
    expect(gateway.calls("question.resolve")).toHaveLength(1);
    gateway.handlers["question.list"] = () => ({ questions: [...open.values()] });
    await client.answerQuestion(KEY, ASK, { color: ["Teal"] }, { stamp: stamp() });
    expect(card().status).toBe("answered");
    client.stop();
  });

  it("after a dismissal's reply was lost, Try again goes once the gateway's list shows the question still open", async () => {
    const { client, gateway, open, card, stamp } = await asked();
    const take = gateway.handlers["question.resolve"]!;
    gateway.handlers["question.resolve"] = () => {
      // Lost before the gateway took it.
      gateway.dropAll();
      return new Promise(() => {});
    };
    await expect(client.dismissQuestion(KEY, ASK, { stamp: stamp() })).rejects.toThrow();
    await until(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId === "gateway-test",
    );
    await until(() => card().status === "pending" && !card().submitting);
    gateway.handlers["question.resolve"] = take;
    const reads = gateway.calls("question.list").length;
    await client.dismissQuestion(KEY, ASK, { stamp: stamp() });
    expect(gateway.calls("question.list")).toHaveLength(reads + 1);
    expect(gateway.calls("question.resolve")).toEqual([
      { id: ASK, cancel: true },
      { id: ASK, cancel: true },
    ]);
    expect(open.size).toBe(0);
    expect(card().status).toBe("dismissed");
    client.stop();
  });

  it("waiting for access to answer, asks no other gateway for it after a reconnect lands there", async () => {
    const opened = await openTask({
      held: INTERACTIVE_SCOPES.filter((scope) => scope !== QUESTIONS_SCOPE),
    });
    const { client, gateway, transcript } = opened;
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-1" });
    gateway.handlers["device.scopes.waitUpgrade"] = () => deferred<unknown>().promise;
    gateway.emit("question.requested", questionRecord(ASK, "run-1"));
    await until(() => transcript().questions[0]?.status === "pending");
    await until(() => client.state.connection.gatewayId === "gateway-test");
    const answering = client.answerQuestion(
      KEY,
      ASK,
      { color: ["Blue"] },
      { stamp: gatewayStamp(client.state.connection) },
    );
    const refused = expect(answering).rejects.toThrow("made for another gateway");
    await until(() => gateway.calls("device.scopes.requestUpgrade").length === 1);
    await reconnectTo(gateway, client, "gateway-b");
    await refused;
    await sleep(30);
    expect(gateway.calls("device.scopes.requestUpgrade")).toHaveLength(1);
    expect(gateway.calls("question.resolve")).toEqual([]);
    client.stop();
  });

  it("over a bridge, a Try again that reads the list first goes nothing once its chat is left; one already on its way still settles its card", async () => {
    const { client, gateway, open, card, stamp } = await asked();
    const take = gateway.handlers["question.resolve"]!;
    gateway.handlers["question.resolve"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "Try later" });
    };
    await expect(
      client.answerQuestion(KEY, ASK, { color: ["Teal"] }, { stamp: stamp() }),
    ).rejects.toThrow();
    gateway.handlers["question.resolve"] = take;
    const answer = (session: ReturnType<typeof createBridgeSession>) =>
      session.apply({
        type: "answerQuestion",
        key: KEY,
        questionId: ASK,
        answers: { color: ["Teal"] },
        stamp: stamp(),
      });
    // The chat is left while the list is read: nothing goes.
    const listed = deferred<void>();
    gateway.handlers["question.list"] = async () => {
      await listed.promise;
      return { questions: [...open.values()] };
    };
    const left = createBridgeSession(client);
    await left.apply({ type: "openSession", key: KEY });
    // The retry's own read of the list, not one the session's opening made.
    const reads = gateway.calls("question.list").length;
    const retried = answer(left);
    await until(() => gateway.calls("question.list").length > reads);
    await left.apply({ type: "closeSession", key: KEY });
    listed.resolve();
    await expect(retried).rejects.toThrow();
    expect(gateway.calls("question.resolve")).toHaveLength(1);
    // On its way when the chat is left: its reply settles the card.
    const reply = deferred<void>();
    gateway.handlers["question.resolve"] = async (params) => {
      await reply.promise;
      return take(params);
    };
    await until(() => card().status === "pending" && !card().submitting);
    const going = createBridgeSession(client);
    await going.apply({ type: "openSession", key: KEY });
    const sent = answer(going);
    await until(() => gateway.calls("question.resolve").length === 2);
    await going.apply({ type: "closeSession", key: KEY });
    reply.resolve();
    await sent;
    expect(card().status).toBe("answered");
    client.stop();
  });

  it("keeps its stamp when the command comes over a bridge, and refuses a malformed one", () => {
    const stamp = { gatewayId: "gateway-test", target: 3 };
    for (const command of [
      { type: "answerQuestion", key: KEY, questionId: ASK, answers: { color: ["Teal"] }, stamp },
      { type: "dismissQuestion", key: KEY, questionId: ASK, stamp },
    ] as const) {
      expect(parseBridgeCommand(command)).toEqual(command);
      expect(() => parseBridgeCommand({ ...command, stamp: { gatewayId: 7 } })).toThrow();
    }
    expect(parseBridgeCommand({ type: "dismissQuestion", key: KEY, questionId: ASK })).toEqual({
      type: "dismissQuestion",
      key: KEY,
      questionId: ASK,
    });
  });

  it("without a stamp, an answer after a failed one goes as before, with no read first", async () => {
    const { client, gateway, card } = await asked();
    const take = gateway.handlers["question.resolve"]!;
    gateway.handlers["question.resolve"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "Try later" });
    };
    await expect(client.answerQuestion(KEY, ASK, { color: ["Teal"] })).rejects.toThrow();
    gateway.handlers["question.resolve"] = take;
    const reads = gateway.calls("question.list").length;
    await client.answerQuestion(KEY, ASK, { color: ["Teal"] });
    expect(gateway.calls("question.list")).toHaveLength(reads);
    expect(card().status).toBe("answered");
    client.stop();
  });
});
