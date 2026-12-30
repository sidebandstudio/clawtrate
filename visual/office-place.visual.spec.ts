// A Word file handed over in chat. The fixture answers only this file's read.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, TranscriptItem } from "../packages/core/src/index.ts";
import { contextFor, openFixture, OTTO_DISK, pressFileRow } from "./fixture.ts";
import { onEngine, TASK, type Fixture } from "./link-chips-helpers.ts";
import { MANIFEST, NAME, readNightTransfer, WINDOWS } from "./office-place.ts";

async function handOver(page: Page) {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&access=write`);
  await onEngine(page);
  await page.evaluate(
    ({ task, name, data }) => {
      type Host = Fixture & { invoke(command: BridgeCommand): Promise<unknown> };
      const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Host };
      const artifactId = "artifact_managed_media_0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9";
      const mimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      const sizeBytes = atob(data).length;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) =>
        command.type === "readChatFile" && command.artifactId === artifactId
          ? {
              status: "content",
              mimeType,
              bytes: sizeBytes,
              transfer: { id: null, chunks: 1, data },
            }
          : invoke(command);
      fixture.setState((state) => {
        const transcript = state.transcripts[task]!;
        const sentAt = (transcript.items.at(-1)?.timestamp ?? 0) + 60_000;
        const messageId = "depot-manifest";
        const item: TranscriptItem = {
          id: messageId,
          role: "assistant",
          timestamp: sentAt,
          model: null,
          messageId,
          blocks: [{ kind: "text", text: "Here is the manifest.", messageId }],
          files: [{ artifactId, name, mimeType, sizeBytes, sentAt, messageId }],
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
    { task: TASK, name: NAME, data: Buffer.from(MANIFEST).toString("base64") },
  );
}

for (const size of WINDOWS)
  test.describe(`Word from chat at ${size.width}`, () => {
    test.use({ ...contextFor(size), reducedMotion: "reduce" });

    test("#6508: Night transfer and its ticket stay in view when enlarged and focus returns to the opener", async ({
      page,
    }) => {
      await handOver(page);
      const row = page
        .getByTestId("bot-file")
        .filter({ has: page.getByText(NAME, { exact: true }) });
      await pressFileRow(page, row.locator(".bot-file-open"));
      await readNightTransfer(page.getByTestId("artifact-reader"), size);
    });
  });
