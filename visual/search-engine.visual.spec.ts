// The search palette on the engine against approved baselines, dark, at 1440 and at phone width:
// with nothing found, with message results, and offline. The palette
// matches routines by name in the list held here (#9333) and asks nothing of them: the fixture refuses
// a routine search on the engine, as the engine client does. The connection is made the engine's as its client
// folds it (packages/engine-client/src/fold/connection.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  pictureOnly,
  settle,
  SIZES,
  THEMES,
} from "./fixture.ts";

async function onEngine(page: Page) {
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "this Mac" },
    }));
  });
}

const sent = (page: Page, type: string) =>
  page.evaluate(
    (type) =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.filter((each) => each.type === type),
    type,
  );

const SCENES = [
  { name: "none", scene: "main", text: "kayak", status: ["No results for “kayak”."] },
  { name: "messages", scene: "main", text: "router", status: null },
  {
    name: "offline",
    scene: "offline",
    text: "kayak",
    status: [
      "No results for “kayak”.",
      "Messages and files weren't searched. Clawtrate isn't connected to this Mac.",
    ],
  },
];

/** The foot names a shortcut, which a Mac writes its own way: one record for every system. */
const onLinux = (page: Page) =>
  page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "Linux x86_64" }));

/**
 * The bridge's file searches answered as the engine client answers them (#2570): it reads one
 * folder at a time, so the first search goes and its answer is held; 8 s after it went, it comes
 * back timed out, and while it is still out the client sends nothing more and says each search
 * unsent. `late()` is its answer coming after all, which frees the client again. The client's own
 * queue is checked against an engine in packages/engine-client/test/file-search-queue.test.ts.
 */
async function stuckFirstSearch(page: Page) {
  await page.evaluate(() => {
    type Command = { type: string; botId?: string; query?: string };
    const fixture = (
      window as unknown as {
        clawtrateFixture: { invoke(command: Command): Promise<unknown> };
      }
    ).clawtrateFixture;
    const original = fixture.invoke.bind(fixture);
    const wire = { asked: [] as string[], sent: [] as string[], out: false, at: 0, ends: 0 };
    fixture.invoke = (command) => {
      if (command.type === "endFileSearches") wire.ends += 1;
      if (command.type !== "searchFiles") return original(command);
      const botId = command.botId!;
      wire.asked.push(botId);
      if (wire.out) return Promise.resolve({ status: "unsent", botId });
      wire.sent.push(botId);
      if (wire.sent.length > 1) return original(command);
      wire.out = true;
      wire.at = Date.now();
      return new Promise((resolve) =>
        setTimeout(() => resolve({ status: "timed-out", botId }), 8_000),
      );
    };
    Object.assign(window, { fileWire: wire, late: () => (wire.out = false) });
  });
}

const fileWire = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          fileWire: { asked: string[]; sent: string[]; at: number; ends: number };
        }
      ).fileWire,
  );

/** Eight bots in the sidebar: the scene's five and three more. */
async function eightBots(page: Page) {
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => {
      const like = state.bots.find((bot) => bot.id === "pip")!;
      const more = ["Fern", "Heath", "Ivy"].map((name) => ({
        ...like,
        id: name.toLowerCase(),
        name,
      }));
      return { ...state, bots: [...state.bots, ...more] };
    });
  });
}

/** The bots asked in the sidebar's order: the first one's search is the stuck one. */
const FIRST = "clawtrate-main-bot";
const FIRST_NAME = "Juniper";
const OTHERS = [
  "Marlow",
  "Otto",
  "Pip",
  "Quartermaster of the Family Calendar and Errands",
  "Fern",
  "Heath",
  "Ivy",
];

/** The connection as the client folds it when its socket drops, and when it is back. */
const connectionNow = (page: Page, status: "reconnecting" | "connected") =>
  page.evaluate((status) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, status },
    }));
  }, status);

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`The engine's search palette behind a stuck folder read at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-033: eight bots, the first search unanswered: one read goes, the rest say unsent within one bound, and Try again goes once the late answer frees it (#2570)", async ({
      page,
    }) => {
      await page.clock.install({ time: NOW });
      await openFixture(page, `scene=main&${OTTO_DISK}&search=on&marlow=workspace`);
      await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
      // The fixture's fixed time let go of, so the time moves as the clock runs.
      await page.clock.setSystemTime(new Date(NOW.getTime() + 60_000));
      await onEngine(page);
      await eightBots(page);
      await stuckFirstSearch(page);
      await page.keyboard.press("ControlOrMeta+K");
      const palette = page.getByTestId("search-palette");
      const files = palette.getByTestId("search-group-files");
      const lines = files.locator(".s-line");
      const retries = files.getByRole("option").filter({ hasText: /^Try again for / });
      const message = palette.getByTestId("search-group-messages").getByRole("option");
      await page.keyboard.type("notes");
      await page.clock.runFor(1_000);
      // A message result is shown; the first bot's search went, and nothing else was asked.
      await expect(message).toHaveCount(1);
      await expect(palette).toContainText("Searching…");
      expect(await fileWire(page)).toMatchObject({ asked: [FIRST], sent: [FIRST] });
      const { at: went } = await fileWire(page);
      await page.clock.runFor(1_000);
      expect(await fileWire(page)).toMatchObject({ asked: [FIRST], sent: [FIRST] });
      // Just short of the bound, nothing is said yet; at it, every bot is.
      await page.clock.runFor(went + 7_900 - (await page.evaluate(() => Date.now())));
      await expect(palette).toContainText("Searching…");
      await expect(lines).toHaveCount(0);
      await page.clock.runFor(100);
      await expect(retries).toHaveCount(8);
      expect(await page.evaluate(() => Date.now())).toBe(went + 8_000);
      const unsent = OTHERS.map(
        (name) => `${name}'s files weren't searched. Clawtrate was waiting for another folder.`,
      );
      const said = [`${FIRST_NAME}: this Mac didn't answer in 8 seconds.`, ...unsent];
      await expect(lines).toHaveText(said);
      await expect(retries).toHaveText(
        [FIRST_NAME, ...OTHERS].map((name) => `Try again for ${name}`),
      );
      // One read on the wire, one bound of time: the seven behind it were never asked.
      expect(await fileWire(page)).toMatchObject({ asked: [FIRST], sent: [FIRST] });
      await expect(message).toHaveCount(1);
      await settle(page);
      await expect(page).toHaveScreenshot(`search-engine-stuck-dark-${size.name}.png`);

      // The late answer comes: nothing stale is shown, nothing more is sent, and what was shown stays.
      await page.evaluate(() => (window as unknown as { late(): void }).late());
      await page.clock.runFor(8_000);
      await expect(lines).toHaveText(said);
      await expect(files.getByRole("option").filter({ hasNotText: /^Try again for / })).toHaveCount(
        0,
      );
      expect(await fileWire(page)).toMatchObject({ asked: [FIRST], sent: [FIRST] });
      await expect(message).toHaveCount(1);

      // Try again for one bot: one new search, and its answer is shown.
      await retries.filter({ hasText: "Try again for Otto" }).click();
      await page.clock.runFor(1_000);
      await expect(files.getByRole("option").filter({ hasText: "media-box.md" })).toBeVisible();
      expect(await fileWire(page)).toMatchObject({ asked: [FIRST, "otto"], sent: [FIRST, "otto"] });
      await expect(lines).toHaveText([
        said[0]!,
        ...unsent.filter((line) => !line.startsWith("Otto")),
      ]);
      await expect(message).toHaveCount(1);

      // The connection drops: the existing offline line, and no line of any bot's.
      const ends = (await fileWire(page)).ends;
      await connectionNow(page, "reconnecting");
      await expect(palette.getByTestId("search-status").locator("p")).toHaveText([
        "No results for “notes”.",
        "Messages and files weren't searched. Clawtrate isn't connected to this Mac.",
      ]);
      await expect(palette.getByTestId("search-group-files")).toHaveCount(0);
      expect((await fileWire(page)).ends).toBe(ends + 1);
      await settle(page);
      await expect(page).toHaveScreenshot(`search-engine-dropped-dark-${size.name}.png`);

      // Back on the same engine: one batch, afresh, for each of the eight; nothing else.
      const asked = (await fileWire(page)).asked.length;
      await connectionNow(page, "connected");
      await page.clock.runFor(2_000);
      await expect(files.getByRole("option").filter({ hasText: "media-box.md" })).toBeVisible();
      expect((await fileWire(page)).asked.length).toBe(asked + 8);
      await page.clock.runFor(2_000);
      expect((await fileWire(page)).asked.length).toBe(asked + 8);
      await expect(lines).toHaveCount(0);
    });
  });

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The engine's search palette at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const theme of THEMES) {
      test(`#1903: only full-screen Search explains the empty pane before typing and after clearing in ${theme}`, async ({
        page,
      }) => {
        await openFixture(page, `scene=main&${OTTO_DISK}&search=on&routines=on`, theme);
        await onEngine(page);
        await page.keyboard.press("ControlOrMeta+K");
        const palette = page.getByTestId("search-palette");
        const field = palette.getByRole("combobox", { name: "Search" });
        const hint = palette.getByText("Results appear here as you type.", { exact: true });
        const idle = async () => {
          await expect(field).toBeFocused();
          await expect(field).toHaveAttribute("aria-expanded", "false");
          await expect(field).toHaveAttribute(
            "placeholder",
            "Search bots, tasks, messages, files, links, routines and settings",
          );
          await expect(palette.getByRole("status")).toBeEmpty();
          await expect(hint).toBeVisible({ visible: !!size.phone });
        };
        await idle();
        await settle(page);
        await pictureOnly(page).toHaveScreenshot(`search-engine-idle-${theme}-${size.name}.png`);
        if (size.phone) {
          const head = (await palette.locator(".s-head").boundingBox())!;
          const box = (await hint.boundingBox())!;
          expect(box.x + box.width / 2).toBeCloseTo(size.width / 2, 0);
          expect(box.y + box.height / 2).toBeCloseTo((head.y + head.height + size.height) / 2, 0);
        }
        await field.fill("router");
        await expect(hint).toBeHidden();
        await expect(palette.getByRole("option").first()).toBeVisible();
        await expect(palette.getByRole("status")).not.toBeEmpty();
        await field.clear();
        await idle();
      });

      test(`#1903: the no-results message sits in the centre of the results pane in ${theme}`, async ({
        page,
      }) => {
        await openFixture(page, `scene=main&${OTTO_DISK}&search=on&routines=on`, theme);
        await onEngine(page);
        await page.keyboard.press("ControlOrMeta+K");
        const palette = page.getByTestId("search-palette");
        await palette.getByRole("combobox", { name: "Search" }).fill("kayak");
        const line = palette.getByTestId("search-status").locator("p");
        await expect(line).toHaveText("No results for “kayak”.");
        await settle(page);
        await pictureOnly(page).toHaveScreenshot(`search-empty-${theme}-${size.name}.png`);
        // The paragraph spans the pane even when the words sit at its left edge.
        const offset = await line.evaluate((element) => {
          const pane = element.closest(".s-body")!.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(element);
          const text = range.getBoundingClientRect();
          return {
            x: text.left + text.width / 2 - (pane.left + pane.width / 2),
            y: text.top + text.height / 2 - (pane.top + pane.height / 2),
          };
        });
        expect.soft(Math.abs(offset.x)).toBeLessThan(2);
        expect.soft(Math.abs(offset.y)).toBeLessThan(2);
      });
    }

    for (const scene of SCENES) {
      test(`F-033: the palette on the engine, ${scene.name}`, async ({ page }) => {
        await onLinux(page);
        await openFixture(page, `scene=${scene.scene}&${OTTO_DISK}&search=on&routines=on`);
        await onEngine(page);
        await page.keyboard.press("Control+K");
        const palette = page.getByTestId("search-palette");
        const field = palette.getByRole("combobox", { name: "Search" });
        await expect(field).toBeFocused();
        await expect(field).toHaveAttribute(
          "placeholder",
          "Search bots, tasks, messages, files, links, routines and settings",
        );
        await page.keyboard.type(scene.text);
        // Once nothing in view is pending, the live region speaks.
        await expect(palette.getByTestId("search-announcer")).not.toHaveText("");
        await expect(palette.getByTestId("search-group-routines")).toHaveCount(0);
        await expect(palette).not.toContainText(/routines?/i);
        await expect(palette.getByTestId("search-announcer")).not.toContainText(/routines?/i);
        if (scene.status === null) {
          await expect(
            palette.getByTestId("search-group-messages").getByRole("option").first(),
          ).toBeVisible();
          await expect(palette.getByTestId("search-status")).toHaveCount(0);
        } else
          await expect(palette.getByTestId("search-status").locator("p")).toHaveText(scene.status);
        expect(await sent(page, "searchRoutines")).toEqual([]);
        await settle(page);
        await expect(page).toHaveScreenshot(`search-engine-${scene.name}-dark-${size.name}.png`);
      });
    }
  });
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The engine's search results at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const found of ["some", "none"] as const)
      test(`#5362: a search through very many messages says that it goes on, then how far back it got, with ${found} found`, async ({
        page,
      }) => {
        await onLinux(page);
        await openFixture(page, `scene=main&${OTTO_DISK}&search=on`);
        await onEngine(page);
        // Each part of the search stops a day earlier. The last one it reads by itself, and the one
        // asked for, wait until the test lets them go.
        await page.evaluate((now) => {
          type Command = { type: string; after?: { at: number } };
          const fixture = (
            window as unknown as {
              clawtrateFixture: { invoke(command: Command): Promise<unknown> };
            }
          ).clawtrateFixture;
          const original = fixture.invoke.bind(fixture);
          let parts = 0;
          const OLDER = [1, 2, 3].map((n) => ({
            sessionKey: "agent:otto:main",
            sessionId: null,
            messageId: `older-${n}`,
            botId: "otto",
            role: "user",
            timestamp: now - 20 * 86_400_000,
            snippet: `Something older, number ${n}`,
          }));
          fixture.invoke = async (command) => {
            if (command.type !== "searchMessages") return original(command);
            const at = (command.after?.at ?? now) - 86_400_000;
            const reply = (await original(command)) as { hits: unknown[] };
            parts += 1;
            if (command.after) reply.hits = parts === 11 ? OLDER : [];
            if (parts >= 10) await new Promise((go) => Object.assign(window, { lastPart: go }));
            return parts > 11 ? reply : { ...reply, searchedTo: { at, id: `m-${at}` } };
          };
        }, NOW.getTime());
        await page.keyboard.press("Control+K");
        const palette = page.getByTestId("search-palette");
        await page.keyboard.type(found === "some" ? "router" : "kayak");
        await expect.poll(() => page.evaluate(() => "lastPart" in window)).toBe(true);
        const status = palette.getByTestId("search-status").locator("p");
        await expect(status).toHaveText(["Searching…"]);
        await settle(page);
        await expect(page).toHaveScreenshot(`search-engine-reading-${found}-dark-${size.name}.png`);
        const go = () =>
          page.evaluate(() => {
            const held = window as unknown as { lastPart?(): void };
            held.lastPart!();
            delete held.lastPart;
          });
        await go();
        const older = palette.getByTestId("search-group-older");
        await expect(older).toContainText(
          found === "some" ? /Searched back to \w+ \d+\./ : /Nothing found back to \w+ \d+\./,
        );
        const action = older.locator('[id="s-opt-messages_58_older"]');
        await expect(action).toHaveAccessibleName("Search older messages");
        await expect(status).toHaveCount(0);
        await settle(page);
        await expect(page).toHaveScreenshot(
          `search-engine-searched-back-${found}-dark-${size.name}.png`,
        );
        // Asked for with the keyboard, it goes on in its place, and what it finds comes below.
        const rows = palette.getByRole("option");
        const count = await rows.count();
        for (let n = 1; n < count; n += 1) await page.keyboard.press("ArrowDown");
        await expect(action).toHaveAttribute("aria-selected", "true");
        const places = () =>
          rows.evaluateAll(
            (all, first) => all.slice(0, first).map((row) => row.getBoundingClientRect().top),
            count,
          );
        const before = await places();
        await page.keyboard.press("Enter");
        await expect(action).toHaveAccessibleName("Searching…");
        expect(await places()).toEqual(before);
        await expect.poll(() => page.evaluate(() => "lastPart" in window)).toBe(true);
        await go();
        await expect(rows).toHaveCount(count + 3);
        expect(await places()).toEqual(before);
        await expect(action).toHaveAttribute("aria-selected", "true");
        // With every message read, the action's own row says so, still in its place.
        await expect.poll(() => page.evaluate(() => "lastPart" in window)).toBe(true);
        await go();
        await expect(action).toHaveAccessibleName("Searched all messages.");
        await expect(older).not.toContainText(/back to/);
        expect(await places()).toEqual(before);
      });

    test("#5364: a settled chat is found by its name and by its messages, says so, and is reopened when chosen", async ({
      page,
    }) => {
      await onLinux(page);
      await openFixture(page, `scene=main&${OTTO_DISK}&search=on`);
      await onEngine(page);
      await page.evaluate(
        async ({ at }) => {
          type Settled = { key: string; title: string; updatedAt: number | null };
          type Command = { type: string; query?: string; botId?: string | null };
          const fixture = (
            window as unknown as {
              clawtrateFixture: { invoke(command: Command): Promise<unknown> };
            }
          ).clawtrateFixture;
          const original = fixture.invoke.bind(fixture);
          const { tasks } = (await original({ type: "listArchived", botId: "otto" })) as {
            tasks: Settled[];
          };
          const [task] = tasks;
          Object.assign(window, { settledTitle: task!.title });
          fixture.invoke = async (command) => {
            if (command.type !== "searchMessages") return original(command);
            const reply = (await original(command)) as { hits: unknown[]; titles: object };
            const hit = {
              sessionKey: task!.key,
              sessionId: null,
              messageId: "m-settled",
              botId: "otto",
              role: "assistant",
              timestamp: at,
              snippet: `${command.query} is done.`,
              plain: true,
              settled: true,
            };
            return {
              ...reply,
              hits: [...reply.hits, hit],
              titles: { ...reply.titles, [task!.key]: task!.title },
              settled: [task],
            };
          };
        },
        { at: NOW.getTime() - 9 * 86_400_000 },
      );
      const title = await page.evaluate(
        () => (window as unknown as { settledTitle: string }).settledTitle,
      );
      await page.keyboard.press("Control+K");
      const palette = page.getByTestId("search-palette");
      await page.keyboard.type(title.split(" ")[0]!);
      const chat = palette.getByRole("option", { name: `Task ${title}, settled, Otto` });
      await expect(chat).toContainText("Otto · Settled");
      const message = palette.getByRole("option", { name: `Message in ${title}, settled, from` });
      await expect(message).toContainText("Otto · Settled");
      await expect(palette.getByTestId("search-announcer")).toHaveText(
        "7 results: 2 tasks, 5 messages.",
      );
      await settle(page);
      await expect(page).toHaveScreenshot(`search-engine-settled-dark-${size.name}.png`);
      await chat.click();
      await expect(palette).toHaveCount(0);
      await expect(page.getByRole("heading", { name: title })).toBeVisible();
    });

    test("#6599: Enter reopens no other chat while the selected message's chat is checked, then reopens its own", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&search=on`);
      await onEngine(page);
      // A settled chat's message, then an older one in a chat still open. What is settled is
      // answered when the test says so.
      const chosen = await page.evaluate(
        async ({ at }) => {
          type Chat = { key: string; title: string };
          type Command = { type: string; key?: string; query?: string; botId?: string | null };
          const { clawtrateFixture: fixture } = window as unknown as {
            clawtrateFixture: {
              invoke(command: Command): Promise<unknown>;
              setState(change: (state: ClawtrateState) => ClawtrateState): void;
            };
          };
          const original = fixture.invoke.bind(fixture);
          const { tasks } = (await original({ type: "listArchived", botId: "otto" })) as {
            tasks: Chat[];
          };
          const settled = tasks[0]!;
          const open: Chat[] = [];
          fixture.setState((state) => {
            open.push(...state.tasksByBot.otto!);
            return state;
          });
          const chosen = open.find(({ title }) => title === "Weekly backup check")!;
          const reopened: string[] = [];
          const hit = (chat: Chat, timestamp: number) => ({
            sessionKey: chat.key,
            sessionId: null,
            messageId: `m-${chat.key}`,
            botId: "otto",
            role: "assistant",
            timestamp,
            snippet: "The kayak is on the roof.",
            plain: true,
            ...(chat === settled && { settled: true }),
          });
          fixture.invoke = async (command) => {
            if (command.type === "restoreTask") {
              reopened.push(command.key!);
              return new Promise(() => {});
            }
            if (command.type === "listArchived")
              return new Promise((resolve) => {
                const task = { ...chosen, archivedAt: at, preview: null };
                Object.assign(window, { answer: () => resolve({ tasks: [task], more: false }) });
              });
            if (command.type !== "searchMessages") return original(command);
            return {
              ...((await original(command)) as object),
              hits: [hit(settled, at), hit(chosen, at - 86_400_000)],
              titles: { [settled.key]: settled.title, [chosen.key]: chosen.title },
            };
          };
          const settle = () =>
            fixture.setState((state) => ({
              ...state,
              tasksByBot: {
                ...state.tasksByBot,
                otto: state.tasksByBot.otto!.filter(({ key }) => key !== chosen.key),
              },
            }));
          Object.assign(window, { reopened, settleElsewhere: settle });
          return chosen.key;
        },
        { at: NOW.getTime() - 9 * 86_400_000 },
      );
      const run = (name: "answer" | "settleElsewhere") =>
        page.evaluate((name) => (window as unknown as Record<string, () => void>)[name]!(), name);
      const reopened = () =>
        page.evaluate(() => (window as unknown as { reopened: string[] }).reopened);
      await page.keyboard.press("ControlOrMeta+K");
      const palette = page.getByTestId("search-palette");
      await page.keyboard.type("kayak");
      const rows = palette.getByTestId("search-group-messages").getByRole("option");
      const selected = palette.getByRole("option", { selected: true });
      await expect(rows).toHaveCount(2);
      await page.keyboard.press("ArrowDown");
      await expect(selected).toHaveAccessibleName(/^Message in Weekly backup check, from/);
      await run("settleElsewhere");
      await expect(rows).toHaveCount(1);
      await expect(selected).toHaveCount(0);
      await page.keyboard.press("Enter");
      expect(await reopened()).toEqual([]);
      await expect(palette.getByRole("combobox", { name: "Search" })).toBeFocused();
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`search-engine-chat-checked-dark-${size.name}.png`);
      await run("answer");
      await expect(rows).toHaveCount(2);
      await expect(selected).toHaveAccessibleName(/^Message in Weekly backup check, settled, from/);
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`search-engine-chat-kept-dark-${size.name}.png`);
      await page.keyboard.press("Enter");
      await expect.poll(reopened).toEqual([chosen]);
    });

    test("#1601: Back from search focuses the file row only if it is already in the Library", async ({
      page,
    }) => {
      await page.addInitScript(() => {
        (globalThis as { fileListsHeld?: boolean }).fileListsHeld = true;
      });
      await openFixture(page, `scene=main&${OTTO_DISK}&search=on&files=loaded`);
      await onEngine(page);
      const library = page.getByRole("tabpanel", { name: "Library" });
      const row = library.getByRole("button", { name: /^disk-2026-11-16\.md,/ });
      const openResult = async () => {
        await page.keyboard.press("ControlOrMeta+K");
        await page.getByRole("combobox", { name: "Search" }).fill("disk-2026");
        await page.getByRole("option", { name: "File notes/disk-2026-11-16.md, Otto" }).click();
        await expect(library.locator(".reader-body")).toBeFocused();
        await library.getByRole("button", { name: "Back to this task's files" }).click();
      };
      await openResult();
      await expect(library.getByLabel("Loading files")).toBeVisible();
      await expect(library).toBeFocused();
      const workspace = library.getByRole("button", { name: /workspace, all files/ });
      await workspace.focus();
      await page.evaluate(() => {
        (globalThis as { fileListsHeld?: boolean }).fileListsHeld = false;
      });
      await expect(row).toBeVisible();
      await settle(page);
      await expect(workspace).toBeFocused();
      await openResult();
      await expect(row).toBeFocused();
    });

    test("F-731: Enter on a file result opens it in its bot's Files and closes the palette", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&search=on`);
      await onEngine(page);
      await page.keyboard.press("ControlOrMeta+K");
      const palette = page.getByTestId("search-palette");
      await page.keyboard.type("disk-2026");
      const file = palette.getByRole("option", { name: "File notes/disk-2026-11-16.md, Otto" });
      await expect(file).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("Enter");
      await expect(palette).toHaveCount(0);
      const files = page.locator("#work-tabpanel-files");
      await expect(files.locator(".reader-body")).toBeFocused();
      await expect(files.getByRole("heading", { name: "disk-2026-11-16.md" })).not.toBeFocused();
      // Opened by Enter: the preview shows the keyboard's ring.
      expect(
        await files.locator(".reader-body").evaluate((node) => node.matches(":focus-visible")),
      ).toBe(true);
      await settle(page);
      await expect(page).toHaveScreenshot(`search-engine-file-opened-dark-${size.name}.png`);
    });

    test("F-033: a message row cuts its task's title first and keeps who sent it and when", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&search=on`);
      await onEngine(page);
      await page.keyboard.press("ControlOrMeta+K");
      const palette = page.getByTestId("search-palette");
      await page.keyboard.type("disk");
      await expect(palette.getByTestId("search-announcer")).not.toHaveText("");
      const rows = palette.getByTestId("search-group-messages").getByRole("option");
      await expect(rows.first()).toBeVisible();
      // The line's last letter, the time's, is inside every box up to the line: nothing after the
      // title is cut.
      const cut = await rows.evaluateAll((each) =>
        each.flatMap((row) => {
          const line = row.querySelector(".s-first")!;
          const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
          let last: Text | null = null;
          while (walker.nextNode())
            if (walker.currentNode.textContent?.trim()) last = walker.currentNode as Text;
          const range = document.createRange();
          range.setStart(last!, last!.length - 1);
          range.setEnd(last!, last!.length);
          const right = range.getBoundingClientRect().right;
          for (let box = last!.parentElement!; ; box = box.parentElement!) {
            if (right > box.getBoundingClientRect().right + 0.01) return [line.textContent];
            if (box === line) return [];
          }
        }),
      );
      expect(cut).toEqual([]);
      await settle(page);
      await expect(page).toHaveScreenshot(`search-engine-message-rows-dark-${size.name}.png`);
    });

    test("#6693: bots that share a name are told apart in task and message results", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&search=on`);
      await onEngine(page);
      await page.evaluate(
        ({ at }) => {
          type Command = { type: string };
          const { clawtrateFixture: fixture } = window as unknown as {
            clawtrateFixture: {
              invoke(command: Command): Promise<unknown>;
              setState(change: (state: ClawtrateState) => ClawtrateState): void;
            };
          };
          const title = "When do I water the beans?";
          const names = [
            { id: "reed-1", theme: "Allotment" },
            { id: "reed-2", theme: "Balcony" },
            { id: "reed-3", theme: "Balcony" },
          ];
          const key = (id: string) => `agent:${id}:beans`;
          fixture.setState((state) => {
            // None is the gateway's own, which Search leaves out: an engine has no such bot.
            const bot = { ...state.bots[0]!, name: "Reed", isDefault: false };
            const task = state.tasksByBot.otto!.find((each) => !each.isMain);
            return {
              ...state,
              bots: [...state.bots, ...names.map((each) => ({ ...bot, ...each }))],
              tasksByBot: {
                ...state.tasksByBot,
                ...Object.fromEntries(
                  names.map(({ id }) => [
                    id,
                    [{ ...task!, key: key(id), botId: id, title, updatedAt: at }],
                  ]),
                ),
              },
            };
          });
          const original = fixture.invoke.bind(fixture);
          fixture.invoke = async (command) => {
            if (command.type !== "searchMessages") return original(command);
            return {
              ...((await original(command)) as object),
              hits: names.map(({ id }) => ({
                ...{ sessionKey: key(id), sessionId: null, messageId: `m-${id}`, botId: id },
                ...{ role: "user", timestamp: at, snippet: title, plain: true },
              })),
              titles: Object.fromEntries(names.map(({ id }) => [key(id), title])),
            };
          };
        },
        { at: NOW.getTime() - 60_000 },
      );
      await page.keyboard.press("ControlOrMeta+K");
      const palette = page.getByTestId("search-palette");
      await page.keyboard.type("beans");
      const labels = ["Reed · Allotment", "1 of 2 · Reed · Balcony", "2 of 2 · Reed · Balcony"];
      for (const group of ["tasks", "messages"]) {
        const rows = palette.getByTestId(`search-group-${group}`).getByRole("option");
        await expect(rows).toHaveCount(3);
        for (const label of labels) {
          const row = rows.filter({ hasText: label });
          await expect(row).toHaveCount(1);
          await expect(row).toHaveAccessibleName(new RegExp(label));
          // The label is drawn whole; past the row, the time is cut before it.
          const whole = await row.evaluate((each, label) => {
            const walker = document.createTreeWalker(each, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
              const node = walker.currentNode;
              if (!node.textContent?.includes(label)) continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              const line = node.parentElement!.getBoundingClientRect();
              return range.getBoundingClientRect().right <= line.right + 0.01;
            }
            return false;
          }, label);
          expect(whole).toBe(true);
        }
      }
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`search-engine-same-name-dark-${size.name}.png`);
    });
  });
}

/** Three saved answers of Otto's: two in chats of the list, one in a settled chat. */
async function savedAnswers(page: Page) {
  await onEngine(page);
  await page.evaluate(
    async ({ now }) => {
      type Fixture = {
        getState(): ClawtrateState;
        setState(change: (state: ClawtrateState) => ClawtrateState): void;
        invoke(command: Record<string, unknown>): Promise<unknown>;
      };
      const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
      const original = fixture.invoke.bind(fixture);
      const { tasks } = (await original({ type: "listArchived", botId: "otto" })) as {
        tasks: { key: string; title: string }[];
      };
      const day = 86_400_000;
      const chat = "agent:otto:disk-space";
      const last = fixture
        .getState()
        .transcripts[chat]!.items.findLast((item) => item.role === "assistant")!
        .blocks.findLast((block) => block.kind === "text")!;
      const saved = (messageId: string, taskId: string, savedAt: number, text: string) => ({
        ...{ messageId, taskId, botId: "otto", savedAt, saveId: messageId, text },
      });
      let answers = [
        saved(last.messageId!, chat, now - 60_000, "Done. The disk is now at 61%."),
        saved("m-backup", "agent:otto:backup-check", now - 3 * day, "**All six** backups ran."),
        {
          ...saved("m-settled", tasks[0]!.key, now - 9 * day, "Use the driver from the maker."),
          archivedTitle: tasks[0]!.title,
          cantChange: true,
        },
      ];
      const all = answers;
      fixture.invoke = async (command) => {
        if (command.type === "readSavedAnswers")
          return {
            answers: answers.filter(
              ({ messageId }) => (command.messageId ?? messageId) === messageId,
            ),
            next: null,
          };
        if (command.type !== "saveAnswer") return original(command);
        const kept = new Set(answers.map(({ messageId }) => messageId));
        if (command.saved) kept.add(String(command.messageId));
        else kept.delete(String(command.messageId));
        answers = all.filter(({ messageId }) => kept.has(messageId));
        return undefined;
      };
      fixture.setState((state) => ({
        ...state,
        bots: state.bots.map((bot) =>
          bot.id === "otto" ? { ...bot, archivedTasks: tasks.length } : bot,
        ),
        connection: { ...state.connection, savedAnswers: 0 },
      }));
    },
    { now: NOW.getTime() },
  );
}

for (const size of [
  ...SIZES.filter(({ name }) => name === "1440" || name === "phone"),
  { name: "320", width: 320, height: 568, phone: true },
])
  test.describe(`Saved answers in Search at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6512: Saved counts only kept answers, keeps Put back at zero and gives narrow titles their own line", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&search=on`);
      await savedAnswers(page);
      await page.keyboard.press("ControlOrMeta+K");
      const palette = page.getByTestId("search-palette");
      const field = palette.getByRole("combobox", { name: "Search" });
      const button = palette.getByRole("button", { name: "Saved answers" });
      await expect(field).toBeFocused();
      const wide = (await field.boundingBox())!.width;
      if (size.phone) expect(wide).toBeGreaterThan(170);
      await field.press("Tab");
      await expect(palette.getByRole("button", { name: "Unread" })).toBeFocused();
      await page.keyboard.press("Tab");
      if (size.phone) {
        await expect(palette.getByRole("button", { name: "Cancel" })).toBeFocused();
        await page.keyboard.press("Tab");
      }
      await expect(button).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(field).toBeFocused();
      const rows = palette.getByRole("option", { name: /, saved / });
      const heading = palette.getByTestId("search-group-saved").locator(".s-group-name");
      await expect(heading).toHaveText("Saved answers · 3");
      await expect(rows).toHaveCount(3);
      await expect(rows.nth(1)).toContainText("All six backups ran.");
      await expect(rows.nth(2)).toContainText("Settled");
      await settle(page);
      const settled = rows.nth(2);
      const title = (await settled.locator(".s-title").boundingBox())!;
      const meta = (await settled.locator(".s-meta").boundingBox())!;
      if (size.phone) {
        expect(meta.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
        expect(meta.x).toBeCloseTo(title.x, 0);
      } else expect(meta.y).toBeCloseTo(title.y, 0);
      // Nothing is wider than the list, and no row covers its own Remove.
      const body = palette.locator(".s-body");
      expect(await body.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
      await palette.getByRole("option", { name: /^Remove, Weekly backup check/ }).click();
      const back = palette.getByRole("option", { name: /^Put back, Weekly backup check/ });
      await expect(back).toBeInViewport({ ratio: 1 });
      await expect(heading).toHaveText("Saved answers · 2");
      await expect(rows.nth(1)).toContainText("Removed from saved answers.");
      await expect(palette.getByTestId("search-announcer")).toHaveText(
        "Removed from saved answers.",
      );
      await settle(page);
      await (size.name === "320" ? pictureOnly(page) : expect(page)).toHaveScreenshot(
        `search-engine-saved-dark-${size.name}.png`,
      );
      await back.click();
      await expect(
        palette.getByRole("option", { name: /^Remove, Weekly backup check/ }),
      ).toBeVisible();
      await expect(palette.getByText("Removed from saved answers.")).toHaveCount(0);
      await expect(heading).toHaveText("Saved answers · 3");
      // One in a settled chat this person can't restore is read here.
      await rows.nth(2).click();
      const answer = palette.getByRole("article");
      await expect(answer).toBeFocused();
      await expect(answer).toContainText("Use the driver from the maker.");
      expect(await answer.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
      await expect(answer.getByRole("button", { name: "Back" })).toHaveCount(size.phone ? 0 : 1);
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`search-engine-saved-read-dark-${size.name}.png`);
      await page.keyboard.press("Escape");
      await expect(field).toBeFocused();
      const remove = palette.getByRole("option", { name: /^Remove, / });
      for (let count = 2; count >= 0; count--) {
        await remove.first().click();
        await expect(heading).toHaveText(`Saved answers · ${count}`);
      }
      const restore = palette.getByRole("option", { name: /^Put back, / });
      await expect(restore).toHaveCount(3);
      await restore.first().click();
      await expect(heading).toHaveText("Saved answers · 1");
      await rows.first().click();
      await expect(palette).toHaveCount(0);
      await expect(page.locator("[data-found]")).toContainText("The disk is now at 61%");
      expect(await sent(page, "sendMessage")).toEqual([]);
    });
  });
