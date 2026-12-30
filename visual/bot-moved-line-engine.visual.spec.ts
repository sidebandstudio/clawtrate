// What a bot's main chat says once it has moved here from another computer (#2531): one line under
// the chat that came with it, with Bot settings, dark and light, at 1440 and at phone width. The
// transcript is the engine client's fold of a made-up record
// (packages/engine-client/src/fold/transcript.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { Message, TaskLine } from "../packages/engine/src/wire/frames.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, picture, SIZES, type Theme } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const LINE: TaskLine = {
  kind: "bot-moved",
  botId: "otto",
  from: "MacBook",
  permissions: "ask",
  rules: true,
  routines: 2,
};

const message = (fields: Partial<Message> & Pick<Message, "id" | "role" | "text">): Message => ({
  taskId: TASK,
  status: "whole",
  turnId: null,
  fromBot: null,
  commandId: null,
  file: null,
  files: [],
  links: [],
  checkInId: null,
  line: null,
  reactions: [],
  createdAt: AT - 60_000,
  ordinal: 1,
  ...fields,
});

const record = (line: TaskLine): TaskRecord => ({
  sequence: 3,
  task: { botId: "otto" } as TaskRecord["task"],
  messages: [
    message({ id: "asked", role: "person", text: "How full are the disks?" }),
    message({ id: "said", role: "bot", text: "All under 60 percent.", ordinal: 2 }),
    message({ id: "line", role: "system", text: "", line, ordinal: 3, createdAt: AT }),
  ],
  turns: [],
  items: [],
  requests: [],
  earlier: false,
  live: {},
});

async function show(page: Page, theme: Theme, says = LINE) {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  await page.evaluate(
    ({ task, folded }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [task]: {
            ...state.transcripts[task]!,
            ...folded,
            sessionKey: task,
            runsOn: state.connection.computer,
          } as Transcript,
        },
      }));
    },
    { task: TASK, folded: transcriptOf(TASK, record(says), AT) },
  );
  return page.getByTestId("transcript").getByTestId("engine-line");
}

for (const theme of ["dark", "light"] as const)
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
    test.describe(`A bot that moved here from another computer, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("#2531: its chat says where it came from and how it works, and Bot settings opens its settings", async ({
        page,
      }) => {
        const line = await show(page, theme);
        await expect(line.locator("p")).toHaveText(
          "Otto moved here from MacBook, and keeps working there. It asks before changes, has rules of its own, and 2 of its routines are on.",
        );
        await line.scrollIntoViewIfNeeded();
        await picture(page, `bot-moved-line-${theme}-${size.name}.png`);
        await line.getByRole("button", { name: "Bot settings" }).click();
        await expect(page.getByTestId("bot-settings")).toContainText("Otto");
      });

      test("a bot whose agent can't ask before changes there says its runs don't start yet, and what to do", async ({
        page,
      }) => {
        const line = await show(page, theme, { ...LINE, notYet: "OpenCode" });
        const said = line.locator("p");
        await expect(said).toContainText(
          "Otto's runs don't start yet, because asking before changes doesn't work with OpenCode on Windows. Choose another agent for Otto, or give Otto full access.",
        );
        await line.scrollIntoViewIfNeeded();
        await expect(said).toBeInViewport({ ratio: 1 });
        await picture(page, `bot-moved-line-not-yet-${theme}-${size.name}.png`);
      });
    });
