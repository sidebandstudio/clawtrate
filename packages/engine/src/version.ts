// The engine's version: fixed by the build (`scripts/build.ts`) from `CLAWTRATE_ENGINE_VERSION`.
// A build given none is `unversioned`, and a run from source, which no build has touched, `source`.
declare const __CLAWTRATE_ENGINE_VERSION__: string | undefined;

/** A release's version, `unversioned` for a build given none, or `source` for a run from source. */
export const ENGINE_VERSION: string =
  typeof __CLAWTRATE_ENGINE_VERSION__ === "string" ? __CLAWTRATE_ENGINE_VERSION__ : "source";
