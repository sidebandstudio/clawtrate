// Moving a Clawtrate that macOS runs from its hidden place to Applications (#5730). Folders are
// temporary and macOS's own programs are stand-ins: nothing here touches a real app.
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { initialState, type Bot } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  applicationsMover,
  askAtStart,
  keepLink,
  keepMoved,
  LOOK_AGAIN_MS,
  movedLine,
  MOVING_AFTER_MS,
  moveWhenAsked,
  QUESTIONS,
  takeLink,
  takeMoved,
  translocated,
  watchArrival,
  type Mover,
  type MoveHost,
  type Place,
} from "../src/main/move-to-applications.ts";
import { addedOnceFile } from "../src/main/login-item.ts";

let dir: string;
let folder: string;
let running: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clawtrate-move-"));
  folder = join(dir, "Applications");
  mkdirSync(folder);
  // As macOS runs a second download: the copy's own name says nothing.
  running = app(join(dir, "AppTranslocation", "d", "Clawtrate 2.app"), "1.2.0");
});
afterEach(() => {
  chmodSync(folder, 0o700);
  rmSync(dir, { recursive: true, force: true });
});

/** A bundle that is only its version and who signed it. */
function app(path: string, version: string, signer = "ours") {
  mkdirSync(join(path, "Contents"), { recursive: true });
  writeFileSync(join(path, "Contents", "Info.plist"), version);
  writeFileSync(join(path, "signer"), signer);
  return path;
}
const place = () => join(folder, "Clawtrate.app");
const version = (path = place()) => readFileSync(join(path, "Contents", "Info.plist"), "utf8");
const names = () => readdirSync(folder).toSorted();

function setup(fail: (program: string, args: string[]) => boolean | void = () => {}) {
  const ran: string[] = [];
  const trashed: string[] = [];
  /** The mark on what is in Applications; a copy the move made has none left. */
  const mark: { there?: string } = {};
  const mover = applicationsMover({
    app: running,
    version: "1.2.0",
    folder,
    async run(file, args) {
      const program = basename(file);
      ran.push([program, args[0]].join(" "));
      if (fail(program, args)) throw new Error(`${program} failed`);
      const last = args.at(-1)!;
      if (program === "ditto") cpSync(args[0]!, args[1]!, { recursive: true });
      if (program === "xattr") {
        if (args[0] === "-p" && last === place() && mark.there) return `${mark.there}\n`;
        throw new Error("No such xattr");
      }
      if (program === "plutil") return `${readFileSync(last, "utf8")}\n`;
      if (program !== "codesign") return "";
      const signer = readFileSync(join(last, "signer"), "utf8");
      if (args[0] === "-d") return `designated => ${signer}\n`;
      if (!args.includes(`-R=${signer}`)) throw new Error("Another app");
      return "";
    },
    async trash(path) {
      trashed.push(version(path));
      rmSync(path, { recursive: true });
    },
  });
  return { mover, ran, trashed, mark };
}

it("#5730: only macOS's hidden place counts, never the folder's name", () => {
  expect(
    translocated("/private/var/folders/x/T/AppTranslocation/0F-1/d/Clawtrate.app/Contents"),
  ).toBe(true);
  for (const path of ["/Volumes/Work/Downloads/Clawtrate.app", "/Volumes/x/Clawtrate.app", ""])
    expect(translocated(path)).toBe(false);
});

describe.skipIf(process.platform === "win32")("what can be done from there", () => {
  it("#5730: moves where Applications has none or an older one", async () => {
    const { mover } = setup();
    expect(await mover.look()).toBe("offer");
    for (const older of ["1.1.9", "1.2.0-beta.20261101.1"]) {
      rmSync(place(), { recursive: true, force: true });
      app(place(), older);
      expect(await mover.look(), older).toBe("offer");
    }
  });

  it("#5730: the folder Applications is in need not be writable, as a Mac's own isn't", async () => {
    const { mover } = setup();
    chmodSync(dir, 0o500);
    try {
      expect(await mover.look()).toBe("offer");
      expect(await mover.move(() => true)).toBe("moved");
    } finally {
      chmodSync(dir, 0o700);
    }
  });

  it("#5730: the same version in Applications is the one to open, unless macOS would hide that one too", async () => {
    const { mover, mark } = setup();
    app(place(), "1.2.0");
    expect(await mover.look()).toBe("same");
    // The marks as macOS left them on a download, and on the same one after a move in Finder.
    mark.there = "01c3;6b2e6f93;Safari;0F1E2D3C";
    expect(await mover.look()).toBe("same");
    mark.there = "0083;6b2e6f93;Safari;0F1E2D3C";
    expect(await mover.look()).toBe("offer");
    expect(await mover.move(() => true)).toBe("moved");
  });

  it("#5730: once moved, the old copy opened again finds the same one there", async () => {
    const { mover } = setup();
    expect(await mover.look()).toBe("offer");
    expect(await mover.move(() => true)).toBe("moved");
    expect(await mover.look()).toBe("same");
  });

  it("#5730: one that Finder still copies, or a damaged one, is neither opened nor replaced", async () => {
    // Its main program is this app's, but its files aren't all there.
    const { mover, trashed } = setup(
      (_, args) => args.includes("--deep") && args.at(-1) === place(),
    );
    for (const there of ["1.2.0", "1.10.0"]) {
      app(place(), there);
      expect(await mover.look(), there).toBe("finder");
      expect(await mover.move(() => true), there).toBe("failed");
      expect([version(), trashed]).toEqual([there, []]);
    }
    // An older one is replaced, whole or not.
    app(place(), "1.0.0");
    expect(await mover.look()).toBe("offer");
  });

  it("#5730: a newer Clawtrate in Applications stays, and so does what isn't this app", async () => {
    const { mover } = setup();
    app(place(), "1.10.0");
    expect(await mover.look()).toBe("newer");
    rmSync(place(), { recursive: true });
    app(place(), "1.0.0", "someone else");
    expect(await mover.look()).toBe("finder");
    rmSync(place(), { recursive: true });
    app(place(), "not a version");
    expect(await mover.look()).toBe("finder");
    rmSync(place(), { recursive: true });
    writeFileSync(place(), "a file");
    expect(await mover.look()).toBe("finder");
  });

  it.skipIf(process.getuid?.() === 0)(
    "#5730: Applications that only a password opens leaves it to the person, in Finder",
    async () => {
      const { mover } = setup();
      chmodSync(folder, 0o500);
      expect(await mover.look()).toBe("finder");
      chmodSync(folder, 0o700);
      chmodSync(app(place(), "1.0.0"), 0o500);
      expect(await mover.look()).toBe("finder");
      // Put there with a password: there is nothing left to do in Finder.
      chmodSync(place(), 0o700);
      chmodSync(app(place(), "1.2.0"), 0o500);
      expect(await mover.look()).toBe("same");
      chmodSync(place(), 0o700);
    },
  );
});

describe.skipIf(process.platform === "win32")("the move", () => {
  it("#5730: puts a checked copy there as Clawtrate.app, the old one in the Trash, and keeps the original", async () => {
    app(place(), "1.0.0");
    const { mover, ran, trashed } = setup();
    expect(mover.moved()).toBe(false);
    expect(await mover.move(() => true)).toBe("moved");
    expect(mover.moved()).toBe(true);
    expect(version()).toBe("1.2.0");
    expect(trashed).toEqual(["1.0.0"]);
    expect(names()).toEqual(["Clawtrate.app"]);
    expect(version(running)).toBe("1.2.0");
    expect(ran.indexOf("codesign --verify")).toBeGreaterThan(ran.indexOf("ditto " + running));
  });

  it("#5730: nothing changes when the copy fails, isn't whole or still carries the download's mark", async () => {
    app(place(), "1.0.0");
    for (const broken of [
      (program: string) => program === "ditto",
      (program: string, args: string[]) => program === "codesign" && args.includes("--deep"),
    ]) {
      const { mover, trashed } = setup(broken);
      expect(await mover.move(() => true)).toBe("failed");
      expect([version(), trashed, names()]).toEqual(["1.0.0", [], ["Clawtrate.app"]]);
    }
    const run = vi.fn(async (file: string, args: string[]) => {
      if (file.endsWith("ditto")) cpSync(args[0]!, args[1]!, { recursive: true });
      return "designated => ours\n";
    });
    const marked = applicationsMover({
      app: running,
      version: "1.2.0",
      folder,
      run,
      trash: async () => {},
    });
    expect(await marked.move(() => true)).toBe("failed");
    expect(version()).toBe("1.0.0");
    expect(names()).toEqual(["Clawtrate.app"]);
  });

  it("#5730: the old one goes back when the new one can't take its place", async () => {
    app(place(), "1.0.0");
    const { mover, trashed } = setup();
    // The copy is gone between its check and its turn.
    const gone = () => {
      const stage = names().find((name) => name.startsWith("."))!;
      rmSync(join(folder, stage, "new", "Clawtrate.app"), { recursive: true });
      return true;
    };
    expect(await mover.move(gone)).toBe("failed");
    expect([version(), trashed, names()]).toEqual(["1.0.0", [], ["Clawtrate.app"]]);
  });

  it("#5730: a newer one that came while it copied stays, and a person who stays keeps all", async () => {
    app(place(), "1.0.0");
    const updated = setup((program) => {
      if (program === "ditto") app(place(), "2.0.0");
    });
    expect(await updated.mover.move(() => true)).toBe("failed");
    expect(version()).toBe("2.0.0");
    app(place(), "1.0.0");
    // Or came while the person was asked about a bot at work.
    const asked = () => {
      app(place(), "3.0.0");
      return true;
    };
    expect(await setup().mover.move(asked)).toBe("failed");
    expect([version(), names()]).toEqual(["3.0.0", ["Clawtrate.app"]]);
    app(place(), "1.0.0");
    expect(await setup().mover.move(() => false)).toBe("stayed");
    expect([version(), names()]).toEqual(["1.0.0", ["Clawtrate.app"]]);
  });

  it("#5730: what a cut-short move left is put back or thrown away", async () => {
    const old = join(folder, ".clawtrate-move-abc", "old", "Clawtrate.app");
    app(old, "1.0.0");
    app(join(folder, ".clawtrate-move-abc", "new", "Clawtrate.app"), "1.2.0");
    const { mover, trashed } = setup();
    await mover.clear();
    expect([version(), names(), trashed]).toEqual(["1.0.0", ["Clawtrate.app"], []]);
    app(old, "0.9.0");
    await mover.clear();
    expect([version(), names(), trashed]).toEqual(["1.0.0", ["Clawtrate.app"], ["0.9.0"]]);
  });

  it("#5730: cut short between its two renames, the one it took away is back before the next look", async () => {
    // Newer than the running one, so the look says which it found.
    app(join(folder, ".clawtrate-move-abc", "old", "Clawtrate.app"), "2.0.0");
    const { mover } = setup();
    expect(await mover.look()).toBe("offer");
    await mover.clear();
    expect([version(), names()]).toEqual(["2.0.0", ["Clawtrate.app"]]);
    expect(await mover.look()).toBe("newer");
  });
});

describe("moved in Finder while it is open", () => {
  it.skipIf(process.platform === "win32")(
    "#5730: a whole copy in Applications has arrived, also once the running app itself went there",
    async () => {
      let whole = false;
      // As codesign answers for an app that Finder added its own information to.
      const { mover, mark } = setup(
        (_, args) => args.includes("--strict") || (args.includes("--deep") && !whole),
      );
      expect(await mover.look()).toBe("offer");
      expect(await mover.arrived()).toBe(false);
      renameSync(running, place());
      mark.there = "01c3;6b2e6f93;Safari;0F1E2D3C";
      // Finder still copies it.
      expect(await mover.arrived()).toBe(false);
      whole = true;
      expect(await mover.arrived()).toBe(true);
      // One that macOS would hide as well is no help.
      mark.there = "0083;6b2e6f93;Safari;0F1E2D3C";
      expect(await mover.arrived()).toBe(false);
    },
  );

  it("#5730: it looks when macOS brings it forward, at most once in three seconds and never twice at a time, and says it once", async () => {
    vi.useFakeTimers();
    try {
      const looks: PromiseWithResolvers<boolean>[] = [];
      const look = vi.fn(() => looks[looks.push(Promise.withResolvers<boolean>()) - 1]!.promise);
      const arrived = vi.fn();
      const forward = watchArrival(look, arrived);
      expect(look).not.toHaveBeenCalled();
      forward();
      forward();
      forward();
      // A look that takes long holds the next one.
      await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS * 3);
      expect(look).toHaveBeenCalledTimes(1);
      looks[0]!.reject(new Error("cut short"));
      await vi.advanceTimersByTimeAsync(0);
      // Brought forward meanwhile: one more look, not two.
      expect(look).toHaveBeenCalledTimes(2);
      looks[1]!.resolve(false);
      await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS - 1);
      forward();
      expect(look).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(look).toHaveBeenCalledTimes(3);
      expect(arrived).not.toHaveBeenCalled();
      looks[2]!.resolve(true);
      await vi.advanceTimersByTimeAsync(0);
      // Said at once, not after the rest.
      expect(arrived).toHaveBeenCalledOnce();
      forward();
      await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS * 3);
      forward();
      expect(look).toHaveBeenCalledTimes(3);
      expect(arrived).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("what is asked", () => {
  function asking(place: Place, answer: boolean, moved: "moved" | "stayed" | "failed" = "moved") {
    const said: string[] = [];
    const move = vi.fn(async (mayGo: () => boolean) => (mayGo() ? moved : "stayed"));
    const mover: Mover = {
      look: async () => place,
      arrived: async () => place === "same" || place === "newer",
      move,
      moved: () => move.mock.calls.length > 0,
      clear: async () => {},
    };
    const host = {
      say: vi.fn(async ({ message }: { message: string }) => {
        said.push(message);
        return answer;
      }),
      ending: vi.fn(() => false),
      mayGo: vi.fn((_asks?: () => void) => true),
      moving: vi.fn((): (() => void) | undefined => undefined),
      leave: vi.fn(),
    } satisfies MoveHost;
    return { said, move, mover, host };
  }
  const once = () => addedOnceFile(join(dir, "move-asked"));

  it("#5730: moving is offered once, also after Not now", async () => {
    const { said, move, mover, host } = asking("offer", false);
    expect(await askAtStart("offer", mover, host, once())).toBe(false);
    expect(await askAtStart("offer", mover, host, once())).toBe(false);
    expect(said).toEqual(["Move Clawtrate to Applications?"]);
    expect(move).not.toHaveBeenCalled();
  });

  it("#5730: Move moves and opens the copy; a move that fails says so and Clawtrate starts", async () => {
    const good = asking("offer", true);
    expect(await askAtStart("offer", good.mover, good.host, once())).toBe(true);
    expect(good.host.leave.mock.calls).toEqual([[true]]);
    // Only Not now, or a move that failed, ends the asking.
    expect(once().added()).toBe(false);
    const bad = asking("offer", true, "failed");
    expect(await askAtStart("offer", bad.mover, bad.host, once())).toBe(false);
    expect(bad.said.at(-1)).toBe(
      "Couldn't move it. Quit Clawtrate and drag it to Applications in Finder.",
    );
    expect(bad.host.leave).not.toHaveBeenCalled();
    expect(once().added()).toBe(true);
  });

  it.each([
    ["same", "Clawtrate is already in Applications."],
    ["newer", "A newer Clawtrate is already in Applications."],
  ] as const)(
    "#5730: a %s one in Applications is said at every start and at the button, and Open it opens it",
    async (place, words) => {
      const stays = asking(place, false);
      // Also after moving was asked once.
      once().mark();
      for (let i = 0; i < 2; i++)
        expect(await askAtStart(place, stays.mover, stays.host, once())).toBe(false);
      await moveWhenAsked(stays.mover, stays.host);
      expect(stays.said).toEqual(Array(3).fill(words));
      // The Dock keeps its icon for the old copy, and Clawtrate can't change that.
      expect(QUESTIONS[place]).toEqual({
        message: words,
        detail:
          "If you opened it from your Dock, remove that icon and use the one in Applications.",
        yes: "Open it",
        no: "Not now",
      });
      expect(stays.host.leave).not.toHaveBeenCalled();
      const opens = asking(place, true);
      expect(await askAtStart(place, opens.mover, opens.host, once())).toBe(true);
      await moveWhenAsked(opens.mover, opens.host);
      expect(opens.host.leave.mock.calls).toEqual([[false], [false]]);
      expect(stays.move).not.toHaveBeenCalled();
      expect(opens.move).not.toHaveBeenCalled();
    },
  );

  it("#5730: Quit and open has asked already: only a bot at work is asked about", async () => {
    for (const place of ["same", "newer"] as const) {
      const { said, move, mover, host } = asking(place, false);
      host.mayGo.mockReturnValue(false);
      await moveWhenAsked(mover, host, true);
      expect(host.leave).not.toHaveBeenCalled();
      host.mayGo.mockReturnValue(true);
      await moveWhenAsked(mover, host, true);
      expect(host.leave.mock.calls).toEqual([[false]]);
      expect(said).toEqual([]);
      expect(move).not.toHaveBeenCalled();
    }
  });

  it("#5730: a bot that began to work once the copy was there is asked about, and a person who stays opens the copy later", async () => {
    const { said, move, mover, host } = asking("offer", true);
    // Agreed to before the copy took its place, not after.
    host.mayGo.mockReturnValueOnce(true).mockReturnValueOnce(false);
    expect(await askAtStart("offer", mover, host, once())).toBe(false);
    expect(move).toHaveBeenCalledOnce();
    expect(said).toEqual(["Move Clawtrate to Applications?"]);
    expect(host.leave).not.toHaveBeenCalled();
    // Quit and open, or Open it: the copy is told that it was moved, and takes the login item.
    mover.look = async () => "same";
    await moveWhenAsked(mover, host, true);
    await moveWhenAsked(mover, host);
    expect(host.leave.mock.calls).toEqual([[true], [true]]);
    expect(move).toHaveBeenCalledOnce();
  });

  it("#5730: Quit and open asks before it moves when the one in Applications is gone again", async () => {
    const stays = asking("offer", false);
    await moveWhenAsked(stays.mover, stays.host, true);
    expect(stays.said).toEqual(["Move Clawtrate to Applications?"]);
    expect(stays.move).not.toHaveBeenCalled();
    const moves = asking("offer", true);
    await moveWhenAsked(moves.mover, moves.host, true);
    expect(moves.move).toHaveBeenCalledOnce();
    expect(moves.host.leave.mock.calls).toEqual([[true]]);
    // The button Move to Applications has asked that already.
    await moveWhenAsked(stays.mover, stays.host);
    expect(stays.said).toHaveLength(1);
    expect(stays.move).toHaveBeenCalledOnce();
  });

  it("#5730: where a password is needed there is no Move, only Finder, said once", async () => {
    const { said, move, mover, host } = asking("finder", true);
    for (let i = 0; i < 2; i++) await askAtStart("finder", mover, host, once());
    expect(said).toEqual(["Quit Clawtrate and drag it to Applications in Finder."]);
    expect(move).not.toHaveBeenCalled();
    expect(QUESTIONS.finder).toMatchObject({ yes: "OK" });
    expect(QUESTIONS.finder).not.toHaveProperty("no");
  });

  it("#5730: cut short by a quit or the Mac shutting down, the move says nothing and is offered again", async () => {
    const { said, mover, host } = asking("offer", true, "failed");
    // It ends while the app is copied.
    host.mayGo.mockImplementation(() => {
      host.ending.mockReturnValue(true);
      return true;
    });
    expect(await askAtStart("offer", mover, host, once())).toBe(false);
    expect(said).toEqual(["Move Clawtrate to Applications?"]);
    expect(once().added()).toBe(false);
    // Nor does a button pressed just before ask anything then.
    for (const place of ["same", "newer", "finder"] as const) {
      const late = asking(place, true);
      late.host.ending.mockReturnValue(true);
      await moveWhenAsked(late.mover, late.host);
      expect(late.said).toEqual([]);
      expect(late.host.leave).not.toHaveBeenCalled();
    }
    expect(host.leave).not.toHaveBeenCalled();
  });

  it.each([
    ["newer", "A newer Clawtrate is already in Applications."],
    ["same", "Clawtrate is already in Applications."],
  ] as const)(
    "#5730: a %s one that came to Applications meanwhile is offered, never replaced by hand",
    async (place, words) => {
      for (const opens of [true, false]) {
        const { said, mover, host } = asking("offer", opens, "failed");
        const looks = vi.spyOn(mover, "look").mockResolvedValue(place);
        host.say.mockImplementationOnce(async ({ message }) => said.push(message) > 0);
        expect(await askAtStart("offer", mover, host, once())).toBe(opens);
        expect(looks).toHaveBeenCalledOnce();
        expect(said).toEqual(["Move Clawtrate to Applications?", words]);
        expect(host.leave).toHaveBeenCalledTimes(opens ? 1 : 0);
      }
    },
  );

  it("#5730: pressed while a bot works, it asks before anything is copied", async () => {
    const { move, mover, host } = asking("offer", true);
    host.mayGo.mockReturnValue(false);
    await moveWhenAsked(mover, host);
    expect(move).not.toHaveBeenCalled();
    host.mayGo.mockReturnValue(true);
    await moveWhenAsked(mover, host);
    expect(host.leave.mock.calls).toEqual([[true]]);
    const newer = asking("newer", true);
    newer.host.mayGo.mockReturnValue(false);
    await moveWhenAsked(newer.mover, newer.host);
    expect(newer.host.leave).not.toHaveBeenCalled();
  });
});

describe("the small window while it moves", () => {
  /** A move held until `ends`, and what the screen showed, in order. The clock stands still. */
  function moving() {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const shown: string[] = [];
    const held = Promise.withResolvers<"moved" | "stayed" | "failed">();
    let working = false;
    const mover: Mover = {
      look: async () => "offer",
      arrived: async () => false,
      async move(mayGo) {
        const result = await held.promise;
        return result === "moved" && !mayGo() ? "stayed" : result;
      },
      moved: () => false,
      clear: async () => {},
    };
    const host = {
      async say({ message }) {
        shown.push(message);
        return true;
      },
      ending: vi.fn(() => false),
      mayGo(asks) {
        if (!working) return true;
        asks?.();
        shown.push("a bot at work?");
        return false;
      },
      moving: vi.fn((): (() => void) | undefined => {
        shown.push("moving");
        return () => shown.push("gone");
      }),
      leave: () => shown.push("quits"),
    } satisfies MoveHost;
    const asked = { added: () => false, mark: vi.fn(() => true) };
    return {
      shown,
      host,
      start: () => askAtStart("offer", mover, host, asked),
      press: () => moveWhenAsked(mover, host),
      ends: held.resolve,
      works: () => (working = true),
      wait: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    };
  }
  const QUESTION = "Move Clawtrate to Applications?";
  const FAILED = "Couldn't move it. Quit Clawtrate and drag it to Applications in Finder.";

  it("#5730: a move quicker than half a second shows none, however it ends", async () => {
    expect(MOVING_AFTER_MS).toBe(500);
    for (const [end, last] of [
      ["moved", "quits"],
      ["failed", FAILED],
    ] as const) {
      const { shown, start, ends, wait } = moving();
      const left = start();
      await wait(MOVING_AFTER_MS - 1);
      ends(end);
      expect(await left).toBe(end === "moved");
      await wait(MOVING_AFTER_MS * 10);
      expect(shown).toEqual([QUESTION, last]);
    }
  });

  it("#5730: a slower one shows one, which stays until Clawtrate quits", async () => {
    const { shown, start, ends, wait } = moving();
    const left = start();
    await wait(MOVING_AFTER_MS);
    expect(shown).toEqual([QUESTION, "moving"]);
    await wait(60_000);
    ends("moved");
    expect(await left).toBe(true);
    expect(shown).toEqual([QUESTION, "moving", "quits"]);
  });

  it("#5730: it is gone before Clawtrate says that it couldn't move", async () => {
    const { shown, start, ends, wait } = moving();
    const left = start();
    await wait(6_000);
    ends("failed");
    expect(await left).toBe(false);
    expect(shown).toEqual([QUESTION, "moving", "gone", FAILED]);
  });

  it("#5730: it is gone before the question about a bot that began to work, and doesn't come after it", async () => {
    for (const ms of [6_000, 100]) {
      const { shown, start, ends, works, wait } = moving();
      const left = start();
      await wait(ms);
      works();
      ends("moved");
      expect(await left).toBe(false);
      await wait(MOVING_AFTER_MS * 10);
      const window = ms > MOVING_AFTER_MS ? ["moving", "gone"] : [];
      expect(shown).toEqual([QUESTION, ...window, "a bot at work?"]);
    }
  });

  it("#5730: none comes while Clawtrate quits, nor where its own window says so", async () => {
    const quits = moving();
    void quits.start();
    quits.host.ending.mockReturnValue(true);
    await quits.wait(MOVING_AFTER_MS * 10);
    expect(quits.shown).not.toContain("moving");
    const settings = moving();
    settings.host.moving.mockReturnValue(undefined);
    const pressed = settings.press();
    await settings.wait(MOVING_AFTER_MS * 10);
    settings.ends("failed");
    await pressed;
    expect(settings.shown).toEqual([FAILED]);
  });
});

it("#5730: the copy in Applications learns once that it was moved, and that it opened at login", () => {
  const path = join(dir, "moved");
  const openAtLogin = vi.fn();
  expect(takeMoved(path, openAtLogin)).toBe(false);
  for (const atLogin of [false, true]) {
    expect(keepMoved(path, atLogin)).toBe(true);
    expect(takeMoved(path, openAtLogin)).toBe(true);
    expect(openAtLogin).toHaveBeenCalledTimes(atLogin ? 1 : 0);
    expect(existsSync(path)).toBe(false);
  }
});

it("#5730: a start cut short before the login item is added again tries at the next one", () => {
  const path = join(dir, "moved");
  keepMoved(path, true);
  const cutShort = () => {
    throw new Error("cut short");
  };
  expect(takeMoved(path, cutShort)).toBe(false);
  const openAtLogin = vi.fn();
  expect(takeMoved(path, openAtLogin)).toBe(true);
  expect(openAtLogin).toHaveBeenCalledOnce();
});

describe("a link the old copy was opened with", () => {
  const LINK = "clawtrate://pair?code=ABCD-1234";
  const kept = () => join(dir, "link-to-open");

  it("#5730: reaches the copy in Applications once, through a file only this person can read", () => {
    // Whatever is there already keeps none of its own rights.
    writeFileSync(kept(), "older", { mode: 0o644 });
    chmodSync(kept(), 0o644);
    keepLink(kept(), LINK);
    if (process.platform !== "win32") expect(statSync(kept()).mode & 0o777).toBe(0o600);
    expect(takeLink(kept(), true)).toBe(LINK);
    expect(existsSync(kept())).toBe(false);
    expect(takeLink(kept(), true)).toBeNull();
  });

  it("#5730: is thrown away unread once it is a minute old, and by any other copy", () => {
    const aged = (seconds: number) => {
      keepLink(kept(), LINK);
      const at = Date.now() / 1000 - seconds;
      utimesSync(kept(), at, at);
    };
    aged(50);
    expect(takeLink(kept(), true)).toBe(LINK);
    for (const [seconds, inApplications] of [
      [61, true],
      [-120, true],
      [0, false],
    ] as const) {
      aged(seconds);
      expect(takeLink(kept(), inApplications)).toBeNull();
      expect(existsSync(kept())).toBe(false);
    }
  });

  it("#5730: none is left behind by a move with no link waiting", () => {
    keepLink(kept(), LINK);
    keepLink(kept(), null);
    expect(existsSync(kept())).toBe(false);
  });

  it("#5730: it is written just before the quit and taken before any newer link, and never goes on a command line", () => {
    const main = readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8");
    const leaves = main.slice(main.indexOf("    leave(moved) {"));
    expect(leaves).toMatch(
      /keepLink\(keptLinkPath\(\), links\.waiting\(\)\);\s+if \(!endingSession\) openAfterQuit\(APPLICATIONS_PLACE\);\s+quitNow\(\);/,
    );
    expect(main.match(/openAfterQuit\(/g)).toHaveLength(1);
    const taken = main.indexOf(
      "realMac ? takeLink(keptLinkPath(), macApp === APPLICATIONS_PLACE) : null",
    );
    expect(taken).toBeGreaterThan(main.indexOf("app.requestSingleInstanceLock("));
    expect(taken).toBeLessThan(main.indexOf('app.on("open-url"'));
    expect(taken).toBeLessThan(main.indexOf("void main();"));
  });
});

it("#5730: after the move, bots of the background engine that use this Mac need the other copy gone", () => {
  const keep = "Clawtrate is in Applications now. You can delete the other copy.";
  const must =
    "Clawtrate is in Applications now. Delete the other copy, or your bots can't use this Mac.";
  const engine = (status: "connected" | "connecting", canUseMac?: boolean) => ({
    connection: { ...initialState.connection, status },
    bots: [{ id: "a", name: "Otto", ...(canUseMac !== undefined && { canUseMac }) } as Bot],
  });
  expect(movedLine(false, null)).toBe(keep);
  expect(movedLine(true, engine("connected"))).toBe(keep);
  expect(movedLine(true, engine("connected", false))).toBe(keep);
  expect(movedLine(true, engine("connected", true))).toBe(must);
  // One that doesn't answer may have such a bot.
  expect(movedLine(true, engine("connecting"))).toBe(must);
  expect(movedLine(true, null)).toBe(must);
});
