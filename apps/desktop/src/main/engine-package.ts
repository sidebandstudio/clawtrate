// The engine package this build's release ships: the four tarballs of the engine on the same
// GitHub release as the app, by address, size and SHA-256. The build fixes it from the release's
// staged engine-feed.json (packaging/update-defines.ts, `engineDefines`) as JSON text, which the
// release checks the built main bundle for; a build given no feed has none. Read it from here:
// nothing else reads the define.
declare const __CLAWTRATE_ENGINE_PACKAGE__: string | null | undefined;

/** A system the engine ships for. */
export type EngineTarget = "darwin-arm64" | "darwin-x64" | "linux-x64" | "linux-arm64";

/** One target's tarball. */
export interface EnginePackageFile {
  readonly url: string;
  readonly size: number;
  readonly sha256: string;
}

/** The release's engine package: its version and each target's tarball. */
export interface EnginePackage {
  readonly version: string;
  readonly files: Readonly<Record<EngineTarget, EnginePackageFile>>;
}

/** This build's engine package, or null for a build given none. */
export const ENGINE_PACKAGE: EnginePackage | null =
  typeof __CLAWTRATE_ENGINE_PACKAGE__ === "string"
    ? (JSON.parse(__CLAWTRATE_ENGINE_PACKAGE__) as EnginePackage)
    : null;
