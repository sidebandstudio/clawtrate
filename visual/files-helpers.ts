// Shared by the Files tab's visual and behaviour checks.
import { expect, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState, TaskFileList } from "../packages/core/src/index.ts";
import { OTTO_DISK } from "./fixture.ts";

/** Otto's disk task with the Work pane open on Files. */
export const FILES = `scene=main&${OTTO_DISK}&panel=open&tab=files`;

/** The Files tab's panel. */
export const filesPanel = (page: Page) => page.locator("#work-tabpanel-files");

/** A row of the task's list, by its file name. */
export const row = (page: Page, name: string) =>
  filesPanel(page).locator(".file-row", { hasText: name }).first();

/** Open a row of the task's list by its file name. */
export async function openRow(page: Page, name: string) {
  await row(page, name).click();
  await expect(page.getByTestId("file-reader")).toBeVisible();
}

/**
 * As on the engine, with report.md in the task's list: Otto changed it on Studio, another computer
 * he works on, which says whether it can send files. `now`: he works at home again (`back`), or
 * Studio is no longer known (`unknown`). `alsoAtHome`: a file of the same name is in his workspace.
 */
export async function changedOnStudio(
  page: Page,
  sendsFiles: boolean,
  { now, alsoAtHome = false }: { now?: "back" | "unknown"; alsoAtHome?: boolean } = {},
) {
  const given = { sendsFiles, now, alsoAtHome };
  await page.evaluate(({ sendsFiles, now, alsoAtHome }) => {
    type Fixture = {
      setState(change: (state: ClawtrateState) => ClawtrateState): void;
      invoke(command: BridgeCommand): Promise<unknown>;
    };
    const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command) => {
      const answer = await invoke(command);
      if (command.type !== "listTaskFiles") return answer;
      const list = answer as TaskFileList;
      const report = {
        ...{ path: "report.md", workspacePath: null, name: "report.md", kind: "modified" as const },
        ...{ missing: false, size: null, updatedAt: Date.now(), worksOn: "m-studio" },
      };
      const { worksOn: _, ...home } = { ...report, workspacePath: "report.md", size: 5 };
      return { ...list, files: [report, ...(alsoAtHome ? [home] : []), ...list.files] };
    };
    const studio = { id: "m-studio", name: "Studio", connected: true, lastSeenAt: Date.now() };
    fixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "this Mac" },
      workMachines: now === "unknown" ? [] : [{ ...studio, sendsFiles }],
      bots: state.bots.map((bot) =>
        bot.id === "otto" && now !== "back" ? { ...bot, worksOn: studio.id } : bot,
      ),
    }));
  }, given);
  await page.getByRole("button", { name: "Refresh the file list" }).click();
  await expect(row(page, "report.md")).toBeVisible();
}

/** The task's list has loaded. */
export const listed = (page: Page) =>
  expect(filesPanel(page).getByRole("heading", { name: "Changed" })).toBeVisible();
