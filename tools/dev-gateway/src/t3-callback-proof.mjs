// Loaded only into the iPhone check's own development gateway. Observe the real HTTP
// listener before OpenClaw routes requests. Keep the method and the fixed path only.
import { appendFileSync } from "node:fs";
import { channel } from "node:diagnostics_channel";
import { join } from "node:path";

const stateDir = process.env.OPENCLAW_STATE_DIR;
const profile = process.argv.indexOf("--profile");
if (
  stateDir &&
  profile >= 0 &&
  process.argv[profile + 1]?.startsWith("clawtrate-dev-ios-") &&
  process.argv.includes("gateway") &&
  process.argv.includes("run")
) {
  const file = join(stateDir, "t3-http-callbacks");
  channel("http.server.request.start").subscribe(({ request }) => {
    if (request.url?.split("?", 1)[0] === "/oauth/mcp/callback") {
      appendFileSync(file, `${request.method} /oauth/mcp/callback\n`, { mode: 0o600 });
    }
  });
}
