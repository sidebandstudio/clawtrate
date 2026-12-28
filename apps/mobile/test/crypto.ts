// expo-crypto hashes in native code, which doesn't load in Node: the stand-in hashes the same
// UTF-8 bytes with Node's own, in the standard base64 the phone's digest gives.
import { createHash } from "node:crypto";

export const CryptoDigestAlgorithm = { SHA256: "SHA-256" } as const;
export const CryptoEncoding = { BASE64: "base64" } as const;
export const digestStringAsync = async (
  _algorithm: "SHA-256",
  data: string,
  options: { encoding: "base64" },
) => createHash("sha256").update(data, "utf8").digest(options.encoding);
