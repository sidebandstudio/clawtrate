// How the iPhone checks open a bot's task list from Home (#2236). A tap that lands on another bot
// happens only when Home's rows move at the wrong moment, so the steps' order is proven here.

import { describe, expect, it } from "vitest";
import { openBotTasks, still } from "../simulator/harness.ts";

describe("opening a bot's task list from Home", () => {
  it("#2236: waits for Home to be still before the tap, and for that bot's own list after it", () => {
    const steps = openBotTasks("pip");
    const tap = steps.findIndex((step) => JSON.stringify(step) === '{"tapOn":{"id":"bot-pip"}}');
    expect(tap).toBeGreaterThan(0);
    expect(steps.slice(0, tap)).toContain(still);
    expect(steps.at(-1)).toEqual({
      extendedWaitUntil: { visible: { id: "bot-tasks-pip" }, timeout: 20_000 },
    });
  });
});
