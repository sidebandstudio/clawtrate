// The engine's own update from the desktop app (F-790): the card in the title bar's panel and in
// Settings › Updates for each step, the title bar's button while it runs, and the window's line
// while the engine restarts.
import {
  createStore,
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineUpdateState,
  type Task,
  type TaskStatus,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createEngineUpdates } from "../../engine-client/src/engine-update.ts";
import { NotAvailable } from "../../engine-client/src/errors.ts";
import { EngineRefusal } from "../../engine-client/src/requests.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { engineCard, engineCheckDue, workingBots } from "../src/engine-update.ts";
import { botsElsewhere } from "../src/format.ts";
import { footWords } from "../src/OtherComputer.tsx";
import { stripFor } from "../src/StatusStrip.tsx";
import { UpdateAnnouncer } from "../src/TitleBar.tsx";
import { updateEntry } from "../src/update-entry.ts";
import { EngineUpdate } from "../src/Updates.tsx";

type Node = { type: string; children: (Node | string)[] | null };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): {
    toJSON(): Node | Node[] | null;
    update(element: unknown): void;
    unmount(): void;
  };
  act(work: () => Promise<void> | void): Promise<void>;
};

const behind = { computer: "Devbox", version: "0.0.9", app: "0.1.0" };
/** What the engine's check answered: a newer release is out. */
const AVAILABLE: EngineUpdateState = { phase: "available", current: "0.0.9", newest: "0.1.0" };
const NAMES = ["Pip", "Otto", "Ada", "Juniper"];

/** Devbox's engine, with the first `busy` bots at work as `status` says, at `engineUpdate`. */
function at(
  engineUpdate?: EngineUpdateState,
  busy = 0,
  status: TaskStatus = "running",
  change: Partial<ClawtrateState["connection"]> = {},
): ClawtrateState {
  return {
    ...initialState,
    bots: NAMES.map((name) => ({ id: name.toLowerCase(), name }) as Bot),
    tasksByBot: Object.fromEntries(
      NAMES.map((name, index) => [
        name.toLowerCase(),
        [{ key: name, status: index < busy ? status : "done" } as Task],
      ]),
    ),
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      computer: "Devbox",
      ...change,
    },
    ...(engineUpdate && { engineUpdate }),
  };
}

describe("F-790: the engine's update card", () => {
  it("offers Update engine while nothing runs, in one grey sentence", () => {
    expect(engineCard(behind, at(AVAILABLE))).toEqual({
      title: "Engine 0.0.9 is behind Clawtrate 0.1.0",
      line: "Updating restarts the engine on Devbox for about a minute.",
      actions: [{ label: "Update engine", send: "update", filled: true }],
    });
    // An update that came back is ready again; the notice says so.
    expect(engineCard(behind, at({ phase: "updated", from: "0.0.9", to: "0.1.0" }))?.title).toBe(
      "Engine 0.0.9 is behind Clawtrate 0.1.0",
    );
  });

  it("says who is working, and waits for them unless the person says now", () => {
    expect(engineCard(behind, at(AVAILABLE, 1))).toMatchObject({
      line: "Pip is working, so updating now stops it.",
      actions: [
        { label: "Update when it finishes", send: "update", filled: true },
        { label: "Update now", send: "now" },
      ],
    });
    expect(engineCard(behind, at(AVAILABLE, 2, "queued"))).toMatchObject({
      line: "Pip and Otto are working, so updating now stops them.",
      actions: [{ label: "Update when they finish" }, { label: "Update now" }],
    });
    expect(workingBots(at(undefined, 3, "waiting"))?.who).toBe("Pip, Otto and 1 more");
    expect(workingBots(at(undefined, 4))?.who).toBe("Pip, Otto and 2 more");
    // A run that ended, failed or stopped stops nothing.
    for (const status of ["done", "failed", "stopped", "idle"] as const)
      expect(workingBots(at(undefined, 4, status))).toBeNull();
  });

  it("waits, updates and restarts with no filled button, and is busy while it can't be stopped", () => {
    expect(engineCard(behind, at({ phase: "waiting" }, 1))).toEqual({
      title: "Clawtrate on Devbox updates once Pip finishes.",
      actions: [
        { label: "Update now", send: "now" },
        { label: "Cancel", send: "dismiss" },
      ],
    });
    expect(engineCard(behind, at({ phase: "waiting" }, 2))?.title).toBe(
      "Clawtrate on Devbox updates once Pip and Otto finish.",
    );
    expect(engineCard(behind, at({ phase: "waiting" }))?.title).toBe(
      "Clawtrate on Devbox updates once the bots finish.",
    );
    expect(engineCard(behind, at({ phase: "updating" }))).toEqual({
      title: "Updating Clawtrate on Devbox…",
      line: "Downloading and checking the new version.",
      actions: [],
      busy: true,
    });
    // The connection is lost while it restarts, so the engine isn't known to be behind.
    expect(
      engineCard(null, at({ phase: "restarting" }, 0, "done", { status: "reconnecting" })),
    ).toEqual({ title: "Restarting Clawtrate on Devbox…", actions: [], busy: true });
  });

  it("says how it ended: installed for the next start, the newest already, or rolled back", () => {
    expect(
      engineCard(behind, at({ phase: "updated", from: "0.0.9", to: "0.1.0", atNextStart: true })),
    ).toEqual({
      title: "0.1.0 is installed. The engine starts on it the next time it restarts.",
      actions: [],
    });
    expect(engineCard(behind, at({ phase: "current", current: "0.0.9" }))).toEqual({
      title: "The engine is on 0.0.9, the newest release.",
      line: "A newer engine isn't out yet.",
      actions: [],
    });
    expect(engineCard(behind, at({ phase: "rolled-back", version: "0.0.9" }))).toEqual({
      title: "The new engine didn't start, so Devbox went back to 0.0.9.",
      actions: [{ label: "Try again", send: "update", filled: true }],
    });
  });

  it("says why an update failed in one grey sentence, with Try again where it can help", () => {
    expect(engineCard(behind, at({ phase: "failed", reason: "no-feed", asked: true }))).toEqual({
      title: "Couldn't update Clawtrate on Devbox.",
      line: "Couldn't reach the update server.",
      actions: [{ label: "Try again", send: "update", filled: true }],
    });
    // The command under Other ways, only where running it can help.
    expect(
      engineCard(behind, at({ phase: "failed", reason: "not-available", asked: true })),
    ).toEqual({
      title: "Couldn't update Clawtrate on Devbox.",
      line: "This engine is too old to update from here.",
      otherWays: "Devbox",
      actions: [],
    });
    expect(
      engineCard(
        null,
        at({ phase: "failed", reason: "not-supported", asked: true }, 0, "done", {
          computer: "this Mac",
        }),
      ),
    ).toMatchObject({
      line: "This Mac can't update its engine from the app.",
      otherWays: "this Mac",
      actions: [],
    });
    expect(
      engineCard(behind, at({ phase: "failed", reason: "not-packaged", asked: true })),
    ).toEqual({
      title: "Couldn't update Clawtrate on Devbox.",
      line: "This engine wasn't installed from a release, so update it the way it was installed.",
      actions: [],
    });
    expect(engineCard(behind, at({ phase: "failed", reason: "root", asked: true }))).toMatchObject({
      line: "The engine runs as an administrator account, so it can't update itself.",
      actions: [],
    });
    expect(
      engineCard(
        null,
        at({ phase: "failed", reason: "not-running", asked: true }, 0, "done", {
          status: "reconnecting",
        }),
      ),
    ).toMatchObject({ line: "The engine hasn't come back after 5 minutes." });
  });

  it("#5519: a check that failed says it couldn't check, with why, and Try again only checks again", () => {
    const title = "Couldn't check for updates.";
    const again = [{ label: "Try again", send: "check", filled: true }];
    for (const [update, line, actions] of [
      [{ reason: "no-feed" }, "Couldn't reach the update server.", again],
      [{ reason: "bad-feed" }, "The update server's answer couldn't be read.", again],
      [
        { reason: "bad-signature" },
        "The update server's answer wasn't signed by Clawtrate. Try again in a few minutes.",
        again,
      ],
      [{ reason: "no-file" }, "There's no engine release for this kind of computer yet.", []],
      [
        { reason: "not-running", detail: "unfinished" },
        "An earlier update on Devbox isn't finished. Try again in a minute.",
        again,
      ],
      [
        { reason: "failed", detail: "disk-full" },
        "There isn't enough free space on Devbox for the update. Make some room, then try again.",
        again,
      ],
      // These speak of an update and of its file, and a check has neither.
      [{ reason: "failed" }, undefined, again],
      [{ reason: "failed", cutOff: true }, undefined, again],
      [{ reason: "failed", detail: "unexpected" }, undefined, again],
    ] as const)
      for (const known of [behind, null])
        // A bot at work changes nothing: a check stops none.
        for (const busy of [0, 1])
          expect(
            engineCard(known, at({ phase: "failed", ...update }, busy, "running")),
            `${update.reason}`,
          ).toEqual({ title, ...(line !== undefined && { line }), actions });
    // The same words about this computer's engine.
    expect(
      engineCard(
        null,
        at({ phase: "failed", reason: "no-feed" }, 0, "done", { computer: "this Mac" }),
      )?.title,
    ).toBe(title);
    // An update the person started still says that it wasn't made, and tries that again.
    expect(
      engineCard(behind, at({ phase: "failed", reason: "no-feed", asked: true })),
    ).toMatchObject({
      title: "Couldn't update Clawtrate on Devbox.",
      actions: [{ label: "Try again", send: "update" }],
    });
  });

  it("#5144: says an update was cut off only when it was, with Try again beside it", () => {
    const failed: EngineUpdateState = { phase: "failed", reason: "failed", asked: true };
    const actions = [{ label: "Try again", send: "update", filled: true }];
    expect(engineCard(behind, at({ ...failed, cutOff: true }))).toEqual({
      title: "Couldn't update Clawtrate on Devbox.",
      line: "The update on Devbox was cut off. Try again to finish it.",
      actions,
    });
    expect(engineCard(behind, at(failed))).toEqual({
      title: "Couldn't update Clawtrate on Devbox.",
      line: "A file of the engine's on Devbox couldn't be changed.",
      actions,
    });
  });

  it("#5164: says what was really wrong, and that the engine runs on where that is known", () => {
    const failed = { phase: "failed", reason: "failed", asked: true } as const;
    const noRoom =
      "There isn't enough free space on Devbox to back up your data before the update.";
    const still = "Devbox still runs the version it had.";
    for (const [update, line, under] of [
      [{ ...failed, detail: "no-room" }, `${noRoom} Make some room, then try again.`, still],
      [
        { ...failed, detail: "disk-full" },
        "There isn't enough free space on Devbox for the update. Make some room, then try again.",
        still,
      ],
      [
        { ...failed, reason: "not-running", detail: "unfinished" },
        "An earlier update on Devbox isn't finished. Try again in a minute.",
        undefined,
      ],
      [
        { ...failed, detail: "unexpected" },
        "Something went wrong while updating Devbox. Try again in a minute.",
        undefined,
      ],
    ] satisfies [EngineUpdateState, string, string | undefined][])
      expect(engineCard(behind, at(update)), line).toEqual({
        title: "Couldn't update Clawtrate on Devbox.",
        line,
        actions: [{ label: "Try again", send: "update", filled: true }],
        ...(under !== undefined && { still: under }),
      });
    // The number is rounded up, so that freeing so much is enough.
    for (const [missing, room] of [
      [1, "100 MB"],
      [300_000_000, "300 MB"],
      [300_000_001, "400 MB"],
      [900_000_000, "900 MB"],
      [900_000_001, "1 GB"],
      [1_600_000_000, "2 GB"],
    ] as const)
      expect(engineCard(behind, at({ ...failed, detail: "no-room", missing }))).toMatchObject({
        line: `${noRoom} Free up about ${room}, then try again.`,
        still,
      });
  });

  it("is not there while the engine isn't behind and nothing is under way", () => {
    expect(engineCard(null, at())).toBeNull();
    expect(engineCard(null, at({ phase: "current", current: "0.1.0" }))).toBeNull();
  });
});

describe("#5412: the card of an engine too old to be asked, on a computer added over SSH", () => {
  const DEVBOX = { id: "devbox-1", name: "Devbox", target: "devbox", current: true };
  const kept = { ...DEVBOX, revoked: false, removal: null };
  const machine = (list: object[]) =>
    ({
      machine: { kept: list[0] ?? null, list, run: null },
      otherComputer: { name: "Devbox", host: "devbox", current: true, here: "this Mac" },
    }) as Partial<ClawtrateState["connection"]>;
  const overSsh = (update?: EngineUpdateState, busy = 0, list: object[] = [kept]) =>
    engineCard(behind, at(update, busy, "running", machine(list)));
  const title = "Engine 0.0.9 is behind Clawtrate 0.1.0";
  const refused = { phase: "failed", reason: "not-available" } as const;

  it("offers the update over SSH, and never to wait for the bots", () => {
    for (const update of [
      refused,
      { ...refused, asked: true },
      { ...refused, reason: "not-supported" },
    ] as const) {
      expect(overSsh(update)).toEqual({
        title,
        line: "Updating restarts the engine on Devbox for about a minute.",
        actions: [{ label: "Update engine", send: "ssh", filled: true }],
      });
      expect(overSsh(update, 1)).toEqual({
        title,
        line: "Pip is working, so updating now stops it.",
        actions: [{ label: "Update now", send: "ssh", stops: true, filled: true }],
      });
    }
    expect(overSsh(refused, 2)?.line).toBe("Pip and Otto are working, so updating now stops them.");
    // One that can be asked is asked, as anywhere.
    expect(overSsh(AVAILABLE)?.actions).toEqual([
      { label: "Update engine", send: "update", filled: true },
    ]);
  });

  it("offers it nowhere else: a computer added with a code, another one's SSH, or one that let this app go", () => {
    for (const list of [[], [{ ...kept, current: false }], [{ ...kept, revoked: true }]])
      expect(overSsh(refused, 0, list)).toEqual({
        title,
        line: "This engine is too old to update from here.",
        otherWays: "Devbox",
        actions: [],
      });
  });

  it("says why SSH didn't do it, and tries again over SSH, saying whom that stops", () => {
    const tryAgain = [{ label: "Try again", send: "ssh", filled: true }];
    const failed = { phase: "failed", reason: "not-connected", asked: true } as const;
    const signIn = {
      title: "Couldn't update Clawtrate on Devbox.",
      line: "Clawtrate couldn't sign in to Devbox over SSH.",
      otherWays: "Devbox",
      actions: tryAgain,
    };
    expect(overSsh({ ...failed, ssh: "sign-in" })).toEqual(signIn);
    // The press says that the card named whom it stops.
    const stopping = [{ ...tryAgain[0], stops: true }];
    expect(overSsh({ ...failed, ssh: "sign-in" }, 1)).toEqual({
      ...signIn,
      still: "Pip is working, so updating now stops it.",
      actions: stopping,
    });
    expect(overSsh({ ...failed, ssh: "no-answer" })).toEqual({
      ...signIn,
      line: "Clawtrate couldn't get an answer from Devbox.",
    });
    expect(overSsh({ ...failed, ssh: "sign-in" }, 3)?.still).toBe(
      "Pip, Otto and 1 more are working, so updating now stops them.",
    );
    expect(overSsh({ ...failed, reason: "no-feed", ssh: "ran" })).toMatchObject({
      line: "Couldn't reach the update server.",
      actions: tryAgain,
    });
    expect(overSsh({ phase: "rolled-back", version: "0.0.9", ssh: "ran" }, 1)).toEqual({
      title: "The new engine didn't start, so Devbox went back to 0.0.9.",
      still: "Pip is working, so updating now stops it.",
      actions: stopping,
    });
    // Not that something is wrong with the download's file: the engine there gave no reason.
    expect(overSsh({ ...failed, reason: "failed", ssh: "ran" })).toMatchObject({
      line: "Something went wrong while updating Devbox. Try again in a minute.",
      actions: tryAgain,
    });
    // Nothing is offered on an engine that isn't the one known.
    expect(overSsh({ ...failed, ssh: "other" }, 1)).toEqual({
      title: "A different Clawtrate answers on Devbox now, so this Mac didn't update it.",
      actions: [],
    });
  });

  it("says that bots starting now are stopped while an engine updates that can't wait for them", () => {
    const updating = {
      title: "Updating Clawtrate on Devbox…",
      line: "Downloading and checking the new version.",
      actions: [],
      busy: true,
    };
    expect(overSsh({ phase: "updating" })).toEqual(updating);
    expect(overSsh({ phase: "updating", stopsBots: true })).toEqual({
      ...updating,
      still: "Bots that start working now are stopped when the engine restarts.",
    });
  });

  it("says that neither version started, with another try over SSH and the command there", () => {
    for (const busy of [0, 1])
      expect(
        overSsh({ phase: "failed", reason: "not-running", asked: true, ssh: "down" }, busy),
      ).toEqual({
        title: "Clawtrate on Devbox didn't start again after the update.",
        line: "Its bots and chats are still there. Clawtrate keeps looking for it.",
        still: "If its disk is full, make some room first.",
        otherWays: "Devbox",
        actions: [{ label: "Try again", send: "ssh", filled: true }],
      });
  });

  it("names no bot at work and no version that runs after a try that failed with no engine there", () => {
    const away = { ...machine([kept]), status: "reconnecting" } as const;
    for (const update of [
      { reason: "not-connected", ssh: "sign-in" },
      { reason: "failed", detail: "no-room", ssh: "ran" },
    ] as const) {
      const failed = { phase: "failed", asked: true, ...update } as const;
      const card = engineCard(behind, at(failed, 1, "running", away));
      expect(card?.still).toBeUndefined();
      expect(card?.actions).toEqual([{ label: "Try again", send: "ssh", filled: true }]);
    }
  });

  it("#5484: an update that still runs while no engine answers is no failure: it isn't answering yet, for that reason", () => {
    const busy = { phase: "failed", reason: "busy", asked: true, ssh: "ran" } as const;
    const away = { ...machine([kept]), status: "reconnecting" } as const;
    expect(engineCard(behind, at(busy, 1, "running", away))).toEqual({
      title: "Clawtrate on Devbox isn't answering yet.",
      line: "An install or update is still running there.",
      actions: [{ label: "Try again", send: "ssh", filled: true }],
    });
    // With the engine there, as before.
    expect(overSsh(busy)?.title).toBe("Couldn't update Clawtrate on Devbox.");
  });

  it("#5484: a card names Clawtrate on another computer, and the engine on this one", () => {
    const own = { computer: "this Mac", scopes: ["owner"] };
    const titles = (change: Partial<ClawtrateState["connection"]>) =>
      (
        [
          [{ phase: "waiting" }, 1],
          [{ phase: "waiting" }, 0],
          [{ phase: "updating" }, 0],
          [{ phase: "restarting" }, 0],
          [{ phase: "failed", reason: "no-feed", asked: true }, 0],
        ] as const
      ).map(([update, busy]) => engineCard(behind, at(update, busy, "running", change))?.title);
    expect(titles({})).toEqual([
      "Clawtrate on Devbox updates once Pip finishes.",
      "Clawtrate on Devbox updates once the bots finish.",
      "Updating Clawtrate on Devbox…",
      "Restarting Clawtrate on Devbox…",
      "Couldn't update Clawtrate on Devbox.",
    ]);
    // The engine told no name.
    expect(titles({ computer: "this computer" })[0]).toBe(
      "Clawtrate on your computer updates once Pip finishes.",
    );
    expect(titles(own)).toEqual([
      "The engine updates once Pip finishes.",
      "The engine updates once the bots finish.",
      "Updating the engine on this Mac…",
      "Restarting the engine…",
      "Couldn't update the engine.",
    ]);
  });

  it("looks on for an engine that isn't back, with no second update over the first", () => {
    const notBack = { phase: "failed", reason: "not-running", asked: true, ssh: "ran" } as const;
    for (const busy of [0, 1])
      expect(overSsh(notBack, busy)).toEqual({
        title: "Clawtrate on Devbox isn't answering yet.",
        line: "Clawtrate keeps looking for it. Check that Devbox is on and online.",
        actions: [],
      });
    // An earlier update that isn't finished there, with the engine answering, can be tried again.
    expect(overSsh({ ...notBack, detail: "unfinished" })).toMatchObject({
      line: "An earlier update on Devbox isn't finished. Try again in a minute.",
      actions: [{ label: "Try again", send: "ssh" }],
    });
  });
});

describe("#4704: the engine's update while it waits for the bots before its restart", () => {
  const waiting: EngineUpdateState = { phase: "updating", waitsForBots: true };
  it("says it waits for the bots, with Update now while connected", () => {
    expect(engineCard(behind, at(waiting))).toEqual({
      title: "Updating Clawtrate on Devbox…",
      line: "Waiting for the bots to finish before restarting. Updating now stops them.",
      actions: [{ label: "Update now", send: "now" }],
      busy: true,
    });
  });

  it("claims no restart when the connection drops, and offers nothing to press", () => {
    const lost = at(waiting, 0, "done", { status: "reconnecting" });
    expect(engineCard(null, lost)).toEqual({
      title: "Updating Clawtrate on Devbox…",
      line: "Waiting for the bots to finish before restarting. Updating now stops them.",
      actions: [],
      busy: true,
    });
    expect(stripFor(lost, "dropped", null, "opening")).toMatchObject({
      text: "Connecting to Devbox…",
      action: "retry",
    });
  });
});

describe("F-790: the engine's update, drawn", () => {
  const draw = (state: ClawtrateState, quiet = false) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: { getState: () => state, subscribe: () => () => {} } as unknown as ClawtrateBridge,
        children: createElement(EngineUpdate, { engine: behind, quiet }),
      }),
    );
  const filled = (html: string) => html.match(/data-variant="primary"/g)?.length ?? 0;

  it("has one filled button, none beside the app's own, and is busy while it updates", () => {
    expect(filled(draw(at(AVAILABLE, 2)))).toBe(1);
    expect(filled(draw(at(AVAILABLE, 2), true))).toBe(0);
    expect(draw(at({ phase: "updating" }))).toContain('aria-busy="true"');
    expect(draw(at())).not.toContain("aria-busy");
    expect(draw(at())).not.toContain("clawtrate-engine");
  });

  it("#5412: keeps the command under Other ways, closed, where only that helps", () => {
    for (const asked of [{}, { asked: true as const }]) {
      const html = draw(at({ phase: "failed", reason: "not-available", ...asked }));
      const [shown, closed] = html.split('<details class="b-disclosure">');
      expect(shown).toContain("This engine is too old to update from here.");
      expect(shown).not.toContain("clawtrate-engine");
      expect(closed).toContain("Other ways</summary>");
      expect(closed!.replace(/<[^>]*>/g, "")).toContain(
        "Run this in Terminal on Devbox.~/.local/bin/clawtrate-engine updateCopy",
      );
    }
    expect(draw(at({ phase: "failed", reason: "no-feed", asked: true }))).not.toContain("<details");
    // One that is down is started by its whole path.
    const down = { phase: "failed", reason: "not-running", asked: true, ssh: "down" } as const;
    expect(draw(at(down)).replace(/<[^>]*>/g, "")).toContain(
      "Run this in Terminal on Devbox.~/.local/bin/clawtrate-engine updateCopy",
    );
  });
});

describe("the engine is asked before Update engine is offered", () => {
  const title = "Engine 0.0.9 is behind Clawtrate 0.1.0";

  it("offers nothing while the check is out, and says why with only Other ways where it got no answer", () => {
    for (const update of [undefined, { phase: "checking" }] as const)
      expect(engineCard(behind, at(update))).toEqual({ title, actions: [] });
    for (const [reason, line] of [
      ["not-available", "This engine is too old to update from here."],
      ["not-allowed", "This device isn't allowed to update the engine."],
    ] as const)
      expect(engineCard(behind, at({ phase: "failed", reason }))).toEqual({
        ...{ title, line },
        ...{ otherWays: "Devbox", actions: [] },
      });
    // An update the person asked for still says why it failed.
    expect(
      engineCard(behind, at({ phase: "failed", reason: "not-available", asked: true }))?.title,
    ).toBe("Couldn't update Clawtrate on Devbox.");
    expect(engineCheckDue(behind, at())).toBe(true);
    expect(engineCheckDue(null, at())).toBe(false);
    expect(engineCheckDue(behind, at(AVAILABLE))).toBe(false);
    expect(engineCheckDue(behind, at({ phase: "failed", reason: "not-available" }))).toBe(false);
  });

  it("#5412: a check the connection cut off is made again, and never says the engine isn't connected", () => {
    const cut = { phase: "failed", reason: "not-connected" } as const;
    expect(engineCard(behind, at(cut))).toEqual({ title, actions: [] });
    expect(engineCheckDue(behind, at(cut))).toBe(true);
    // Away, there is no card, and nothing is asked.
    expect(engineCheckDue(null, at(cut))).toBe(false);
    // An update the person asked for says why it failed, and waits for Try again.
    expect(engineCheckDue(behind, at({ ...cut, asked: true }))).toBe(false);
    expect(engineCard(behind, at({ ...cut, asked: true }))).toMatchObject({
      line: "The engine isn't connected.",
    });
  });

  /**
   * The card on Devbox's engine, 0.0.9 behind the app, through the engine client's own flow, with
   * `answer` as the engine's answer to each call: what it shows, and the calls it sent.
   */
  async function card(answer: () => Promise<unknown>) {
    const store = createStore<ClawtrateState>(at());
    const calls: string[] = [];
    const updates = createEngineUpdates({
      store,
      clock: { now: () => 0, after: () => () => {} },
      call: (kind) => {
        calls.push(kind);
        return answer();
      },
    });
    const bridge = {
      getState: () => store.get(),
      subscribe: (listener: () => void) => store.subscribe(listener),
      invoke: async (command: BridgeCommand) => {
        if (command.type === "checkEngineUpdate") updates.check();
        if (command.type === "updateEngine") updates.update(command.now === true);
      },
    } as unknown as ClawtrateBridge;
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(EngineUpdate, { engine: behind }),
        }),
      );
    });
    const texts = (node: Node | string | null): string =>
      node === null
        ? ""
        : typeof node === "string"
          ? node
          : (node.children ?? []).map(texts).join("");
    const buttons = (node: Node | string | null): string[] =>
      node === null || typeof node === "string"
        ? []
        : node.type === "button"
          ? [texts(node)]
          : (node.children ?? []).flatMap(buttons);
    const tree = renderer.toJSON() as Node | null;
    const shown = { text: texts(tree), buttons: buttons(tree), calls };
    await act(() => renderer.unmount());
    return shown;
  }

  it("offers Update engine once the engine answers the check", async () => {
    expect(
      await card(async () => ({ result: "available", current: "0.0.9", newest: "0.1.0" })),
    ).toEqual({
      text: `${title}Updating restarts the engine on Devbox for about a minute.Update engine`,
      buttons: ["Update engine"],
      calls: ["engine.update.check"],
    });
  });

  it("offers nothing while the check is out", async () => {
    expect(await card(() => new Promise(() => {}))).toEqual({
      text: title,
      buttons: [],
      calls: ["engine.update.check"],
    });
  });

  it("says why, with the command under Other ways, where the engine has no such call or refuses it", async () => {
    for (const [refusal, why] of [
      [new NotAvailable(), "This engine is too old to update from here."],
      [new EngineRefusal("not allowed"), "This device isn't allowed to update the engine."],
    ] as const)
      expect(await card(() => Promise.reject(refusal))).toEqual({
        text: `${title}${why}Other waysRun this in Terminal on Devbox.~/.local/bin/clawtrate-engine updateCopy`,
        buttons: ["Copy"],
        calls: ["engine.update.check"],
      });
  });
});

describe("the command under Other ways", () => {
  it("#5589: names the program with its folder, whichever computer the bots are on", () => {
    const draw = (backgroundEngine?: ClawtrateState["connection"]["backgroundEngine"]) => {
      const state = at({ phase: "failed", reason: "not-supported", asked: true });
      const connection = { ...state.connection, ...(backgroundEngine && { backgroundEngine }) };
      const bridge = { getState: () => ({ ...state, connection }), subscribe: () => () => {} };
      return renderToStaticMarkup(
        createElement(BridgeProvider, {
          bridge: bridge as unknown as ClawtrateBridge,
          children: createElement(EngineUpdate, { engine: behind }),
        }),
      ).replace(/<[^>]*>/g, "");
    };
    const whole = ".~/.local/bin/clawtrate-engine updateCopy";
    expect(draw()).toContain(whole);
    expect(draw({ state: "open", app: "on", launcher: true })).toContain(whole);
    expect(draw({ state: "open", app: "on" })).toContain(whole);
    expect(draw({ state: "open", app: "beside" })).toContain(whole);
  });
});

describe("F-790: the title bar's button and the window while it runs", () => {
  it("reads Updating Devbox… and reopens progress while it updates or restarts", () => {
    expect(updateEntry(null, null, true, true, false, false, { name: "Devbox" })).toMatchObject({
      state: "engine-updating",
      text: "Updating Devbox…",
      name: "Updating Devbox…",
      full: "Updating Clawtrate on Devbox…",
      icon: "busy",
      press: "panel",
    });
    expect(updateEntry(null, null, true)).toMatchObject({ state: "engine", press: "panel" });
    expect(updateEntry(null, null, false, false)).toBeNull();
  });

  it("#4658: says that the engine's update waits, while it waits for the bots at work", () => {
    expect(updateEntry(null, null, true, true, false, true, { name: "Devbox" })).toMatchObject({
      state: "engine-waiting",
      text: "Devbox update waiting",
      name: "Devbox update waiting",
      full: "Clawtrate update waiting on Devbox",
      press: "panel",
    });
  });

  it("#5484: the button names the computer, in full in its tooltip, and cuts a long name", () => {
    const said = (name: string, own = false) =>
      (
        [
          [true, false, false, false],
          [true, true, false, false],
          [true, true, false, true],
          [false, false, true, false],
        ] as const
      ).map(([offer, updating, updated, waits]) => {
        const entry = updateEntry(null, null, offer, updating, updated, waits, { name, own });
        // Its name is what it shows, for someone who asks for it by voice.
        expect(entry?.name).toBe(entry?.text);
        return [entry?.text, entry?.full];
      });
    expect(said("Devbox")).toEqual([
      ["Update Devbox", "Update Clawtrate on Devbox"],
      ["Updating Devbox…", "Updating Clawtrate on Devbox…"],
      ["Devbox update waiting", "Clawtrate update waiting on Devbox"],
      ["Devbox updated", "Clawtrate updated on Devbox"],
    ]);
    // This Mac's own engine, and a computer whose name isn't known.
    expect(said("this Mac", true)).toEqual([
      ["Update Clawtrate", "Update Clawtrate on this Mac"],
      ["Updating Clawtrate…", "Updating Clawtrate on this Mac…"],
      ["Update waiting", "Clawtrate update waiting on this Mac"],
      ["Clawtrate updated", "Clawtrate updated on this Mac"],
    ]);
    expect(said("your computer")[3]).toEqual([
      "Your computer updated",
      "Clawtrate updated on your computer",
    ]);
    expect(said("workstation-under-the-stairs")).toEqual([
      ["Update workstation-under-t…", "Update Clawtrate on workstation-under-the-stairs"],
      ["Updating workstation-under-t…", "Updating Clawtrate on workstation-under-the-stairs…"],
      [
        "workstation-under-t… update waiting",
        "Clawtrate update waiting on workstation-under-the-stairs",
      ],
      ["workstation-under-t… updated", "Clawtrate updated on workstation-under-the-stairs"],
    ]);
    expect(said("Studio…")[1]).toEqual(["Updating Studio…", "Updating Clawtrate on Studio…"]);
  });

  it("#5484: says the update of the computer the person switched to, though its state is the same", async () => {
    const reading = (name: string, over: object = {}) =>
      ({
        ...{ snapshot: null, pending: null, engine: {}, engineKept: false, engineNewest: false },
        ...{ engineFailed: false, engineUpdating: false, engineWaits: false },
        ...{ computer: { name }, ...over },
      }) as unknown as Parameters<typeof UpdateAnnouncer>[0]["reading"];
    let renderer!: ReturnType<typeof create>;
    const says = async (next: ReturnType<typeof reading>) => {
      const element = createElement(UpdateAnnouncer, { reading: next });
      await act(async () => {
        if (renderer) renderer.update(element);
        else renderer = create(element);
      });
      return (renderer.toJSON() as Node).children?.join("") ?? "";
    };
    // What was there when the window opened isn't news.
    expect(await says(reading("Devbox"))).toBe("");
    expect(await says(reading("studio"))).toBe("Update Clawtrate on studio");
    expect(await says(reading("studio", { engineUpdating: true }))).toBe(
      "Updating Clawtrate on studio…",
    );
    expect(await says(reading("Devbox", { engineUpdating: true }))).toBe(
      "Updating Clawtrate on Devbox…",
    );
    await act(async () => renderer.unmount());
  });

  it("#5484: names Clawtrate on another computer to its owner too, never as this Mac's own", () => {
    const devbox = {
      scopes: ["owner"],
      otherComputer: { name: "Devbox", host: "devbox", current: true, here: "this Mac" },
    };
    expect(botsElsewhere({ ...initialState.connection, ...devbox })).toBe(true);
    expect(botsElsewhere({ ...initialState.connection, scopes: ["owner"] })).toBe(false);
    const restarting = (change: object) =>
      at({ phase: "restarting" }, 0, "done", { ...devbox, ...change });
    expect(engineCard(null, restarting({}))?.title).toBe("Restarting Clawtrate on Devbox…");
    const dropped = restarting({ status: "reconnecting" });
    expect(stripFor(dropped, "dropped", null, "slow")?.text).toBe(
      "Restarting Clawtrate on Devbox…",
    );
  });

  it("says that it restarts where the connection is lost, as a calm wait with nothing to press", () => {
    const restarting = at({ phase: "restarting" }, 0, "done", { status: "reconnecting" });
    for (const stage of ["opening", "slow", "trying"] as const)
      expect(stripFor(restarting, "dropped", null, stage)).toEqual({
        tone: "busy",
        text: "Restarting Clawtrate on Devbox…",
        more: null,
        action: null,
        countdown: false,
        scene: true,
      });
    // The strip over a chat still names the engine on this Mac, and the list's foot always does.
    const own = {
      ...{ computer: "this Mac", scopes: ["owner"] },
      status: "reconnecting" as const,
    };
    expect(
      stripFor(at({ phase: "restarting" }, 0, "done", own), "dropped", null, "slow"),
    ).toMatchObject({ text: "Engine restarting…", action: null });
    expect(footWords(restarting.connection, "slow", true)).toBe("Engine restarting…");
    // Any other wait says its own words, with Retry now as before.
    expect(
      stripFor(at(undefined, 0, "done", { status: "reconnecting" }), "dropped", null, "opening"),
    ).toMatchObject({ text: "Connecting to Devbox…", action: "retry" });
    expect(footWords(restarting.connection, "slow")).toBe("Still connecting to Devbox…");
  });
});
