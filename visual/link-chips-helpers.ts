// A thread link's chip on the engine, as the fixture draws it: Otto's disk task, its connection made
// the engine's as its client folds it (packages/engine-client/src/fold/connection.ts).
import type { Page } from "@playwright/test";
import type {
  BridgeCommand,
  ClawtrateState,
  SentThreadLink,
  TranscriptItem,
} from "../packages/core/src/index.ts";
import { openFixture, OTTO_DISK } from "./fixture.ts";

export const TASK = "agent:otto:disk-space";
export const OPEN = `scene=main&${OTTO_DISK}&access=admin`;
/** A title too long for a chip at phone width: it gives way, and what became of it never does. */
export const LONG_TITLE = "Log cleanup on every machine in the rack before the disks fill up";

export type Fixture = {
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  getState(): ClawtrateState;
  sent: BridgeCommand[];
};

/** The fixture's connection, the engine's, `status` as given. */
export const onEngine = (page: Page, status: "connected" | "reconnecting" = "connected") =>
  page.evaluate((status) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "this Mac", status },
    }));
  }, status);

/**
 * The connection coming back, a step at a time, as the client sets it: `dropped`,
 * as a socket close leaves it, with no access until the next hello; `greeted`, that hello, before
 * the bots are read again, with no gateway identity yet; `read`, the bots read again.
 */
export const reconnect = (page: Page, step: "dropped" | "greeted" | "read") =>
  page.evaluate((step) => {
    const host = window as unknown as {
      clawtrateFixture: Fixture;
      beforeDrop?: ClawtrateState["connection"];
    };
    host.clawtrateFixture.setState((state) => {
      if (step === "dropped") {
        host.beforeDrop = state.connection;
        const connection = {
          ...state.connection,
          status: "reconnecting" as const,
          canOperate: false,
          canAnswer: false,
          canApprove: false,
          canManage: false,
        };
        return { ...state, connection };
      }
      const was = host.beforeDrop!;
      if (step === "read") {
        const connection = { ...state.connection, gatewayId: was.gatewayId };
        return { ...state, connection, discovery: { ...state.discovery, status: "ready" } };
      }
      const connection = {
        ...was,
        connectedAt: (was.connectedAt ?? 0) + 1,
        hello: was.hello + 1,
        gatewayId: null,
      };
      return { ...state, connection, discovery: { ...state.discovery, status: "loading" } };
    });
  }, step);

/**
 * A message of the person's at the end of the task, linking a thread archived since (its title
 * long) and one deleted since; with `unlinked`, a third the person unlinked from it.
 */
export async function sentWithLinks(
  page: Page,
  unlinked = false,
  sent?: SentThreadLink[],
): Promise<void> {
  await page.evaluate(
    ({ task, long, unlinked, sent }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const transcript = state.transcripts[task]!;
        const engine = state.connection.gatewayId!;
        const threads = sent ?? [
          { key: "6f1d2c3b-4a5e-4f60-8172-93a4b5c6d7e8", title: long, state: "archived" as const },
          {
            key: "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d",
            title: "Old backups",
            state: "gone" as const,
          },
          ...(unlinked
            ? [
                {
                  key: "5e4d3c2b-1a09-4f8e-9d7c-6b5a49382716",
                  title: "Seed order",
                  state: "unlinked" as const,
                },
              ]
            : []),
        ];
        const links = threads
          .map(({ key, title }) => `[${title}](clawtrate://thread/${engine}/${key})`)
          .join(" ");
        const item: TranscriptItem = {
          id: "sent-with-links",
          role: "user",
          timestamp: (transcript.items.at(-1)?.timestamp ?? 0) + 60_000,
          blocks: [{ kind: "text", text: `Check these against the disk report\n\n${links}` }],
          model: null,
          messageId: "sent-with-links",
          links: threads,
        };
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [task]: { ...transcript, items: [...transcript.items, item] },
          },
        };
      });
    },
    { task: TASK, long: LONG_TITLE, unlinked, sent },
  );
}

/** Otto's task the draft can link, listed beside the open one. */
export const BACKUP = "agent:otto:backup-check";

/**
 * The page open on the task with one chip kept in its draft, as "@" leaves one: the task's own
 * thread, another of the bot's tasks or `BACKUP`. Its key.
 */
export async function withKeptChip(
  page: Page,
  which: "own" | "other" | typeof BACKUP,
): Promise<string> {
  await openFixture(page, OPEN);
  const key = await page.evaluate(
    ({ task, which }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const state = clawtrateFixture.getState();
      const other = () => state.tasksByBot.otto!.find((each) => each.key !== task)!.key;
      const key = which === "own" ? task : which === "other" ? other() : which;
      // These chips are the engine's: a draft there is kept per engine, by its id.
      const draft = `engine:${state.connection.gatewayId}|${task}`;
      localStorage.setItem(`clawtrate.draft-tasks.${draft}`, JSON.stringify([key]));
      return key;
    },
    { task: TASK, which },
  );
  await openFixture(page, OPEN);
  return key;
}

/** The engine's line that Otto has used its runs for the day, after the task's last message. */
export const runsUsedLine = (page: Page) =>
  page.evaluate((task) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => {
      const transcript = state.transcripts[task]!;
      const line: TranscriptItem = {
        id: "runs-used",
        role: "system",
        timestamp: (transcript.items.at(-1)?.timestamp ?? 0) + 60_000,
        blocks: [
          {
            kind: "text",
            text: "Otto has used its 20 runs for today. Routines and other bots can start it again tomorrow.",
          },
        ],
        model: null,
        messageId: "runs-used",
        runsUsed: 20,
      };
      const items = [...transcript.items, line];
      return {
        ...state,
        transcripts: { ...state.transcripts, [task]: { ...transcript, items } },
      };
    });
  }, TASK);
