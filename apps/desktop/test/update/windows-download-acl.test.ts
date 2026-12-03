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

function powershell(script: string, values: Record<string, string>): string {
  const shell = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  return execFileSync(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, ...values },
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
  });
}

/**
 * The current account's SID, then a line for each path: its owner and access list as SDDL, its
 * owner's SID, and each entry's account's SID. SDDL writes some accounts as two letters, LA for
 * the built-in Administrator among them, so the SIDs come from the descriptor's binary form.
 */
function readAccess(paths: string[]): { user: string; lines: string[] } {
  const script = [
    "$ErrorActionPreference='Stop'",
    "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    'foreach ($p in $env:CLAWTRATE_ACCESS_PATHS -split "`n") {',
    "$acl=if ([IO.Directory]::Exists($p)) {[IO.Directory]::GetAccessControl($p)} else {[IO.File]::GetAccessControl($p)}",
    "$raw=[Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(),0)",
    "$sids=foreach ($ace in $raw.DiscretionaryAcl) {$ace.SecurityIdentifier.Value}",
    "($acl.GetSecurityDescriptorSddlForm('Owner,Access'),$raw.Owner.Value,(@($sids) -join ',')) -join '|'",
    "}",
  ].join("\n");
  const out = powershell(script, { CLAWTRATE_ACCESS_PATHS: paths.join("\n") });
  const [user, ...lines] = out.split(/\r?\n/).filter(Boolean);
  expect(lines).toHaveLength(paths.length);
  return { user: user!, lines };
}

/** A line from readAccess: the owner's SID, the list's flags, and its entries, each naming its account by SID. */
function parse(line: string) {
  const [sddl, owner, accounts] = line.split("|");
  const match = /^O:(?:S-[\d-]+|[A-Z]{2})D:([A-Z]*)((?:\([^)]*\))*)$/.exec(sddl!);
  expect(match, line).not.toBeNull();
  const entries = match![2]!.match(/\([^)]*\)/g) ?? [];
  const sids = accounts ? accounts.split(",") : [];
  expect(sids, line).toHaveLength(entries.length);
  return {
    owner,
    flags: match![1],
    entries: entries.map((entry, index) => entry.replace(/[^;]*\)$/, `${sids[index]})`)),
  };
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

    const { user, lines } = readAccess([root, offer, (ready as { path: string }).path]);
    expect(user).toMatch(/^S-1-5-/);
    // P: the folder takes no rule from its parent. OICI: files and folders in it inherit the rule.
    for (const folder of lines.slice(0, 2)) {
      expect(parse(folder)).toEqual({
        owner: user,
        flags: expect.stringContaining("P"),
        entries: [`(A;OICI;FA;;;${user})`],
      });
    }
    // The file's owner is the creating process's default owner, which for an administrator can be
    // the Administrators group, so only the file's access list is checked.
    expect(parse(lines[2]!).entries).toEqual([`(A;ID;FA;;;${user})`]);
  }, 150_000);

  it("names another account's rule by that account's SID, so it never passes for the current account", () => {
    const other = join(parent, "other");
    // Made like the service's folders, but its one rule is for the local Guest account, which
    // Windows ships turned off. SDDL writes it LG, as it writes the built-in Administrator LA.
    powershell(
      "$ErrorActionPreference='Stop'\n" +
        "$acl=[Security.AccessControl.DirectorySecurity]::new()\n" +
        "$acl.SetSecurityDescriptorSddlForm('D:P(A;OICI;FA;;;LG)')\n" +
        "[void][IO.Directory]::CreateDirectory($env:CLAWTRATE_OTHER_FOLDER,$acl)",
      { CLAWTRATE_OTHER_FOLDER: other },
    );
    try {
      const { user, lines } = readAccess([other]);
      const { flags, entries } = parse(lines[0]!);
      expect(lines[0]).toContain("(A;OICI;FA;;;LG)");
      expect(flags).toContain("P");
      expect(entries).toEqual([expect.stringMatching(/^\(A;OICI;FA;;;S-1-5-21-[\d-]+-501\)$/)]);
      expect(entries).not.toEqual([`(A;OICI;FA;;;${user})`]);
    } finally {
      // This account can't list or remove the folder now, but its owner can still set its access
      // list. The folder takes its parent's rules back, so the cleanup can remove it.
      powershell(
        "$ErrorActionPreference='Stop'\n" +
          "$acl=[Security.AccessControl.DirectorySecurity]::new()\n" +
          "$acl.SetSecurityDescriptorSddlForm('D:AI','Access')\n" +
          "[IO.Directory]::SetAccessControl($env:CLAWTRATE_OTHER_FOLDER,$acl)",
        { CLAWTRATE_OTHER_FOLDER: other },
      );
    }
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
