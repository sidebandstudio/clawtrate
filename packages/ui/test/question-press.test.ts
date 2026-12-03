// #1255: the desktop's question card sends its answer and its dismissal stamped with where the
// card was drawn (`pressQuestion`), through a bridge to core's client and a fake gateway. Another
// gateway at the same address is sent nothing and the card says so in core's words; Try again
// after a lost reply reads the gateway's list first, so nothing is answered twice.

import { createBridgeSession, type BridgeCommand, type ClawtrateClient } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { KEY, openTask, questionRecord } from "../../core/test/client-harness.ts";
import { deferred, until, type FakeGateway } from "../../core/test/fake-gateway.ts";
import { mayDispatch } from "../src/cards/model.ts";
import { failureWords, pressQuestion } from "../src/cards/question-press.ts";
import { shownStamp } from "../src/stamp.ts";

const ASK = "ask_1";
const ANOTHER_GATEWAY = "This change was made for another gateway, so nothing was sent.";

/** A task whose run asks, on a gateway that lists what is open and takes one answer for each. */
async function asked(options: { canAnswer?: boolean } = {}) {
  const opened = await openTask();
  const { gateway, client } = opened;
  const open = new Map<string, unknown>([[ASK, questionRecord(ASK, "run-1")]]);
  gateway.handlers["question.list"] = () => ({ questions: [...open.values()] });
  gateway.handlers["question.resolve"] = (params) => {
    const sent = params as { id: string; cancel?: boolean; answers?: unknown };
    open.delete(sent.id);
    return sent.cancel ? { status: "cancelled" } : { status: "answered", answers: sent.answers };
  };
  gateway.emit("question.requested", questionRecord(ASK, "run-1"));
  await until(() => opened.transcript().questions[0]?.status === "pending");
  await until(() => client.state.connection.gatewayId === "gateway-test");
  // The desktop's view of it: the bridge the stamp's wait reads, and the card environment's
  // `invoke`, which sends nothing this connection may not answer (`mayDispatch`).
  const session = createBridgeSession(client);
  await session.apply({ type: "openSession", key: KEY });
  const commands: BridgeCommand[] = [];
  const bridge = {
    getState: () => client.state,
    subscribe: (listener: (state: ClawtrateClient["state"]) => void) =>
      client.store.subscribe(() => listener(client.state)),
  };
  const connection = () => ({
    ...client.state.connection,
    canAnswer: options.canAnswer ?? client.state.connection.canAnswer,
  });
  const invoke = (command: BridgeCommand) => {
    if (!mayDispatch(command, connection()))
      return Promise.reject(new Error("This connection may not do that."));
    commands.push(command);
    return session.apply(command);
  };
  const card = () => opened.transcript().questions[0]!;
  // The card as drawn now.
  const shown = shownStamp(client.state.connection);
  const answer = () =>
    pressQuestion(bridge, invoke, shown, {
      type: "answerQuestion",
      key: KEY,
      questionId: ASK,
      answers: { color: ["Teal"] },
    });
  const dismiss = () =>
    pressQuestion(bridge, invoke, shown, { type: "dismissQuestion", key: KEY, questionId: ASK });
  return { ...opened, open, card, commands, answer, dismiss };
}

/** The connection drops and comes back to the gateway that names itself `id` now. */
async function reconnectTo(gateway: FakeGateway, client: ClawtrateClient, id: string) {
  gateway.handlers["gateway.identity.get"] = () => ({ deviceId: id });
  gateway.dropAll();
  await until(
    () =>
      client.state.connection.status === "connected" && client.state.connection.gatewayId === id,
  );
}

describe("the desktop's question card answers only the gateway it was drawn on (#1255)", () => {
  it("after the gateway changed at the same address, neither an answer nor a dismissal is sent, and the card says so in the other-gateway words", async () => {
    const { client, gateway, card, answer, dismiss } = await asked();
    await reconnectTo(gateway, client, "gateway-b");
    await until(() => card().status === "pending" && !card().submitting);
    expect(await answer()).toBe(ANOTHER_GATEWAY);
    expect(await dismiss()).toBe(ANOTHER_GATEWAY);
    expect(gateway.calls("question.resolve")).toEqual([]);
    expect(card()).toMatchObject({ status: "pending", submitting: false, error: null });
    client.stop();
  });

  it("Try again after a lost answer that did arrive sends nothing more, and the card settles", async () => {
    const { client, gateway, open, card, answer } = await asked();
    // The gateway takes the answer and the connection drops before its reply.
    gateway.handlers["question.resolve"] = (params) => {
      open.delete((params as { id: string }).id);
      gateway.dropAll();
      return new Promise(() => {});
    };
    expect(await answer()).not.toBeNull();
    // The reconnect's own reads of the list are held, so Try again comes before them.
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
        gateway.calls("question.list").length > reads,
    );
    expect(card()).toMatchObject({ status: "pending", submitting: false });
    holding = false;
    expect(await answer()).toBe("That question is no longer open.");
    relisted.resolve();
    expect(gateway.calls("question.resolve")).toHaveLength(1);
    expect(card().status).toBe("closed");
    client.stop();
  });

  it("Try again after a lost answer that didn't arrive is sent once", async () => {
    const { client, gateway, open, card, answer } = await asked();
    const take = gateway.handlers["question.resolve"]!;
    // Lost before the gateway took it.
    gateway.handlers["question.resolve"] = () => {
      gateway.dropAll();
      return new Promise(() => {});
    };
    expect(await answer()).not.toBeNull();
    await until(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId === "gateway-test",
    );
    await until(() => card().status === "pending" && !card().submitting);
    gateway.handlers["question.resolve"] = take;
    const reads = gateway.calls("question.list").length;
    expect(await answer()).toBeNull();
    // The gateway's list was read first, and showed it still open.
    expect(gateway.calls("question.list")).toHaveLength(reads + 1);
    expect(gateway.calls("question.resolve")).toEqual([
      { id: ASK, answers: { answers: { color: ["Teal"] } } },
      { id: ASK, answers: { answers: { color: ["Teal"] } } },
    ]);
    expect(open.size).toBe(0);
    expect(card().status).toBe("answered");
    client.stop();
  });

  it("an ordinary answer on one gateway goes as before, with the stamp it was drawn with", async () => {
    const { client, gateway, card, commands, answer } = await asked();
    const target = client.state.connection.target;
    expect(await answer()).toBeNull();
    expect(commands).toEqual([
      {
        type: "answerQuestion",
        key: KEY,
        questionId: ASK,
        answers: { color: ["Teal"] },
        stamp: { gatewayId: "gateway-test", target },
      },
    ]);
    expect(gateway.calls("question.resolve")).toEqual([
      { id: ASK, answers: { answers: { color: ["Teal"] } } },
    ]);
    expect(card()).toMatchObject({ status: "answered", error: null });
    client.stop();
  });

  it("an ordinary dismissal on one gateway goes as before, with the stamp it was drawn with", async () => {
    const { client, gateway, card, commands, dismiss } = await asked();
    const target = client.state.connection.target;
    expect(await dismiss()).toBeNull();
    expect(commands).toEqual([
      {
        type: "dismissQuestion",
        key: KEY,
        questionId: ASK,
        stamp: { gatewayId: "gateway-test", target },
      },
    ]);
    expect(gateway.calls("question.resolve")).toEqual([{ id: ASK, cancel: true }]);
    expect(card()).toMatchObject({ status: "dismissed", error: null });
    client.stop();
  });

  it("on a connection that may not answer, neither an answer nor a dismissal is sent", async () => {
    const { client, gateway, card, commands, answer, dismiss } = await asked({ canAnswer: false });
    expect(await answer()).toBe("This connection may not do that.");
    expect(await dismiss()).toBe("This connection may not do that.");
    expect(commands).toEqual([]);
    expect(gateway.calls("question.resolve")).toEqual([]);
    expect(card()).toMatchObject({ status: "pending", submitting: false, error: null });
    client.stop();
  });

  it("the card's line says what core recorded first, and a refusal only until the card's words change", () => {
    // Refused at once, not recorded: the card's words are what they were at the press.
    expect(failureWords({ words: ANOTHER_GATEWAY, over: null }, null)).toBe(ANOTHER_GATEWAY);
    expect(failureWords({ words: ANOTHER_GATEWAY, over: "Try later" }, "Try later")).toBe(
      ANOTHER_GATEWAY,
    );
    // Recorded on the card as well as thrown: the card's words.
    expect(failureWords({ words: "Error: Try later", over: null }, "Try later")).toBe("Try later");
    // The card's words changed since: the newer words, not the old refusal.
    expect(failureWords({ words: ANOTHER_GATEWAY, over: null }, "Gone")).toBe("Gone");
    expect(failureWords({ words: ANOTHER_GATEWAY, over: "Try later" }, null)).toBeNull();
    expect(failureWords(null, "Try later")).toBe("Try later");
  });
});
