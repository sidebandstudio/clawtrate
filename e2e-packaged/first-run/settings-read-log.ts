const reason = "(?:deadline|crash|resource limit|unusable answer)";
const duration = String.raw`\d{1,9} ms`;
const retry = new RegExp(
  `^\\[setup\\] settings read: attempt (?:[12] of 3 gave no answer \\(${reason}\\) in ${duration}; reading again|[23] answered in ${duration}|[123] of 3 gave no answer \\(${reason}\\) in ${duration}; giving up)$`,
);

export function isSettingsReadLine(line: string): boolean {
  return retry.test(line);
}

export function settingsReadLog(output: string): string[] {
  return output.split(/\r?\n/).filter(isSettingsReadLine);
}

/** How many of each record. An answer after a re-read is a recovery, not a failure. */
export function settingsReadCounts(lines: readonly string[]) {
  return {
    readingAgain: lines.filter((line) => line.endsWith("; reading again")).length,
    answered: lines.filter((line) => / answered in /.test(line)).length,
    givingUp: lines.filter((line) => line.endsWith("; giving up")).length,
  };
}

// A throwaway line: it makes the first-run check start on this pull request.
