import {
  CONNECTION_CHANGED,
  initialState,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { BridgeProvider, useBridge } from "../src/bridge.tsx";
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
