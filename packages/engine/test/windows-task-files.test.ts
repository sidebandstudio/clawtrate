import { execFileSync, spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type * as Fs from "node:fs";
import { basename, dirname, join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { changeNamer, LINK_LOOKUPS, NAME_LOOKUPS, type NamedReport } from "../src/turns/changes.ts";

// Each path the file system is asked about while a test keeps them; and paths a test has another
// entry looked at for, as when a name comes to mean another entry.
const asked = vi.hoisted(() => ({
  paths: undefined as string[] | undefined,
  instead: new Map<string, string>(),
}));
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof Fs>();
  const kept = <T extends (path: Fs.PathLike, ...rest: never[]) => unknown>(call: T): T =>
    ((path: Fs.PathLike, ...rest: never[]) => {
      asked.paths?.push(String(path));
      return call(path, ...rest);
    }) as T;
  const look = original.lstatSync as (path: Fs.PathLike, ...rest: never[]) => unknown;
  const calls = {
    lstatSync: kept(((path: Fs.PathLike, ...rest: never[]) =>
      look(asked.instead.get(String(path)) ?? path, ...rest)) as typeof original.lstatSync),
    statSync: kept(original.statSync),
    realpathSync: Object.assign(kept(original.realpathSync), {
      native: kept(original.realpathSync.native),
    }),
  };
  return { ...original, ...calls, default: { ...original, ...calls } };
});

/** The paths the file system was asked about while `run` ran. */
function askedWhile(run: () => void): string[] {
  asked.paths = [];
  onTestFinished(() => void (asked.paths = undefined));
  run();
  const paths = asked.paths;
  asked.paths = undefined;
  return paths;
}

/**
 * The folder's short (8.3) spelling as Windows gives it, the path itself where none is made. The
 * path goes to PowerShell as a value, never as code.
 */
const shortOf = (folder: string): string =>
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:FOLDER).ShortPath",
    ],
    { encoding: "utf8", env: { ...process.env, FOLDER: folder } },
  ).trim();

/**
 * What cmd's `type` prints of the file at `path`, as Windows itself opens it. The path goes to cmd
 * in a variable, quoted, never as a command.
 */
const typed = (path: string): string =>
  spawnSync(process.env.ComSpec ?? "cmd.exe", ['/d /c type "%FILE%"'], {
    encoding: "utf8",
    env: { ...process.env, FILE: path },
    windowsVerbatimArguments: true,
  }).stdout;

/** A bot's folder with a long name, a folder beside it, and how a session there names a path. */
function place() {
  const parent = realpathSync.native(tempDir("engine-names-"));
  const folder = join(parent, "a-long-bot-folder");
  const away = join(parent, "a-long-away-folder");
  mkdirSync(folder);
  mkdirSync(join(away, "deeper~1"), { recursive: true });
  const named = changeNamer(folder, []);
  return { parent, folder, away, name: (path: string) => named({ path, kind: "changed" }) };
}

const inside = (path: string) => ({ path, kind: "changed" });
const outside = (path: string) => ({ path, kind: "changed", outside: true });

describe.runIf(process.platform === "win32")("a reported path on Windows", () => {
  it("names the bot's folder by its short name, and with each folder above it in another case", (context) => {
    const { folder, name } = place();
    const short = shortOf(folder);
    if (short === folder) context.skip("this volume makes no short names");
    expect(name(`${short}\\notes.md`)).toEqual(inside("notes.md"));
    const drive = folder.charAt(0).toLowerCase();
    expect(name(`${drive}${folder.slice(1).toUpperCase()}\\Out\\Notes.md`)).toEqual(
      inside("Out/Notes.md"),
    );
  });

  it("names the folder by its short name when it is given through a link to the folder above it", (context) => {
    const parent = realpathSync.native(tempDir("engine-names-"));
    const real = join(parent, "a-long-real-folder");
    mkdirSync(join(real, "bot"), { recursive: true });
    symlinkSync(real, join(parent, "linked"), "junction");
    const short = shortOf(real);
    if (short === real) context.skip("this volume makes no short names");
    // The bot's folder is a real one; its two names part at the folder above it, each with its own
    // entry there.
    const named = changeNamer(join(parent, "linked", "bot"), [join(real, "bot")]);
    expect(named({ path: `${short}\\bot\\notes.md`, kind: "changed" })).toEqual(inside("notes.md"));
  });

  it("names a path by another name of the bot's folder only while that name leads to the folder, looked up once a report and never through a link", () => {
    const parent = realpathSync.native(tempDir("engine-names-"));
    const first = join(parent, "first");
    const second = join(parent, "second");
    const via = join(parent, "via");
    mkdirSync(join(first, "bot"), { recursive: true });
    symlinkSync(first, via, "junction");
    // The bot's folder through a link to the folder above it, and its other name, the link resolved.
    const folder = join(via, "bot");
    const other = realpathSync.native(folder);
    expect(other).toBe(join(first, "bot"));
    const own = lstatSync(folder, { bigint: true }).ino;
    // A short (8.3) name of the folder above the other name, whether or not this volume makes them.
    const short = join(parent, "FIRST~1");
    onTestFinished(() => asked.instead.clear());
    asked.instead.set(short, first);
    // Each folder from a path's root down to the path, as a walk looks at them.
    const down = (path: string): string[] =>
      dirname(path) === path ? [] : [...down(dirname(path)), path];
    // The other name told: each folder on its way, then each above it again from the top once the
    // walk ends.
    const told = [...down(other), ...down(first)];
    const walked = (name: string) => [folder, join(folder, name), folder];
    const named = changeNamer(folder, [other]);
    const report = (item: string, ...paths: string[]) => {
      const changes = paths.map((path) => ({ path, kind: "changed" }));
      let made: NamedReport | undefined;
      const looked = askedWhile(() => (made = named.report(changes, item)));
      return { ...(made as NamedReport), looked };
    };
    // While it leads to the folder, it is looked up once in a report, and by a short name of the
    // folder above it, which is looked up there.
    const r1 = report("i1", join(other, "a.md"), join(other, "b.md"), join(short, "bot", "c.md"));
    expect(r1.changes).toEqual(["a.md", "b.md", "c.md"].map(inside));
    expect(r1.looked).toEqual([
      ...told,
      ...walked("a.md"),
      ...walked("b.md"),
      ...[short, via, short, first],
      ...walked("c.md"),
    ]);
    // Its parts count toward those a session looks at: with just as many left, it is looked up, and
    // the path's walk is past them; then it is not, and a path by it is outside.
    const spent = changeNamer(folder, [other]);
    for (let left = LINK_LOOKUPS - down(other).length; left > 0; left -= 1000) {
      const parts = Array.from({ length: Math.min(left, 1000) }, () => "x");
      expect(spent({ path: join(folder, ...parts), kind: "made" })?.outside).toBeUndefined();
    }
    let past: unknown[] = [];
    const last = () => spent({ path: join(other, "a.md"), kind: "changed" });
    expect(askedWhile(() => (past = [last(), last()]))).toEqual(told);
    expect(past).toEqual([outside("a.md"), outside("a.md")]);
    // The folder above the bot's takes another name and the link leads there, so the bot's folder
    // stays the same; another folder takes the other name.
    rmdirSync(via);
    renameSync(first, second);
    symlinkSync(second, via, "junction");
    mkdirSync(join(first, "bot"), { recursive: true });
    expect(lstatSync(folder, { bigint: true }).ino).toBe(own);
    // For the same item, it is looked up once in a report, and a path by it in any spelling is
    // outside; one by the bot's folder is in it.
    const r2 = report(
      "i1",
      join(other, "a.md"),
      join(other, "d.md"),
      join(short, "bot", "c.md"),
      join(folder, "e.md"),
    );
    expect(r2.changes).toEqual([outside("a.md"), outside("d.md"), outside("c.md"), inside("e.md")]);
    expect(r2.looked).toEqual([...told, ...walked("e.md")]);
    let leads: boolean[] = [];
    expect(askedWhile(() => (leads = [r2.leads(other), r2.leads(folder)]))).toEqual([]);
    expect(leads).toEqual([false, true]);
    // Asked of a report that gave no path by it, as for its detail, it is looked up then, once.
    const r3 = report("i2");
    expect(r3.looked).toEqual([]);
    expect(askedWhile(() => (leads = [r3.leads(other), r3.leads(other)]))).toEqual(told);
    expect(leads).toEqual([false, false]);
    // A link to the bot's folder's own takes the place of the folder above it: nothing past the link
    // is looked at, and a path by it is outside.
    rmdirSync(join(first, "bot"));
    rmdirSync(first);
    symlinkSync(second, first, "junction");
    const r4 = report("i3", join(other, "a.md"));
    expect(r4.changes).toEqual([outside("a.md")]);
    expect(r4.looked).toEqual(down(first));
  });

  it("looks up a name only in the folders above the bot's, never through a link, and at most a few a session", () => {
    const { parent, folder, away, name } = place();
    // A link named as a short name, to the bot's own folder.
    symlinkSync(folder, join(parent, "linked~1"), "junction");
    const otherDrive = folder.startsWith("Z") ? "Y" : "Z";
    // Another drive or computer is not looked at at all.
    const elsewhere = [`${otherDrive}:\\x~1\\a.md`, "\\\\server.invalid\\share\\x~1\\a.md"];
    expect(askedWhile(() => elsewhere.forEach(name))).toEqual([]);
    const reported = [
      `${away}\\deeper~1\\a.md`,
      `${shortOf(away)}\\deeper~1\\b.md`,
      `${parent}\\linked~1\\c.md`,
      ...Array.from({ length: 10_000 }, (_, n) => `${parent}\\X${n}~1\\d.md`),
    ];
    let named: unknown[] = [];
    const paths = askedWhile(() => (named = reported.map(name)));
    expect(named.slice(0, 3)).toEqual([outside("a.md"), outside("b.md"), outside("c.md")]);
    expect(named.every((each) => (each as { outside?: true }).outside)).toBe(true);
    // Each is an entry of a folder above the bot's, never one below a folder the report names.
    const above = new Set<string>();
    for (let at = folder; dirname(at) !== at; at = dirname(at)) above.add(dirname(at));
    expect(paths.filter((path) => !above.has(dirname(path)))).toEqual([]);
    expect(paths.length).toBeLessThanOrEqual(2 * NAME_LOOKUPS);
  });

  it("looks up again, once in each later report, a name found to be the bot's folder or one above it, and names a path by it outside once it is another entry", () => {
    const { parent, folder, away } = place();
    onTestFinished(() => asked.instead.clear());
    // The bot's folder in another case, which a folder beside it may come to have where the folder
    // above tells case apart; by a short name, which may come to be another's; and the folder above
    // it in another case.
    const cased = join(parent, "A-LONG-BOT-FOLDER");
    const short = join(parent, "A-LONG~1");
    const above = join(dirname(parent), basename(parent).toUpperCase());
    // The short name is the bot's folder's, whether or not this volume makes short names.
    asked.instead.set(short, folder);
    const named = changeNamer(folder, []);
    const reported = [
      join(cased, "a.md"),
      join(cased, "b.md"),
      join(short, "c.md"),
      join(above, basename(folder), "d.md"),
      join(folder, "e.md"),
    ].map((path) => ({ path, kind: "changed" }));
    const report = (item: string) => {
      let changes: unknown[] = [];
      const paths = askedWhile(() => (changes = named.report(reported, item).changes));
      const names = paths.filter((path) => [cased, short, above].includes(path));
      return { changes, paths, names };
    };
    for (const item of ["r1", "r2"]) {
      const { changes, names } = report(item);
      expect(changes).toEqual(["a.md", "b.md", "c.md", "d.md", "e.md"].map(inside));
      expect(names).toEqual([cased, short, above]);
    }
    // Each name comes to be a folder beside the bot's, which stays in its place.
    for (const name of [cased, short, above]) asked.instead.set(name, away);
    const beside = [...["a.md", "b.md", "c.md", "d.md"].map(outside), inside("e.md")];
    const r3 = report("r3");
    expect(r3.changes).toEqual(beside);
    // Each name is looked up once more and nothing past it is looked at; the bot's folder as it is
    // stored is never looked up.
    const walked = [folder, join(folder, "e.md"), folder];
    expect(r3.paths).toEqual([cased, folder, short, folder, above, parent, ...walked]);
    // Once another entry, a name stays so for the session.
    asked.instead.clear();
    const r4 = report("r4");
    expect(r4.changes).toEqual(beside);
    expect(r4.paths).toEqual(walked);
  });

  it("looks up again a name found to be the bot's folder only within the parts a session looks at, and past them names a path by it outside", () => {
    const { parent, folder } = place();
    const cased = join(parent, "A-LONG-BOT-FOLDER");
    const named = changeNamer(folder, []);
    const report = (item: string) => {
      let changes: unknown[] = [];
      const reported = [{ path: join(cased, "a.md"), kind: "changed" }];
      const paths = askedWhile(() => (changes = named.report(reported, item).changes));
      return { changes, paths };
    };
    expect(report("r1")).toEqual({
      changes: [inside("a.md")],
      paths: [cased, folder, folder, join(folder, "a.md"), folder],
    });
    // All but one of the parts a session looks at, the one walked above included.
    for (let left = LINK_LOOKUPS - 2; left > 0; left -= 1000) {
      const parts = Array.from({ length: Math.min(left, 1000) }, () => "x");
      expect(named({ path: join(folder, ...parts), kind: "made" })?.outside).toBeUndefined();
    }
    // The last part goes to looking the name up again, so the path's walk is past them.
    expect(report("r2")).toEqual({ changes: [outside("a.md")], paths: [cased, folder] });
    // From then on the name is not looked up, and the path is outside.
    expect(report("r3")).toEqual({ changes: [outside("a.md")], paths: [] });
  });

  it("looks for a link only along a path in the bot's folder, never through one, and along at most so many parts a session", () => {
    const { folder, away, name } = place();
    symlinkSync(away, join(folder, "junction"), "junction");
    mkdirSync(join(folder, "out"));
    let named: unknown[] = [];
    const reported = [
      `${folder}\\junction\\deeper~1\\a.md`,
      `${folder}\\JUNCTION\\b.md`,
      `${folder}\\out\\c.md`,
      // A path with a part that may name a stream is outside, and nothing is looked at for it.
      `${folder}\\out\\d.md:hidden\\e.md`,
    ];
    const paths = askedWhile(() => (named = reported.map(name)));
    expect(named).toEqual([outside("a.md"), outside("b.md"), inside("out/c.md"), outside("e.md")]);
    const at = (...parts: string[]) => join(folder, ...parts);
    // The bot's folder is looked at before each walk; it and a folder on the way again once the
    // walk ends.
    expect(paths).toEqual([
      ...[folder, at("junction")],
      ...[folder, at("JUNCTION")],
      ...[folder, at("out"), at("out", "c.md"), folder, at("out")],
    ]);
    // Past the most parts a session, a path in the folder is outside and nothing is looked at.
    const fresh = changeNamer(folder, []);
    const deep = join(folder, ...Array.from({ length: 1000 }, () => "x"));
    const fits = Math.floor(LINK_LOOKUPS / 1000);
    const looked = askedWhile(
      () => (named = Array.from({ length: fits + 1 }, () => fresh({ path: deep, kind: "made" }))),
    );
    expect(named.slice(0, fits).some((each) => (each as { outside?: true }).outside)).toBe(false);
    expect(named.at(-1)).toEqual({ path: "x", kind: "made", outside: true });
    expect(looked).toEqual(Array.from({ length: fits }, () => [folder, at("x"), folder]).flat());
  });

  it("looks at nothing for a path with a drive's root written into one of its names, and names it outside", () => {
    const { folder, name } = place();
    mkdirSync(join(folder, "out"));
    let named: unknown[] = [];
    const reported = [
      "out\\prefix C:\\Users\\ExampleFixture\\back.txt",
      "out/prefix c:/Profiles/ExampleFixture/slash.txt",
      `${folder}\\out\\prefix C:\\Users\\ExampleFixture\\..\\..\\..\\undone.txt`,
      `${folder}/out/prefixC:/Profiles/ExampleFixture/glued.txt`,
      `\\\\?\\${folder}\\out\\prefix C:\\Users\\ExampleFixture\\verbatim.txt`,
    ];
    expect(askedWhile(() => (named = reported.map(name)))).toEqual([]);
    expect(named).toEqual(
      ["back.txt", "slash.txt", "undone.txt", "glued.txt", "verbatim.txt"].map(outside),
    );
    // A drive's top is where a path may begin.
    expect(name(`${folder}\\out\\kept.txt`)).toEqual(inside("out/kept.txt"));
    expect(name(`\\\\?\\${folder}\\out\\kept.txt`)).toEqual(inside("out/kept.txt"));
  });

  it("keeps a path an item reported through a link outside for that item in the link's other (8.3) name, once the link is gone", (context) => {
    const parent = realpathSync.native(tempDir("engine-names-"));
    const folder = join(parent, "bot");
    const away = join(parent, "away");
    mkdirSync(folder);
    mkdirSync(away);
    const link = join(folder, "a-long-junction-name");
    symlinkSync(away, link, "junction");
    const short = join(folder, basename(shortOf(link)));
    if (short === link) context.skip("this volume makes no short names");
    expect(lstatSync(short).isSymbolicLink()).toBe(true);
    const named = changeNamer(folder, []);
    const outsideFor = (item: string, path: string) =>
      named({ path, kind: "changed" }, item)?.outside === true;
    // Reported through the link: by its long name for one item, by its short one for another.
    expect(outsideFor("long", join(link, "note.md"))).toBe(true);
    expect(outsideFor("short", join(short, "note.md"))).toBe(true);
    // The link goes, then the bot's own folder takes its name and the same short one.
    rmdirSync(link);
    for (const made of [false, true]) {
      if (made) {
        mkdirSync(link);
        if (basename(shortOf(link)) !== basename(short)) {
          context.skip("Windows gave the folder another short name");
        }
      }
      let sticky: boolean[] = [];
      const paths = askedWhile(
        () =>
          (sticky = [
            outsideFor("long", join(short, "note.md")),
            outsideFor("short", join(link, "note.md")),
          ]),
      );
      expect(sticky).toEqual([true, true]);
      expect(paths).toEqual([]);
      // Another item, and another file of the same item, are in the folder.
      expect(outsideFor("other", join(short, "note.md"))).toBe(false);
      expect(outsideFor("long", join(short, "other.md"))).toBe(false);
      expect(outsideFor("short", join(link, "other.md"))).toBe(false);
    }
  });

  it("names a path outside in each spelling Windows may read as another name, the first through a live link included, and for its item in its plain spelling once the link is gone or replaced", () => {
    const { folder, away } = place();
    writeFileSync(join(away, "a.md"), "not the bot's");
    const junction = join(folder, "junction");
    const link = join(folder, "link.md");
    symlinkSync(away, junction, "junction");
    symlinkSync(join(away, "a.md"), link, "file");
    // Windows reads the file outside through a folder's or a file's stream, and through a folder's
    // name with a period at its end, which a lookup by that name does not find.
    expect(readFileSync(join(folder, "junction::$INDEX_ALLOCATION", "a.md"), "utf8")).toBe(
      "not the bot's",
    );
    expect(readFileSync(`${link}::$DATA`, "utf8")).toBe("not the bot's");
    expect(typed(join(folder, "junction.", "a.md"))).toBe("not the bot's");
    expect(lstatSync(join(folder, "junction."), { throwIfNoEntry: false })).toBeUndefined();
    // Each spelling, and the plain path it may name.
    const spellings = [
      ["junction.\\a.md", "junction\\a.md"],
      ["junction \\a.md", "junction\\a.md"],
      ["junction::$INDEX_ALLOCATION\\a.md", "junction\\a.md"],
      ["junction:$I30:$INDEX_ALLOCATION\\a.md", "junction\\a.md"],
      ["Junction. .\\A.md . :hidden:$DATA", "junction\\a.md"],
      ["link.md.", "link.md"],
      ["link.md ", "link.md"],
      ["link.md::$DATA", "link.md"],
      ["LINK.MD:hidden", "link.md"],
    ] as const;
    const named = changeNamer(folder, []);
    const name = (path: string, item?: string) =>
      named({ path: join(folder, path), kind: "changed" }, item);
    // Named as the agent spelled it.
    const nameOf = (path: string) => outside(path.slice(path.lastIndexOf("\\") + 1));
    // While the links are there, each item reports its file first in one spelling, and the item
    // "plain" in the plain one. Nothing is looked at for a spelling.
    let first: unknown[] = [];
    const looked = askedWhile(() => (first = spellings.map(([path], at) => name(path, `s${at}`))));
    expect(first).toEqual(spellings.map(([path]) => nameOf(path)));
    expect(looked).toEqual([]);
    expect(name("junction\\a.md", "plain")).toEqual(outside("a.md"));
    expect(name("link.md", "plain")).toEqual(outside("link.md"));
    // A plain path beside them is in the folder, for those items too.
    mkdirSync(join(folder, "out"));
    expect(name("out\\c.md", "s0")).toEqual(inside("out/c.md"));
    expect(name("out\\c.md", "plain")).toEqual(inside("out/c.md"));
    rmdirSync(junction);
    unlinkSync(link);
    for (const made of [false, true]) {
      // The links are gone, then the bot's own folder and file take their names.
      if (made) {
        mkdirSync(junction);
        writeFileSync(link, "the bot's own");
      }
      // Each item names its file outside in the plain spelling, and "plain" in each spelling, with
      // nothing looked at.
      let sticky: unknown[] = [];
      const paths = askedWhile(
        () =>
          (sticky = [
            ...spellings.map(([, plain], at) => name(plain, `s${at}`)),
            ...spellings.map(([path]) => name(path, "plain")),
          ]),
      );
      expect(sticky).toEqual([
        ...spellings.map(([, plain]) => nameOf(plain)),
        ...spellings.map(([path]) => nameOf(path)),
      ]);
      expect(paths).toEqual([]);
      // Another item and none name the plain paths in the folder, and so do the items another file.
      for (const item of ["other", undefined]) {
        expect(name("junction\\a.md", item)).toEqual(inside("junction/a.md"));
        expect(name("link.md", item)).toEqual(inside("link.md"));
      }
      expect(name("junction\\b.md", "s0")).toEqual(inside("junction/b.md"));
      expect(name("junction\\b.md", "plain")).toEqual(inside("junction/b.md"));
      expect(name("other.md", "s5")).toEqual(inside("other.md"));
      // A spelling is outside with no item too: no lookup can tell what Windows reads by it.
      for (const [path] of spellings) expect(name(path)).toEqual(nameOf(path));
    }
  });

  it("names outside, in a report, each spelling of a path that another spelling there names outside for its item", () => {
    const { folder } = place();
    mkdirSync(join(folder, "out"));
    const named = changeNamer(folder, []);
    const reported = ["out\\c.md", "OUT\\C.MD", "out.\\c.md", "out\\d.md"].map((path) => ({
      path: join(folder, path),
      kind: "changed",
    }));
    let changes: unknown[] = [];
    const paths = askedWhile(() => (changes = named.report(reported, "i1").changes));
    // A part with a period at its end may be read as the plain one: nothing is looked at for it,
    // and each spelling before it of the same path is outside too.
    expect(changes).toEqual([
      outside("c.md"),
      outside("C.MD"),
      outside("c.md"),
      inside("out/d.md"),
    ]);
    const at = (...parts: string[]) => join(folder, ...parts);
    expect(paths).toEqual([
      ...[folder, at("out"), at("out", "c.md"), folder, at("out")],
      ...[folder, at("OUT"), at("OUT", "C.MD"), folder, at("OUT")],
      ...[folder, at("out"), at("out", "d.md"), folder, at("out")],
    ]);
  });

  it("compares an item's paths through a link in another spelling within what a session looks at", () => {
    const { folder, away } = place();
    symlinkSync(away, join(folder, "link"), "junction");
    const named = changeNamer(folder, []);
    const outsideFor = (path: string, item?: string) =>
      named({ path: join(folder, path), kind: "changed" }, item)?.outside === true;
    // Many paths of one depth through the link, two parts looked at for each.
    const kept = 1000;
    for (let n = 0; n < kept; n += 1) expect(outsideFor(`link\\${n}.md`, "i1")).toBe(true);
    // A path with a short name the item gives is compared with each, part for part, and is none
    // of them; past what a session looks at, it is outside.
    const fits = Math.floor((LINK_LOOKUPS - 2 * kept) / (2 * kept + 2));
    let found: boolean[] = [];
    const paths = askedWhile(
      () => (found = Array.from({ length: fits + 1 }, () => outsideFor("OTHER~1\\x.md", "i1"))),
    );
    expect(found.slice(0, fits)).not.toContain(true);
    expect(found.at(-1)).toBe(true);
    expect(paths).toEqual(
      Array.from({ length: fits }, () => [folder, join(folder, "OTHER~1"), folder]).flat(),
    );
  });

  it("takes a `..` back from the text, as Windows opens the path, looking at nothing past a link it takes back", () => {
    const { folder, away } = place();
    writeFileSync(join(away, "draft.txt"), "not the bot's");
    writeFileSync(join(folder, "draft.txt"), "the bot's own");
    symlinkSync(join(away, "deeper~1"), join(folder, "junction"), "junction");
    const spelled = `${folder}\\junction\\..\\draft.txt`;
    expect(typed(spelled)).toBe("the bot's own");
    const named = changeNamer(folder, []);
    let name: unknown;
    const looked = askedWhile(() => (name = named({ path: spelled, kind: "changed" }, "i1")));
    expect(name).toEqual(inside("draft.txt"));
    expect(looked).toEqual([folder, join(folder, "draft.txt"), folder]);
  });

  it("never names a file of a folder beside the bot's, told apart from it only by case, as the bot's", (context) => {
    const parent = tempDir("engine-names-");
    try {
      execFileSync("fsutil.exe", ["file", "setCaseSensitiveInfo", parent, "enable"], {
        stdio: "ignore",
      });
    } catch {
      context.skip("this computer does not let a folder tell case apart");
    }
    mkdirSync(join(parent, "bot"));
    mkdirSync(join(parent, "BOT"));
    const named = changeNamer(join(parent, "bot"), []);
    expect(named({ path: join(parent, "BOT", "notes.md"), kind: "made" })).toEqual({
      path: "notes.md",
      kind: "made",
      outside: true,
    });
    expect(named({ path: join(parent, "bot", "notes.md"), kind: "made" })).toEqual({
      path: "notes.md",
      kind: "made",
    });
  });
});
