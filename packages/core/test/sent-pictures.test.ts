// A picture a person sends shows in their own message (#451), from the copy this
// app sent, kept across reopening the task; history names each file so another
// device can say what was sent. These connect at a loopback address, where no
// picture is read back from the gateway (#469: own-picture-from-gateway.test.ts).

import { describe, expect, it } from "vitest";
import { mapHistory } from "../src/mapping.ts";
import { FIRST, NOTES, SECOND, SHOT, sentRow } from "./sent-attachments-rows.ts";

describe("F-557: what history says a person's message carried", () => {
  it("F-557: each file the gateway names is on the message, in order, by name, type and size, with the text exactly as written and no reference", () => {
    const [one, file, two] = [
      mapHistory([sentRow("m1", "can u add this to my calendar?", [SHOT])])[0]!,
      mapHistory([sentRow("m2", "here are my notes", [NOTES])])[0]!,
      mapHistory([sentRow("m3", "two pictures", [FIRST, SECOND])])[0]!,
    ];
    expect(one.blocks).toEqual([{ kind: "text", text: "can u add this to my calendar?" }]);
    expect(one.attachments).toEqual([
      { fileName: "shot.png", mimeType: "image/png", sizeBytes: 111 },
    ]);
    expect(file.attachments).toEqual([
      { fileName: "notes.txt", mimeType: "text/plain", sizeBytes: 10 },
    ]);
    expect(two.attachments!.map((each) => each.fileName)).toEqual(["first.png", "second.png"]);
    expect(two.idempotencyKey).toBe("m3:user");
    expect(JSON.stringify([one, file, two])).not.toContain("media://");
  });

  it("F-557: a message that is only a picture still shows, with no empty bubble", () => {
    const items = mapHistory([sentRow("m4", "", [SECOND])]);
    expect(items).toHaveLength(1);
    expect(items[0]!.blocks).toEqual([]);
    expect(items[0]!.attachments).toEqual([
      { fileName: "second.png", mimeType: "image/png", sizeBytes: 88 },
    ]);
  });
});
