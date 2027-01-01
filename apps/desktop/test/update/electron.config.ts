// Only the desktop update screen test selects this build config. Production's
// entry always uses its own compiled sources and has no loopback transport.
import { fileURLToPath } from "node:url";
import config from "../../electron.vite.config.ts";

const chatUpdates = fileURLToPath(new URL("./screen-test-chat-updates.ts", import.meta.url));

export default {
  ...config,
  preload: {
    ...config.preload,
    resolve: { alias: { "../main/chat-updates.ts": chatUpdates } },
  },
  main: {
    ...config.main,
    // The folder helper calls its own PowerShell function, so an import
    // alias alone would time only the read-back.
    plugins: [
      ...(config.main?.plugins ?? []),
      {
        name: "time-update-powershell",
        enforce: "pre" as const,
        transform(source: string, id: string) {
          if (!id.endsWith("/src/main/private-update-directory.ts")) return;
          const declaration = "export function runUpdatePowerShell(";
          if (!source.includes(declaration)) throw Error("Missing update PowerShell helper");
          return [
            'import { timePowerShell } from "../../test/update/screen-test-phases.ts";',
            source.replace(declaration, "function originalPowerShell("),
            "export const runUpdatePowerShell = timePowerShell(originalPowerShell);",
          ].join("\n");
        },
      },
    ],
    resolve: {
      alias: {
        "../private-update-directory.ts": fileURLToPath(
          new URL("./screen-test-directory.ts", import.meta.url),
        ),
        "../inspect-update-file.ts": fileURLToPath(
          new URL("./screen-test-inspect.ts", import.meta.url),
        ),
        "../update-file-watch.ts": fileURLToPath(
          new URL("./screen-test-watch.ts", import.meta.url),
        ),
        "./chat-updates.ts": chatUpdates,
        "./update/build-info.ts": fileURLToPath(new URL("./screen-test-host.ts", import.meta.url)),
      },
    },
  },
};
