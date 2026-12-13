// The fixture's state made the engine's, for the Routines view and a bot's memory: its one
// flag, the engine inside this app on this Mac with its owner, and no check-ins of a bot's own,
// since the engine's check-ins are its routines. The fixture's routines and memory stay as they
// are; they are made up (apps/desktop/src/fixture/routines.ts).
import type { Page } from "@playwright/test";
import type { ClawtrateBridge, ClawtrateState } from "../packages/core/src/index.ts";

export async function onEngine(page: Page): Promise<void> {
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: ClawtrateBridge & {
        setState(change: (state: ClawtrateState) => ClawtrateState): void;
      };
    };
    // The engine doesn't answer a bot's own check-ins.
    const send = clawtrateFixture.send.bind(clawtrateFixture);
    clawtrateFixture.send = ((command: { type: string }) =>
      command.type === "refreshCheckIns"
        ? Promise.reject(new Error("This isn't available yet."))
        : send(command as never)) as ClawtrateBridge["send"];
    clawtrateFixture.setState(({ checkIns: _, ...state }) => ({
      ...state,
      connection: {
        ...state.connection,
        engine: true,
        computer: "this Mac",
        scopes: [...new Set([...state.connection.scopes, "owner"])],
      },
    }));
  });
}
