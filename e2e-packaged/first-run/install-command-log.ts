// Fixed command IDs from Installer.stepId. Keep raw log lines on the runner.
export const INSTALL_COMMAND_IDS = [
  "user-manager",
  "service-check",
  "unit-state",
  "service-start",
  "service-manager",
  "onboard",
  "status",
  "discovery",
  "service-install",
  "openclaw",
  "unpack-node",
  "unpack-openclaw",
  "node-check",
  "installer",
  "other",
] as const;

const timingLine = new RegExp(
  String.raw`^\[install\] command (${INSTALL_COMMAND_IDS.join("|")}) took (\d{1,8}) ms \(lock: (\d{1,8}) ms before, (\d{1,8}) ms after\)$`,
);

export function installCommandLog(output: string) {
  const commands: { id: string; durationMs: number; beforeMs: number; afterMs: number }[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (line === "[install] set up and answering") break;
    const match = timingLine.exec(line);
    if (match) {
      commands.push({
        id: match[1]!,
        durationMs: Number(match[2]),
        beforeMs: Number(match[3]),
        afterMs: Number(match[4]),
      });
    }
  }
  return commands;
}
