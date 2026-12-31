// This Mac's background engine (#4124): which words show for each state and offer the host tells the
// window, with the app on its bots and beside an engine of its own, and what each button does.
import {
  connectionEnded,
  longRestartLine,
  type BackgroundEngine,
  type BackgroundStartWhy,
  type BackgroundUpdateWhy,
  type BotHome,
  type ClawtrateState,
  type ConnectionState,
  type TailscaleProblem,
  type WifiProblem,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  backgroundFoot,
  backgroundUpdating,
  backgroundRow,
  botsOnScreen,
  isBareOffer,
  notYetOf,
  BACKGROUND_WORDS,
  startFailedWords,
  unfinishedWords,
  updateFailedWords,
} from "../src/background-engine.ts";
import { connectionDot } from "../src/connection-dot.ts";
import { hereWords } from "../src/Settings.tsx";
import { letInFailedWords, letInHelp } from "../src/setup/LetPhonesIn.tsx";
import { engineRestart, stripFor } from "../src/StatusStrip.tsx";
import { initialState } from "@clawtrate/core";

const APP = "1.5.0";
const at = (engine: BackgroundEngine | undefined, read = false, listed = false) =>
  backgroundRow(engine, { read, listed, app: APP });
const words = (engine: BackgroundEngine, read = false, listed = false) => {
  const row = at(engine, read, listed);
  return row && { title: row.title, line: row.line };
};

describe("what shows of this Mac's background engine", () => {
  it("#4124: nothing at all where the host told nothing", () => {
    expect(at(undefined)).toBeNull();
    expect(at(undefined, true, true)).toBeNull();
  });

  it("#4124: once let in, the card says what Connect does: restarts, or lists these bots beside the app's own", () => {
    const engine: BackgroundEngine = {
      state: "open",
      sharing: true,
      offer: "let-in",
      app: "beside",
    };
    const line = (more: Partial<BackgroundEngine>) => at({ ...engine, ...more }, true)?.line;
    expect(line({})).toBe(
      "You're let in. When you're done here, press Connect. Clawtrate then restarts and shows those bots.",
    );
    // As the host decides it, also for a Google account and no bot.
    expect(line({ lists: true })).toBe(
      "You're let in. When you're done here, press Connect. Those bots are then listed beside yours.",
    );
  });

  it("#4124: a Connect that has to wait names what isn't finished when the state says it, else says it plainly", () => {
    const then = "Finish it or close it, then press Connect.";
    const said = (state: Partial<ClawtrateState>) => unfinishedWords({ ...initialState, ...state });
    const plain = `Something here isn't finished, or hasn't been sent. ${then}`;
    expect(said({})).toBe(plain);
    const setup = (setup: object) =>
      ({ connection: { ...initialState.connection, machine: { setup } } }) as never;
    expect(said(setup({ by: "w" }))).toBe(`Adding another computer isn't finished. ${then}`);
    expect(said(setup({ removal: true }))).toBe(plain);
    expect(said({ engineImport: {} as never })).toBe(
      `Bringing your bots over isn't finished. ${then}`,
    );
    const agents = (change: object) => ({
      engineAgents: [{ agent: "claude", ...change }] as never,
    });
    expect(said(agents({}))).toBe(plain);
    expect(said(agents({ signingIn: true }))).toBe(
      `Signing in to Claude Code isn't finished. ${then}`,
    );
    // Nothing to finish or close there: it ends by itself.
    expect(said(agents({ installing: true }))).toBe(
      "Installing Claude Code isn't finished. Wait until it's done, then press Connect.",
    );
    // Only a message on its way holds it: it ends by itself too.
    expect(BACKGROUND_WORDS.sending).toBe(
      "Your message is still on its way. Wait until it's sent, then press Connect.",
    );
    // Another computer's bots are in use: what the state says is its engine's.
    const botHomes = [{ kind: "code", current: true }] as BotHome[];
    expect(said({ ...agents({ signingIn: true }), botHomes })).toBe(plain);
  });

  it("#4124: a stopped row has Start where it can work, and says what else starts the bots", () => {
    const stopped = (service: boolean, launcher: boolean) => {
      const row = at({ state: "stopped", service, launcher, app: "on" })!;
      return { title: row.title, line: row.line, main: row.main };
    };
    const title = "Your bots on this Mac aren't running";
    const start = { title, line: null, main: { send: "start", label: "Start" } };
    expect(stopped(true, true)).toEqual(start);
    expect(stopped(false, true)).toEqual(start);
    const look = { title, main: { send: "look", label: "Try again" } };
    expect(stopped(true, false)).toEqual({ ...look, line: "To start them, restart this Mac." });
    expect(stopped(false, false)).toEqual({
      ...look,
      line: "Clawtrate can't start them from here. Start them the way they were set up, then press Try again.",
    });
    expect(at({ state: "stopped", app: "on" })?.main).toEqual(look.main);
  });

  it("#4124: each reason Start didn't go through is one sentence a person can act on", () => {
    const failed = (why: BackgroundStartWhy, more: { port?: number; loginItems?: true } = {}) =>
      startFailedWords({ kind: "not-started", why, ...more });
    const said = (why: BackgroundStartWhy, port?: number) => {
      const { words, loginItems } = failed(why, port === undefined ? {} : { port });
      expect(loginItems).toBeUndefined();
      return words;
    };
    expect(said("port-in-use", 4999)).toBe(
      "Another program on this Mac is in the way (port 4999). Quit it, or restart this Mac, then press Try again.",
    );
    expect(said("port-in-use")).toBe(
      "Another program on this Mac is in the way. Quit it, or restart this Mac, then press Try again.",
    );
    expect(said("no-session")).toBe(
      "Nobody is logged in at this Mac's screen. Log in there, then try again.",
    );
    expect(said("slow")).toBe("They're taking long to start. Try again in a minute.");
    expect(said("no-answer")).toBe(
      "They were started, but don't respond yet. Try again in a minute.",
    );
    expect(said("failed")).toBe("They didn't start. If this goes on, restart this Mac.");
    // Listed in Login Items by the app's name: with the way there, only where that may be why.
    expect(failed("failed", { loginItems: true })).toEqual({
      words: "They didn't start. Check that Clawtrate is on in Login Items, then press Try again.",
      loginItems: true,
    });
    expect(failed("no-answer", { loginItems: true })).toEqual({
      words:
        "They were started, but don't respond yet. Check that Clawtrate is on in Login Items, then press Try again.",
      loginItems: true,
    });
    for (const why of ["port-in-use", "no-session", "slow"] as const)
      expect(failed(why, { loginItems: true })).toEqual(failed(why));
  });

  it("#4124: Update shows where it can work, says that it runs or waits, and why it didn't go through", () => {
    const old = { state: "too-old", version: "1.4.0", launcher: true, app: "on" } as const;
    const title = "Your bots on this Mac need an update";
    expect(at(old)).toMatchObject({
      title,
      line: "They run version 1.4.0, which is too old for this Clawtrate.",
      main: { send: "update", label: "Update" },
      moving: false,
    });
    const { launcher: _launcher, ...byHand } = old;
    expect(at(byHand)).toMatchObject({
      line: "They run version 1.4.0, which is too old for this Clawtrate. Update them the way they were set up, then press Try again.",
      main: { send: "look", label: "Try again" },
    });
    const running = { send: "update", label: "Updating…", busy: true };
    // Its restart stops the engine for a moment: the row stays what it was.
    for (const state of ["too-old", "stopped", "starting", "no-answer"] as const) {
      const over = { ...old, state } as BackgroundEngine;
      expect(at({ ...over, update: { state: "running" } })).toMatchObject({
        title,
        line: "This can take a few minutes.",
        main: running,
        moving: true,
      });
      expect(at({ ...over, update: { state: "waiting" } })).toMatchObject({
        title,
        line: "Bots are still working, so the update waits until they finish.",
        main: running,
      });
    }
    expect(at({ ...old, update: { state: "failed", why: "restart" } })).toMatchObject({
      title,
      line: "They run version 1.4.0, which is too old for this Clawtrate.",
      failed: "The new version is installed. To use it, restart this Mac.",
      main: { send: "update", label: "Try again" },
    });
  });

  it("#6007: while an update restarts the bots their page says so, with nothing to press, and after a while that it may take longer", () => {
    // Whatever the last look found: it may be of before the restart.
    for (const state of ["too-old", "stopped", "starting", "no-answer"] as const) {
      const restarts = (long: { long?: true }) =>
        at({
          state,
          launcher: true,
          app: "on",
          update: { state: "running", restarting: true, ...long },
        });
      const row = {
        ...{ title: "Restarting your bots on this Mac…", main: null, moving: true },
        line: "This can take a few minutes.",
      };
      expect(restarts({})).toMatchObject(row);
      expect(restarts({ long: true })).toMatchObject({ ...row, line: longRestartLine() });
    }
    // Over without the engine: as any that stopped.
    expect(at({ state: "stopped", launcher: true, app: "on" })).toMatchObject({
      title: "Your bots on this Mac aren't running",
      main: { send: "start", label: "Start" },
      moving: false,
    });
  });

  it("#4124: each reason an update didn't go through has words, with no command in them", () => {
    const why: Record<Exclude<BackgroundUpdateWhy, "no-previous" | "record-newer">, true> = {
      "no-feed": true,
      "bad-signature": true,
      "bad-feed": true,
      "bad-download": true,
      "bad-package": true,
      "no-file": true,
      newest: true,
      busy: true,
      "no-room": true,
      "disk-full": true,
      "no-copy": true,
      "rolled-back": true,
      unfinished: true,
      "not-packaged": true,
      restart: true,
      failed: true,
    };
    const said = (Object.keys(why) as (keyof typeof why)[]).map((each) =>
      updateFailedWords({ state: "failed", why: each }),
    );
    expect(new Set(said).size).toBe(said.length);
    for (const words of said) {
      expect(words).toMatch(/^[A-Z].*\.$/);
      expect(words).not.toMatch(/clawtrate-engine|Terminal|undefined/);
      // What to do next, in each.
      expect(words).toMatch(/ again|restart this Mac\./);
    }
    expect(updateFailedWords({ state: "failed" })).toBe(
      "The update didn't go through. Try again in a minute.",
    );
    // Its own words say when to try again: once is enough.
    expect(updateFailedWords({ state: "failed", why: "bad-signature" })).toBe(
      "The update server's answer wasn't signed by Clawtrate. Try again in a few minutes.",
    );
  });

  it("#4124: a held engine says why, and goes back to the version before where it can", () => {
    const held = { state: "held", version: "1.5.0", app: "on" } as const;
    const can = { ...held, launcher: true, back: "1.4.0" } as const;
    const title = "Your bots on this Mac couldn't finish updating";
    const failing = "The new version didn't start. Your data was put back.";
    const noCopy = "Your data couldn't be backed up first, so the update wasn't installed.";
    const restart = "Restart this Mac, then press Try again.";
    const room = "To try the update again, make room on this Mac, then restart it.";
    const row = (engine: BackgroundEngine) => {
      const { line, main } = at(engine)!;
      expect(at(engine)).toMatchObject({ title, moving: false, without: true });
      return { line, main };
    };
    const back = { send: "back", to: "1.4.0", label: "Go back to 1.4.0" };
    expect(row({ ...can, why: "failing" })).toEqual({
      line: `${failing} You can go back to version 1.4.0.`,
      main: back,
    });
    expect(row({ ...can, why: "no-copy" })).toEqual({
      line: `${noCopy} You can go back to version 1.4.0. ${room}`,
      main: back,
    });
    expect(row(can)).toEqual({ line: "You can go back to version 1.4.0.", main: back });
    // Where the app can't, or no version is kept to go back to, what else tries it again.
    const look = { send: "look", label: "Try again" };
    for (const engine of [held, { ...held, launcher: true }])
      expect(row({ ...engine, why: "failing" })).toEqual({
        line: `${failing} ${restart}`,
        main: look,
      });
    expect(row({ ...held, why: "no-copy" })).toEqual({
      line: `${noCopy} Make room on this Mac, restart it, then press Try again.`,
      main: look,
    });
    expect(row(held)).toEqual({ line: restart, main: look });
  });

  it("#5672: a held engine says which file is in the way, that the data is safe and that it tries again, with no way back", () => {
    const blocked = { state: "held", version: "1.5.0", why: "blocked", app: "on" } as const;
    const reason = "Another program is using /made/up/engine-start.json.";
    const main = { send: "look", label: "Try again" };
    expect(at({ ...blocked, reason, retries: true })).toMatchObject({
      line: `${reason} Your data is safe. The update tries again by itself every five minutes. If this keeps happening, restart this Mac.`,
      main,
    });
    // With no service that starts it again, and no file named.
    expect(at(blocked)).toMatchObject({
      line: "A file the update needs is in use by another program, or can't be changed. Your data is safe. Once that is fixed, start your bots again the way they were set up, then press Try again.",
      main,
    });
  });

  it("#4124: going back says that it runs, and why it didn't go through, with no command", () => {
    const held = {
      state: "held",
      why: "failing",
      launcher: true,
      back: "1.4.0",
      app: "on",
    } as const;
    const title = "Your bots on this Mac couldn't finish updating";
    // Its restart stops the engine for a moment: the row stays what it was.
    for (const state of ["held", "stopped", "starting", "no-answer"] as const)
      expect(
        at({ ...held, state, update: { state: "running", back: true } } as BackgroundEngine),
      ).toMatchObject({
        title,
        line: "This can take a few minutes.",
        main: { send: "back", to: "1.4.0", label: "Going back…", busy: true },
        moving: true,
      });
    const failed = (why?: BackgroundUpdateWhy) => {
      const row = at({
        ...held,
        update: { state: "failed", back: true, ...(why && { why }) },
      })!;
      expect(row).toMatchObject({
        title,
        line: "The new version didn't start. Your data was put back.",
        main: { send: "back", to: "1.4.0", label: "Try again" },
      });
      return row.failed;
    };
    expect(failed("rolled-back")).toBe(
      "The version before didn't start either. Restart this Mac, then press Try again.",
    );
    expect(failed("no-previous")).toBe(
      "The version before isn't on this Mac any more. Restart this Mac, then press Try again.",
    );
    expect(failed("record-newer")).toBe(
      "The version before can't read your data as it is now. Restart this Mac, then press Try again.",
    );
    expect(failed("restart")).toBe(
      "The version before is back in place. To use it, restart this Mac.",
    );
    const other = "They couldn't go back. Restart this Mac, then press Try again.";
    for (const why of [undefined, "failed", "unfinished", "no-feed"] as const)
      expect(failed(why)).toBe(other);
    // What the update says of them holds for going back too.
    for (const why of ["busy", "disk-full"] as const)
      expect(failed(why)).toBe(updateFailedWords({ state: "failed", why }));
  });

  it("#4124: every other state says its own words", () => {
    expect(words({ state: "starting", app: "on" })).toEqual({
      title: "Loading your bots",
      line: "They're starting on this Mac.",
    });
    expect(words({ state: "no-answer", app: "on" })).toEqual({
      title: "Your bots on this Mac aren't responding",
      line: "Clawtrate keeps trying. If this goes on, restart this Mac.",
    });
    // Beside the app's own bots nothing looks again by itself.
    expect(words({ state: "no-answer", app: "beside" })?.line).toBe(
      "If this goes on, restart this Mac.",
    );
    expect(words({ state: "too-old", version: "1.4.0", app: "on" })).toEqual({
      title: "Your bots on this Mac need an update",
      line: "They run version 1.4.0, which is too old for this Clawtrate. Update them the way they were set up, then press Try again.",
    });
    expect(words({ state: "too-old", launcher: true, app: "on" })?.line).toBe(
      "Their version is too old for this Clawtrate.",
    );
    expect(words({ state: "too-new", version: "1.6.0", app: "on" })).toEqual({
      title: "Clawtrate needs an update",
      line: "Your bots on this Mac run version 1.6.0. This app is 1.5.0.",
    });
    expect(words({ state: "gone", app: "on" })).toEqual({
      title: "Your bots on this Mac can't be found",
      line: "The folder they were in was removed or replaced.",
    });
  });

  it("#4124: on its bots, Open without them is under every state but starting; gone has only it, filled", () => {
    const buttons = (engine: BackgroundEngine) => {
      const row = at(engine)!;
      return { main: row.main, without: row.without };
    };
    expect(buttons({ state: "starting", app: "on" })).toEqual({ main: null, without: false });
    expect(buttons({ state: "no-answer", app: "on" })).toEqual({
      main: { send: "look", label: "Try now" },
      without: true,
    });
    expect(buttons({ state: "too-new", version: "1.6.0", app: "on" })).toEqual({
      main: { send: "updates", label: "Check for updates" },
      without: true,
    });
    expect(buttons({ state: "gone", app: "on" })).toEqual({
      main: { send: "without", label: "Open without them" },
      without: false,
    });
    // Beside the app's own engine it is already so.
    expect(buttons({ state: "no-answer", app: "beside" })).toEqual({
      main: { send: "look", label: "Try now" },
      without: false,
    });
    expect(buttons({ state: "gone", app: "beside" })).toEqual({ main: null, without: false });
  });

  it("#4124: each offer says why, and sharing that is off wins over each reason", () => {
    const offer = (o: BackgroundEngine["offer"], sharing = true) => {
      const row = at({ state: "open", sharing, app: "beside", ...(o && { offer: o }) })!;
      return { title: row.title, line: row.line, main: row.main };
    };
    const title = "Clawtrate also runs in the background on this Mac";
    const again = { send: "connect", sharing: false, label: "Connect again" };
    expect(offer("device-removed")).toEqual({
      title,
      line: "This app's connection to it has ended, so you can't see its bots here.",
      main: again,
    });
    expect(offer("computer-removed").line).toBe("You removed it from this app.");
    expect(offer("opened-without").line).toBe("You opened Clawtrate without it.");
    expect(offer("unfinished").line).toBe("The last connection didn't work.");
    expect(offer("session-unreadable").line).toBe("The last connection didn't work.");
    const sharing = {
      title,
      line: "Sharing is off there. Connecting turns it on, so phones and other apps can connect with a setup code.",
      main: { send: "connect", sharing: true, label: "Turn on sharing and connect" },
    };
    expect(offer("sharing-off", false)).toEqual(sharing);
    for (const reason of [
      "device-removed",
      "computer-removed",
      "opened-without",
      "unfinished",
      "session-unreadable",
    ] as const)
      expect(offer(reason, false)).toEqual(sharing);
    // On again, as once a code was made there: it isn't said to be off.
    const connect = { send: "connect", sharing: false, label: "Connect" };
    expect(offer("sharing-off")).toEqual({
      title,
      line: "Connect to see its bots here.",
      main: connect,
    });
    expect(offer("let-in")).toEqual({
      title,
      line: "You're let in. When you're done here, press Connect. Clawtrate then restarts and shows those bots.",
      main: connect,
    });
    // Turned off since, which ended its session there.
    expect(offer("let-in", false)).toEqual(sharing);
    // The keychain's is Try again, which looks again.
    expect(offer("no-secure-storage", false)).toEqual({
      title,
      line: "This Mac's keychain isn't available, so the connection can't be saved.",
      main: { send: "look", label: "Try again" },
    });
  });

  it("#4124: an empty app always says why: open with no offer beside it is offered, by a look", () => {
    const bare = at({ state: "open", sharing: true, app: "beside" })!;
    expect(bare).toMatchObject({
      title: "Clawtrate also runs in the background on this Mac",
      line: "Connect to see its bots here.",
      main: { send: "look", label: "Connect" },
    });
    expect(isBareOffer(bare)).toBe(true);
    // Every state not open says its own words beside it while nothing is listed.
    for (const state of ["starting", "no-answer", "held", "stopped", "gone", "too-old"] as const)
      expect(at({ state, app: "beside" })).not.toBeNull();
  });

  it("#4124: a plain Connect says to connect to see its bots here, and a reason stays the line", () => {
    expect(at({ state: "open", sharing: true, app: "beside" })?.line).toBe(
      "Connect to see its bots here.",
    );
    expect(
      at({ state: "open", sharing: true, offer: "computer-removed", app: "beside" })?.line,
    ).toBe("You removed it from this app.");
  });

  it("#4124: beside, a listed engine is shown already: only an offer shows", () => {
    expect(at({ state: "open", sharing: true, app: "beside" }, true, true)).toBeNull();
    expect(at({ state: "stopped", app: "beside" }, true, true)).toBeNull();
    expect(
      at({ state: "stopped", offer: "opened-without", app: "beside" }, true, true)?.title,
    ).toBe("Your bots on this Mac aren't running");
    expect(
      at({ state: "open", sharing: true, offer: "opened-without", app: "beside" }, true, true)
        ?.line,
    ).toBe("You opened Clawtrate without it.");
  });

  it("#4124: on its bots, an open engine shows them once they answer, and loads until then", () => {
    const open: BackgroundEngine = { state: "open", sharing: true, app: "on" };
    expect(at(open, false)?.title).toBe("Loading your bots");
    expect(at(open, true)).toBeNull();
    // An offer is the cover's, whatever was read.
    expect(at({ ...open, offer: "device-removed" }, true)?.line).toBe(
      "This app's connection to it has ended, so you can't see its bots here.",
    );
    // On its cover the offer has Open without them too; beside the app's own engine it is already so.
    expect(at({ ...open, offer: "device-removed" }, true)?.without).toBe(true);
    expect(at({ ...open, offer: "device-removed", app: "beside" }, true)?.without).toBe(false);
    // A state not open is the cover's, whatever was read or listed.
    expect(at({ state: "stopped", app: "on" }, true, true)?.title).toBe(
      "Your bots on this Mac aren't running",
    );
  });
});

describe("whether this Mac's background bots are on screen", () => {
  const now = { ended: false, held: true, live: false, covered: true };

  it("#4124: they are once read live here, or drawn with no cover, and not from a cover alone", () => {
    expect(botsOnScreen(false, now)).toBe(false);
    expect(botsOnScreen(false, { ...now, live: true })).toBe(true);
    expect(botsOnScreen(false, { ...now, covered: false })).toBe(true);
    // Nothing held is nothing on screen.
    expect(botsOnScreen(false, { ...now, held: false, covered: false })).toBe(false);
  });

  it("#4124: once on screen they stay until the connection ends or the host holds none", () => {
    expect(botsOnScreen(true, now)).toBe(true);
    expect(botsOnScreen(true, { ...now, ended: true })).toBe(false);
    expect(botsOnScreen(true, { ...now, held: false })).toBe(false);
  });
});

describe("what the foot says of this Mac's background engine", () => {
  const connection = (engine: BackgroundEngine, change: Partial<ConnectionState> = {}) =>
    ({
      status: "reconnecting",
      error: null,
      backgroundEngine: engine,
      ...change,
    }) as ConnectionState;
  const SESSION = { code: "DEVICE_SESSION_ENDED", message: "Removed.", hint: null };
  const other = { name: "studio", host: "studio.example.com", current: true, here: "this Mac" };

  it("#4124: not running once stopped, not connected where nothing connects, else its own words", () => {
    const foot = (engine: BackgroundEngine, change?: Partial<ConnectionState>) =>
      backgroundFoot(connection(engine, change));
    expect(foot({ state: "stopped", app: "on" })).toBe("Not running");
    for (const state of ["held", "too-old", "too-new", "gone"] as const)
      expect(foot({ state, app: "on" })).toBe("Not connected");
    expect(foot({ state: "open", offer: "device-removed", app: "on" })).toBe("Not connected");
    for (const state of ["starting", "no-answer", "open"] as const)
      expect(foot({ state, app: "on" })).toBeNull();
    // Connected, beside the app's own engine, or on another computer's bots.
    expect(foot({ state: "stopped", app: "on" }, { status: "connected" })).toBeNull();
    expect(foot({ state: "stopped", app: "beside" })).toBeNull();
    // Stopped for a moment by its update's restart.
    const updating = { state: "stopped", update: { state: "running" }, app: "on" } as const;
    expect(foot(updating)).toBeNull();
    expect(backgroundUpdating(connection(updating))).toBe("Updating…");
    expect(backgroundUpdating(connection({ ...updating, update: { state: "waiting" } }))).toBe(
      "Updating…",
    );
    for (const [engine, change] of [
      [{ ...updating, update: { state: "failed" } }],
      [{ ...updating, app: "beside" }],
      [updating, { status: "connected" }],
      [updating, { otherComputer: other }],
    ] as [BackgroundEngine, Partial<ConnectionState>?][])
      expect(backgroundUpdating(connection(engine, change))).toBeNull();
    expect(foot({ state: "stopped", app: "on" }, { otherComputer: other })).toBeNull();
  });

  it("#6007: while an update restarts the bots the foot says restarting, never that they aren't running", () => {
    const restarting = {
      state: "stopped",
      launcher: true,
      app: "on",
      update: { state: "running", restarting: true },
    } as const;
    expect(backgroundFoot(connection(restarting))).toBeNull();
    expect(backgroundUpdating(connection(restarting))).toBe("Restarting…");
    // Going back keeps its own word.
    const back = { ...restarting, update: { state: "running", back: true } } as const;
    expect(backgroundUpdating(connection(back))).toBe("Going back…");
  });

  it("#6007: this Mac's row in Computers says what the foot says while its bots stop, update, restart or go back", () => {
    const row = (engine: BackgroundEngine, change?: Partial<ConnectionState>) => {
      const now = connection(engine, { engine: true, retryAt: null, ...change });
      return hereWords(now, connectionDot(now, "unreached"));
    };
    const stopped = { state: "stopped", launcher: true, app: "on" } as const;
    expect(row(stopped)).toBe("Not running");
    const update = { state: "running" } as const;
    expect(row({ ...stopped, update })).toBe("Updating…");
    expect(row({ ...stopped, update: { ...update, restarting: true } })).toBe("Restarting…");
    expect(row({ ...stopped, update: { ...update, back: true } })).toBe("Going back…");
    // Looked for with nothing known of an update, and there again.
    expect(row({ state: "no-answer", app: "on" })).toBe("Connecting");
    expect(row({ state: "open", app: "on" }, { status: "connected" })).toBe("Running");
  });

  it("#4124: only a removal ends the connection, and another computer's end isn't this one's", () => {
    const ended = (engine: BackgroundEngine, change?: Partial<ConnectionState>) =>
      connectionEnded(connection(engine, change));
    for (const offer of ["device-removed", "computer-removed"] as const)
      expect(ended({ state: "open", offer, app: "on" })).toBe(true);
    for (const offer of ["unfinished", "sharing-off", "opened-without"] as const)
      expect(ended({ state: "open", offer, app: "on" })).toBe(false);
    expect(ended({ state: "open", app: "on" }, { error: SESSION })).toBe(true);
    expect(ended({ state: "open", app: "on" }, { error: SESSION, otherComputer: other })).toBe(
      false,
    );
    expect(ended({ state: "open", offer: "device-removed", app: "beside" })).toBe(false);
  });
});

describe("the strip over a chat of this Mac's background bots", () => {
  const over = (backgroundEngine: BackgroundEngine | undefined) => ({
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "reconnecting" as const,
      engine: true as const,
      computer: "this Mac",
      ...(backgroundEngine && { backgroundEngine }),
    },
  });

  it("#4124: when they stop on screen it says they aren't running, with Start where it can work, and never Restart engine", () => {
    for (const launcher of [true, false])
      for (const stage of ["opening", "slow", "unreached"] as const)
        expect(
          stripFor(
            over({ state: "stopped", service: true, launcher, app: "on" }),
            "dropped",
            null,
            stage,
          ),
        ).toEqual({
          tone: "danger",
          text: "Your bots on this Mac aren't running",
          more: null,
          action: launcher ? "start" : "tryAgain",
          countdown: false,
        });
    for (const state of ["no-answer", "starting", "open"] as const)
      expect(stripFor(over({ state, app: "on" }), "dropped", null, "unreached")?.action).not.toBe(
        "restart",
      );
    // The app's own engine keeps its restart.
    expect(stripFor(over(undefined), "dropped", null, "unreached")?.action).toBe("restart");
    expect(
      stripFor(over({ state: "stopped", app: "beside" }), "dropped", null, "unreached")?.action,
    ).toBe("restart");
  });

  it("#6007: while an update restarts them it says so with nothing to press, however long, and Start is back once that is over", () => {
    const stopped = { state: "stopped", service: true, launcher: true, app: "on" } as const;
    const said = {
      ...{ tone: "busy", text: "Restarting your bots on this Mac…", more: null },
      ...{ action: null, countdown: false, scene: true },
    };
    for (const stage of ["opening", "slow", "unreached"] as const) {
      const strip = (engine: BackgroundEngine) => stripFor(over(engine), "dropped", null, stage);
      const update = { state: "running", restarting: true } as const;
      expect(strip({ ...stopped, update })).toEqual(said);
      expect(strip({ ...stopped, update: { ...update, long: true } })).toEqual({
        ...said,
        more: longRestartLine(),
        whole: true,
      });
      expect(strip(stopped)).toMatchObject({
        text: "Your bots on this Mac aren't running",
        action: "start",
      });
    }
    // The line at the message box takes it for a restart just while the strip says one.
    const restarts = { ...stopped, update: { state: "running", restarting: true } } as const;
    expect(engineRestart(over(restarts), "unreached")).toEqual(said);
    const left = { ...over(stopped), engineUpdate: { phase: "restarting" } } as ClawtrateState;
    expect(engineRestart(left, "slow")).toBeNull();
    expect(stripFor(left, "dropped", null, "slow")).toMatchObject({ action: "start" });
    // Begun in this window, before the app's look at this Mac finds that it goes on.
    const begun = { ...over({ state: "open", app: "on" }), engineUpdate: { phase: "restarting" } };
    expect(stripFor(begun as ClawtrateState, "dropped", null, "slow")).toEqual(said);
  });
});

describe("what the app can't do yet on this Mac's background bots", () => {
  /** The app on them as one of their devices, the engine there open to nothing outside this Mac. */
  const on: ConnectionState = {
    ...initialState.connection,
    status: "connected",
    engine: true,
    scopes: ["read", "operate", "manage"],
    googleAccounts: false,
    phoneCodes: true,
    tunnel: { on: false, available: true },
    lan: { on: false, listening: false },
    backgroundEngine: { state: "open", app: "on" },
  };
  const NONE = { google: false, folder: false, phones: false, letIn: null };
  const listed = (home: Partial<BotHome>) => [{ current: true, ...home } as BotHome];
  const beside: ConnectionState = {
    ...on,
    backgroundEngine: { state: "open", app: "beside" },
    otherComputer: { name: "this Mac", host: "127.0.0.1", current: true, here: "this Mac" },
  };

  it("#4124: alone or listed beside the app's own, each part says what its engine can't do", () => {
    const all = {
      google: true,
      folder: true,
      phones: true,
      letIn: "tailscale",
    };
    expect(notYetOf(on)).toEqual(all);
    expect(notYetOf(beside, listed({ thisMac: true }))).toEqual(all);
  });

  it("#4124: nothing on another computer's engine, on the app's own, or with no engine found here", () => {
    // Another computer, whatever runs in the background here; with it listed too, not on screen.
    const elsewhere = { name: "studio", host: "studio.example", current: true, here: "this Mac" };
    expect(notYetOf({ ...on, otherComputer: elsewhere })).toEqual(NONE);
    expect(notYetOf(beside, listed({}))).toEqual(NONE);
    expect(notYetOf(beside, listed({ thisMac: true, current: false }))).toEqual(NONE);
    // The app's own engine, as its owner.
    const { otherComputer: _, ...own } = beside;
    expect(notYetOf({ ...own, scopes: ["read", "operate", "manage", "owner"] })).toEqual(NONE);
    const { backgroundEngine: __, ...none } = on;
    expect(notYetOf(none)).toEqual(NONE);
  });

  it("#4124: nothing until the engine has said what this device may do, and nothing once it is its owner", () => {
    expect(notYetOf({ ...on, scopes: [] })).toEqual(NONE);
    expect(notYetOf({ ...on, scopes: [...on.scopes, "owner"] })).toEqual(NONE);
    const { googleAccounts: _, ...unsaid } = on;
    expect(notYetOf(unsaid).google).toBe(false);
    expect(notYetOf({ ...on, googleAccounts: true }).google).toBe(false);
  });

  it("#4124: devices are let in, and all of them removed, only while the engine runs", () => {
    for (const backgroundEngine of [
      { state: "stopped", launcher: true, app: "on" },
      { state: "no-answer", app: "on" },
    ] as BackgroundEngine[])
      expect(notYetOf({ ...on, backgroundEngine })).toEqual({
        google: true,
        folder: true,
        phones: false,
        letIn: null,
      });
  });

  it("#4124: the way in is Tailscale where it can be, else the Wi-Fi, and none once a phone can get in or it isn't known", () => {
    const way = (change: Partial<ConnectionState>) => notYetOf({ ...on, ...change }).letIn;
    const missing = { on: false, available: false };
    expect(way({ tunnel: missing })).toBe("wifi");
    // On and not listening: turning it on would change nothing.
    expect(way({ tunnel: missing, lan: { on: true, listening: false } })).toBeNull();
    expect(way({ lan: { on: true, listening: true } })).toBeNull();
    expect(way({ tunnel: { on: true, available: true } })).toBeNull();
    const { tunnel: _, ...unlooked } = on;
    expect(notYetOf(unlooked).letIn).toBeNull();
    // An engine from before it makes a phone's code for a device here.
    expect(way({ phoneCodes: false })).toBeNull();
    expect(notYetOf({ ...on, phoneCodes: false }).phones).toBe(true);
  });

  it("#4124: each reason no phone was let in says why and what to do next, with no command", () => {
    const wifi = (wifi: WifiProblem) => letInFailedWords("wifi", { kind: "not-let-in", wifi });
    const tailscale = (tailscale: TailscaleProblem) =>
      letInFailedWords("tailscale", { kind: "not-let-in", tailscale });
    expect(tailscale("not-running")).toBe(
      "Tailscale isn't running on this Mac. Open it, then press Try again.",
    );
    expect(tailscale("not-signed-in")).toBe(
      "Tailscale on this Mac isn't signed in. Sign in, then press Try again.",
    );
    expect(tailscale("no-https")).toBe(
      "HTTPS certificates are off for your Tailscale network. Turn them on in Tailscale's admin console, then press Try again.",
    );
    expect(tailscale("slow")).toBe("Tailscale took too long to answer. Press Try again.");
    expect(wifi({ kind: "port-taken", port: 4791 })).toBe(
      "Another program on this Mac is in the way (port 4791). Quit it, or restart this Mac, then press Try again.",
    );
    expect(wifi({ kind: "no-key", why: "gone" })).toBe(
      "This Mac lost the key your devices check. To let devices in, make a new key.",
    );
    expect(wifi({ kind: "no-key", why: "unreadable" })).toBe(
      "Clawtrate can't read the key your devices check. Restart this Mac, then press Try again.",
    );
    expect(wifi({ kind: "failed" })).toBe("Clawtrate couldn't turn this on. Press Try again.");
    // A host that failed with no reason, by the way that was pressed.
    expect(letInFailedWords("wifi", { kind: "failed" })).toBe(wifi({ kind: "failed" }));
    expect(letInFailedWords("tailscale", { kind: "failed" })).toBe(tailscale("refused"));
    expect(letInFailedWords("wifi", { kind: "busy", message: "Wait." })).toBe("Wait.");
    // What the state says instead.
    expect(letInFailedWords("wifi", { kind: "changed" })).toBeNull();
    expect(letInFailedWords("wifi", { kind: "done" })).toBeNull();
  });

  it("#4124: the Wi-Fi is offered after Tailscale only while it is off, and a new key only where the key is why", () => {
    const tailscale = { kind: "not-let-in", tailscale: "not-running" } as const;
    expect(letInHelp("tailscale", tailscale, true)).toBe("wifi");
    expect(letInHelp("tailscale", { kind: "failed" }, true)).toBe("wifi");
    // On, and it doesn't listen: turning it on would change nothing.
    expect(letInHelp("tailscale", tailscale, false)).toBeNull();
    for (const why of ["gone", "unreadable"] as const)
      expect(letInHelp("wifi", { kind: "not-let-in", wifi: { kind: "no-key", why } }, true)).toBe(
        "key",
      );
    const taken = { kind: "not-let-in", wifi: { kind: "port-taken", port: 4791 } } as const;
    expect(letInHelp("wifi", taken, true)).toBeNull();
    expect(letInHelp("wifi", { kind: "failed" }, true)).toBeNull();
    for (const answer of [{ kind: "busy", message: "Wait." }, { kind: "changed" }] as const)
      expect(letInHelp("tailscale", answer, true)).toBeNull();
  });
});
