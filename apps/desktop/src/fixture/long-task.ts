// Otto's disk task with hundreds of messages (`?long=400`), for how a long transcript opens, scrolls
// and is searched (#3090). Its messages mix the Markdown a bot writes, each with its number once,
// as `(note-<n>)`, for Find and search to reach.
import type { Transcript, TranscriptItem } from "@clawtrate/core";
import { OPEN_TASK } from "./data.ts";

const MINUTE = 60_000;

const REPLIES = [
  (note: string) =>
    `### Check\n\nThe certificate for **media.local** is fine for *another month*. I read \`/etc/ssl/media.pem\` and wrote ${note} to the log.`,
  (note: string) =>
    `Here is what I found ${note}:\n\n1. The renewal job ran at 03:00.\n2. It took **12 seconds**.\n3. The next run is tomorrow.\n\nSee [the renewal guide](https://example.org/renew) for the steps.`,
  (note: string) =>
    `The job's output ${note}:\n\n\`\`\`\ncertbot renew --quiet\nCongratulations, all renewals succeeded.\n\`\`\`\n\nNothing else to do.`,
  (note: string) =>
    `| Host | Expires | State |\n| --- | --- | --- |\n| media.local | in 31 days | fine |\n| backup.local | in 4 days | renew |\n\nI will renew \`backup.local\` tonight ${note}.`,
];

export function withLongTask(
  transcripts: Record<string, Transcript>,
  now: number,
  count: number,
): Record<string, Transcript> {
  const start = now - count * 2 * MINUTE;
  const items: TranscriptItem[] = Array.from({ length: count }, (_, index) => {
    const note = `(note-${index + 1})`;
    const user = index % 2 === 0;
    return {
      id: `long-${index + 1}`,
      role: user ? "user" : "assistant",
      timestamp: start + index * 2 * MINUTE,
      blocks: [
        {
          kind: "text",
          text: user ? `Is the certificate still good? ${note}` : REPLIES[(index >> 1) % 4]!(note),
        },
      ],
      model: user ? null : "scripted/dev-1",
    };
  });
  return { ...transcripts, [OPEN_TASK]: { ...transcripts[OPEN_TASK]!, items } };
}
