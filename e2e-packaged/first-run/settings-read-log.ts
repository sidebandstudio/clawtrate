const reason = "(?:deadline|crash|resource limit|unusable answer)";
const duration = String.raw`\d{1,9} ms`;
const retry = new RegExp(
  `^\\[setup\\] settings read: attempt (?:[12] of 3 gave no answer \\(${reason}\\) in ${duration}; reading again|[23] answered in ${duration}|[123] of 3 gave no answer \\(${reason}\\) in ${duration}; giving up)$`,
);

export function settingsReadLog(output: string): string[] {
  return output.split(/\r?\n/).filter((line) => retry.test(line));
}
