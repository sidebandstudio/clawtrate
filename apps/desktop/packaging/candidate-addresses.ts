import { createHash } from "node:crypto";
import type { UpdateTrack } from "@clawtrate/core";
import { buildAddressProblem } from "../src/main/update/address.ts";
import { versionTrack, type Version } from "../src/main/update/version.ts";
import { updateDefines, type Env } from "./update-defines.ts";

export function localFeedAddress(text: string) {
  if (buildAddressProblem(text)) return null;
  const url = new URL(text);
  if (
    url.href !== text ||
    url.hostname.endsWith(".") ||
    url.search ||
    url.hash ||
    text.includes("?") ||
    text.includes("#") ||
    !/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]+$/.test(url.pathname)
  )
    return null;
  return url;
}

export function feedFingerprint(url: string) {
  return createHash("sha256").update(url).digest("hex");
}

export function feedAddresses(track: string, selected: string, other?: string) {
  if (
    !localFeedAddress(selected) ||
    (other !== undefined && (!localFeedAddress(other) || other === selected))
  )
    return null;
  const a = feedFingerprint(selected),
    b = other === undefined ? null : feedFingerprint(other);
  return track === "nightly" ? { stable: b, nightly: a } : { stable: a, nightly: b };
}

export function compiledAddresses(track: string, env: Env) {
  const defs = updateDefines(env, new Date());
  const stable: string | null = JSON.parse(defs.__CLAWTRATE_UPDATE_FEED__!);
  const nightly: string | null = JSON.parse(defs.__CLAWTRATE_NIGHTLY_UPDATE_FEED__!);
  const selected = track === "nightly" ? nightly : stable;
  const other = track === "nightly" ? stable : nightly;
  const pair = selected && feedAddresses(track, selected, other ?? undefined);
  if (!pair) throw new Error("Expected canonical, distinct track feed addresses.");
  return pair;
}

/**
 * The track a build of `version` is for, by the app's own rule for the track it
 * runs on (DesktopUpdateService.start): three numbers with only the Beta feed
 * are a Beta build, as every beta from `0.2.0` on is; otherwise the version's
 * shape names it.
 */
export function buildTrack(version: Version, env: Env): UpdateTrack {
  const defs = updateDefines(env, new Date());
  const onlyBeta =
    JSON.parse(defs.__CLAWTRATE_UPDATE_FEED__!) === null &&
    JSON.parse(defs.__CLAWTRATE_NIGHTLY_UPDATE_FEED__!) !== null;
  return version.length === 3 && onlyBeta ? "nightly" : versionTrack(version);
}
