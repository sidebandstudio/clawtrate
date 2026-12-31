// RFC 8291's receiving side, written apart from the engine's sealing, as the phone's extension
// opens a brief: for tests only.
import { inflateRawSync } from "node:zlib";
import { createDecipheriv, createECDH, hkdfSync } from "node:crypto";

/** The words sealed in `sealed` (base64url) to the private key `d` with `auth`, or a throw. */
export function openBrief(
  sealed: string,
  d: Uint8Array,
  auth: Uint8Array,
  compressed = false,
): string {
  const own = createECDH("prime256v1");
  own.setPrivateKey(d);
  const body = Buffer.from(sealed, "base64url");
  const salt = body.subarray(0, 16);
  const idLength = body.readUInt8(20);
  const theirs = body.subarray(21, 21 + idLength);
  const record = body.subarray(21 + idLength);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), own.getPublicKey(), theirs]);
  const ikm = Buffer.from(hkdfSync("sha256", own.computeSecret(theirs), auth, info, 32));
  const derive = (label: string, length: number) =>
    Buffer.from(hkdfSync("sha256", ikm, salt, `Content-Encoding: ${label}\0`, length));
  const decipher = createDecipheriv("aes-128-gcm", derive("aes128gcm", 16), derive("nonce", 12));
  decipher.setAuthTag(record.subarray(-16));
  const padded = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
  const data = padded.subarray(0, padded.lastIndexOf(2));
  return (compressed ? inflateRawSync(data) : data).toString("utf8");
}
