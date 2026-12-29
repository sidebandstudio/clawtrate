// How the import reads one file it copies: no more of it than the limit, and never one that is
// another by then. import-skill-files.test.ts checks the same through a whole import.
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import type * as Files from "node:fs/promises";
import { join } from "node:path";
import { folderId } from "@clawtrate/import";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readSource } from "../src/import/source.ts";

// What happens just before the open, and to the handle once it is open.
const during = vi.hoisted(() => ({
  before: undefined as (() => void) | undefined,
  opened: undefined as ((handle: Files.FileHandle) => void) | undefined,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof Files>();
  return {
    ...original,
    async open(...args: Parameters<typeof original.open>) {
      during.before?.();
      const handle = await original.open(...args);
      during.opened?.(handle);
      return handle;
    },
  };
});
afterEach(() => {
  during.before = during.opened = undefined;
});

/** A folder with a file of ten letters. */
function made() {
  const folder = join(tempDir("import-source-"), "docs");
  mkdirSync(folder);
  const path = join(folder, "notes.md");
  writeFileSync(path, "0123456789");
  return { folder, path, folders: [{ path: folder, id: folderId(folder) ?? "" }] };
}

describe("one file as the import reads it", () => {
  it("#2112: is read whole up to the limit", async () => {
    expect(await readSource(made().path, 10)).toEqual(Buffer.from("0123456789"));
  });

  it("#2112: is not read at all when it is over the limit", async () => {
    const read = vi.fn<() => void>();
    during.opened = (handle) => {
      const stream = handle.createReadStream.bind(handle);
      handle.createReadStream = (...args) => {
        read();
        return stream(...args);
      };
    };
    expect(await readSource(made().path, 9)).toBe("too-large");
    expect(read).not.toHaveBeenCalled();
  });

  it("#2112: is left when it grows over the limit as it is read", async () => {
    const { path } = made();
    during.opened = (handle) => {
      const stream = handle.createReadStream.bind(handle);
      handle.createReadStream = (...args) => {
        appendFileSync(path, "more");
        return stream(...args);
      };
    };
    expect(await readSource(path, 10)).toBe("too-large");
  });

  it("#2112: counts as changed when its folder is another by then, also with no such file in it", async () => {
    const { folder, folders, path } = made();
    during.before = () => {
      renameSync(folder, `${folder}-before`);
      mkdirSync(folder);
    };
    expect(await readSource(path, 10, undefined, folders)).toBe("changed");
  });

  it("#2112: counts as missing when it alone is gone", async () => {
    const { folders, path } = made();
    during.before = () => renameSync(path, `${path}-before`);
    expect(await readSource(path, 10, undefined, folders)).toBe("missing");
  });
});
