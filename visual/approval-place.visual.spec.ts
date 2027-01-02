// A bot asks to read one file, or to search one folder (#5833): the card names it, with its folder
// under the title, and Needs you leads with the same words and says where it is, at 1440 and at
// phone width, dark then light. A change of a file keeps the file's name once it is answered (#9590).
// The cards are the engine client's own fold of made-up requests
// (packages/engine-client/src/fold/cards.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Task, Transcript } from "../packages/core/src/index.ts";
import type { AgentRequest, RequestAction } from "../packages/engine/src/wire/frames.ts";
import { approvalCard } from "../packages/engine-client/src/fold/cards.ts";
import { contextFor, expect, NOW, openFixture, picture, showList, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const READ = "Read: /srv/sam/Documents/Taxes/june.pdf";
const reads = (folder: string): RequestAction => ({
  kind: "tool",
  tool: "Read",
  readScope:
    folder === "~/Desktop"
      ? { kind: "read_file", path: "/srv/sam/Desktop/june.pdf" }
      : { kind: "read_folder", path: "/srv/sam/Documents/Taxes" },
  place: { name: "june.pdf", folder, asGiven: true },
});
const SEARCHES: RequestAction = {
  kind: "tool",
  tool: "Grep",
  exact: true,
  place: { name: "Invoices", folder: "~/Documents", search: true },
};

/** Otto's task with one open card for the request. */
async function asked(
  page: Page,
  prompt: string,
  action: RequestAction,
  theme: "dark" | "light",
  over?: Pick<AgentRequest, "status" | "answer">,
) {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  const request: AgentRequest = {
    id: "approval",
    taskId: TASK,
    turnId: "turn-1",
    kind: "approval",
    prompt,
    action,
    options: [
      { id: "allow_once", label: "Allow" },
      { id: "decline", label: "Decline" },
    ],
    status: "open",
    answer: null,
    createdAt: NOW.getTime() - 50_000,
    ...over,
  };
  const card = approvalCard(request, "otto");
  await page.evaluate(
    ({ task, card }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [task]: { ...state.transcripts[task]!, approvals: [card] } as Transcript,
        },
      }));
    },
    { task: TASK, card },
  );
  return page.getByTestId("transcript").getByTestId("approval-card");
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A request to read a file, at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const theme of ["dark", "light"] as const) {
      test(`#5833: the card names the file, with its folder under it, in ${theme}`, async ({
        page,
      }) => {
        const card = await asked(page, READ, reads("~/Documents/Taxes"), theme);
        await expect(card.getByRole("heading")).toHaveText("Otto wants to read june.pdf");
        await expect(card.locator(".request-asked")).toHaveText("/srv/sam/Documents/Taxes");
        await picture(card, `approval-place-file-${theme}-${size.name}.png`);
        await expect(card.getByText(READ, { exact: true })).toBeHidden();
        await card.getByText("Details", { exact: true }).click();
        await expect(card.getByText(READ, { exact: true })).toBeVisible();
      });

      test(`#5833: the card names the folder a search is in, whole in Details, in ${theme}`, async ({
        page,
      }) => {
        const card = await asked(page, "Grep", SEARCHES, theme);
        await expect(card.getByRole("heading")).toHaveText("Otto wants to search in Invoices");
        await card.getByText("Details", { exact: true }).click();
        await expect(card.getByText("~/Documents/Invoices", { exact: true })).toBeVisible();
        await picture(card, `approval-place-search-${theme}-${size.name}.png`);
      });

      test(`#9590: a change that wasn't allowed still names its file, whole in Details, in ${theme}`, async ({
        page,
      }) => {
        const note = "/srv/sam/engine/a folder with quite a long name/bots/otto/drafts/note.txt";
        const card = await asked(
          page,
          "Change note.txt",
          { kind: "file_change", paths: [note] },
          theme,
          { status: "answered", answer: { optionId: "decline" } },
        );
        await expect(card.locator(".request-line")).toHaveText("Change note.txt");
        await picture(card, `approval-file-denied-${theme}-${size.name}.png`);
        await card.locator("summary").first().click();
        await expect(card.getByText(note, { exact: true })).toBeVisible();
      });

      test(`#5833: Needs you tells two files with one name apart, in ${theme}`, async ({
        page,
      }) => {
        await openFixture(page, "scene=main&access=admin", theme);
        await onEngine(page);
        const asks = [
          { prompt: READ, action: reads("~/Documents/Taxes") },
          { prompt: "Read: /srv/sam/Desktop/june.pdf", action: reads("~/Desktop") },
          { prompt: "Grep", action: SEARCHES },
        ].map((each, at) => ({
          ...each,
          requestId: `turn-1:${at}`,
          kind: "approval" as const,
          createdAt: at,
        }));
        await page.evaluate((asks) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state: ClawtrateState) => {
            const tasks = state.tasksByBot.otto!.map((task, at): Task => {
              const asking = asks[at];
              return asking
                ? ({ ...task, status: "waiting", waitingFor: "approval", asking } as Task)
                : task;
            });
            return { ...state, tasksByBot: { ...state.tasksByBot, otto: tasks } };
          });
        }, asks);
        await showList(page);
        const list = page.getByTestId("rail-needs-you");
        await expect(list.locator(".rail-need-decision")).toHaveText([
          "Read june.pdf",
          "Read june.pdf",
          "Search in Invoices",
        ]);
        await expect(list.locator(".rail-need-change")).toHaveText([
          "In ~/Documents/Taxes. Allowing lets Otto read it.",
          "In ~/Desktop. Allowing lets Otto read it.",
          "In ~/Documents. Allowing lets Otto search it.",
        ]);
        await picture(list, `needs-you-place-${theme}-${size.name}.png`);
      });
    }
  });
}
