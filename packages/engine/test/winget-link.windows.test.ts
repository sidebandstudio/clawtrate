// Claude Code as WinGet leaves it on a real Windows disk (#8990): the program in WinGet's folder of
// packages, and a link to it in its folder of links. The program is a made-up file and is never
// started. Elsewhere this case is skipped; the same rules are checked with made-up files in
// npm-on-windows.test.ts.
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { THIS_WINDOWS, windowsSignInProgram } from "../src/agents/windows-sign-in.ts";
import { ownEnvironment } from "../src/real.ts";

it.runIf(process.platform === "win32")(
  "#8990: WinGet's link to Claude Code is found with the PATH as it was, and a sign-in may start it",
  async () => {
    const root = realpathSync.native(tempDir("winget-"));
    const local = join(root, "Zoë & Ünal", "AppData", "Local");
    const winget = join(local, "Microsoft", "WinGet");
    // Named as WinGet doesn't name it, so only the link can lead there.
    const folder = join(winget, "Packages", "made-up");
    const links = join(winget, "Links");
    for (const each of [folder, links]) mkdirSync(each, { recursive: true });
    writeFileSync(join(folder, "claude.exe"), "made up, never started");
    symlinkSync(join(folder, "claude.exe"), join(links, "claude.exe"), "file");
    const env = ownEnvironment({ Path: join(root, "tools"), LOCALAPPDATA: local }, "win32", root);
    const found = await windowsSignInProgram("claude", env, THIS_WINDOWS);
    expect(found?.path).toBe(join(links, "claude.exe"));
  },
);
