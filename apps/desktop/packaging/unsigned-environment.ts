import { requireOrdinaryBuild } from "../../../packages/engine/scripts/computer-build.ts";
import { SIGN_AFTER_PACKAGING } from "./signing.ts";
export function requireUnsignedEnvironment(env: NodeJS.ProcessEnv) {
  requireOrdinaryBuild(env);
  const windowsSigningTool =
    /^(?:SIGNTOOL_(?:PATH|TIMEOUT)|USE_SYSTEM_(?:OSSL)?SIGNCODE|ELECTRON_BUILDER_(?:OSSL_SIGNCODE|WINDOWS_KITS)_PATH)$/i;
  if (
    Object.keys(env).some(
      (key) =>
        /^(?:CSC_|WIN_CSC_|APPLE_)/i.test(key) ||
        windowsSigningTool.test(key) ||
        key.toUpperCase() === SIGN_AFTER_PACKAGING,
    )
  )
    throw new Error("The unsigned workflow refuses signing or notarization variables.");
}

if (import.meta.main) requireUnsignedEnvironment(process.env);
