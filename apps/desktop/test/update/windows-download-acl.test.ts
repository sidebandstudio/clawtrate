// The update service's folders on Windows, made for real by Windows PowerShell,
// a file the engine downloads into them, and each one's access list read back
// as SDDL by a PowerShell run of the test's own. Everything is made in a
// temporary folder of the test's own, which it removes; no other folder's
// permissions are read or changed. Elsewhere these are skipped.
// docs/decisions.md, "Updates and release signing", says what Windows promises.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prepareUpdateDirectory } from "../../src/main/private-update-directory.ts";
import {
  bytes,
  engineFor,
  feedFor,
  feedServer,
  json,
  payload,
  type FeedServer,
} from "./harness.ts";

/** The current account's SID, and each path's owner and access list as SDDL. */
function readAccess(paths: string[]): { user: string; sddl: string[] } {
  const script = [
    "$ErrorActionPreference='Stop'",
    "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    'foreach ($p in $env:CLAWTRATE_ACCESS_PATHS -split "`n") {',
    "$acl=if ([IO.Directory]::Exists($p)) {[IO.Directory]::GetAccessControl($p)} else {[IO.File]::GetAccessControl($p)}",
    "$acl.GetSecurityDescriptorSddlForm('Owner,Access')",
    "}",
  ].join("\n");
  const shell = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const out = execFileSync(
    shell,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    {
      env: { ...process.env, CLAWTRATE_ACCESS_PATHS: paths.join("\n") },
      encoding: "utf8",
      windowsHide: true,
      timeout: 60_000,
    },
  );
  const [user, ...sddl] = out.split(/\r?\n/).filter(Boolean);
  expect(sddl).toHaveLength(paths.length);
  return { user: user!, sddl };
}

/** An SDDL string's owner, its access list's flags and that list's entries. */
function parse(sddl: string) {
  const match = /^O:(S-[\d-]+|[A-Z]{2})D:([A-Z]*)((?:\([^)]*\))*)$/.exec(sddl);
  expect(match, sddl).not.toBeNull();
  return { owner: match![1], flags: match![2], entries: match![3]!.match(/\([^)]*\)/g) ?? [] };
}

describe.runIf(process.platform === "win32")("the update folders on Windows", () => {
  let parent: string;
  let server: FeedServer;

  beforeEach(async () => {
    parent = realpathSync.native(mkdtempSync(join(tmpdir(), "clawtrate-acl-")));
    server = await feedServer();
  });
  afterEach(async () => {
    try {
      rmSync(parent, { recursive: true, force: true });
    } finally {
      await server.close();
    }
  });

  it("are the current account's, protected, with one full-control rule for it that the download inherits", async () => {
    const root = join(parent, "updates");
    const offer = join(root, "stable-offer");
    await prepareUpdateDirectory(root, "stable-offer");
    const file = payload();
    server.route(
      "/feed.json",
      json(feedFor(server.origin, "0.2.0", { size: file.body.length, sha512: file.sha512 })),
    );
    server.route("/files/app.zip", bytes(file.body));
    const { engine } = engineFor(server, offer);
    expect(await engine.check()).toMatchObject({ kind: "available" });
    const ready = await engine.download();
    expect(ready).toMatchObject({ kind: "ready" });

    const { user, sddl } = readAccess([root, offer, (ready as { path: string }).path]);
    expect(user).toMatch(/^S-1-5-/);
    // P: the folder takes no rule from its parent. OICI: files and folders in it inherit the rule.
    for (const folder of sddl.slice(0, 2)) {
      expect(parse(folder)).toEqual({
        owner: user,
        flags: expect.stringContaining("P"),
        entries: [`(A;OICI;FA;;;${user})`],
      });
    }
    // The file's owner is the creating process's default owner, which for an administrator can be
    // the Administrators group, so only the file's access list is checked.
    expect(parse(sddl[2]!).entries).toEqual([`(A;ID;FA;;;${user})`]);
  }, 150_000);

  it("refuses a folder that is already there, whatever its access list, and makes no offer folder in it", async () => {
    const root = join(parent, "updates");
    mkdirSync(root);
    await expect(prepareUpdateDirectory(root, "stable-offer")).rejects.toMatchObject({
      stderr: expect.stringMatching(/^Directory exists\r?$/m),
    });
    expect(existsSync(join(root, "stable-offer"))).toBe(false);
  }, 90_000);
});
