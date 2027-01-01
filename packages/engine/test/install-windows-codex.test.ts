// Codex's install on Windows as the engine prepares and answers it, on a made-up computer. What its
// PowerShell does with the script is checked in install-windows-codex.windows.test.ts.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { INSTALL_WORDS } from "../src/agents/install-line.ts";
import type { InstallerGet, InstallerResponse } from "../src/agents/install.ts";
import { WITHDRAWN } from "../src/agents/install-windows-check.ts";
import { installCodex } from "../src/agents/install-windows-codex.ts";
import type { WindowsAttempt } from "../src/agents/install-windows.ts";
import { ICACLS, JOB, POWERSHELL, passes, windowsComputer } from "./windows-installs.ts";

vi.mock(import("node:fs/promises"), async (original) => {
  const real = await original();
  return { ...real, writeFile: vi.fn(real.writeFile) };
});

const SCRIPT = "param([string]$Release)\r\nWrite-Host 'a stand-in, not Codex: \u00e4\u65e5'\r\n";
const answer = (
  body: string | Uint8Array,
  status = 200,
  location: string | null = null,
): InstallerResponse => ({
  status,
  location,
  body: (async function* () {
    yield typeof body === "string" ? new TextEncoder().encode(body) : body;
  })(),
  close: () => {},
});
/** The holder's own ends begin here; the last of them, 76, is the good one. */
const OWN = 0x43540000;
const FAILED = { result: "failed" };
const computer = (get: InstallerGet = async () => answer(SCRIPT)) => {
  const pc = windowsComputer({ installs: { codex: installCodex }, get });
  pc.computer.may = `can ${JOB}`;
  return pc;
};
/** What is started before anything is fetched: the folder is closed, and PowerShell asked. */
const FIRST = [ICACLS, ICACLS, POWERSHELL];
/** The PowerShell that runs the script, once the engine has started it. */
const runs = (pc: ReturnType<typeof computer>) =>
  vi.waitFor(() => {
    const [, found] = pc.started.filter(({ launch }) => launch.command === POWERSHELL);
    expect(found).toBeDefined();
    return found!;
  });

describe("Codex's install on Windows", () => {
  it("#2109: OpenAI's script is put in the closed folder as it was fetched, and fixed code alone is given to PowerShell, with no PowerShell setting", async () => {
    const fetched: string[] = [];
    const pc = computer(async (url) => {
      fetched.push(url.href);
      return url.hostname === "chatgpt.com"
        ? answer("", 302, "https://releases.openai.com/made-up/install.ps1")
        : answer(SCRIPT);
    });
    const result = pc.install("codex");
    const { launch, exit } = await runs(pc);
    expect(fetched).toEqual([
      "https://chatgpt.com/codex/install.ps1",
      "https://releases.openai.com/made-up/install.ps1",
    ]);
    expect(pc.started.map(({ launch }) => launch.command)).toEqual([...FIRST, POWERSHELL]);
    const code = launch.args.at(-1)!;
    const [folder] = pc.started[0]!.launch.args;
    const path = join(folder!, "install.ps1");
    // The one file it leaves there, for the frame to remove.
    expect(readdirSync(folder!)).toEqual(["install.ps1"]);
    expect(readFileSync(path, "utf8")).toBe(SCRIPT);
    expect(code).toContain(`$path='${path}'`);
    expect(code).toContain(`'${createHash("sha256").update(SCRIPT).digest("hex")}'`);
    expect(code).toContain("$env:CODEX_NON_INTERACTIVE='1'");
    // Nothing but what every install there is given.
    expect(launch.env).toEqual(pc.started[0]!.launch.env);
    expect(launch.cwd).toBe(pc.home);
    expect(launch.args.slice(0, -1)).toEqual([
      ...["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"],
    ]);
    expect(code).not.toContain("ExecutionPolicy Bypass");
    expect(code).not.toContain("Set-ExecutionPolicy");
    // It's in the job before it reads the script, and keeps no hold on it.
    const joins = code.indexOf(`OpenJobObjectW(1,$false,'${JOB}')`);
    expect(joins).toBeGreaterThan(0);
    expect(joins).toBeLessThan(code.indexOf("$path="));
    expect(code).toContain("$k::CloseHandle($job)");
    expect(code).not.toContain("CreateJobObjectW");
    // The script's folder is on the person's PATH before it runs, in the kind that PATH has.
    const added = code.indexOf("& $write $key $read $was $ours $clawtrate.Kind");
    expect(added).toBeGreaterThan(0);
    expect(added).toBeLessThan(code.indexOf("Invoke-Expression $clawtrate.Text"));
    expect(code).not.toContain("SetEnvironmentVariable");
    expect(code).toContain("'OpenAI OpCo, LLC','Ordinal'");
    expect(code).toContain(WITHDRAWN.join("\n"));
    // Right after the check, and before the PATH is touched, it says that the check has passed.
    const passed = code.indexOf(`[IO.File]::WriteAllText('${join(folder!, "checked")}','')`);
    expect(passed).toBeGreaterThan(code.indexOf("'OpenAI OpCo, LLC','Ordinal'"));
    expect(passed).toBeLessThan(code.indexOf("OpenSubKey('Environment'"));
    // A double quote would be cut up on its way through a Windows command line, and the whole line
    // may be 32,767 characters.
    expect(code).not.toContain('"');
    expect(code.length).toBeLessThan(30_000);
    pc.there.add("codex");
    exit(OWN + 76);
    expect(await result).toEqual({ result: "installed" });
    expect(existsSync(path)).toBe(false);
  });

  it.each([
    [OWN + 77, "blocked-by-policy"],
    [OWN + 78, "cannot-start"],
    [OWN + 81, "path-unreadable"],
    [OWN + 82, "not-genuine"],
    [OWN + 83, "could-not-check"],
    [OWN + 85, "check-too-long"],
    [1, "installer-failed"],
    // What a script that ends PowerShell itself says too, and the holder never.
    [0, "installer-failed"],
  ])("#2109: PowerShell's end %i is answered with %s", async (code, reason) => {
    const pc = computer();
    // Whether the program is there doesn't matter to an end that isn't the holder's good one.
    void runs(pc).then(() => pc.there.add("codex"));
    const result = pc.install("codex");
    const started = await runs(pc);
    passes(started);
    started.exit(code);
    expect(await result).toEqual({ result: "failed", reason });
    expect(pc.left()).toEqual([]);
  });

  it.each<[string, InstallerGet]>([
    ["isn't there", async () => answer("not here", 404)],
    [
      "leads away from OpenAI",
      async (url) =>
        url.hostname === "chatgpt.com"
          ? answer("", 302, "https://example.com/install.ps1")
          : answer(SCRIPT),
    ],
    [
      "leads away from OpenAI only after OpenAI's other address",
      async (url) => {
        if (url.hostname === "chatgpt.com")
          return answer("", 302, "https://releases.openai.com/made-up/install.ps1");
        return url.hostname === "releases.openai.com"
          ? answer("", 302, "https://example.com/install.ps1")
          : answer(SCRIPT);
      },
    ],
    ["isn't text", async () => answer(new Uint8Array([0x24, 0xff, 0xfe, 0x00]))],
    ["can't be reached", () => Promise.reject(new Error("no network"))],
  ])("#2109: nothing starts when the script %s", async (_, get) => {
    const pc = computer(get);
    const started = runs(pc).then(() => "PowerShell started");
    expect(await Promise.race([pc.install("codex"), started])).toEqual({
      ...{ result: "failed", reason: "download-failed" },
    });
    expect(pc.started.map(({ launch }) => launch.command)).toEqual(FIRST);
    expect(pc.left()).toEqual([]);
  });

  it("#2109: no room for the script is said as that, not as a failed download", async () => {
    const pc = computer(async () => {
      // The disk is full from here on.
      vi.mocked(writeFile).mockRejectedValueOnce(
        Object.assign(new Error("no space left"), { code: "ENOSPC" }),
      );
      return answer(SCRIPT);
    });
    expect(await pc.install("codex")).toEqual({ result: "failed", reason: "disk-full" });
    expect(pc.started.map(({ launch }) => launch.command)).toEqual(FIRST);
    expect(pc.left()).toEqual([]);
  });

  it.each([
    ["Codex is there", OWN + 79, { result: "installed", pathLeft: true }],
    ["the installer failed", OWN + 84, { ...FAILED, reason: "installer-failed", pathLeft: true }],
  ])(
    "#2109: a PATH that couldn't be put right is a mark beside the answer where %s, and the row keeps none",
    async (_, code, answer) => {
      const pc = computer();
      const result = pc.install("codex");
      const started = await runs(pc);
      passes(started);
      pc.there.add("codex");
      started.exit(code);
      expect(await result).toEqual(answer);
      expect(JSON.stringify(pc.row("codex"))).not.toContain("pathLeft");
      expect(INSTALL_WORDS.pathLeft("Codex")).toBe(
        "Codex's installer may have changed a Windows setting (PATH), and Clawtrate couldn't put it back. If a program isn't found in a new terminal, check PATH in Windows' settings.",
      );
    },
  );

  it.each([
    ["UNKNOWN", "could-not-check"],
    ["ENOSPC", "disk-full"],
  ])("#2109: when PowerShell's start throws %s at once, the answer is %s", async (code, reason) => {
    const pc = computer();
    let starts = 0;
    pc.computer.refuses = ({ command }) =>
      command === POWERSHELL && ++starts === 2
        ? Object.assign(new Error("made up"), { code })
        : undefined;
    expect(await pc.install("codex")).toEqual({ result: "failed", reason });
    expect(pc.left()).toEqual([]);
  });

  it("#2109: the engine's close ends the fetch, and nothing starts", async () => {
    const get = vi.fn<InstallerGet>(() => new Promise(() => {}));
    const pc = computer(get);
    const result = pc.install("codex");
    await vi.waitFor(() => expect(get).toHaveBeenCalled());
    await pc.work.close();
    await result;
    expect(pc.started.map(({ launch }) => launch.command)).toEqual(FIRST);
    expect(pc.left()).toEqual([]);
  });

  it("#2109: a folder that a PATH would read as a variable gets no install, and nothing is fetched", async () => {
    const get = vi.fn<InstallerGet>();
    const env = { LOCALAPPDATA: "C:\\Users\\%Ada%\\AppData\\Local" };
    const at = { folder: join("made", "up"), windows: { powershell: "", icacls: "", env }, get };
    expect(await installCodex.prepare(at as unknown as WindowsAttempt)).toBe("cannot-start");
    expect(get).not.toHaveBeenCalled();
  });
});
