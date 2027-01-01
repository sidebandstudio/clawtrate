// The panel's buttons while this Mac's update waits, as React draws them.
import { noDesktopUpdates, type ThisMacUpdate } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ThisMacState } from "../src/this-mac-update.ts";
import { ThisMacButton } from "../src/ThisMacUpdate.tsx";

function buttons(step: ThisMacUpdate["step"]) {
  const update: ThisMacUpdate = {
    revision: 1,
    running: { app: "0.2.254", engine: "0.2.254" },
    ready: {
      ...{ id: "offer", version: "0.2.255", app: "0.2.255", engine: "0.2.255" },
      ...{ downloaded: false, blocked: null },
    },
    working: [],
    step,
    last: null,
  };
  const mac = { update, pressed: false } as ThisMacState;
  const html = renderToStaticMarkup(
    createElement(ThisMacButton, {
      ...{ mac, host: noDesktopUpdates, snapshot: null, waitingMessages: "" },
      onOpenUpdates: () => {},
    }),
  );
  const foot = html.slice(html.indexOf("<footer"));
  return [...foot.matchAll(/<button[^>]*>([^<]*)/g)].map(([, label]) => label);
}

it("#9097: while the separate engine waits for its bots the panel offers what the engine still takes", () => {
  expect(buttons({ kind: "waiting", for: "bots" })).toEqual(["Not now", "Update now"]);
  expect(buttons({ kind: "waiting", for: "engine-bots" })).toEqual(["Not now", "Update now"]);
  expect(buttons({ kind: "waiting", for: "engine-bots", out: true })).toEqual(["Update now"]);
  expect(buttons({ kind: "waiting", for: "other" })).toEqual(["Updating…"]);
});
