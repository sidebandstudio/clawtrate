import { readFileSync } from "node:fs";

type Release = { tag_name?: unknown; draft?: unknown; body?: unknown; assets?: unknown };

/**
 * The SHA-256 a published release gives for one of its files: the line its notes print, and
 * GitHub's own digest of the upload. Both must be there and agree.
 */
export function releaseDigest(release: Release, version: string, asset: string): string {
  if (release.tag_name !== `v${version}` || release.draft !== false) {
    throw new Error("This is not the published release.");
  }
  const name = asset.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const line = new RegExp(`^- \`${name}\`: \`([0-9a-f]{64})\`\\r?$`, "gm");
  const noted = typeof release.body === "string" ? [...release.body.matchAll(line)] : [];
  const uploads = Array.isArray(release.assets)
    ? release.assets.filter((upload) => upload?.name === asset)
    : [];
  if (noted.length !== 1 || uploads.length !== 1) {
    throw new Error("The release does not name one SHA-256 for this file.");
  }
  const uploaded = /^sha256:([0-9a-f]{64})$/.exec(String(uploads[0].digest))?.[1];
  if (uploaded !== noted[0]![1]) {
    throw new Error("The release notes and the uploaded file have different SHA-256s.");
  }
  return uploaded!;
}

if (import.meta.main) {
  const [file, version, asset] = process.argv.slice(2);
  console.log(releaseDigest(JSON.parse(readFileSync(file!, "utf8")), version!, asset!));
}
