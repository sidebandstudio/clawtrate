// The linux-package jobs in ci.yml run on a pull request only when it changes a file the Debian
// packages are built from or checked with: one of the plan's LINUX_PACKAGE_PATHS
// (.github/scripts/ci-plan.ts). This checks that list against what `pnpm package:linux` reaches,
// and checks the jobs' steps. Both packages are built on x64 and read back by
// packaging/deb-check.ts. Each is then installed on its own architecture: in plain Ubuntu and
// Debian containers, and on a runner where AppArmor restricts unprivileged user namespaces. There
// the app starts with every page in Chromium's sandbox, and a purge leaves nothing behind.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LINUX_PACKAGE_PATHS } from "../.github/scripts/ci-plan.ts";
import { reached, ROOT, tracked } from "./ci-gate.ts";

const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

type Step = { name?: string; run?: string; uses?: string; with?: Record<string, unknown> };
type Job = {
  needs?: string | string[];
  if?: string;
  "runs-on"?: string;
  strategy?: { matrix: { include: Record<string, string>[] } };
  env?: Record<string, string>;
  steps: Step[];
};
const workflow = yaml.load(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};
const covered = new Set(tracked(...LINUX_PACKAGE_PATHS.map((path) => `:(glob)${path}`)));

const SCRIPTS = "apps/desktop/packaging/linux";
const script = (name: string) => readFileSync(join(ROOT, SCRIPTS, name), "utf8");
const scripts = (file: string) =>
  (JSON.parse(readFileSync(join(ROOT, file), "utf8")) as { scripts: Record<string, string> })
    .scripts;

describe("the linux-package jobs' gate", () => {
  it("#6985: builds both Debian packages on x64 and reads each back, when the changes job says so", () => {
    const job = workflow.jobs["linux-package"]!;
    expect(job.needs).toBe("changes");
    expect(job.if).toBe("needs.changes.outputs.linux-package == 'true'");
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    expect(scripts("package.json")["package:linux"]).toBe(
      "pnpm --filter @clawtrate/desktop package:linux",
    );
    expect(scripts("apps/desktop/package.json")["package:linux"]).toBe(
      "node packaging/bundle.ts && node packaging/build.ts linux",
    );
    // The build reads each package back and fails on any problem with it.
    const build = readFileSync(join(ROOT, "apps/desktop/packaging/build.ts"), "utf8");
    expect(build).toContain(
      "const problems = checkDeb(readFileSync(join(output.path, name)), arch);",
    );
    expect(build).toContain("if (problems.length) process.exitCode = 1;");
    expect(job.steps.map((step) => step.run)).toContain("pnpm package:linux");
    const upload = job.steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
    expect(upload?.with).toMatchObject({
      name: "linux-packages",
      path: "apps/desktop/dist/clawtrate_*.deb",
      "if-no-files-found": "error",
    });
    expect(workflow.jobs.check!.needs).toEqual(
      expect.arrayContaining(["linux-package", "linux-package-install"]),
    );
  });

  it("#6985: installs each package on its own architecture, in plain containers and then where AppArmor restricts user namespaces", () => {
    const job = workflow.jobs["linux-package-install"]!;
    expect(job.needs).toEqual(["changes", "linux-package"]);
    expect(job.if).toBe("needs.changes.outputs.linux-package == 'true'");
    expect(job["runs-on"]).toBe("${{ matrix.runner }}");
    expect(job.env!.TARGET).toBe("${{ matrix.target }}");
    expect(job.strategy!.matrix.include).toEqual([
      { target: "amd64", runner: "ubuntu-24.04" },
      { target: "arm64", runner: "ubuntu-24.04-arm" },
    ]);
    const download = job.steps.find((step) => step.uses?.startsWith("actions/download-artifact@"));
    expect(download?.with).toMatchObject({ name: "linux-packages", path: "debs" });

    const runs = job.steps.map((step) => step.run ?? "");
    const at = (text: string) => runs.findIndex((run) => run.includes(text));
    const containers = at('/checks/container-check.sh "/debs/$deb"');
    expect(containers).toBeGreaterThan(-1);
    expect(runs[containers]).toContain('deb=$(basename debs/clawtrate_*_"$TARGET".deb)');
    expect(runs[containers]).toContain("for image in ubuntu:22.04 ubuntu:24.04 debian:12; do");
    // On the runner: the restriction turned on before the package goes in, and its profile loaded.
    const runner = at("sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=1");
    expect(runner).toBeGreaterThan(containers);
    const install = runs[runner]!;
    expect(install.indexOf("sysctl -w")).toBeLessThan(install.indexOf('"./$deb"'));
    expect(install).toContain(`sudo ${SCRIPTS}/installed-check.sh --apparmor`);
    // Started as the runner's own user, then purged.
    const start = at(`${SCRIPTS}/start-check.sh --apparmor`);
    expect(start).toBeGreaterThan(runner);
    expect(runs[start]).not.toContain("sudo");
    // Links opened with xdg-open through the menu entry, with xdg-open there to open them.
    expect(install).toContain("xdg-utils python3");
    const links = at(`${SCRIPTS}/link-check.sh`);
    expect(links).toBeGreaterThan(start);
    expect(runs[links]).not.toContain("sudo");
    const purge = at("sudo apt-get purge -y -qq clawtrate");
    expect(purge).toBeGreaterThan(links);
    expect(runs[purge]).toContain(`sudo ${SCRIPTS}/removed-check.sh`);
    expect(JSON.stringify(job)).not.toContain("no-sandbox");
  });

  it("#6985: a container upgrades from an earlier package given with --from, or else reinstalls the same one, then purges it", () => {
    const steps = script("container-check.sh")
      .split("\n")
      .filter((line) => /^\s*(apt-get (install|purge)|"\$here\/|runuser )/.test(line))
      .map((line) => line.trim());
    expect(steps).toEqual([
      'apt-get install -y -qq --no-install-recommends "$from" > /dev/null',
      '"$here/installed-check.sh"',
      'apt-get install -y -qq --no-install-recommends "$deb" > /dev/null',
      '"$here/installed-check.sh"',
      '"$here/upgraded-check.sh" "$from" "$deb"',
      'apt-get install -y -qq --no-install-recommends "$deb" > /dev/null',
      '"$here/installed-check.sh"',
      'apt-get install -y -qq --no-install-recommends --reinstall "$deb" > /dev/null',
      '"$here/installed-check.sh"',
      "apt-get install -y -qq --no-install-recommends xvfb xauth x11-utils dbus desktop-file-utils \\",
      'runuser -u clawtrate-check -- "$here/start-check.sh"',
      'runuser -u clawtrate-check -- "$here/link-check.sh"',
      "apt-get purge -y -qq clawtrate > /dev/null",
      '"$here/removed-check.sh"',
    ]);
  });

  it("#6985: after an upgrade the later version is installed and no path only the earlier version had is left", () => {
    const upgraded = script("upgraded-check.sh");
    expect(upgraded).toContain('dpkg --compare-versions "$new" gt "$old"');
    expect(upgraded).toContain("dpkg-query -W -f='${Version}' clawtrate");
    expect(upgraded).toContain('gone=$(comm -23 <(paths "$from") <(paths "$to"))');
    expect(upgraded).toContain('if [ -e "$path" ] || [ -L "$path" ]; then fail');
  });

  it("#6985: the start check runs the menu entry's own command, never as root", () => {
    const start = script("start-check.sh");
    expect(start).toContain(`command=$(sed -n 's/^Exec=//p' "$entry")`);
    expect(start).toContain('"${argv[@]}" > "$log" 2>&1 &');
    expect(start).toContain('if [ "$(id -u)" = 0 ]; then');
    // A process of the app's is stopped by its id alone.
    expect(start).not.toMatch(/\b(pkill|killall)\b/);
  });

  it("#6985: the link check opens clawtrate links with xdg-open through the menu entry, closed and open, never as root", () => {
    const links = script("link-check.sh");
    expect(links).toContain('if [ "$(id -u)" = 0 ]; then');
    expect(links).toContain(`command=$(sed -n 's/^Exec=//p' "$entry")`);
    // Closed: the link reaches a new app after `--`. Open: the app's page gets its values.
    expect(links).toContain('xdg-open "$closed"');
    expect(links).toContain('[ "$given" = "$program -- $closed" ]');
    expect(links).toContain('xdg-open "$open"');
    expect(links).toContain('[ "$heard" = "$wanted" ]');
    expect(links).not.toMatch(/\b(pkill|killall)\b/);
    expect(links).not.toContain("no-sandbox");
  });

  it("#6985: lists every file the build reaches outside packages/", () => {
    const entries = [
      "apps/desktop/packaging/bundle.ts",
      "apps/desktop/packaging/build.ts",
      "apps/desktop/packaging/deb-check.ts",
    ];
    const missing = [...reached(entries)].filter((file) => !covered.has(file));
    expect(missing, "files pnpm package:linux uses that LINUX_PACKAGE_PATHS leaves out").toEqual(
      [],
    );
  });

  it("#6985: lists the scripts the install job runs, the workflow and the files it installs from", () => {
    for (const file of [
      ...tracked(`${SCRIPTS}/*`),
      ".github/workflows/ci.yml",
      "package.json",
      "pnpm-lock.yaml",
      "apps/desktop/package.json",
    ])
      expect(covered.has(file), file).toBe(true);
  });

  it("#6985: lists no path that matches nothing", () => {
    for (const path of LINUX_PACKAGE_PATHS)
      expect(tracked(`:(glob)${path}`).length, `${path} matches a file`).toBeGreaterThan(0);
  });
});
