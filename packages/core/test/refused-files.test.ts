// What became of a refused message's files (#4791), as the error's own field: as it crosses a host
// (`refusalFields`), as a window's bridge throws it again (`bridgeError`), and the files the engine
// holds as a send names them.
import { describe, expect, it } from "vitest";
import { bridgeError, crossedRefusal, parseBridgeCommand, refusedFiles } from "../src/index.ts";

const FILE = { id: "file-1", fileName: "seeds.txt", mimeType: "text/plain", sizeBytes: 5 };
const FILES = {
  kept: [{ id: "host-1", file: FILE }],
  missing: [
    { id: "file-2", why: "gone" as const },
    { id: "file-3", why: "sent" as const },
  ],
};

describe("#4791: refusedFiles", () => {
  it("#4791: crosses a host beside a refusal's words, and nothing else of it does", () => {
    const thrown = Object.assign(new Error("Not now."), { files: { ...FILES, other: 1 } });
    const { refusedFor } = JSON.parse(JSON.stringify(crossedRefusal(thrown)));
    expect(refusedFor).toEqual({ error: "Not now.", files: FILES });
    const again = bridgeError(
      refusedFor.error,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      refusedFor.files,
    );
    expect(again.message).toBe("Not now.");
    expect(refusedFiles(again)).toEqual(FILES);
  });

  it("#4791: is null for any other error, and for one that doesn't read as files", () => {
    for (const error of [
      new Error("Not now."),
      null,
      "files",
      { files: "seeds.txt" },
      { files: { kept: [] } },
      { files: { kept: [{ id: "a", file: { ...FILE, fileName: "../a" } }], missing: [] } },
      { files: { kept: [], missing: Array.from({ length: 21 }, () => FILES.missing[0]) } },
    ])
      expect(refusedFiles(error), JSON.stringify(error)).toBeNull();
  });

  it("#4791: a send names the files the engine holds, checked, and only by what each is", () => {
    const send = {
      type: "sendMessage",
      key: "t1",
      text: "hi",
      mode: "auto",
      attachmentIds: ["file-1"],
    };
    const read = (engineFiles: unknown) => parseBridgeCommand({ ...send, engineFiles });
    expect(read([{ ...FILE, path: "/x" }])).toEqual({ ...send, engineFiles: [FILE] });
    expect(parseBridgeCommand(send)).toEqual(send);
    for (const bad of [FILE, [{ ...FILE, sizeBytes: -1 }], [{ ...FILE, mimeType: "" }], [null]])
      expect(() => read(bad)).toThrow();
  });
});
