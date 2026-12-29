// Export and import on the engine (docs/parity.md F-049, F-265): a bot exported from its settings
// as the browser's download, the file read back; then that file imported on a second engine of
// this check's own, after its review, each setting read back from that engine's `bot.json` and
// the bot's own files there.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import {
  choiceFromPicture,
  MAX_BOT_FILE_BYTES,
  pictureWithChoice,
  type AvatarChoice,
  type BotReferences,
  type BridgeClientMessage,
  type BridgeCommand,
  type BridgeServerMessage,
} from "../packages/core/src/index.ts";
import { botFile, botNamed, botsRoot, keptBot, pictureBytes } from "./bot-folder.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";
import { PNG, seedBot, seedCommand, seedFullBot } from "./seed.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;
const AGENTS = "# Vetch\n\nKeep the garden notes short.\n";
const JOB = "Keeps the garden notes and says when to water.";

const bytesOf = (url: string) => Buffer.from(url.split(",")[1]!, "base64");
const urlOf = (png: Buffer) => `data:image/png;base64,${png.toString("base64")}`;

/** A PNG's chunks: the type of each, in order. */
function chunksOf(png: Buffer): string[] {
  const types: string[] = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at))
    types.push(png.toString("latin1", at + 4, at + 8));
  return types;
}
/** One chunk as a PNG holds it. */
function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const whole = Buffer.alloc(8 + body.length);
  whole.writeUInt32BE(data.length, 0);
  body.copy(whole, 4);
  whole.writeUInt32BE(crc32(body), 4 + body.length);
  return whole;
}
/** Right after a PNG's header, where a program writes what it knows of a picture. */
const withChunk = (png: Buffer, each: Buffer) =>
  Buffer.concat([png.subarray(0, 33), each, png.subarray(33)]);
const sideOf = (png: Buffer) => [png.readUInt32BE(16), png.readUInt32BE(20)];

const PLACE = "Taken at the old harbour";
/** What a camera writes into a photo: where it was, in words and as coordinates. */
function camera(): Buffer {
  const words = Buffer.from(`${PLACE}\0`, "latin1");
  const tiff = Buffer.alloc(164);
  tiff.write("MM\0*", 0, "latin1");
  tiff.writeUInt32BE(8, 4);
  const entry = (at: number, tag: number, type: number, count: number, value: number) => {
    tiff.writeUInt16BE(tag, at);
    tiff.writeUInt16BE(type, at + 2);
    tiff.writeUInt32BE(count, at + 4);
    tiff.writeUInt32BE(value, at + 8);
  };
  // The description, and the coordinates' own list, with one latitude in it.
  tiff.writeUInt16BE(2, 8);
  entry(10, 0x010e, 2, words.length, 164);
  entry(22, 0x8825, 4, 1, 40);
  tiff.writeUInt16BE(2, 40);
  entry(42, 1, 2, 2, 0x4e000000);
  entry(54, 2, 5, 3, 72);
  [41, 1, 23, 1, 2468, 100].forEach((each, n) => tiff.writeUInt32BE(each, 72 + 4 * n));
  // With a thumbnail's worth of bytes after it: more than a bot's file takes of a picture.
  return Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff, words, Buffer.alloc(40_000)]);
}

/** A picture of two colours as the page's own encoder writes it. */
const drawn = async (page: Page, type: string, width: number, height: number) =>
  bytesOf(
    await page.evaluate(
      ([type, width, height]) => {
        const canvas = document.createElement("canvas");
        [canvas.width, canvas.height] = [width, height];
        const context = canvas.getContext("2d")!;
        context.fillStyle = "#3f6f8f";
        context.fillRect(0, 0, width, height);
        context.fillStyle = "#e0a030";
        context.fillRect(width / 4, height / 4, width / 2, height / 2);
        return canvas.toDataURL(type);
      },
      [type, width, height] as const,
    ),
  );

/** Exports `name` from its settings; what the dialog says of its picture, and the file. */
async function exported(page: Page, name: string) {
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
  await pane.getByRole("button", { name: "Export…", exact: true }).click();
  const dialog = page.getByTestId("export-bot");
  const facts = await dialog.getByTestId("export-facts").innerText();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByTestId("export-save").click(),
  ]);
  return { facts, file: JSON.parse(readFileSync(await download.path(), "utf8")) };
}

/** Opens the review of `file` as a bot named `name`. */
async function reviewed(page: Page, file: { bot: object }, name: string) {
  await page.goto(URL);
  await expect(page.getByTestId("plus")).toBeVisible();
  await page.locator(".rail-footer .gateway-pill").click();
  await page.getByRole("menuitem", { name: "Import a bot file…" }).click();
  const review = page.getByTestId("import-bot");
  await review.getByTestId("import-input").setInputFiles({
    name: "bot.clawtrate-bot.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ ...file, bot: { ...file.bot, name } })),
  });
  await expect(review.getByRole("heading", { name: `Add ${name}?` })).toBeVisible();
  return review;
}

test("F-049 F-265: a bot exported to a file holding exactly what it showed is imported on another engine", async ({
  page,
}) => {
  const botId = await seedFullBot(URL, "Vetch", { label: "Garden", job: JOB, agents: AGENTS });
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Vetch(,|$)/ })
    .click();
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
  await pane.getByRole("button", { name: "Export…", exact: true }).click();
  const dialog = page.getByTestId("export-bot");
  await expect(dialog.getByTestId("export-facts")).toContainText("codex/gpt-5");
  await dialog.getByRole("checkbox", { name: /How it works/ }).check();
  await dialog.getByRole("checkbox", { name: /Personality/ }).check();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByTestId("export-save").click(),
  ]);
  expect(download.suggestedFilename()).toBe("vetch.clawtrate-bot.json");
  const file = readFileSync(await download.path(), "utf8");
  const exported = JSON.parse(file);
  expect(exported.format).toBe("clawtrate.bot");
  expect(exported.formatVersion).toBe(1);
  // Drawn again (#1458): it was 1 by 1.
  expect(sideOf(bytesOf(exported.bot.picture))).toEqual([128, 128]);
  expect(exported.bot).toEqual({
    name: "Vetch",
    label: "Garden",
    picture: expect.stringMatching(/^data:image\/png;base64,/),
    model: "codex/gpt-5",
    effort: "high",
    job: JOB,
    instructions: { "AGENTS.md": AGENTS, "SOUL.md": `${JOB}\n` },
  });
  expect(botFile(botId, "AGENTS.md")).toBe(AGENTS);

  // A second engine, of this check's own, takes the file.
  const record = engineRecord();
  try {
    const host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
    await page.goto(host.url);
    await expect(page.getByTestId("plus")).toBeVisible();
    await page.locator(".rail-footer .gateway-pill").click();
    await page
      .getByRole("menu", { name: "Computer and settings" })
      .getByRole("menuitem", { name: "Import a bot file…" })
      .click();
    const review = page.getByTestId("import-bot");
    await review.getByTestId("import-input").setInputFiles({
      name: "vetch.clawtrate-bot.json",
      mimeType: "application/json",
      buffer: Buffer.from(file),
    });
    await expect(review.getByRole("heading", { name: "Add Vetch?" })).toBeVisible();
    // Nothing was made by reading it.
    expect(botNamed("Vetch", record.run)).toBeNull();
    await expect(review.getByTestId("import-add")).toBeEnabled();
    await review.getByTestId("import-add").click();
    await expect(
      page.getByTestId("bot-list").getByRole("button", { name: /^Vetch(,|$)/ }),
    ).toBeVisible();

    const madeId = botNamed("Vetch", record.run);
    expect(madeId).not.toBeNull();
    // The engine takes a file's model and effort only as its own agents list them: the web
    // host's scripted agents list none, so the bot runs on the agent's default, with no effort.
    const made = keptBot(madeId!, record.run)!;
    expect(made).toMatchObject({
      name: "Vetch",
      label: "Garden",
      agent: "codex",
      model: null,
      effort: null,
    });
    // The picture there is the file's; the exported bot's own is as it was.
    expect(pictureBytes(botId)).toEqual(bytesOf(PNG));
    expect(pictureBytes(madeId!, record.run)).toEqual(bytesOf(exported.bot.picture));
    expect(botFile(madeId!, "AGENTS.md", record.run)).toBe(AGENTS);
    expect(botFile(madeId!, "SOUL.md", record.run)).toBe(`${JOB}\n`);
  } finally {
    cleanUpEngine(record);
  }
});

test("#3870: a bot exported and imported on another engine keeps the files its owner gave it, and only those", async ({
  page,
}) => {
  const TRIP = { name: "trip.txt", text: "Train at 9:15 AM.\r\nPlatform 4\n" };
  const NOTES = { name: "notes.md", text: "# Notes\n\nBring the keys.\n" };
  const botId = await seedBot(URL, "Loosestrife");
  for (const file of [TRIP, NOTES])
    await seedCommand(URL, (stamp) => ({ type: "addBotReference", botId, ...file, stamp }));
  // One the bot wrote beside them itself.
  writeFileSync(join(botsRoot(), botId, "references", "own.txt"), "The bot's own.\n");

  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Loosestrife(,|$)/ })
    .click();
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
  await pane.getByRole("button", { name: "Export…", exact: true }).click();
  const dialog = page.getByTestId("export-bot");
  const given = dialog.getByTestId("export-given");
  await expect(given.getByRole("checkbox")).toHaveCount(2);
  await expect(given).not.toContainText("own.txt");
  for (const { name } of [TRIP, NOTES]) await given.getByRole("checkbox", { name }).check();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByTestId("export-save").click(),
  ]);
  const file = readFileSync(await download.path());
  expect(JSON.parse(file.toString("utf8"))).toMatchObject({
    formatVersion: 2,
    bot: { name: "Loosestrife", references: [NOTES, TRIP] },
  });

  const record = engineRecord();
  try {
    const host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
    await page.goto(host.url);
    await expect(page.getByTestId("plus")).toBeVisible();
    await page.locator(".rail-footer .gateway-pill").click();
    await page.getByRole("menuitem", { name: "Import a bot file…" }).click();
    const review = page.getByTestId("import-bot");
    await review.getByTestId("import-input").setInputFiles({
      name: "tormentil.clawtrate-bot.json",
      mimeType: "application/json",
      buffer: file,
    });
    await expect(review.getByTestId("import-given")).toContainText("trip.txt");
    expect(botNamed("Loosestrife", record.run)).toBeNull();
    await review.getByTestId("import-add").click();
    await expect(review).toHaveCount(0);

    const madeId = botNamed("Loosestrife", record.run)!;
    for (const { name, text } of [TRIP, NOTES])
      expect(botFile(madeId, join("references", name), record.run)).toBe(text);
    expect(existsSync(join(botsRoot(record.run), madeId, "references", "own.txt"))).toBe(false);
    // They are the bot's given files there too, as its Knowledge page lists them.
    const { files } = await seedCommand<BotReferences>(host.url, () => ({
      type: "listBotReferences",
      botId: madeId,
    }));
    // Each says that it came with an import (#4289).
    expect(
      files
        .map(({ name, missing, imported }) => [name, missing === true, imported === true])
        .sort(),
    ).toEqual([
      ["notes.md", false, true],
      ["trip.txt", false, true],
    ]);
  } finally {
    cleanUpEngine(record);
  }
});

test("#3632: the four website downloads open for review and add bots with their own jobs", async ({
  page,
}) => {
  await seedBot(URL, "Redbud");
  await page.goto(URL);
  await expect(page.getByTestId("plus")).toBeVisible();
  for (const slug of ["inbox-triage", "meeting-prep", "research", "daily-brief"]) {
    const name = `${slug}.clawtrate-bot.json`;
    const buffer = readFileSync(new globalThis.URL(`../site/bots/${name}`, import.meta.url));
    const bot = JSON.parse(buffer.toString("utf8")).bot;
    await page.locator(".rail-footer .gateway-pill").click();
    await page.getByRole("menuitem", { name: "Import a bot file…" }).click();
    const review = page.getByTestId("import-bot");
    await review
      .getByTestId("import-input")
      .setInputFiles({ name, mimeType: "application/json", buffer });
    await expect(review.getByRole("heading", { name: `Add ${bot.name}?` })).toBeVisible();
    await expect(review.getByRole("textbox", { name: "What is it for?" })).toHaveValue(bot.job);
    expect(botNamed(bot.name)).toBeNull();
    await review.getByTestId("import-add").click();
    await expect(review).toHaveCount(0);
    expect(botFile(botNamed(bot.name)!, "SOUL.md")).toBe(`${bot.job}\n`);
  }
});

const PLAIN = {
  format: "clawtrate.bot",
  formatVersion: 1,
  writtenBy: "Clawtrate",
  bot: { name: "Bot", label: null, picture: null as string | null, job: JOB },
};

test("#1458: an exported bot's photo is saved at 128 by 128, with none of what the camera wrote into it", async ({
  page,
}) => {
  const botId = await seedFullBot(URL, "Stitchwort", { label: "Garden", job: JOB, agents: AGENTS });
  await page.goto(URL);
  // A photo as it is: the bot was brought over with it, or took it as its picture.
  const jpeg = await drawn(page, "image/jpeg", 600, 400);
  const kept = camera();
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0xffe1, 0);
  head.writeUInt16BE(kept.length + 2, 2);
  const photo = Buffer.concat([jpeg.subarray(0, 2), head, kept, jpeg.subarray(2)]);
  await seedCommand(URL, (stamp) => ({
    type: "setBotPicture",
    botId,
    avatar: `data:image/jpeg;base64,${jpeg.toString("base64")}`,
    expected: null,
    stamp,
  }));
  await expect.poll(() => pictureBytes(botId)).toEqual(jpeg);
  writeFileSync(join(botsRoot(), botId, "picture.jpg"), photo);

  const { facts, file } = await exported(page, "Stitchwort");
  expect(facts).toContain("PNG, 128 by 128");
  const saved = bytesOf(file.bot.picture);
  expect(sideOf(saved)).toEqual([128, 128]);
  for (const kind of ["tEXt", "iTXt", "zTXt", "eXIf"]) expect(chunksOf(saved)).not.toContain(kind);
  expect(saved.includes(PLACE)).toBe(false);
  expect(saved.includes("Exif")).toBe(false);
  // The bot keeps its own.
  expect(pictureBytes(botId)).toEqual(photo);
});

test("#1458: an older file's larger picture is imported as the review draws it, small and with none of its details", async ({
  page,
}) => {
  await page.goto(URL);
  const large = withChunk(
    await drawn(page, "image/png", 256, 256),
    chunk("tEXt", Buffer.from(`Comment\0${PLACE}`, "latin1")),
  );
  const file = { ...PLAIN, bot: { ...PLAIN.bot, picture: urlOf(large) } };
  const review = await reviewed(page, file, "Figwort");
  const shown = (await review.locator("img.b-import-picture").getAttribute("src"))!;
  expect(sideOf(bytesOf(shown))).toEqual([128, 128]);
  expect(chunksOf(bytesOf(shown))).not.toContain("tEXt");
  await review.getByTestId("import-add").click();
  await expect(review).toHaveCount(0);
  expect(pictureBytes(botNamed("Figwort")!)).toEqual(bytesOf(shown));
});

test("#1458: a picture that is too large or can't be read is left out of an import and an export, which both say so", async ({
  page,
}) => {
  await page.goto(URL);
  // A small file that says it holds a picture of 60,000 by 60,000.
  const small = await drawn(page, "image/png", 16, 16);
  const header = Buffer.from(small.subarray(16, 29));
  header.writeUInt32BE(60_000, 0);
  header.writeUInt32BE(60_000, 4);
  const huge = Buffer.concat([small.subarray(0, 8), chunk("IHDR", header), small.subarray(33)]);
  const cut = small.subarray(0, 40);
  for (const [name, picture, why] of [
    ["Ragwort", huge, "Its picture is too large"],
    ["Groundsel", cut, "Its picture can't be read"],
    // More than a file holds of one, and one that is no picture at all.
    ["Ragwort two", Buffer.concat([small, Buffer.alloc(30_000)]), "Its picture is too large"],
    ["Groundsel two", Buffer.from(PLACE), "Its picture can't be read"],
  ] as const) {
    const file = { ...PLAIN, bot: { ...PLAIN.bot, picture: urlOf(picture) } };
    const review = await reviewed(page, file, name);
    await expect(review.getByText(`${why}, so it's left out.`, { exact: true })).toBeVisible();
    await expect(review.locator("img.b-import-picture")).toHaveCount(0);
    await review.getByTestId("import-add").click();
    await expect(review).toHaveCount(0);
    expect(keptBot(botNamed(name)!)!.picture).toBeNull();
  }

  const botId = await seedFullBot(URL, "Oxlip", { label: "Garden", job: JOB, agents: AGENTS });
  writeFileSync(join(botsRoot(), botId, "picture.png"), huge);
  const { facts, file } = await exported(page, "Oxlip");
  expect(facts).toContain("Its picture is too large, so it isn't in the file.");
  expect(file.bot.picture).toBeNull();
  writeFileSync(join(botsRoot(), botId, "picture.png"), cut);
  const unread = await exported(page, "Oxlip");
  expect(unread.facts).toContain("Its picture can't be read, so it isn't in the file.");
  expect(unread.file.bot.picture).toBeNull();
});

test("#1458: a creature exported and imported can still be edited", async ({ page }) => {
  const choice: AvatarChoice = { family: "shellfolk", shell: "turret", color: "pink" };
  const botId = await seedFullBot(URL, "Sanicle", { label: "Garden", job: JOB, agents: AGENTS });
  writeFileSync(join(botsRoot(), botId, "picture.png"), bytesOf(pictureWithChoice(PNG, choice)!));
  const { file } = await exported(page, "Sanicle");
  expect(choiceFromPicture(file.bot.picture)).toEqual(choice);
  const review = await reviewed(page, file, "Sanicle two");
  // As the bot will show it: the creature, not the picture it was written into.
  await expect(
    review.locator('.b-import-picture .creature[data-family="shellfolk"]'),
  ).toBeVisible();
  await expect(review.locator("img.b-import-picture")).toHaveCount(0);
  await review.getByTestId("import-add").click();
  await expect(review).toHaveCount(0);
  expect(choiceFromPicture(urlOf(pictureBytes(botNamed("Sanicle two")!)!))).toEqual(choice);
});

/** The colour of a picture the review shows, near each corner and in the middle, and how clear. */
const spots = (page: Page, url: string) =>
  page.evaluate(async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight];
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const near = (value: number) => (value > 200 ? "f" : value < 55 ? "0" : "8");
    const at = (x: number, y: number) =>
      [...context.getImageData(x * canvas.width, y * canvas.height, 1, 1).data].map(near).join("");
    return {
      corners: [at(0.1, 0.1), at(0.9, 0.1), at(0.1, 0.9), at(0.9, 0.9)],
      middle: at(0.5, 0.5),
    };
  }, url);
const shownOf = async (review: Locator) =>
  (await review.locator("img.b-import-picture").getAttribute("src"))!;

test("#1458: an import crops a photo to its middle, turns it as the camera held it, and keeps what is clear in a picture clear", async ({
  page,
}) => {
  await page.goto(URL);
  // Wider than tall: green at both sides, and its middle red, blue, yellow and white.
  const photo = bytesOf(
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [240, 160];
      const context = canvas.getContext("2d")!;
      for (const [color, x, y, width] of [
        ["#00ff00", 0, 0, 240],
        ["#00ff00", 0, 80, 240],
        ["#ff0000", 40, 0, 80],
        ["#0000ff", 120, 0, 80],
        ["#ffff00", 40, 80, 80],
        ["#ffffff", 120, 80, 80],
      ] as const) {
        context.fillStyle = color;
        context.fillRect(x, y, width, 80);
      }
      return canvas.toDataURL("image/jpeg", 0.9);
    }),
  );
  // What a camera held on its side writes: turn it a quarter to the right.
  const turn = Buffer.from(
    "ffe1002245786966" + "00004d4d002a00000008" + "0001" + "011200030000000100060000" + "00000000",
    "hex",
  );
  const turned = Buffer.concat([photo.subarray(0, 2), turn, photo.subarray(2)]);
  const clear = bytesOf(
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [64, 64];
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#ff0000";
      context.fillRect(16, 16, 32, 32);
      return canvas.toDataURL("image/png");
    }),
  );
  const [red, blue, yellow, white] = ["f00f", "00ff", "ff0f", "ffff"];
  for (const [name, type, picture, corners] of [
    ["Goldfinch", "jpeg", photo, [red, blue, yellow, white]],
    ["Goldfinch", "jpeg", turned, [yellow, red, white, blue]],
    ["Goldfinch", "png", clear, ["0000", "0000", "0000", "0000"]],
  ] as const) {
    const url = `data:image/${type};base64,${picture.toString("base64")}`;
    const review = await reviewed(page, { ...PLAIN, bot: { ...PLAIN.bot, picture: url } }, name);
    const shown = await spots(page, await shownOf(review));
    expect(shown.corners).toEqual(corners);
    if (picture === clear) expect(shown.middle).toBe(red);
  }
});

test("#1458: an animated picture in an older file is imported as a still one", async ({ page }) => {
  // Two frames of one pixel, red and then blue.
  const frame = (color: string) => `21f904000a000000` + `2c000000000100010000` + `0202${color}0100`;
  const gif =
    `474946383961` + `0100010080` + `0000` + `ff00000000ff` + frame("44") + frame("4c") + "3b";
  const url = `data:image/gif;base64,${Buffer.from(gif, "hex").toString("base64")}`;
  await page.goto(URL);
  const review = await reviewed(
    page,
    { ...PLAIN, bot: { ...PLAIN.bot, picture: url } },
    "Spearwort",
  );
  const shown = await shownOf(review);
  expect(sideOf(bytesOf(shown))).toEqual([128, 128]);
  expect((await spots(page, shown)).middle).toBe("f00f");
  await review.getByTestId("import-add").click();
  await expect(review).toHaveCount(0);
  expect(pictureBytes(botNamed("Spearwort")!)).toEqual(bytesOf(shown));
});

test("#1458: a file just within 5 MB is added as the review shows it: whole without a picture, or with its picture left out", async ({
  page,
}) => {
  await page.goto(URL);
  const small = urlOf(await drawn(page, "image/png", 8, 8));
  for (const [name, picture] of [
    ["Hogweed", null],
    ["Woodcock", small],
  ] as const) {
    const file = (last: number) => {
      const references = [1_048_576, 1_048_576, 1_048_576, 1_048_576, last].map((size, n) => ({
        name: `part-${n}.txt`,
        text: "a".repeat(size),
      }));
      return { ...PLAIN, formatVersion: 2, bot: { ...PLAIN.bot, name, picture, references } };
    };
    // To the byte: drawn again, the picture takes more room than there is left.
    const room = MAX_BOT_FILE_BYTES - Buffer.byteLength(JSON.stringify(file(0)));
    const review = await reviewed(page, file(room), name);
    await expect(review.locator(".b-import-picture")).toHaveCount(0);
    await expect(
      review.getByText("Its picture is too large, so it's left out.", { exact: true }),
    ).toHaveCount(picture === null ? 0 : 1);
    await review.getByTestId("import-add").click();
    await expect(review).toHaveCount(0);
    const botId = botNamed(name)!;
    expect(keptBot(botId)!.picture).toBeNull();
    expect(readdirSync(join(botsRoot(), botId, "references"))).toHaveLength(5);
  }
});

/**
 * The page's first Add Bot is answered as one the engine didn't confirm: `made`, the engine has it
 * by then; `kept`, it waits for `arrives`. Every later one goes through. `sent`: each as sent.
 */
async function loseFirstAdd(page: Page, how: "made" | "kept") {
  const sent: Extract<BridgeCommand, { type: "importBot" }>[] = [];
  let arrives = () => {};
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws: WebSocketRoute) => {
    const server = ws.connectToServer();
    let first: string | null = null;
    const lost = (id: string): string =>
      JSON.stringify({
        type: "result",
        id,
        ok: false,
        error:
          "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      } satisfies BridgeServerMessage);
    ws.onMessage((message) => {
      const asked = JSON.parse(String(message)) as BridgeClientMessage;
      if (asked.command.type !== "importBot") return server.send(message);
      sent.push(asked.command);
      if (sent.length > 1) return server.send(message);
      first = asked.id;
      if (how === "made") return server.send(message);
      arrives = () => server.send(message);
      ws.send(lost(asked.id));
    });
    server.onMessage((message) => {
      const answered = JSON.parse(String(message)) as BridgeServerMessage;
      if (answered.type !== "result" || answered.id !== first) return ws.send(message);
      if (how === "made") ws.send(lost(answered.id));
    });
  });
  return { sent, arrives: () => arrives() };
}
const inList = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });

test("#1458: an import whose answer was lost after the engine made the bot says it may have been made, finds it and gives it its files", async ({
  page,
}) => {
  const { sent } = await loseFirstAdd(page, "made");
  await page.goto(URL);
  const references = [{ name: "trip.txt", text: "Platform 4.\n" }];
  const file = { ...PLAIN, formatVersion: 2, bot: { ...PLAIN.bot, references } };
  const review = await reviewed(page, file, "Skylark");
  await review.getByTestId("import-add").click();
  const note = review.getByTestId("half-way");
  await expect(note).toContainText(
    "Skylark may have been made, but without the files that come with it.",
  );
  await review.getByRole("button", { name: "Check again" }).click();
  await expect(review).toHaveCount(0);
  await expect(inList(page, "Skylark")).toHaveCount(1);
  await expect(inList(page, "Skylark")).toHaveAttribute("aria-current", "true");
  const botId = botNamed("Skylark")!;
  expect(readFileSync(join(botsRoot(), botId, "references", "trip.txt"), "utf8")).toBe(
    references[0]!.text,
  );
  expect(sent).toHaveLength(1);
});

test("#1458: an import that arrives after a look found nothing, and after Try again, makes one bot", async ({
  page,
}) => {
  const { sent, arrives } = await loseFirstAdd(page, "kept");
  await page.goto(URL);
  const review = await reviewed(page, PLAIN, "Jackdaw");
  await review.getByTestId("import-add").click();
  await review.getByRole("button", { name: "Check again" }).click();
  await expect(review.getByTestId("half-way")).toHaveText(
    /^Jackdaw isn't on .*\. Nothing was made\.$/,
  );
  expect(botNamed("Jackdaw")).toBeNull();
  await review.getByRole("button", { name: "Try again" }).click();
  await expect(review).toHaveCount(0);
  arrives();
  // Something the engine does after it: the late one has been answered by then.
  await seedBot(URL, "Kingcup");
  await expect(inList(page, "Kingcup")).toBeVisible();
  await expect(inList(page, "Jackdaw")).toHaveCount(1);
  expect(sent.map((each) => each.commandId)).toEqual([sent[0]!.commandId, sent[0]!.commandId]);
});

test("#1458: a bot of the same name made by someone else isn't opened as the one of a lost import", async ({
  page,
}) => {
  await loseFirstAdd(page, "kept");
  await page.goto(URL);
  const review = await reviewed(page, PLAIN, "Meadowlark");
  await review.getByTestId("import-add").click();
  await expect(review.getByTestId("half-way")).toBeVisible();
  await seedBot(URL, "Meadowlark");
  await expect(inList(page, "Meadowlark")).toHaveCount(1);
  await review.getByRole("button", { name: "Check again" }).click();
  await expect(review.getByTestId("half-way")).toContainText("Nothing was made.");
  await review.getByRole("button", { name: "Try again" }).click();
  await expect(review.getByTestId("import-note")).toContainText(
    "Another bot is already called Meadowlark.",
  );
  await expect(review.getByTestId("import-name")).toHaveValue("Meadowlark");
  await expect(inList(page, "Meadowlark")).toHaveCount(1);
});
