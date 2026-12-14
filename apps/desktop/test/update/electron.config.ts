// Only the desktop update screen test selects this build config. Production's
// entry always uses its own compiled sources and has no loopback transport.
import { fileURLToPath } from "node:url";
import config from "../../electron.vite.config.ts";

export default {
  ...config,
  main: {
    ...config.main,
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
        "./update/build-info.ts": fileURLToPath(new URL("./screen-test-host.ts", import.meta.url)),
      },
    },
  },
};
