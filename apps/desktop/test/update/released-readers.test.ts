// What Macs that already have Clawtrate make of a feed written today. `test/released` holds the
// feed's readers as 0.2.255 to 0.2.258 shipped them, byte for byte: all four have the same files.
// Never edit them there. A later change to the feed adds the readers it has to suit.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BETA_FEED_URL, releaseFolder } from "../../packaging/beta-files.ts";
import { artifactName } from "../../packaging/feed.ts";
import { parseFeed } from "../released/update/feed.ts";
import { namesWindowsFields } from "../released/update/windows-feed.ts";

/** Each file's Git blob, as `git rev-parse v0.2.257:apps/desktop/src/main/<file>` gives it. */
const RELEASED = {
  "identity.ts": "4e54f0ba26f8980ccbc42fbb03318c1f8682fdad",
  "update/address.ts": "5dff8a34a6726e2b5fab4bc4b3016ba7f0f7d464",
  "update/feed.ts": "271bf4999eb45f87d3a172ec60a5eb616ac1b5ce",
  "update/version.ts": "a0c0da14e6e3bd066bb5de1ca451a5e85f8935ce",
  "update/windows-feed.ts": "e0a75d0cf56b00bb378a5b3553243752b0ecc363",
};

const VERSION = "0.2.259";
const file = (key: "mac-arm64" | "mac-x64") => ({
  url: `${releaseFolder(`v${VERSION}`)}${artifactName(VERSION, key)}`,
  size: 21,
  sha512: createHash("sha512").update(key).digest("base64"),
});
const feed = {
  format: 1,
  track: "nightly",
  version: VERSION,
  releaseDate: "2027-01-02T18:00:00.000Z",
  files: { "mac-arm64": file("mac-arm64"), "mac-x64": file("mac-x64") },
  buildFeed: BETA_FEED_URL,
};
/** The feed's text as `pnpm release:beta` writes it. */
const text = (document: unknown) => `${JSON.stringify(document, null, 2)}\n`;

describe("the readers of 0.2.255 to 0.2.258", () => {
  it("#8386: the readers checked here are the released ones", () => {
    for (const [name, blob] of Object.entries(RELEASED)) {
      const text = readFileSync(join(import.meta.dirname, "../released", name), "utf8");
      // A checkout on Windows can have its own line ends.
      const bytes = Buffer.from(text.replaceAll("\r\n", "\n"));
      const hash = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes);
      expect(hash.digest("hex"), name).toBe(blob);
    }
  });

  it.each(["mac-arm64", "mac-x64"] as const)(
    "#8386: a released Mac reads a feed with the record number (%s)",
    (key) => {
      const read = (document: unknown) => {
        // As the released app's check does: it refuses a Windows feed, then reads the rest.
        expect(namesWindowsFields(text(document))).toBe(false);
        return parseFeed(text(document), new URL(BETA_FEED_URL), key, undefined, "nightly");
      };
      const before = read(feed);
      expect(before).toMatchObject({ ok: true, feed: { version: [0, 2, 259] } });
      expect(before.ok && before.feed.file?.url.href).toBe(feed.files[key].url);
      // Whatever the field holds, it is one more field to ignore.
      for (const record of [134, -1, 1e300, "134", null, { schema: 134 }])
        expect(read({ ...feed, record })).toEqual(before);
    },
  );
});
