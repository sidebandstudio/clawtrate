// The bot profile's sections, in the Mac's order, and the rows each holds, by test id (#3599).
// Notifications and Routines are one row that carries the section's name, so that row is the
// section's mark; every other section's mark is its header.
import {
  BOT_SETTINGS_SECTIONS,
  MORE_GROUP,
} from "../../../packages/ui/src/bots/settings-sections.ts";

const [INSTRUCTIONS, MEMORY, PERMISSIONS, MODEL, NOTIFICATIONS, ROUTINES] = BOT_SETTINGS_SECTIONS;
const header = (name: string) => `profile-section-${name}`;

export const PROFILE_SECTIONS: readonly { name: string; mark: string; rows: readonly string[] }[] =
  [
    {
      name: INSTRUCTIONS,
      mark: header(INSTRUCTIONS),
      rows: ["bot-job", "profile-AGENTS.md", "profile-SOUL.md"],
    },
    { name: MEMORY, mark: header(MEMORY), rows: ["profile-memories", "bot-uses-profile"] },
    { name: PERMISSIONS, mark: header(PERMISSIONS), rows: ["bot-ask-first", "profile-rules"] },
    { name: MODEL, mark: header(MODEL), rows: ["profile-model-value", "profile-effort"] },
    { name: NOTIFICATIONS, mark: "bot-notifications", rows: [] },
    { name: ROUTINES, mark: "profile-routines", rows: [] },
    { name: MORE_GROUP, mark: header(MORE_GROUP), rows: ["bot-messages"] },
    // Delete bot is a section of its own, after More.
    { name: "Delete bot", mark: "profile-delete", rows: [] },
  ];

export const PROFILE_SECTION_IDS = PROFILE_SECTIONS.flatMap(({ mark, rows }) => [mark, ...rows]);

/**
 * What is wrong with the profile's marks and rows on one screen, top to bottom: a row shown twice,
 * or a mark or row above one that comes before it.
 */
export function sectionOrderProblems(at: ReadonlyMap<string, readonly { y1: number }[]>): string[] {
  const problems: string[] = [];
  const shown: { id: string; y: number; place: number }[] = [];
  PROFILE_SECTIONS.forEach(({ mark, rows }, index) => {
    for (const [id, place] of [
      [mark, index * 2] as const,
      ...rows.map((row) => [row, index * 2 + 1] as const),
    ]) {
      // One element can be read twice at one height; twice means at two.
      const heights = new Set((at.get(id) ?? []).map((box) => box.y1));
      if (heights.size > 1) problems.push(`${id} is on screen ${heights.size} times`);
      const y = Math.min(...heights);
      if (heights.size) shown.push({ id, y, place });
    }
  });
  shown.sort((a, b) => a.y - b.y);
  for (let i = 1; i < shown.length; i++)
    if (shown[i]!.place < shown[i - 1]!.place)
      problems.push(`${shown[i]!.id} is below ${shown[i - 1]!.id}`);
  return problems;
}
