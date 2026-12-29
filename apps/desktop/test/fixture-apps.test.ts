import { gatewayStamp, initialState } from "@clawtrate/core";
import { expect, it } from "vitest";

it("#7032: the desktop fixture refuses a merge over the page limit", async () => {
  // The fixture draws on a canvas, outside the tests' Node type program.
  const { appsCommand, appsScene } = await import(
    new URL("../src/fixture/apps.ts", import.meta.url).href
  );
  const state = appsScene(
    "filled",
    {
      ...initialState,
      connection: { ...initialState.connection, status: "connected", gatewayId: "fixture" },
    },
    Date.now(),
  );
  const result = await appsCommand(
    {
      type: "setAppValues",
      appId: "app-budget",
      stamp: gatewayStamp(state.connection),
      writeId: "big",
      was: [],
      set: [["b", "x".repeat(32767)]],
    },
    () => state,
    () => {},
  );
  expect(result).toEqual({ outcome: "refused", why: "A page keeps at most 32 KB of text." });
});
