import {
  CONNECTION_CHANGED,
  initialState,
  type BotHome,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { BridgeProvider, useBridge } from "../src/bridge.tsx";
import { homeName, namesHomes } from "../src/computer-title.ts";
import { act, create, type Renderer } from "./rail-harness.ts";

it("#3721: a late submit or approval from the previous machine cannot reach a matching task", async () => {
  let state: ClawtrateState = { ...initialState, botHomeId: "here" };
  const send = vi.fn(async () => {});
  const invoke = vi.fn(async () => {});
  const host = {
    getState: () => state,
    subscribe: () => () => {},
    send,
    invoke,
  } as unknown as ClawtrateBridge;
  let drawn!: ClawtrateBridge;
  function Controls() {
    drawn = useBridge();
    return null;
  }
  let tree!: Renderer;
  await act(() => {
    tree = create(
      createElement(BridgeProvider, { bridge: host, children: createElement(Controls) }),
    );
  });
  const key = "agent:otto:main";
  state = { ...state, botHomeId: "studio" };
  await expect(
    drawn.send({ type: "sendMessage", key, text: "Local draft", mode: "auto", attachmentIds: [] }),
  ).rejects.toThrow(CONNECTION_CHANGED);
  await expect(
    drawn.invoke({
      type: "resolveApproval",
      key,
      approvalId: "same",
      decision: "allow-once",
      expiresInDays: null,
    }),
  ).rejects.toThrow(CONNECTION_CHANGED);
  state = {
    ...state,
    botHomeId: "here",
    connection: { ...state.connection, status: "connected", gatewayId: "one" },
    botHomes: [
      { id: "here", name: "This Mac", current: true, connected: false, bots: [], tasksByBot: {} },
    ],
  };
  await expect(drawn.invoke({ type: "newTask", botId: "otto", label: null })).rejects.toThrow(
    CONNECTION_CHANGED,
  );
  state = { ...state, botHomes: [{ ...state.botHomes![0]!, connected: true, gatewayId: "two" }] };
  await expect(drawn.invoke({ type: "newTask", botId: "otto", label: null })).rejects.toThrow(
    CONNECTION_CHANGED,
  );
  expect(send).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
  await act(() => tree.unmount());
});

it("#4124: until when the app's own bots work stands apart from the computer's name", () => {
  expect(homeName("This Mac, while Clawtrate is open")).toEqual({
    name: "This Mac",
    until: "while Clawtrate is open",
  });
  expect(homeName("this Mac")).toEqual({ name: "This Mac" });
  // A person's own name, or a computer's, stays as it is written.
  expect(homeName("studio, upstairs")).toEqual({ name: "studio, upstairs" });
});

it("#4124: the bots say which computer they are on unless the app's own engine beside this Mac's is empty", () => {
  const bots = [{ id: "otto", name: "Otto" }] as unknown as BotHome["bots"];
  const home = (id: string, more: Partial<BotHome>): BotHome => ({
    ...{ id, name: id, kind: "code", current: false, connected: true, bots, tasksByBot: {} },
    ...more,
  });
  const own = home("own", { kind: "here" });
  const empty = home("own", { kind: "here", bots: [] });
  const thisMac = home("background", { thisMac: true });
  const studio = home("studio", {});
  expect(namesHomes(undefined)).toBe(false);
  expect(namesHomes([own, thisMac])).toBe(true);
  expect(namesHomes([empty, thisMac])).toBe(false);
  // With a third computer there is one to tell apart.
  expect(namesHomes([empty, thisMac, studio])).toBe(true);
  // Beside any other computer it is as it was.
  expect(namesHomes([empty, studio])).toBe(true);
});
