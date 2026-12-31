// What Windows itself has to show of a PC without `ssh`: nothing here is `ssh`, or looks where the
// system keeps its own.
import { reach } from "@clawtrate/machines";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import { tempDir } from "../../../../test/temp-dir.ts";
import { machineTransport } from "../../src/main/machines/transport.ts";

// These run on every system, so that Windows shows what the others do.
it("#5657: a PC without `ssh` says so, and one whose `ssh` can't be started doesn't", async () => {
  const root = tempDir("no-ssh-");
  const kept = join(root, "System32", "OpenSSH");
  mkdirSync(kept, { recursive: true });
  const transport = machineTransport({
    env: { Path: join(root, "bin"), SYSTEMROOT: root },
    home: root,
    platform: "win32",
  });
  expect(await reach(transport, "box")).toEqual({ state: "ssh-failed", why: "no-ssh" });

  writeFileSync(join(kept, "ssh.exe"), "not a program");
  expect(await reach(transport, "box")).toEqual({ state: "ssh-failed" });
});
