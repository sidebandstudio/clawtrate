import { execFile } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { podEnvironment } from "../scripts/build.ts";

it.runIf(process.platform !== "win32")(
  "#1725: a truncated archive restarts from byte zero without retrying the checksum read",
  async () => {
    const folder = tempDir("pod downloads ");
    const local = { PATH: process.env.PATH, CURL_HOME: folder };
    expect(podEnvironment(local)).toBe(local);
    const env = podEnvironment({ ...local, GITHUB_ACTIONS: "true" });
    const archive = join(folder, "hermes-ios.download");
    const seen: string[] = [];
    const server = createServer((request, response) => {
      seen.push(request.url!);
      response.writeHead(200, {
        "Content-Length": seen.length === 2 ? 8 : 32,
        Connection: "close",
      });
      response.end(seen.length === 2 ? "complete" : "incomplete bytes");
    });
    server.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected a test port");
      const url = `http://127.0.0.1:${address.port}/hermes.tar.gz`;
      const curl = (...args: string[]) => promisify(execFile)("curl", args, { env });
      await curl("-A", "react-native-test", url, "-Lo", archive);
      expect(readFileSync(archive, "utf8")).toBe("complete");
      await expect(curl("-sL", url + ".sha1")).rejects.toThrow();
      expect(seen).toEqual(["/hermes.tar.gz", "/hermes.tar.gz", "/hermes.tar.gz.sha1"]);
    } finally {
      server.close();
    }
  },
);
