// The engine package this build ships, by address, size and SHA-256. Releases include all four
// targets. Private Mac trials include just the two Mac targets. The build fixes it from the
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

export interface MacEnginePackage {
  readonly version: string;
  readonly files: Readonly<Record<Extract<EngineTarget, `darwin-${string}`>, EnginePackageFile>>;
}

/** Every public release must include all four targets. */
export interface EnginePackage extends MacEnginePackage {
  readonly files: Readonly<Record<EngineTarget, EnginePackageFile>>;
}

/** This build's engine package, or null for a build given none. */
export const ENGINE_PACKAGE: EnginePackage | MacEnginePackage | null =
  typeof __CLAWTRATE_ENGINE_PACKAGE__ === "string"
    ? (JSON.parse(__CLAWTRATE_ENGINE_PACKAGE__) as EnginePackage | MacEnginePackage)
    : null;
