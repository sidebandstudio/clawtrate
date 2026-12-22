import { createHash } from "node:crypto";

// The inner text of each guide Clawtrate shipped for the gateway, by version. Never trust
// the hash in a file by itself. A person can edit both the section and its marker.
const PUBLISHED: Record<string, string> = {
  1: "3b11747ce00c0e535b052b5affbc460bc65e7c5920bf9c0d38d02ac194e48347",
  2: "ec194b8ae364ffb8c9242dd51c24d9b03940e036617e40aec48da48c62e6360e",
  3: "179fc90f3e13be4a51e3d18df929be9837f8d849d9d02a09b3a961e71c22a760",
  4: "2c6d51abbf28d5003180ad1bdd2c7f1ea49aedac23dd5ad9799885ae9fb5311a",
  5: "0bbbc61525f9c777a94cb208b81d0d53464a4f7452db00566a9646ce01da4510",
  6: "0052a7a6a780d85aced1f2e62b32d06930f9d51df2c898243dd6d59b2ef1653b",
  7: "ed5d6c2125c0b050c1cadd24428c27684ffaa12bc0e22cae411c34c09f92f4d2",
  8: "d36f8d3b7ea8f1eb8e0aa88001db991aaf5b25dd4c63725285142ce761a45c60",
  9: "afab97148c396827e481043f7ec45b617d1ee2f21f1facc98275d3820a1c006a",
  10: "cea90ec3266d567a895f0f8f69c683ba6b9ee13bb122eb2e38d8cdcb976b2ca5",
};

/**
 * Gateway instructions describe tools and delivery rules the engine does not have. Remove
 * only an intact released section in its original position, including its blank separator.
 * Keep the byte-order mark and the person's own bytes, including their line endings.
 */
export function withoutGatewayGuides(name: string, bytes: Uint8Array): Uint8Array {
  if (name !== "AGENTS.md") return bytes;
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const top = data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf ? 3 : 0;
  const marker = "<!-- clawtrate:guides";
  if (data.indexOf(marker) !== top) return bytes;
  // A single-byte view keeps byte offsets even if a later part isn't UTF-8.
  const file = data.toString("latin1", top);
  const begin = /^<!-- clawtrate:guides begin v(\d+) sha256=([a-f0-9]{64}) -->\r?\n/.exec(file);
  if (!begin || PUBLISHED[begin[1]!] !== begin[2]) return bytes;
  const end = /^<!-- clawtrate:guides end -->(?:\r?\n(?:\r?\n)?|$)/m.exec(file);
  if (!end || file.indexOf(marker, end.index + 1) !== -1) return bytes;
  const inner = file.slice(begin[0].length, end.index).replaceAll("\r\n", "\n");
  if (createHash("sha256").update(inner, "latin1").digest("hex") !== begin[2]) return bytes;
  return Buffer.concat([data.subarray(0, top), data.subarray(top + end.index + end[0].length)]);
}
