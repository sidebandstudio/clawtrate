// The app tells some of the engine's refusals apart by their words (#7269). Where it has a copy of
// the sentence, no type holds the two together: here each copy is read from the app's source and the
// sentence from the engine's, so a word changed on one side alone fails with both.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { checkAskFirst } from "../packages/agents/src/rules.ts";
import { NAMES_A_TOOL } from "../packages/engine-client/src/commands/bots.ts";
import { askRefused } from "../packages/engine/src/bots/can-ask.ts";
import * as reviewed from "../packages/ui/src/bots/reviewed-start.ts";
import { folderNotice } from "../packages/ui/src/live.ts";
import { FOLDER_UNCHECKED } from "../packages/engine/src/bots/work.ts";
import { REVIEW_AGAIN } from "../packages/engine/src/wire/frames.ts";

const repo = join(import.meta.dirname, "..");
const UI = "packages/ui/src";
const CLIENT = "packages/engine-client/src/commands";
const HOST = "apps/desktop/src";
const ENGINE = "packages/engine/src";

/** A sentence in a file: the constant that holds it, or a pattern whose first group is it. */
type At = readonly [file: string, where: string | RegExp];

/** The sentence as the source has it, each value put into it as "…"; undefined when it isn't there. */
function sentenceAt([file, where]: At): string | undefined {
  const source = readFileSync(join(repo, file), "utf8");
  const found =
    typeof where === "string"
      ? new RegExp(`const ${where}(?:: [^=]+)? =\\s*(?:\\{ refused: )?(["\`])(.+?)\\1`).exec(
          source,
        )?.[2]
      : where.exec(source)?.[1];
  return found?.replace(/\$\{[^}]+\}/g, "…");
}

const refusedBy = (answer: string[] | { refused: string }) =>
  "refused" in answer ? answer.refused : undefined;

const GONE: At = [`${ENGINE}/checkins/commands.ts`, "GONE"];
const CHANGED: At = [`${ENGINE}/checkins/commands.ts`, "CHANGED"];
const IMPORTS = `${ENGINE}/import/record.ts`;
const UPLOADS = `${ENGINE}/tools/uploads.ts`;

/** Each copy that decides something, and where the engine says it. */
const COPIES: ReadonlyArray<readonly [copy: At, engine: At]> = [
  [
    [`${CLIENT}/tasks.ts`, "NOT_WAITING"],
    [`${ENGINE}/turns/commands.ts`, "NOT_WAITING"],
  ],
  [
    ["packages/core/src/bot-names.ts", /undefined \? null : `([^`]+)`/],
    [`${ENGINE}/bots/record.ts`, /const nameTaken = [^`]+`([^`]+)`/],
  ],
  [[`${CLIENT}/routines.ts`, "GONE"], GONE],
  [[`${CLIENT}/routines.ts`, "CHANGED"], CHANGED],
  [
    [`${CLIENT}/routines.ts`, "NOT_KEPT"],
    [`${ENGINE}/checkins/commands.ts`, "NOT_KEPT"],
  ],
  [
    [`${CLIENT}/files.ts`, /error\.reason === `([^`]+)`/],
    [UPLOADS, /MAX_SENT_FILE_BYTES\) \{\s*return \{ refused: `([^`]+)`/],
  ],
  [
    [`${CLIENT}/files.ts`, /error\.reason === "([^"]+)"/],
    [UPLOADS, "NOT_OPEN"],
  ],
  [[`${UI}/routines/refusals.ts`, "CHANGED_SINCE"], CHANGED],
  [[`${UI}/brief/proposals.ts`, "CHANGED_SINCE"], CHANGED],
  [
    [`${UI}/brief/proposals.ts`, "CHAT_HAS_BRIEF"],
    [`${ENGINE}/checkins/commands.ts`, "CHAT_HAS_BRIEF"],
  ],
  [[`${UI}/brief/Repeat.tsx`, /result\.error === "([^"]+)"/], GONE],
  [
    [`${UI}/import/run.ts`, "ENGINE_CANT_REVIEW"],
    [IMPORTS, /Object\.hasOwn\(agent, bot\)\)\)\s*\) \{\s*return \{ refused: "([^"]+)"/],
  ],
  [
    [`${UI}/import/run.ts`, "ENGINE_CHOSEN_REFUSED"],
    [IMPORTS, "CHOSEN_REFUSED"],
  ],
  [
    [`${UI}/import/run.ts`, "ENGINE_CHOSEN_LINK"],
    [IMPORTS, "CHOSEN_LINK"],
  ],
  [
    [`${UI}/import/run.ts`, "ENGINE_CHOSEN_MISSING"],
    [IMPORTS, "CHOSEN_MISSING"],
  ],
  [
    [`${UI}/bots/runs-on-words.ts`, "ENGINE_NAME_IN_USE"],
    [`${ENGINE}/subscriptions/record.ts`, "NAME_IN_USE"],
  ],
  [
    [`${UI}/connections/task-words.ts`, "MOVED_ON"],
    [
      `${ENGINE}/connections/record.ts`,
      /grantCurrent\(connectionId, botId, reviewed\)\)\s*return \{ refused: "([^"]+)"/,
    ],
  ],
  [
    [`${UI}/settings/usage-chart.ts`, "USAGE_REFUSED"],
    [`${ENGINE}/devices/roles.ts`, "USAGE_REFUSED"],
  ],
  [
    [`${UI}/settings/people-words.ts`, /\bnameTaken: "([^"]+)"/],
    [`${ENGINE}/devices/people.ts`, "NAME_TAKEN"],
  ],
  [
    [`${UI}/apps/AppPage.tsx`, /failure\.message\.endsWith\("([^"]+)"\)/],
    [`${ENGINE}/apps/apps.ts`, "APP_VERSION_NOT_PROPOSED"],
  ],
  [
    [`${UI}/appearance/designer/session.ts`, "STOPPED"],
    [`${ENGINE}/tasks/asking.ts`, "ASK_STOPPED"],
  ],
  [
    [`${CLIENT}/paired-devices.ts`, /"([^"]+)": "name",/],
    [
      `${ENGINE}/devices/devices.ts`,
      /isDeviceName\(payload\.name\)\) return \{ refused: "([^"]+)"/,
    ],
  ],
  [
    [`${CLIENT}/paired-devices.ts`, "NOT_ALLOWED"],
    [`${ENGINE}/devices/roles.ts`, /BARE\.has\(kind\) \? "([^"]+)"/],
  ],
  // Said by the app's own client and main process, and copied by the page.
  [
    [`${UI}/memory/memory-edits.ts`, "FILE_CHANGED"],
    [`${CLIENT}/bots.ts`, "CHANGED_SINCE_READ"],
  ],
  [
    [`${UI}/notify.ts`, /const limit = "([^"]+)"/],
    [`${HOST}/main/notifications.ts`, /throw new Error\("(Too many bots[^"]+)"\)/],
  ],
];

it.each(COPIES.map(([copy, engine]) => ({ file: copy[0], copy, engine })))(
  "#7269: $file knows a refusal by the words it is given in",
  ({ copy, engine }) => {
    const theirs = sentenceAt(engine);
    expect(theirs, `${String(engine[1])} in ${engine[0]}`).toBeDefined();
    expect(sentenceAt(copy), `${copy[0]} against ${engine[0]}`).toBe(theirs);
  },
);

it("#7269: a refusal that names a tool to ask about first is known, and no other one is", () => {
  const named = ["mcp__clawtrate__start_t3_thread", "mcp__garden__read"];
  const refusals = [
    askRefused("Pip", "codex", named, { without: ["start_t3_thread"], connected: true }),
    askRefused("Pip", "codex", named, { connected: false }),
    askRefused("Pip", "codex", named, { connected: "needs-update" }),
    refusedBy(checkAskFirst(["garden"])),
  ];
  for (const refused of refusals) expect(refused, String(refused)).toMatch(NAMES_A_TOOL);
  for (const other of [refusedBy(checkAskFirst("garden")), REVIEW_AGAIN, "This was read before."])
    expect(other).not.toMatch(NAMES_A_TOOL);
});

it("#7269: a refused name for a person is shown under its field", () => {
  const field = sentenceAt([`${UI}/settings/PeopleSheets.tsx`, /reason\.startsWith\("([^"]+)"\)/]);
  const refused = sentenceAt([`${ENGINE}/devices/people.ts`, "NOT_A_NAME"]);
  expect(field).toBeDefined();
  expect(refused?.startsWith(field!), `PeopleSheets.tsx against "${refused}"`).toBe(true);
});

it("#7269: a changed choice, and a folder that is back, are known by the engine's own words", () => {
  expect(reviewed.REVIEW_AGAIN).toBe(REVIEW_AGAIN);
  const missing = { title: "Pip's folder is missing.", reason: "Put it back." };
  const back = folderNotice(missing, FOLDER_UNCHECKED);
  expect(back.error, `live.ts against "${FOLDER_UNCHECKED}"`).toBeNull();
  expect(`${back.title} ${back.reason}`).toBe(FOLDER_UNCHECKED);
});
