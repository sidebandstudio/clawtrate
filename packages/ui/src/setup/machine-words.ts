// The words of "Where your bots live": the first run's machines and adding one over SSH. A run's
// results reach the page only as these lines: each is chosen by a result's `state`, and takes
// nothing of the result's but the machine's name. `here` is this computer as the app says it:
// "this Mac", or "this PC".
import type { MachineCall, MachineResult, MachineRun } from "@clawtrate/core";

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const MACHINE_WORDS = {
  welcome: "Welcome to Clawtrate",
  lead: "Your bots work around the clock on a machine you choose, with the Claude Code or Codex you already have.",
  part: "Where your bots live",
  more: "You can add more later.",
  choose: (name: string) => `Use ${name}`,
  found: (from: readonly string[]) =>
    from.includes("ssh") && from.includes("tailscale")
      ? "Found on your Tailscale and in your SSH settings"
      : from.includes("tailscale")
        ? "Found on your Tailscale"
        : "Found in your SSH settings",
  here: (here: string) => sentence(here),
  hereLine: (here: string) => `Ready now. Bots work while ${here} is on.`,
  windows: "Clawtrate can't run bots on Windows yet.",
  another: "Another machine",
  anotherLine: "A server or computer you reach over SSH, or a setup code",
  skip: "Skip for now",
  start: "Start",
  // Add a machine.
  addTitle: "Add a machine",
  addLede: "The name you use with ssh, like homelab or you@server.example.com.",
  add: "Add",
  setupCode: "Have a setup code?",
  addFine: "Clawtrate uses your own SSH setup and keeps no keys or passwords.",
  badName: "That isn't a name ssh can use. Try one like homelab or you@server.example.com.",
  runsWindows: (name: string) => `${name} runs Windows. Clawtrate can't run bots on Windows yet.`,
} as const;

const W = MACHINE_WORDS;

/** What a stopped run says. */
export type StopWords = {
  title: string;
  /**
   * Said under Add a machine's field instead, where another name can be typed: `refused`, a name
   * ssh can't use; `said`, a machine Clawtrate can't run bots on, which isn't a wrong name.
   */
  field?: "refused" | "said";
};

/** Each call's results that let a run go on. */
const ON: Record<MachineCall, readonly string[]> = {
  reach: ["reached"],
  look: ["ready-to-install", "installed"],
  install: ["installed"],
  keepRunning: ["running", "no-session"],
  connect: ["connected"],
};
const CALLS: readonly MachineCall[] = ["reach", "look", "install", "keepRunning", "connect"];

/** The result a stopped run stopped at, when one did. */
export function stoppedAt(run: MachineRun): { call: MachineCall; result: MachineResult } | null {
  for (const call of CALLS) {
    const result = run.results[call];
    if (result !== undefined && !ON[call].includes(result.state)) return { call, result };
  }
  return null;
}

/** The desk's words for the result a run stopped at, or null for a state the desk has none for. */
export function stopWords(
  run: MachineRun,
  stop: { call: MachineCall; result: MachineResult },
): StopWords | null {
  switch (stop.result.state) {
    case "bad-name":
      return { title: W.badName, field: "refused" };
    case "windows":
      return { title: W.runsWindows(run.name), field: "said" };
    default:
      return null;
  }
}
