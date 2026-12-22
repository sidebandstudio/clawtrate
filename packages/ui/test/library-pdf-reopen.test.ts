// A task's PDF opened from the Library reopens where it was read, as a handed-over PDF does: its
// page and zoom are kept in this session's memory with the file's place, keyed by the connection,
// the task and the file's path, for its content only, within the places' bounds. Every name is
// made up.
import { MAX_READ_PLACE_FILES } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { contentDigest } from "../src/work/artifact.ts";
import {
  keepPage,
  keepRead,
  keepZoom,
  keptPage,
  keptPlace,
  keptZoom,
} from "../src/work/read-places.ts";
import { fileWhere } from "../src/work/useReadPlace.ts";

const ENGINE = { target: 7, gatewayId: "engine-a" };
const TASK = "agent:fern:reports";
const task = (path: string, key = TASK) => fileWhere(ENGINE, { kind: "task", key, path })!;
const pdf = (text: string) => new TextEncoder().encode(`%PDF-1.7\n${text}\n`);

describe("F-784 F-634: where a task's PDF is kept", () => {
  it("is the task and the file's path, on the connection it was read on", () => {
    expect(task("report/ledger.pdf")).toEqual({
      gateway: ENGINE,
      taskKey: TASK,
      fileKey: "task:report/ledger.pdf",
    });
    // Another file of the task, the same file in another task, or the bot's folder: another place.
    expect(task("report/minutes.pdf").fileKey).not.toBe(task("report/ledger.pdf").fileKey);
    expect(task("report/ledger.pdf", "agent:fern:other").taskKey).not.toBe(TASK);
    const folder = fileWhere(ENGINE, {
      kind: "workspace",
      botId: "fern",
      path: "report/ledger.pdf",
      size: null,
      key: TASK,
    })!;
    expect(folder.fileKey).not.toBe(task("report/ledger.pdf").fileKey);
  });

  it("keeps its page and zoom for its content only", () => {
    const where = task("report/ledger.pdf");
    const version = contentDigest(pdf("ledger"));
    keepRead(where, { version, view: null, top: null });
    keepPage(where, version, { at: 3, within: 0 });
    keepZoom(where, version, { kind: "pdf", zoom: 1.25 });
    expect(keptPage(where, version)).toEqual({ at: 3, within: 0 });
    expect(keptZoom(where, version)).toEqual({ kind: "pdf", zoom: 1.25 });
    // Only plain numbers and the view are kept: nothing of the file's content.
    expect(Object.keys(keptPlace(where)!).sort()).toEqual([
      "page",
      "top",
      "version",
      "view",
      "zoom",
    ]);
    // A new version of the file is other content: it opens at its start.
    const revised = contentDigest(pdf("ledger, revised"));
    expect(revised).not.toBe(version);
    expect(keptPage(where, revised)).toBeNull();
    expect(keptZoom(where, revised)).toBeNull();
  });

  it("keeps no more files of a task than the places' bound, the least recently read going", () => {
    const version = contentDigest(pdf("page"));
    for (let at = 0; at <= MAX_READ_PLACE_FILES; at += 1) {
      const where = task(`report/file-${at}.pdf`, "agent:fern:bound");
      keepRead(where, { version, view: null, top: null });
      keepPage(where, version, { at, within: 0 });
    }
    expect(keptPage(task("report/file-0.pdf", "agent:fern:bound"), version)).toBeNull();
    const last = task(`report/file-${MAX_READ_PLACE_FILES}.pdf`, "agent:fern:bound");
    expect(keptPage(last, version)).toEqual({ at: MAX_READ_PLACE_FILES, within: 0 });
  });
});
