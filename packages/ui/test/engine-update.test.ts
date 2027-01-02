// The engine's own update from the desktop app (F-790): the card in the title bar's panel and in
// Settings › Updates for each step, the title bar's button while it runs, and the window's line
// while the engine restarts.
import {
  createStore,
  initialState,
  longRestartLine,
  noDesktopUpdates,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type DesktopUpdateSnapshot,
  type EngineUpdateState,
  type Task,
  type TaskStatus,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createEngineUpdates } from "../../engine-client/src/engine-update.ts";
import { NotAvailable } from "../../engine-client/src/errors.ts";
import { EngineRefusal } from "../../engine-client/src/requests.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { engineCard, engineCheckDue, workingBots } from "../src/engine-update.ts";
import { botsElsewhere } from "../src/format.ts";
import { footWords } from "../src/OtherComputer.tsx";
import { ComputerDetails } from "../src/settings/ComputerDetails.tsx";
import { engineRestart, stripFor } from "../src/StatusStrip.tsx";
import type { Machine } from "../src/setup/MachinesSection.tsx";
import { UpdateAnnouncer, UpdateButton } from "../src/TitleBar.tsx";
import { updateEntry } from "../src/update-entry.ts";
import { EngineUpdate, EngineUpdatedNotice, useEngineResult } from "../src/Updates.tsx";

type Node = { type: string; children: (Node | string)[] | null };
type Instance = {
  props: Record<string, unknown>;
  findByProps(props: Record<string, unknown>): Instance;
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(
    element: unknown,
    options?: { createNodeMock(element: { props: Record<string, unknown> }): unknown },
  ): {
    root: Instance;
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

describe("#6922: the update panel opened again after choosing to wait", () => {
  const OFFER = { version: "0.2.0", offerId: "A" };
  it.each<[string, Pick<DesktopUpdateSnapshot, "state" | "install">]>([
    [
      "Download",
      {
        state: { kind: "offered", releaseDate: "2026-11-16", ...OFFER },
        install: { kind: "unavailable-in-this-build", reason: "no-verified-download" },
      },
    ],
    [
      "Restart",
      {
        state: { kind: "verified", size: 100, ...OFFER },
        install: { kind: "restart-available", offerId: "A" },
      },
    ],
  ])("has the keyboard itself, not the app's own %s", async (label, app) => {
    const state = at(AVAILABLE, 1);
    const invoke = vi.fn(async () => {});
    const bridge = {
      getState: () => state,
      subscribe: () => () => {},
      invoke,
    } as unknown as ClawtrateBridge;
    const nothing = async () => {};
    const [download, restart] = [vi.fn(nothing), vi.fn(nothing)];
    const own = vi.fn();
    const panel = vi.fn();
    let tree!: ReturnType<typeof create>;
    await act(() => {
      tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(UpdateButton, {
            reading: {
              snapshot: {
                runningVersion: "0.1.0",
                runningTrack: "stable",
                selectedTrack: "stable",
                tracks: [{ track: "stable", source: "stable.example" }],
                revision: 1,
                lastCheck: null,
                pendingTrack: null,
                preferenceIssue: null,
                lastAttempt: null,
                ...app,
              },
              host: noDesktopUpdates,
              pending: null,
              localChoice: null,
              engine: behind,
              computer: { name: "Devbox", own: false },
              working: false,
              message: null,
              retryRead: nothing,
              chooseTrack: nothing,
              check: nothing,
              restart,
              download,
              setBackgroundDownload: nothing,
              setIdleInstall: nothing,
              moveToApplications: nothing,
            },
            waitingMessages: "",
            onOpenUpdates: () => {},
          }),
        }),
        // Only the app's own button, the one filled in this panel, can take the keyboard here.
        {
          createNodeMock: ({ props }) =>
            props["data-variant"] === "primary" ? { focus: own } : null,
        },
      );
    });
    onTestFinished(() => act(() => tree.unmount()));
    const toggle = (newState: "open" | "closed") =>
      act(() =>
        (
          tree.root.findByProps({ "data-testid": "update-panel" }).props.onToggle as (
            event: object,
          ) => void
        )({
          nativeEvent: { newState },
          currentTarget: { focus: panel },
        }),
      );
    expect(tree.root.findByProps({ "data-variant": "primary" }).props.children).toBe(label);
    await toggle("open");
    expect(own).toHaveBeenCalledTimes(1);

    // Enter on "Update when it finishes" closes the panel.
    const hidePopover = vi.fn();
    await act(() =>
      (tree.root.findByProps({ "data-send": "update" }).props.onClick as (event: object) => void)({
        detail: 0,
        currentTarget: { closest: () => ({ hidePopover }) },
      }),
    );
    expect(hidePopover).toHaveBeenCalledTimes(1);
    await toggle("closed");

    // The second Enter opens it, and a third has nothing to press.
    await toggle("open");
    expect(panel).toHaveBeenCalledTimes(1);
    expect(own).toHaveBeenCalledTimes(1);

    // Opened once more on purpose, the app's own button has the keyboard as before.
    await toggle("closed");
    await toggle("open");
    expect(own).toHaveBeenCalledTimes(2);
    expect(panel).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls).toEqual([[{ type: "updateEngine" }]]);
    expect(download).not.toHaveBeenCalled();
    expect(restart).not.toHaveBeenCalled();
  });
});

describe("F-790: the engine's update card", () => {
  it("offers Update engine while nothing runs, in one grey sentence", () => {
    expect(engineCard(behind, at(AVAILABLE))).toEqual({
      title: "Clawtrate 0.1.0 is available for Devbox",
      line: "Updating restarts Clawtrate on Devbox. This usually takes about a minute. With a long chat history it can take longer.",
      actions: [{ label: "Update Clawtrate on Devbox", send: "update", filled: true }],
    });
    // An update that came back is ready again; the notice says so.
    expect(engineCard(behind, at({ phase: "updated", from: "0.0.9", to: "0.1.0" }))?.title).toBe(
      "Clawtrate 0.0.9 on Devbox is older than this app (0.1.0)",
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
      title: "0.1.0 is installed. Clawtrate on Devbox starts on it the next time it restarts.",
      actions: [],
    });
    expect(engineCard(behind, at({ phase: "current", current: "0.0.9" }))).toEqual({
      title: "Clawtrate on Devbox is on 0.0.9, the newest release.",
      line: "A newer one isn't out yet.",
      actions: [],
    });
    expect(engineCard(behind, at({ phase: "rolled-back", version: "0.0.9" }))).toEqual({
      title: "The new version didn't start, so Devbox went back to 0.0.9.",
      actions: [{ label: "Try again", send: "update", filled: true }],
    });
  });

  it("says why an update failed in one grey sentence, with Try again where it can help", () => {
    expect(engineCard(behind, at({ phase: "failed", reason: "no-feed", asked: true }))).toEqual({
      title: "Couldn't update Clawtrate on Devbox.",
      line: "Couldn't reach the update server.",
      actions: [{ label: "Try again", send: "update", filled: true }],
    });
    expect(
      engineCard(behind, at({ phase: "failed", reason: "not-available", asked: true })),
    ).toEqual({
      title: "Couldn't update Clawtrate on Devbox.",
      line: "Clawtrate on Devbox is too old to update from here. Open it there: it offers the update.",
      actions: [],
    });
    expect(
      engineCard(
        null,
        at({ phase: "failed", reason: "not-supported", asked: true }, 0, "done", {
          computer: "this Mac",
          scopes: ["owner"],
        }),
      ),
    ).toMatchObject({
      line: "This Mac can't update its engine from the app.",
      actions: [],
    });
    expect(
      engineCard(behind, at({ phase: "failed", reason: "not-packaged", asked: true })),
    ).toEqual({
      title: "Couldn't update Clawtrate on Devbox.",
      line: "Clawtrate on Devbox wasn't installed from a release, so update it the way it was installed.",
      actions: [],
    });
    // The Clawtrate app there runs it: the person opens it.
    expect(
      engineCard(
        behind,
        at({ phase: "failed", reason: "not-packaged", detail: "in-app", asked: true }),
      ),
    ).toMatchObject({
      line: "Open Clawtrate on Devbox: it offers its own updates.",
      actions: [],
    });
    expect(engineCard(behind, at({ phase: "failed", reason: "root", asked: true }))).toMatchObject({
      line: "Clawtrate runs as an administrator account on Devbox, so it can't update itself.",
      actions: [],
    });
    expect(
      engineCard(
        null,
        at({ phase: "failed", reason: "not-running", asked: true }, 0, "done", {
          status: "reconnecting",
        }),
      ),
    ).toMatchObject({ line: "Clawtrate on Devbox hasn't come back after 25 minutes." });
  });

  it("#5519: a check that failed says it couldn't check, with why, and Try again only checks again", () => {
    const title = "Couldn't check for updates on Devbox.";
    const again = [{ label: "Try again", send: "check", filled: true }];
    for (const [update, line, actions] of [
      [{ reason: "no-feed" }, "Couldn't reach the update server.", again],
      [{ reason: "bad-feed" }, "The update server's answer couldn't be read.", again],
      [
        { reason: "bad-signature" },
        "The update server's answer wasn't signed by Clawtrate. Try again in a few minutes.",
        again,
      ],
      [{ reason: "no-file" }, "There's no Clawtrate release for this kind of computer yet.", []],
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
    // This computer isn't named.
    expect(
      engineCard(
        null,
        at({ phase: "failed", reason: "no-feed" }, 0, "done", {
          ...{ computer: "this Mac", scopes: ["owner"] },
        }),
      )?.title,
    ).toBe("Couldn't check for updates.");
    // An update the person started still says that it wasn't made, and tries that again.
    expect(
      engineCard(behind, at({ phase: "failed", reason: "no-feed", asked: true })),
    ).toMatchObject({
      title: "Couldn't update Clawtrate on Devbox.",
      actions: [{ label: "Try again", send: "update" }],
    });
  });

  it("#6416: a check of the engine that the Clawtrate app on another Mac runs says that the app updates it", () => {
    const card = (update: Partial<EngineUpdateState>, known: typeof behind | null = null) =>
      engineCard(
        known,
        at({ phase: "failed", reason: "not-packaged", ...update } as EngineUpdateState, 0, "done", {
          ...{ computer: "Studio", serverVersion: "0.1.0", canManage: true },
        }),
      );
    // Also where it is older than this app, as in the title bar's panel.
    for (const known of [null, behind])
      expect(card({ detail: "in-app" }, known)).toEqual({
        title: "The Clawtrate app on Studio updates it.",
        line: "Update the app there.",
        actions: [],
      });
    // One that wasn't installed from a release, or is too old to say that the app runs it.
    expect(card({})).toEqual({
      title: "Couldn't check for updates on Studio.",
      line: "Clawtrate on Studio wasn't installed from a release, so update it the way it was installed.",
      actions: [],
    });
  });

  it("#6416: the computer's page says that in one sentence, and that a check failed only where it did", () => {
    const page = (update: Partial<EngineUpdateState>) => {
      const state = at({ phase: "failed", ...update } as EngineUpdateState, 0, "done", {
        ...{ computer: "Studio", serverVersion: "0.1.0", canManage: true },
      });
      const bridge = { getState: () => state, subscribe: () => () => {} };
      return renderToStaticMarkup(
        createElement(BridgeProvider, {
          bridge: bridge as unknown as ClawtrateBridge,
          children: createElement(ComputerDetails, {
            machine: { kind: "ssh", name: "Studio", current: true } as Machine,
            ...{ live: true, pages: undefined, onDetails: null },
          }),
        }),
      );
    };
    const byApp = '<small role="status">The Clawtrate app on Studio updates it.</small>';
    const failed = "Couldn&#x27;t check for updates.";
    const own = page({ reason: "not-packaged", detail: "in-app" });
    expect(own).toContain(byApp);
    expect(own).not.toContain(failed);
    for (const other of [page({ reason: "not-packaged" }), page({ reason: "no-feed" })]) {
      expect(other).toContain(failed);
      expect(other).not.toContain(byApp);
    }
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
      line: "A file of Clawtrate's on Devbox couldn't be changed.",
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

  it("#8386: a computer with too little room says what the update needs and what there is", () => {
    const failed = { phase: "failed", reason: "failed", asked: true, detail: "no-room" } as const;
    for (const [needed, free, says] of [
      [3_000_000_000, 1_800_000_000, "This update needs 3 GB free on Devbox. Only 1.8 GB is free."],
      // Rounded apart, so the two never read as enough.
      [1_000_000_000, 999_999_999, "This update needs 1 GB free on Devbox. Only 999 MB is free."],
      [70_000_001, 0, "This update needs 71 MB free on Devbox. Only 0 MB is free."],
    ] as const)
      expect(
        engineCard(behind, at({ ...failed, missing: needed - free, room: { needed, free } })),
      ).toMatchObject({
        line: `${says} Make some room, then try again.`,
        still: "Devbox still runs the version it had.",
      });
  });

  it("#5505: a separate engine on the app's version offers its newer release and waits for busy bots", () => {
    const connection = { serverVersion: "0.1.0", canManage: true };
    const offer = { phase: "available", current: "0.1.0", newest: "0.2.0" } as const;
    const live = at(offer, 0, "done", connection);
    expect(engineCheckDue(null, live)).toBe(false);
    expect(engineCard(null, live)).toMatchObject({
      title: "Clawtrate 0.2.0 is available for Devbox",
      actions: [{ label: "Update Clawtrate on Devbox", send: "update" }],
    });
    expect(
      engineCard(null, at(offer, 1, "running", { ...connection, scopes: ["owner"] })),
    ).toMatchObject({
      title: "Engine 0.2.0 is available",
      actions: [
        { label: "Update when it finishes", send: "update" },
        { label: "Update now", send: "now" },
      ],
    });
    for (const change of [
      { status: "reconnecting" },
      { saved: { at: 1, tasks: [], url: null } },
      { serverVersion: "0.0.9" },
      { bundledEngine: true },
      { canManage: false },
      { onlyReads: true },
      { cantRunComputer: true },
    ] satisfies Partial<ClawtrateState["connection"]>[]) {
      expect(engineCard(null, at(offer, 0, "done", { ...connection, ...change }))).toBeNull();
    }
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
  const title = "Clawtrate 0.0.9 on Devbox is older than this app (0.1.0)";
  const refused = { phase: "failed", reason: "not-available" } as const;

  it("#5505: an unsupported check says why it stopped without offering an unconfirmed SSH update", () => {
    const connection = { ...machine([kept]), serverVersion: "0.1.0", canManage: true };
    for (const reason of ["not-available", "not-supported"] as const) {
      const state = at({ phase: "failed", reason }, 0, "done", connection);
      expect(engineCheckDue(null, state)).toBe(false);
      expect(engineCard(null, state)).toMatchObject({
        title: "Couldn't check for updates on Devbox.",
        line:
          reason === "not-available"
            ? "Clawtrate on Devbox can't check for updates from here."
            : "Clawtrate on Devbox can't start its updater. Update it the way it was installed.",
        actions: [],
      });
    }
  });

  it("offers the update over SSH, and never to wait for the bots", () => {
    for (const update of [
      refused,
      { ...refused, asked: true },
      { ...refused, reason: "not-supported" },
    ] as const) {
      expect(overSsh(update)).toEqual({
        title,
        line: "Updating restarts Clawtrate on Devbox. This usually takes about a minute. With a long chat history it can take longer.",
        actions: [{ label: "Update Clawtrate on Devbox", send: "ssh", filled: true }],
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
      { label: "Update Clawtrate on Devbox", send: "update", filled: true },
    ]);
  });

  it("#8540: a code-paired computer offers Update when supported and names the older copy otherwise", () => {
    expect(overSsh(AVAILABLE, 0, [])?.actions).toEqual([
      { label: "Update Clawtrate on Devbox", send: "update", filled: true },
    ]);
    expect(overSsh(refused, 0, [])).toEqual({
      title,
      line: "Clawtrate on Devbox is too old to update from here. Open it there: it offers the update.",
      actions: [],
    });
  });

  it("offers it nowhere else: a computer added with a code, another one's SSH, or one that let this app go", () => {
    for (const list of [[], [{ ...kept, current: false }], [{ ...kept, revoked: true }]])
      expect(overSsh(refused, 0, list)).toEqual({
        title,
        line: "Clawtrate on Devbox is too old to update from here. Open it there: it offers the update.",
        actions: [],
      });
  });

  it("says why SSH didn't do it, and tries again over SSH, saying whom that stops", () => {
    const tryAgain = [{ label: "Try again", send: "ssh", filled: true }];
    const failed = { phase: "failed", reason: "not-connected", asked: true } as const;
    const signIn = {
      title: "Couldn't update Clawtrate on Devbox.",
      line: "Clawtrate couldn't sign in to Devbox over SSH.",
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
      title: "The new version didn't start, so Devbox went back to 0.0.9.",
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
      still: "Bots that start working now are stopped when Clawtrate restarts on Devbox.",
    });
  });

  it("says that neither version started, with another try over SSH", () => {
    for (const busy of [0, 1])
      expect(
        overSsh({ phase: "failed", reason: "not-running", asked: true, ssh: "down" }, busy),
      ).toEqual({
        title: "Clawtrate on Devbox didn't start again after the update.",
        line: "Its bots and chats are still there. Clawtrate keeps looking for it.",
        still: "If its disk is full, make some room first.",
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
  const warning =
    "Waiting up to 10 minutes for runs to finish. The restart stops any runs still in progress.";
  it("#7076: the restart waits up to 10 minutes and stops unfinished runs sooner with Update now", () => {
    expect(engineCard(behind, at(waiting))).toEqual({
      title: "Updating Clawtrate on Devbox…",
      line: warning + " Update now stops them immediately.",
      actions: [{ label: "Update now", send: "now" }],
      busy: true,
    });
  });

  it("claims no restart when the connection drops, and offers nothing to press", () => {
    const lost = at(waiting, 0, "done", { status: "reconnecting" });
    expect(engineCard(null, lost)).toEqual({
      title: "Updating Clawtrate on Devbox…",
      line: warning,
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

  it("#5412: shows where to open an old copy and keeps SSH retries free of commands", () => {
    for (const asked of [{}, { asked: true as const }]) {
      const html = draw(at({ phase: "failed", reason: "not-available", ...asked }));
      expect(html).toContain(
        "Clawtrate on Devbox is too old to update from here. Open it there: it offers the update.",
      );
      expect(html).not.toMatch(/<details|clawtrate-engine|Terminal/);
    }
    const down = { phase: "failed", reason: "not-running", asked: true, ssh: "down" } as const;
    expect(draw(at(down))).toContain("Try again");
    expect(draw(at(down))).not.toMatch(/<details|clawtrate-engine|Terminal/);
  });
});

describe("the engine is asked before Update engine is offered", () => {
  const title = "Clawtrate 0.0.9 on Devbox is older than this app (0.1.0)";

  it("offers nothing while the check is out, and says why it got no answer", () => {
    for (const update of [undefined, { phase: "checking" }] as const)
      expect(engineCard(behind, at(update))).toEqual({ title, actions: [] });
    for (const [reason, line] of [
      [
        "not-available",
        "Clawtrate on Devbox is too old to update from here. Open it there: it offers the update.",
      ],
      ["not-allowed", "This device isn't allowed to update Clawtrate on Devbox."],
    ] as const)
      expect(engineCard(behind, at({ phase: "failed", reason }))).toEqual({
        ...{ title, line },
        actions: [],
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
      line: "Devbox isn't connected.",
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
      text: "Clawtrate 0.1.0 is available for DevboxUpdating restarts Clawtrate on Devbox. This usually takes about a minute. With a long chat history it can take longer.Update Clawtrate on Devbox",
      buttons: ["Update Clawtrate on Devbox"],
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

  it("says why when the engine has no such call or refuses it", async () => {
    for (const [refusal, why] of [
      [
        new NotAvailable(),
        "Clawtrate on Devbox is too old to update from here. Open it there: it offers the update.",
      ],
      [
        new EngineRefusal("not allowed"),
        "This device isn't allowed to update Clawtrate on Devbox.",
      ],
    ] as const)
      expect(await card(() => Promise.reject(refusal))).toEqual({
        text: `${title}${why}`,
        buttons: [],
        calls: ["engine.update.check"],
      });
  });
});

describe("#5484: every line of another computer's update says Clawtrate", () => {
  const MAC = { computer: "this Mac", scopes: ["owner"] };
  const NAMELESS = { computer: "this computer" };
  const over = (change: object) => ({
    machine: {
      ...{ kept: null, run: null },
      list: [{ id: "devbox-1", name: "Devbox", target: "devbox", current: true, revoked: false }],
    },
    ...change,
  });
  const said = (update: EngineUpdateState | undefined, change: object) => {
    const card = engineCard(
      behind,
      at(update, 0, "done", change as Partial<ClawtrateState["connection"]>),
    );
    return [card?.title, card?.line, card?.still, ...(card?.actions ?? []).map((a) => a.label)]
      .filter(Boolean)
      .join(" | ");
  };

  it("#5484: the cards, on another computer, on one without a name and on this Mac", () => {
    const cards: [EngineUpdateState | undefined, string, string, string][] = [
      [
        undefined,
        "Clawtrate 0.0.9 on Devbox is older than this app (0.1.0)",
        "Clawtrate 0.0.9 on your computer is older than this app (0.1.0)",
        "Engine 0.0.9 is behind Clawtrate 0.1.0",
      ],
      [
        AVAILABLE,
        "Clawtrate 0.1.0 is available for Devbox | Updating restarts Clawtrate on Devbox. This usually takes about a minute. With a long chat history it can take longer. | Update Clawtrate on Devbox",
        "Clawtrate 0.1.0 is available for your computer | Updating restarts Clawtrate on your computer. This usually takes about a minute. With a long chat history it can take longer. | Update Clawtrate on your computer",
        "Engine 0.0.9 is behind Clawtrate 0.1.0 | Updating restarts the engine on this Mac. This usually takes about a minute. With a long chat history it can take longer. | Update engine",
      ],
      [
        { phase: "current", current: "0.0.9" },
        "Clawtrate on Devbox is on 0.0.9, the newest release. | A newer one isn't out yet.",
        "Clawtrate on your computer is on 0.0.9, the newest release. | A newer one isn't out yet.",
        "The engine is on 0.0.9, the newest release. | A newer engine isn't out yet.",
      ],
      [
        { phase: "updated", from: "0.0.9", to: "0.1.0", atNextStart: true },
        "0.1.0 is installed. Clawtrate on Devbox starts on it the next time it restarts.",
        "0.1.0 is installed. Clawtrate on your computer starts on it the next time it restarts.",
        "0.1.0 is installed. The engine starts on it the next time it restarts.",
      ],
      [
        { phase: "rolled-back", version: "0.0.9" },
        "The new version didn't start, so Devbox went back to 0.0.9. | Try again",
        "The new version didn't start, so your computer went back to 0.0.9. | Try again",
        "The new engine didn't start, so this Mac went back to 0.0.9. | Try again",
      ],
      [
        { phase: "updating", stopsBots: true },
        "Updating Clawtrate on Devbox… | Downloading and checking the new version. | Bots that start working now are stopped when Clawtrate restarts on Devbox.",
        "Updating Clawtrate on your computer… | Downloading and checking the new version. | Bots that start working now are stopped when Clawtrate restarts on your computer.",
        "Updating the engine on this Mac… | Downloading and checking the new version. | Bots that start working now are stopped when the engine restarts.",
      ],
    ];
    for (const [update, elsewhere, nameless, here] of cards) {
      expect(said(update, {})).toBe(elsewhere);
      expect(said(update, NAMELESS)).toBe(nameless);
      expect(said(update, MAC)).toBe(here);
    }
    expect(said({ phase: "failed", reason: "not-supported" }, over({}))).toBe(
      "Clawtrate 0.0.9 on Devbox is older than this app (0.1.0) | Updating restarts Clawtrate on Devbox. This usually takes about a minute. With a long chat history it can take longer. | Update Clawtrate on Devbox",
    );
  });

  it("#5484: each reason an update wasn't made, there and on this Mac", () => {
    const reasons = {
      "no-file": [
        () => "There's no Clawtrate release for this kind of computer yet.",
        "There's no engine release for this kind of computer yet.",
      ],
      "not-newer": [
        (on: string) => `The newest release is older than Clawtrate on ${on}.`,
        "The newest release is older than this engine.",
      ],
      root: [
        (on: string) =>
          `Clawtrate runs as an administrator account on ${on}, so it can't update itself.`,
        "The engine runs as an administrator account, so it can't update itself.",
      ],
      "not-supported": [
        (on: string) =>
          `Clawtrate on ${on} can't start its updater. Update it the way it was installed.`,
        "This Mac can't update its engine from the app.",
      ],
      "not-available": [
        (on: string) =>
          `Clawtrate on ${on} is too old to update from here. Open it there: it offers the update.`,
        "This engine is too old to update from here.",
      ],
      "not-allowed": [
        (on: string) => `This device isn't allowed to update Clawtrate on ${on}.`,
        "This device isn't allowed to update the engine.",
      ],
      "not-connected": [
        (_: string, On: string) => `${On} isn't connected.`,
        "The engine isn't connected.",
      ],
      "not-running": [
        (on: string) => `Clawtrate on ${on} hasn't come back after 25 minutes.`,
        "The engine hasn't come back after 25 minutes.",
      ],
      "not-packaged": [
        (on: string) =>
          `Clawtrate on ${on} wasn't installed from a release, so update it the way it was installed.`,
        "This engine wasn't installed from a release, so update it the way it was installed.",
      ],
      failed: [
        (on: string) => `A file of Clawtrate's on ${on} couldn't be changed.`,
        "A file of the engine's on this Mac couldn't be changed.",
      ],
      // These never named the engine.
      "no-feed": [() => "Couldn't reach the update server.", "Couldn't reach the update server."],
      busy: [
        (on: string) => `Another install or update is already running on ${on}.`,
        "Another install or update is already running on this Mac.",
      ],
    } as const;
    for (const [reason, [there, here]] of Object.entries(reasons)) {
      const line = (change: Partial<ClawtrateState["connection"]>) =>
        engineCard(
          null,
          at({ phase: "failed", reason, asked: true } as EngineUpdateState, 0, "done", change),
        )?.line;
      expect(line({})).toBe(there("Devbox", "Devbox"));
      expect(line(NAMELESS)).toBe(there("your computer", "Your computer"));
      expect(line(MAC)).toBe(here);
    }
  });

  /** What `children` shows over a state that `set` changes, and what it calls itself. */
  async function mounted(children: ReturnType<typeof createElement>, first: ClawtrateState) {
    const store = createStore<ClawtrateState>(first);
    const bridge = {
      getState: () => store.get(),
      subscribe: (listener: () => void) => store.subscribe(listener),
      invoke: async (command: BridgeCommand) => {
        if (command.type !== "dismissEngineUpdate") return;
        const { engineUpdate: _, ...rest } = store.get();
        store.set(rest);
      },
    } as unknown as ClawtrateBridge;
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(createElement(BridgeProvider, { bridge, children }));
    });
    const texts = (node: Node | string): string =>
      typeof node === "string" ? node : (node.children ?? []).map(texts).join("");
    return {
      set: (next: ClawtrateState) => act(async () => store.set(next)),
      text: () =>
        [renderer.toJSON()]
          .flat()
          .map((node) => (node === null ? "" : texts(node)))
          .join(""),
      state: () => store.get(),
      end: () => act(() => renderer.unmount()),
    };
  }
  const UPDATED: EngineUpdateState = { phase: "updated", from: "0.0.9", to: "0.1.0" };

  it("#5484: the sidebar's notice keeps the name of the computer that was updated after a switch", async () => {
    const notice = await mounted(createElement(EngineUpdatedNotice), at(UPDATED));
    expect(notice.text()).toBe("Clawtrate on Devbox updated to 0.1.0.");
    // The state it came from was put away.
    expect(notice.state().engineUpdate).toBeUndefined();
    await notice.set(at(undefined, 0, "done", { computer: "studio" }));
    expect(notice.text()).toBe("Clawtrate on Devbox updated to 0.1.0.");
    await notice.set(at(undefined, 0, "done", MAC));
    expect(notice.text()).toBe("Clawtrate on Devbox updated to 0.1.0.");
    // The same version on the next computer is news of that one.
    await notice.set(at(UPDATED, 0, "done", { computer: "studio" }));
    expect(notice.text()).toBe("Clawtrate on studio updated to 0.1.0.");
    await notice.set(at(UPDATED, 0, "done", MAC));
    expect(notice.text()).toBe("Engine updated to 0.1.0.");
    await notice.end();
    const nameless = await mounted(
      createElement(EngineUpdatedNotice),
      at(UPDATED, 0, "done", NAMELESS),
    );
    expect(nameless.text()).toBe("Clawtrate on your computer updated to 0.1.0.");
    await nameless.end();
  });

  it("#5484: an open panel keeps the result with its computer's name, and drops it for another computer", async () => {
    function Result() {
      const result = useEngineResult(true);
      return result === null
        ? null
        : createElement(EngineUpdate, { engine: undefined, visible: false, result });
    }
    const devbox = { gatewayId: "devbox", serverVersion: "0.1.0" };
    const panel = await mounted(createElement(Result), at(UPDATED, 0, "done", devbox));
    expect(panel.text()).toBe("Clawtrate on Devbox updated to 0.1.0.");
    await panel.set(at(undefined, 0, "done", devbox));
    expect(panel.text()).toBe("Clawtrate on Devbox updated to 0.1.0.");
    await panel.set(at(undefined, 0, "done", { computer: "studio", gatewayId: "studio" }));
    expect(panel.text()).toBe("");
    await panel.end();
  });

  it("#8340: a later version replaces the update result in an open panel on the same computer", async () => {
    function Result() {
      return useEngineResult(true)?.to ?? null;
    }
    const here = { gatewayId: "studio", serverVersion: "0.1.0" };
    const panel = await mounted(createElement(Result), at(UPDATED, 0, "done", here));
    await panel.set(at(undefined, 0, "done", here));
    expect(panel.text()).toBe("0.1.0");
    await panel.set(at(undefined, 0, "done", { ...here, serverVersion: "0.2.0" }));
    expect(panel.text()).toBe("");
    await panel.end();
  });

  it("#5484: a screen reader hears Clawtrate update there, and Engine update on this Mac", () => {
    const name = (change: Partial<ClawtrateState["connection"]>) =>
      renderToStaticMarkup(
        createElement(BridgeProvider, {
          bridge: {
            getState: () => at(AVAILABLE, 0, "done", change),
            subscribe: () => () => {},
          } as unknown as ClawtrateBridge,
          children: createElement(EngineUpdate, { engine: behind }),
        }),
      ).match(/aria-label="([^"]*)"/)?.[1];
    expect(name({})).toBe("Clawtrate update");
    expect(name(MAC)).toBe("Engine update");
  });
});

describe("when an updater cannot start", () => {
  it("#5589: no launcher path appears, whichever computer the bots are on", () => {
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
    for (const text of [
      draw(),
      draw({ state: "open", app: "on", launcher: true }),
      draw({ state: "open", app: "on" }),
      draw({ state: "open", app: "beside" }),
    ]) {
      expect(text).toContain("Update it the way it was installed.");
      expect(text).not.toMatch(/clawtrate-engine|Terminal|Other ways/);
    }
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
        ...{ computer: { name }, host: noDesktopUpdates, ...over },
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

  it("#385: says why a restart asked for in the title bar didn't happen, each time, once Settings has the keyboard", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const reading = (over: object) =>
      ({
        ...{ snapshot: null, pending: null, engineFailed: false, engineUpdating: false },
        ...{ computer: { name: "Devbox" }, working: false, message: null, host: noDesktopUpdates },
        ...over,
      }) as unknown as Parameters<typeof UpdateAnnouncer>[0]["reading"];
    let renderer!: ReturnType<typeof create>;
    const says = async (over: object, ms = 0) => {
      const element = createElement(UpdateAnnouncer, { reading: reading(over) });
      await act(async () => {
        if (renderer) renderer.update(element);
        else renderer = create(element);
      });
      await act(async () => void vi.advanceTimersByTime(ms));
      return (renderer.toJSON() as Node).children?.join("") ?? "";
    };
    const message = "Another update action is in progress.";
    expect(await says({})).toBe("");
    for (let asked = 0; asked < 2; asked += 1) {
      expect(await says({ fromTitleBar: true, working: true }, 1000)).toBe("");
      expect(await says({ fromTitleBar: true, message })).toBe("");
      expect(await says({ fromTitleBar: true, message }, 1000)).toBe(message);
    }
    // Asked for on the page, which says it itself.
    expect(await says({ fromTitleBar: false, working: true }, 1000)).toBe("");
    expect(await says({ fromTitleBar: false, message }, 1000)).toBe("");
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

  it("#5984: a long restart says below its title that it may take a while, on the card and over a chat, still with nothing to press", () => {
    const own: Partial<ClawtrateState["connection"]> = {
      computer: "this Mac",
      scopes: ["owner"],
    };
    const long = { phase: "restarting", long: true } as const;
    for (const [change, card, strip] of [
      [{}, "Restarting Clawtrate on Devbox…", "Restarting Clawtrate on Devbox…"],
      [own, "Restarting the engine…", "Engine restarting…"],
    ] as const) {
      const lost = { ...change, status: "reconnecting" as const };
      expect(engineCard(null, at({ phase: "restarting" }, 0, "done", lost))).toEqual({
        title: card,
        actions: [],
        busy: true,
      });
      expect(engineCard(null, at(long, 0, "done", lost))).toEqual({
        title: card,
        line: longRestartLine(),
        actions: [],
        busy: true,
      });
      expect(stripFor(at(long, 0, "done", lost), "dropped", null, "slow")).toEqual({
        tone: "busy",
        text: strip,
        more: longRestartLine(),
        action: null,
        countdown: false,
        scene: true,
        whole: true,
      });
    }
  });

  it("#6007: another computer's engine is known to restart only while this window follows its update and waits for it", () => {
    const away = { status: "reconnecting" as const };
    const restarting = at({ phase: "restarting" }, 0, "done", away);
    for (const stage of ["opening", "slow", "trying"] as const)
      expect(engineRestart(restarting, stage)).toEqual(
        stripFor(restarting, "dropped", null, stage),
      );
    for (const stage of ["unreached", "stopped", null] as const)
      expect(engineRestart(restarting, stage)).toBeNull();
    expect(engineRestart(at({ phase: "updating" }, 0, "done", away), "slow")).toBeNull();
    expect(engineRestart(at(undefined, 0, "done", away), "slow")).toBeNull();
    expect(engineRestart(at({ phase: "restarting" }, 0, "done"), "slow")).toBeNull();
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
    expect(footWords(restarting.connection, "slow", true)).toBe("Restarting…");
    // The strip still names the engine on this Mac.
    const own = {
      ...{ computer: "this Mac", scopes: ["owner"] },
      status: "reconnecting" as const,
    };
    const here = at({ phase: "restarting" }, 0, "done", own);
    expect(stripFor(here, "dropped", null, "slow")).toMatchObject({
      text: "Engine restarting…",
      action: null,
    });
    expect(footWords(here.connection, "slow", true)).toBe("Restarting…");
    // Any other wait says its own words, with Retry now as before.
    expect(
      stripFor(at(undefined, 0, "done", { status: "reconnecting" }), "dropped", null, "opening"),
    ).toMatchObject({ text: "Connecting to Devbox…", action: "retry" });
    expect(footWords(restarting.connection, "slow")).toBe("Connecting…");
  });
});

it("#8111: the update card leaves paused tasks out of its list of working bots", () => {
  const state = at(AVAILABLE, 1, "queued");
  state.tasksByBot.pip![0]!.teamHeld = true;
  expect(workingBots(state)).toBeNull();
  expect(engineCard(behind, state)).toEqual(engineCard(behind, at(AVAILABLE)));
});
