// What the app holds for its window at most, and what a window says of the files it added, with the
// computer they were added on in use or another.
import { TOO_MUCH_WAITING } from "@clawtrate/engine/wire";
import { copyFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { answerWaitingFiles, KEPT_FILE_MS, windowFiles } from "../src/host/waiting-files.ts";

it("#6052: a window's files are kept and let go whichever computer is in use, and nothing else is answered so", () => {
  const files = windowFiles();
  const meta = { fileName: "notes.txt", mimeType: "text/plain" };
  const { id } = files.add(meta, 3, () => "AAAA", "this-mac", 1);
  const elsewhere = (ids: readonly string[]) => !files.belongTo(ids, "another-computer");
  const here = (ids: readonly string[]) => !files.belongTo(ids, "this-mac");
  const kept = { type: "keepAttachments" as const, attachmentIds: [id, "lost"] };
  expect(answerWaitingFiles(kept, files, elsewhere)).toEqual({ answer: ["lost"] });
  // On the computer in use, the session lets them go, with what its engine has of them.
  const release = { type: "releaseAttachments" as const, attachmentIds: [id] };
  expect(answerWaitingFiles(release, files, here)).toBeUndefined();
  expect(files.missing([id])).toEqual([]);
  expect(answerWaitingFiles(release, files, elsewhere)).toEqual({ answer: undefined });
  expect(files.missing([id])).toEqual([id]);
  expect(answerWaitingFiles({ type: "retry" }, files, elsewhere)).toBeUndefined();
});

it("#6052: 128 MB wait in all, however long they do, and one let go frees its room", () => {
  const files = windowFiles();
  const meta = { fileName: "part.zip", mimeType: "application/zip" };
  const add = () => files.add(meta, 32 * 1024 * 1024, () => "AAAA", "this-mac", 1).id;
  const [first] = [add(), add(), add(), add()];
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 26 * 60 * 60_000);
  onTestFinished(() => void vi.restoreAllMocks());
  expect(add).toThrow(TOO_MUCH_WAITING);
  files.release([first!]);
  expect(add()).toEqual(expect.any(String));
  expect(add).toThrow(TOO_MUCH_WAITING);
});

it("#6622: letting a file go takes its copies at once, 30 days take one a draft names, and neither takes one that nothing names", async () => {
  const dir = join(tempDir("kept-files-"), "waiting-files");
  const start = () => {
    const files = windowFiles();
    files.keepIn(dir);
    return files;
  };
  const before = start();
  const meta = { fileName: "notes.txt", mimeType: "text/plain" };
  const ids = [1, 2, 3].map((at) => before.add(meta, 3, () => `AAA${at}`, "this-mac", 1).id);
  const [letGo, named, lost] = ids as [string, string, string];
  expect(await before.store(ids)).toEqual({ there: ids, full: [] });
  copyFileSync(join(dir, letGo), join(dir, `${letGo}.part`));
  const files = start();
  const release = { type: "releaseAttachments" as const, attachmentIds: [letGo] };
  answerWaitingFiles(release, files, () => true);
  expect(readdirSync(dir).toSorted()).toEqual([named, lost].toSorted());
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + KEPT_FILE_MS + 60_000);
  onTestFinished(() => void vi.restoreAllMocks());
  const sweep = { type: "sweepAttachments" as const, attachmentIds: [named] };
  answerWaitingFiles(sweep, start(), () => false);
  expect(readdirSync(dir)).toEqual([lost]);
});
