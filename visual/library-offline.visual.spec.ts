// A task's Library opened while Clawtrate isn't connected, before its list was ever read (#6606), on
// a wide window and a phone, and the list once it connects. The words are checked here, so the
// pictures need no text record.
import { test } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  pictureOnly,
  settle,
  SIZES,
} from "./fixture.ts";
import { filesPanel, listed } from "./files-helpers.ts";

const OFFLINE = `scene=offline&${OTTO_DISK}&panel=open&tab=files&files=loaded`;

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone))
  test.describe(size.name, () => {
    test.use(contextFor(size, "dark"));

    test("#6606: opened while Clawtrate isn't connected, the Library says its files aren't available, and lists them once it connects", async ({
      page,
    }) => {
      await openFixture(page, OFFLINE, "dark");
      const away = page.getByTestId("files-away");
      await expect(away).toContainText("Files aren't available right now");
      await expect(filesPanel(page).getByRole("heading", { name: "No files yet" })).toHaveCount(0);
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`library-offline-dark-${size.name}.png`);

      await page.evaluate(() => {
        type Fixture = { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, status: "connected", error: null },
        }));
      });
      await listed(page);
      await expect(away).toHaveCount(0);
    });
  });
