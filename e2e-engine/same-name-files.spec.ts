// Two files of one name and size on the engine (#6484): the one taken off never reaches the bot, the
// other does byte for byte, also after a look at another task, and an earlier message keeps its own.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { solidPng } from "../packages/core/test/sent-attachments-rows.ts";
import { botsRoot } from "./bot-folder.ts";
import { storedBytes } from "./files-seed.ts";
import { seedBot } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

/** What the agent was given, by name: the engine's copies for the tasks' turns. */
function given(name: string): string[] {
  const root = join(dirname(botsRoot()), "task-files");
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(`/${name}`))
    .map((path) => readFileSync(join(root, path)).toString("base64"));
}
const chips = (page: Page) => page.locator(".composer .attachments .chip");
/** One pick for each file, as two folders take, each on the host before the next. */
async function add(page: Page, name: string, mimeType: string, buffers: Buffer[]) {
  for (const buffer of buffers) {
    const before = await chips(page).count();
    await page.locator('.composer input[type="file"]').setInputFiles({ name, mimeType, buffer });
    await expect(chips(page)).toHaveCount(before + 1);
    await expect(page.locator(".composer .chip[aria-busy=true]")).toHaveCount(0);
  }
}
const openBot = (page: Page, name: string) =>
  page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
const remove = (page: Page, start: string) =>
  page.locator(".composer").getByRole("button", { name: new RegExp(`^Remove ${start}`) });

test("#6484: of two files of one name and size, and two pictures, the bot gets the ones left in the box, and the message before keeps its own", async ({
  page,
}) => {
  const [east, west] = [Buffer.from("East gate open."), Buffer.from("West gate shut.")];
  const old = [Buffer.from("North gate one."), Buffer.from("South gate two.")];
  const [red, blue] = [
    Buffer.from(solidPng(48, 48, [200, 60, 50])),
    Buffer.from(solidPng(48, 48, [50, 90, 200])),
  ];
  const base64 = (each: Buffer) => each.toString("base64");
  await seedBot(URL, "Pimpernel");
  await seedBot(URL, "Saxifrage");
  await page.goto(URL);
  await openBot(page, "Pimpernel");
  const field = page.getByTestId("composer-input");
  const mine = (words: string) =>
    page
      .getByTestId("transcript")
      .locator('[data-testid="transcript-turn"][data-role="user"]')
      .filter({ hasText: words });

  await add(page, "map.txt", "text/plain", old);
  await field.fill("The old maps");
  await field.press("Enter");
  await expect(mine("The old maps").getByTestId("sent-file")).toHaveCount(2);
  await expect.poll(() => given("map.txt").toSorted()).toEqual(old.map(base64).toSorted());

  await add(page, "map.txt", "text/plain", [east, west]);
  await add(page, "gate.png", "image/png", [red, blue]);
  await add(page, "empty.txt", "text/plain", [Buffer.alloc(0)]);
  await field.fill("The new map");
  const box = [/^map\.txt1 of 2.*15 B$/, /^map\.txt2 of 2.*15 B$/, /1 of 2/, /2 of 2/];
  await expect(chips(page)).toHaveText([...box, "empty.txt0 B"]);
  // Another bot's chat has none of them, and they are back in their order with this one.
  await openBot(page, "Saxifrage");
  await expect(chips(page)).toHaveCount(0);
  await openBot(page, "Pimpernel");
  await expect(chips(page)).toHaveText([...box, "empty.txt0 B"]);

  await remove(page, "map\\.txt, 1 of 2").press("Enter");
  await expect(field).toBeFocused();
  await remove(page, "gate\\.png, 2 of 2").press("Enter");
  await expect(chips(page)).toHaveText(["map.txt15 B", "gate.png 7 KB", "empty.txt0 B"]);
  await expect(mine("The old maps").getByTestId("sent-file")).toHaveCount(2);

  await field.press("Enter");
  await expect(mine("The new map").getByTestId("sent-file")).toHaveCount(2);
  await expect
    .poll(() => given("map.txt").toSorted())
    .toEqual([...old, west].map(base64).toSorted());
  await expect.poll(() => given("gate.png")).toEqual([base64(red)]);
  await expect.poll(() => given("empty.txt")).toEqual([""]);
  // What was taken off never reached the engine.
  expect([storedBytes(east), storedBytes(blue)]).toEqual([null, null]);
  await expect(mine("The old maps").getByTestId("sent-file")).toHaveCount(2);
});
