// The engine's own update on the phone (F-791), outside Settings: the strip that says a dropped
// connection says the update's restart instead. Settings' row and sheet are in settings.test.ts.
import {
  initialState,
  longRestartLine,
  notBackLine,
  type ClawtrateState,
  type ConnectionState,
  type EngineUpdateState,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { appUpdatesIt, updateView } from "../src/presentation/engine-update.ts";
import { stripFor } from "../src/presentation/strip.ts";

const strip = (status: ConnectionState["status"], restarting: boolean) =>
  stripFor(
    {
      ...initialState,
      connection: { ...initialState.connection, status, gatewayName: "Garden Mac" },
      ...(restarting && { engineUpdate: { phase: "restarting" } }),
    } as ClawtrateState,
    "dropped",
    null,
    "Garden Mac",
  );

describe("F-791: on iPhone, the engine's restart for its update", () => {
  it("is said where a dropped connection is, as a plain state with nothing to press", () => {
    for (const status of ["reconnecting", "connecting", "error"] as const)
      expect(strip(status, true), status).toEqual({
        tone: "off",
        text: "Garden Mac is restarting Clawtrate…",
        more: null,
        action: null,
        countdown: false,
      });
    // Back on the engine, the strip goes; a drop with no update is said as before.
    expect(strip("connected", true)).toBeNull();
    expect(strip("reconnecting", false)).toMatchObject({
      tone: "off",
      text: "Reconnecting to Garden Mac",
      action: "retry",
    });
  });
});

describe("#3737: iPhone update words name the computer and Clawtrate", () => {
  it("offers Update Clawtrate on the computer, says the computer restarts it, and names it in a failure", () => {
    const on = { computer: "Garden Mac", working: [], connected: true };
    expect(updateView({ phase: "available", current: "1.0.0", newest: "1.2.0" }, on)).toMatchObject(
      {
        title: "Clawtrate 1.2.0 is available for Garden Mac",
        primary: { label: "Update Clawtrate on Garden Mac" },
      },
    );
    expect(updateView({ phase: "restarting" }, on)?.title).toBe(
      "Garden Mac is restarting Clawtrate…",
    );
    expect(strip("reconnecting", true)?.text).toBe("Garden Mac is restarting Clawtrate…");
    expect(updateView({ phase: "failed", reason: "no-feed", asked: true }, on)).toMatchObject({
      title: "Couldn't update Clawtrate on Garden Mac.",
      line: "Couldn't reach the update server.",
    });
    for (const view of [
      updateView({ phase: "available", current: "1.0.0", newest: "1.2.0" }, on),
      updateView({ phase: "failed", reason: "not-running", asked: true }, on),
      updateView({ phase: "updated", from: "1.0.0", to: "1.2.0" }, on),
    ])
      for (const words of [view?.title, view?.line, view?.primary?.label])
        expect(words ?? "").not.toMatch(/\bengine\b/i);
  });
});

describe("#5984: on iPhone, a long restart after an update", () => {
  const on = { computer: "Garden Mac", working: [], connected: true };
  it("says nothing more before the restart is long", () => {
    expect(updateView({ phase: "restarting" }, on).line).toBeUndefined();
  });
  it("says what the Mac says once the restart is long", () => {
    expect(updateView({ phase: "restarting", long: true }, on)).toMatchObject({
      title: "Garden Mac is restarting Clawtrate…",
      line: longRestartLine(),
    });
  });
  it("says what the Mac says once the wait is over", () => {
    expect(updateView({ phase: "failed", reason: "not-running", asked: true }, on).line).toBe(
      notBackLine("Clawtrate on Garden Mac"),
    );
  });
});

describe("#5920: on iPhone, an update on offer", () => {
  it("says it usually takes about a minute, and longer with a long chat history", () => {
    const on = { computer: "Garden Mac", working: [], connected: true };
    expect(updateView({ phase: "available", current: "1.0.0", newest: "1.2.0" }, on)?.line).toBe(
      "This usually takes about a minute. With a long chat history it can take longer.",
    );
  });
});

describe("#5144: on iPhone, an update that was cut off", () => {
  it("says it was cut off and offers Try again, while a file that couldn't change keeps its sentence", () => {
    const on = { computer: "Garden Mac", working: [], connected: true };
    expect(
      updateView({ phase: "failed", reason: "failed", asked: true, cutOff: true }, on),
    ).toMatchObject({
      title: "Couldn't update Clawtrate on Garden Mac.",
      line: "The update on Garden Mac was cut off. Try again to finish it.",
      primary: { label: "Try again" },
    });
    expect(updateView({ phase: "failed", reason: "failed", asked: true }, on).line).toBe(
      "A file of Clawtrate's on Garden Mac couldn't be changed.",
    );
  });
});

describe("#5164: on iPhone, an update that didn't go through", () => {
  const on = { computer: "Garden Mac", working: [], connected: true };
  const failed = { phase: "failed", reason: "failed", asked: true } as const;
  const noRoom =
    "There isn't enough free space on Garden Mac to back up your data before the update.";

  it("says what was really wrong for each detail, and offers Try again", () => {
    for (const [update, line] of [
      [{ ...failed, detail: "no-room" }, `${noRoom} Make some room, then try again.`],
      [
        { ...failed, detail: "no-room", missing: 1_600_000_000 },
        `${noRoom} Free up about 2 GB, then try again.`,
      ],
      [
        { ...failed, detail: "disk-full" },
        "There isn't enough free space on Garden Mac for the update. Make some room, then try again.",
      ],
      [
        { ...failed, reason: "not-running", detail: "unfinished" },
        "An earlier update on Garden Mac isn't finished. Try again in a minute.",
      ],
      [
        { ...failed, detail: "unexpected" },
        "Something went wrong while updating Garden Mac. Try again in a minute.",
      ],
    ] satisfies [EngineUpdateState, string][])
      expect(updateView(update, on), line).toEqual({
        title: "Couldn't update Clawtrate on Garden Mac.",
        line,
        primary: { id: "engine-update-again", label: "Try again", press: { type: "updateEngine" } },
        secondary: [],
      });
  });

  it("says a cut-off update over its detail, a detail over its reason, and a file that couldn't change without either", () => {
    expect(updateView({ ...failed, cutOff: true, detail: "unexpected" }, on).line).toBe(
      "The update on Garden Mac was cut off. Try again to finish it.",
    );
    expect(updateView({ ...failed, reason: "not-running", detail: "unfinished" }, on).line).toBe(
      "An earlier update on Garden Mac isn't finished. Try again in a minute.",
    );
    expect(updateView(failed, on).line).toBe(
      "A file of Clawtrate's on Garden Mac couldn't be changed.",
    );
  });
});

describe("#4704: on iPhone, an update that waits for the bots before its restart", () => {
  const waiting = { phase: "updating", waitsForBots: true } as const;
  const strip = (status: ConnectionState["status"]) =>
    stripFor(
      {
        ...initialState,
        connection: { ...initialState.connection, status, gatewayName: "Garden Mac" },
        engineUpdate: waiting,
      } as ClawtrateState,
      "dropped",
      null,
      "Garden Mac",
    );

  it("#8877: says how long it waits for runs and that the restart stops the rest, as the Mac does", () => {
    const on = { computer: "Garden Mac", working: [], connected: true };
    const line =
      "Waiting up to 10 minutes for runs to finish. The restart stops any runs still in progress.";
    expect(updateView(waiting, on).line).toBe(`${line} Update now stops them immediately.`);
    expect(updateView(waiting, { ...on, connected: false }).line).toBe(line);
  });

  it("says it waits for the bots, offers Update now while connected, and claims no restart when the connection drops", () => {
    const on = { computer: "Garden Mac", working: [], connected: true };
    expect(updateView(waiting, on)).toEqual({
      title: "Updating Clawtrate on Garden Mac…",
      line: "Waiting up to 10 minutes for runs to finish. The restart stops any runs still in progress. Update now stops them immediately.",
      secondary: [
        {
          id: "engine-update-now",
          label: "Update now",
          press: { type: "updateEngine", now: true },
        },
      ],
      busy: true,
    });
    expect(updateView(waiting, { ...on, connected: false }).secondary).toEqual([]);
    expect(updateView({ phase: "updating" }, on).line).toBe(
      "Downloading and checking the new version.",
    );
    expect(strip("reconnecting")?.text).toBe("Reconnecting to Garden Mac");
  });
});

describe("#6407: on iPhone, the update of an engine that the Clawtrate app on a Mac runs", () => {
  const refused = { phase: "failed", reason: "not-packaged" } as const;
  const of = (withApp: boolean | undefined, update?: EngineUpdateState) =>
    appUpdatesIt(
      { engineSession: { ...(withApp !== undefined && { withApp }) } },
      () => "Studio",
      update,
    );

  it("is the app's there; one that runs in the background, or is too old to say, has its own", () => {
    for (const update of [undefined, refused]) {
      expect(of(true, update)).toEqual({
        title: "The Clawtrate app on Studio updates it.",
        line: "Update the app there.",
        secondary: [],
      });
      expect(of(false, update)).toBeNull();
      expect(of(undefined, update)).toBeNull();
    }
  });

  it("is said in place of a refused check, never of anything else the engine said", () => {
    for (const other of [
      { ...refused, asked: true },
      { phase: "failed", reason: "no-feed" },
      { phase: "available", current: "1.0.0", newest: "1.2.0" },
    ] satisfies EngineUpdateState[])
      expect(of(true, other)).toBeNull();
  });
});
