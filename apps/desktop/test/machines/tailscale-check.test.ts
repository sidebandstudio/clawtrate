// Tailscale SSH's check: the page read from its banner, and the main process's own check before it
// opens one. Every page here is made up.
import { describe, expect, it } from "vitest";

import type { MachinesRuntime } from "../../src/host/machines.ts";
import { answerMachineCommand, isMachineCommand } from "../../src/main/machine-commands.ts";
import { isTailscaleCheckLink, tailscaleCheck } from "../../src/main/machines/tailscale-check.ts";

const PAGE = "https://login.tailscale.com/a/0example1";
const banner = (page: string) =>
  `# Tailscale SSH requires an additional check.\n# To authenticate, visit: ${page}\n`;

/** Pages that are not a check on Tailscale's own sign-in site. */
const LOOKALIKES = [
  "https://login.tailscale.com.example.invalid/a/0example1",
  "https://evil.example.invalid/login.tailscale.com/a/0example1",
  "https://evil.example.invalid/?https://login.tailscale.com/a/0example1",
  "http://login.tailscale.com/a/0example1",
  "https://login.tailscale.com:8443/a/0example1",
  "https://login.tailscale.com:443/a/0example1",
  "https://someone@login.tailscale.com/a/0example1",
  "https://someone:secret@login.tailscale.com/a/0example1",
  "https://LOGIN.tailscale.com/a/0example1",
  "https://login.tailscale.com/admin/machines",
  "https://login.tailscale.com/a/../admin",
  "https://login.tailscale.com",
  "https://login.tailscale.com/a/",
  "https://login.tailscale.com/a/..%2fadmin",
  "https://login.tailscale.com/a/0example1?next=https://evil.example.invalid",
  "https://login.tailscale.com/a/0example1#evil",
  `https://login.tailscale.com/a/${"x".repeat(129)}`,
  "javascript:alert(1)",
  "file:///etc/passwd",
  "",
];

describe("F-716: Tailscale SSH's check banner", () => {
  it("reads the page from the banner as ssh prints it", () => {
    expect(tailscaleCheck(banner(PAGE))).toBe(PAGE);
    expect(tailscaleCheck(banner(PAGE).replaceAll("\n", "\r\n"))).toBe(PAGE);
    expect(tailscaleCheck(`Warning: a line before\n${banner(PAGE)}`)).toBe(PAGE);
    // A second banner in the same output: the newest page.
    expect(tailscaleCheck(banner("https://login.tailscale.com/a/0older") + banner(PAGE))).toBe(
      PAGE,
    );
  });

  it("reads no page that isn't a check on Tailscale's own sign-in site", () => {
    for (const page of LOOKALIKES) {
      expect(isTailscaleCheckLink(page), page).toBe(false);
      expect(tailscaleCheck(banner(page)), page).toBeNull();
    }
  });

  it("reads nothing from other output", () => {
    for (const stderr of [
      "",
      "ssh: connect to host 192.0.2.10 port 22: Operation timed out\n",
      "sam@192.0.2.10: Permission denied (publickey).\n",
      `To authenticate, visit: ${PAGE}\n`,
      `# Tailscale SSH requires an additional check.\nMore at ${PAGE}\n`,
      `# Tailscale SSH requires an additional check.\n\n# To authenticate, visit: ${PAGE}\n`,
      `# Tailscale SSH requires an additional check.\n# To authenticate, visit: ${PAGE} now\n`,
      // A link whose line hasn't ended yet, cut between two reads: not read until it has.
      banner(PAGE).slice(0, -1),
      banner(PAGE).slice(0, -6),
    ])
      expect(tailscaleCheck(stderr), stderr).toBeNull();
  });
});

describe("F-716: Verify with Tailscale", () => {
  const holding = (page: string | null) =>
    ({ closed: false, checkLink: () => page }) as unknown as MachinesRuntime;

  it("F-716: only the app's own page can retry a check on a live machine host", async () => {
    const command = { type: "machineRetryCheck", name: "studio", key: 123 } as const;
    const calls: unknown[] = [];
    const retryCheck = (name: string, key: number) => void calls.push({ name, key });
    const machines = { ...holding(null), retryCheck };
    const open = async () => void calls.push("opened");
    expect(isMachineCommand(command)).toBe(true);
    expect(isMachineCommand({ type: "retry" })).toBe(false);
    await answerMachineCommand(command, machines, () => false, open);
    await answerMachineCommand(command, null, () => true, open);
    await answerMachineCommand(command, { ...machines, closed: true }, () => true, open);
    expect(calls).toEqual([]);
    await answerMachineCommand(command, machines, () => true, open);
    expect(calls).toEqual([{ name: "studio", key: 123 }]);
  });

  it("opens the check's page only once the main process checks it again, for the app's own page", async () => {
    const opened: string[] = [];
    const open = async (page: string) => void opened.push(page);
    const verify = { type: "machineVerify" } as const;
    await answerMachineCommand(verify, holding(PAGE), () => true, open);
    await answerMachineCommand(verify, holding(PAGE), () => false, open);
    await answerMachineCommand(verify, holding(null), () => true, open);
    for (const page of LOOKALIKES)
      await answerMachineCommand(verify, holding(page), () => true, open);
    expect(opened).toEqual([PAGE]);
  });
});
