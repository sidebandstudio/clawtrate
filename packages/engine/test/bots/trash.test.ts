// A folder deleted for good goes to the person's Trash where the system has one, else it is
// deleted. Every Trash here is a temporary folder of the test's own, named by the place it is
// given, with the system it stands for: none is the runner's own, whatever system runs it.
import type * as fs from "node:fs";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { trashFolder, type TrashPlace } from "../../src/bots/trash.ts";

/**
 * A rename the system refuses with `code` while it is set, as across volumes (`EXDEV`); and a look
 * inside the folder `hidden` refused, as macOS refuses one inside `~/.Trash` without Full Disk
 * Access.
 */
const refuse = vi.hoisted(() => ({ code: "", hidden: "" }));
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof fs>();
  const hidden = (path: fs.PathLike) =>
    refuse.hidden !== "" && String(path).startsWith(`${refuse.hidden}${sep}`);
  const renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
    if (refuse.code !== "") throw Object.assign(new Error(refuse.code), { code: refuse.code });
    // Windows can rename a folder over a file. Simulate the macOS error when lstat is denied.
    if (process.platform === "win32" && hidden(to) && original.existsSync(to)) {
      throw Object.assign(new Error("ENOTDIR"), { code: "ENOTDIR" });
    }
    original.renameSync(from, to);
  }) as typeof fs.renameSync;
  const lstatSync = ((path: fs.PathLike, ...rest: unknown[]) => {
    if (hidden(path)) {
      throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    }
    return (original.lstatSync as (...args: unknown[]) => fs.Stats)(path, ...rest);
  }) as typeof fs.lstatSync;
  return {
    ...original,
    renameSync,
    lstatSync,
    default: { ...original, renameSync, lstatSync },
  };
});

/** A bot's folder as `.removed` holds one, with a file of the person's in it. */
function removedFolder(entry = "notes-1000", parent = tempDir("bots-")): string {
  const folder = join(parent, ".removed", entry);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "MEMORY.md"), "Mine.");
  return folder;
}

/** Every entry under `folder`, by its path from there. */
const entries = (folder: string): string[] =>
  (readdirSync(folder, { recursive: true }) as string[]).sort();

describe("a folder deleted for good on macOS", () => {
  const mac = (): { home: string; trash: string; place: TrashPlace } => {
    const home = tempDir("home-");
    const trash = join(home, ".Trash");
    mkdirSync(trash);
    return { home, trash, place: { platform: "darwin", home, env: {} } };
  };

  it("goes to the Trash whole, under the name given", () => {
    const { trash, place } = mac();
    const folder = removedFolder();
    expect(trashFolder(folder, { place, name: "notes" })).toBe("trash");
    expect(existsSync(folder)).toBe(false);
    expect(entries(trash)).toEqual(["notes", join("notes", "MEMORY.md")]);
    expect(readFileSync(join(trash, "notes", "MEMORY.md"), "utf8")).toBe("Mine.");
  });

  it("keeps its own name when none is given", () => {
    const { trash, place } = mac();
    expect(trashFolder(removedFolder("notes-7"), { place })).toBe("trash");
    expect(readdirSync(trash)).toEqual(["notes-7"]);
  });

  it("takes the name and a number when the Trash already holds one of that name", () => {
    const { trash, place } = mac();
    // A file of that name counts as well as a folder.
    writeFileSync(join(trash, "notes 3"), "");
    for (const at of [1, 2, 3]) {
      expect(trashFolder(removedFolder(`notes-${at}`), { place, name: "notes" })).toBe("trash");
    }
    expect(readdirSync(trash).sort()).toEqual(["notes", "notes 2", "notes 3", "notes 4"]);
    expect(readFileSync(join(trash, "notes 3"), "utf8")).toBe("");
  });

  it("tries the next name when a file of that name is there but the Trash can't be looked into", () => {
    const { trash, place } = mac();
    writeFileSync(join(trash, "notes"), "the person's own");
    refuse.hidden = trash;
    try {
      expect(trashFolder(removedFolder(), { place, name: "notes" })).toBe("trash");
    } finally {
      refuse.hidden = "";
    }
    expect(readFileSync(join(trash, "notes"), "utf8")).toBe("the person's own");
    expect(readFileSync(join(trash, "notes 2", "MEMORY.md"), "utf8")).toBe("Mine.");
  });

  it("is deleted where there is no Trash folder, and none is made", () => {
    const home = tempDir("home-");
    const folder = removedFolder();
    expect(trashFolder(folder, { place: { platform: "darwin", home, env: {} } })).toBe("deleted");
    expect(existsSync(folder)).toBe(false);
    expect(readdirSync(home)).toEqual([]);
  });

  it("is deleted where the Trash is a link, and nothing goes where it points", () => {
    const home = tempDir("home-");
    const elsewhere = tempDir("elsewhere-");
    symlinkSync(elsewhere, join(home, ".Trash"));
    const folder = removedFolder();
    expect(trashFolder(folder, { place: { platform: "darwin", home, env: {} } })).toBe("deleted");
    expect(existsSync(folder)).toBe(false);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it("is deleted when the rename fails, as across volumes", () => {
    const { trash, place } = mac();
    const folder = removedFolder();
    refuse.code = "EXDEV";
    try {
      expect(trashFolder(folder, { place, name: "notes" })).toBe("deleted");
    } finally {
      refuse.code = "";
    }
    expect(existsSync(folder)).toBe(false);
    expect(readdirSync(trash)).toEqual([]);
  });
});

describe("a folder deleted for good on Linux", () => {
  /** A home whose freedesktop Trash has `files/` and `info/`, unless `made` says otherwise. */
  const linux = (made: readonly string[] = ["files", "info"]) => {
    const home = tempDir("home-");
    const trash = join(home, ".local", "share", "Trash");
    mkdirSync(join(home, ".local", "share"), { recursive: true });
    for (const each of made) mkdirSync(join(trash, each), { recursive: true });
    const place: TrashPlace = { platform: "linux", home, env: {} };
    return { home, trash, place };
  };
  const at = new Date(2026, 11, 10, 9, 5, 3);
  const encoded = (path: string): string => path.split("/").map(encodeURIComponent).join("/");

  it("goes to files/ with a .trashinfo that says where it was and when", () => {
    const { trash, place } = linux();
    const folder = removedFolder("notes-1000", tempDir("my bots "));
    expect(trashFolder(folder, { place, name: "notes", at })).toBe("trash");
    expect(existsSync(folder)).toBe(false);
    expect(entries(join(trash, "files"))).toEqual(["notes", join("notes", "MEMORY.md")]);
    expect(readdirSync(join(trash, "info"))).toEqual(["notes.trashinfo"]);
    const info = readFileSync(join(trash, "info", "notes.trashinfo"), "utf8");
    expect(info).toBe(`[Trash Info]\nPath=${encoded(folder)}\nDeletionDate=2026-12-10T09:05:03\n`);
    // Spaces and backslashes in the test path are percent-encoded. POSIX slashes stay intact.
    expect(info).toContain(sep === "/" ? "/my%20bots%20" : "%5Cmy%20bots%20");
  });

  it("goes to the Trash in XDG_DATA_HOME when that is a full path", () => {
    const home = tempDir("home-");
    const data = tempDir("data-");
    for (const each of ["files", "info"]) mkdirSync(join(data, "Trash", each), { recursive: true });
    const place: TrashPlace = { platform: "linux", home, env: { XDG_DATA_HOME: data } };
    expect(trashFolder(removedFolder(), { place, name: "notes", at })).toBe("trash");
    expect(readdirSync(join(data, "Trash", "files"))).toEqual(["notes"]);
    expect(readdirSync(home)).toEqual([]);
  });

  it("takes the name and a number when files/ or info/ already holds that name", () => {
    const { trash, place } = linux();
    mkdirSync(join(trash, "files", "notes"));
    writeFileSync(join(trash, "info", "notes 2.trashinfo"), "someone else's");
    expect(trashFolder(removedFolder(), { place, name: "notes", at })).toBe("trash");
    expect(readdirSync(join(trash, "files")).sort()).toEqual(["notes", "notes 3"]);
    expect(readdirSync(join(trash, "info")).sort()).toEqual([
      "notes 2.trashinfo",
      "notes 3.trashinfo",
    ]);
    expect(readFileSync(join(trash, "info", "notes 2.trashinfo"), "utf8")).toBe("someone else's");
  });

  it("is deleted where the Trash has no files/ and info/, and nothing is made", () => {
    for (const made of [[], ["files"], ["info"]]) {
      const { home, place } = linux(made);
      const before = entries(home);
      const folder = removedFolder();
      expect(trashFolder(folder, { place, name: "notes", at })).toBe("deleted");
      expect(existsSync(folder)).toBe(false);
      expect(entries(home)).toEqual(before);
    }
  });

  it("takes its .trashinfo back and is deleted when the rename fails", () => {
    const { trash, place } = linux();
    const folder = removedFolder();
    refuse.code = "EACCES";
    try {
      expect(trashFolder(folder, { place, name: "notes", at })).toBe("deleted");
    } finally {
      refuse.code = "";
    }
    expect(existsSync(folder)).toBe(false);
    expect(readdirSync(join(trash, "files"))).toEqual([]);
    expect(readdirSync(join(trash, "info"))).toEqual([]);
  });
});

describe("a folder deleted for good anywhere else", () => {
  it("is deleted on another system, or with no Trash named, whatever the home holds", () => {
    const home = tempDir("home-");
    mkdirSync(join(home, ".Trash"));
    mkdirSync(join(home, ".local", "share", "Trash", "files"), { recursive: true });
    mkdirSync(join(home, ".local", "share", "Trash", "info"), { recursive: true });
    const before = entries(home);
    for (const place of [{ platform: "win32" as const, home, env: {} }, undefined]) {
      const folder = removedFolder();
      expect(trashFolder(folder, place === undefined ? {} : { place })).toBe("deleted");
      expect(existsSync(folder)).toBe(false);
    }
    expect(entries(home)).toEqual(before);
  });
});
