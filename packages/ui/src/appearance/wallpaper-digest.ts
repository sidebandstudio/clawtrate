import { sha256Hex } from "@clawtrate/core";

/** Keep the original IDs. Photos use the data URL, clips the file's bytes.
 * A preview served over plain HTTP may have no SubtleCrypto. */
export async function digestWallpaper(asset: string | Blob): Promise<string> {
  const bytes =
    typeof asset === "string"
      ? new TextEncoder().encode(asset)
      : new Uint8Array(await asset.arrayBuffer());
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return sha256Hex(bytes);
  const hash = new Uint8Array(await subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
