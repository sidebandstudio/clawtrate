// F-514: a finished removal says to move the .openclaw-clawtrate folder before setting up again
// only while that folder is known to be there.
import {
  initialSetupState,
  initialState,
  type ClawtrateBridge,
  type HostInfo,
  type RemovalItemState,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { RemoveOpenClaw } from "../src/setup/RemoveOpenClaw.tsx";

const info: HostInfo = { kind: "desktop", version: "test", devGateway: null, fullControl: true };

const report = (profile: RemovalItemState) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: {
        info,
        getState: () => ({
          ...initialState,
          setup: {
            ...initialSetupState,
            removal: {
              phase: "done",
              step: 3,
              keepData: true,
              refusal: null,
              failure: null,
              report: [
                { item: "service", state: "removed" },
                { item: "profile", state: profile },
                { item: "program", state: "removed" },
              ],
            },
          },
        }),
        subscribe: () => () => {},
      } as unknown as ClawtrateBridge,
      children: createElement(RemoveOpenClaw, { info, onRemoved: () => {} }),
    }),
  );

// The dialog notes the control that opened it as it first renders.
beforeAll(() => vi.stubGlobal("document", { activeElement: null }));

describe("F-514: the removal's report", () => {
  it("says to move the folder first only when it is kept or still there", () => {
    expect(report("kept")).toContain('data-testid="remove-openclaw-again"');
    expect(report("left")).toContain('data-testid="remove-openclaw-again"');
    expect(report("removed")).not.toContain('data-testid="remove-openclaw-again"');
    const unchecked = report("unknown");
    expect(unchecked).toContain("Couldn&#x27;t check");
    expect(unchecked).not.toContain('data-testid="remove-openclaw-again"');
  });
});
