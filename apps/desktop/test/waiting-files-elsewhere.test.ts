// What a window says of the files it added, with the computer they were added on in use or another.
import { expect, it } from "vitest";
import { answerWaitingFiles, windowFiles } from "../src/host/waiting-files.ts";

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
