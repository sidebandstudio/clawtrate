// The composer's "/" and "@" menus in the fixture mode (parity F-071, F-070):
// what typing a trigger lists, how a row is chosen by keyboard and pointer,
// and that its chip goes with the message. The gateway's lists are proven in
// e2e/preview.spec.ts.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;

const open = (page: Page, theme: "light" | "dark" = "light") =>
  openFixture(page, `gateway=on&scene=composer&${OTTO_DISK}&panel=closed`, theme);
const field = (page: Page) => page.getByTestId("composer-input");

async function record(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      clawtrateFixture: Record<string, (command: unknown) => Promise<unknown>>;
      sent: unknown[];
    };
    w.sent = [];
    const fixture = w.clawtrateFixture;
    const invoke = fixture.invoke!.bind(fixture);
    fixture.invoke = (command) => (w.sent.push(command), invoke(command));
  });
}
/**
 * The fixture's "/" list with the person's own skill saved after the task started, which the
 * task could attach, and the gateway's answers to attaching and detaching it.
 */
async function offerAttach(page: Page): Promise<void> {
  await page.evaluate(() => {
    const fixture = (
      window as unknown as { clawtrateFixture: { invoke: (c: unknown) => Promise<unknown> } }
    ).clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command: unknown) => {
      const each = command as { type: string; trigger?: string };
      if (each.type === "attachLibrarySkill")
        return { command: "s_moon_phas_e65dd9b102714cd6a01b" };
      if (each.type === "detachLibrarySkill") return { detached: true };
      const answer = await invoke(command);
      if (each.type !== "readComposerMenu" || each.trigger !== "/") return answer;
      const rows = [...(answer as unknown[])];
      rows.splice(2, 0, {
        kind: "your-skill",
        name: "moon-phase",
        description: "Use when someone asks about tonight's moon.",
        insert: "/skill s_moon_phas_e65dd9b102714cd6a01b",
        attach: { skillId: "e65dd9b1-0271-4cd6-a01b-ca53f774a07a", revision: "0123456789abcdef" },
      });
      return rows;
    };
  });
}
/** The "/" lists asked for from now on with words to match, by those words, once answered. */
async function answers(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as {
      clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
      answered: string[];
    };
    w.answered = [];
    const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
    w.clawtrateFixture.invoke = async (command) => {
      const each = command as { type: string; trigger?: string; query?: string };
      const answer = await invoke(command);
      if (each.type === "readComposerMenu" && each.trigger === "/")
        w.answered.push(each.query ?? "");
      return answer;
    };
  });
  return () => page.evaluate(() => (window as unknown as { answered: string[] }).answered);
}
const sent = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { sent: Array<{ type: string }> }).sent.map((each) => each.type),
  );
/** The skill kept with a draft gets a name the bot's list doesn't hold. */
const renameKept = (page: Page) =>
  page.evaluate(() => {
    const chips = Object.keys(localStorage).filter((key) =>
      key.startsWith("clawtrate.draft-chips."),
    );
    for (const key of chips)
      localStorage.setItem(key, localStorage.getItem(key)!.replaceAll("weather", "forecast"));
  });
const sends = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { sent: Array<{ type: string; text?: string }> }).sent.filter(
      (each) => each.type === "sendMessage",
    ),
  );

test.describe("the composer's menus", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-071: typing / lists the task's library skills, the bot's skills and the gateway's commands, each tagged with whose it is", async ({
    page,
  }) => {
    await open(page);
    await field(page).click();
    await page.keyboard.type("/");
    const list = page.getByRole("listbox", { name: "Skills and commands" });
    const rows = list.getByRole("option");
    await expect(rows).toHaveCount(6);
    // A library skill shows its name, not the generated command it inserts.
    await expect(rows.nth(0).locator(".composer-menu-name")).toHaveText("tide-table");
    await expect(rows.nth(0).locator(".composer-menu-tag")).toHaveText("Your skill");
    await expect(rows.nth(1).locator(".composer-menu-name")).toHaveText("ferry-times");
    await expect(rows.nth(1).locator(".composer-menu-tag")).toHaveText("Team skill");
    await expect(rows.nth(2)).toContainText("/healthcheck");
    await expect(rows.nth(2).locator(".composer-menu-tag")).toHaveText("Bot skill");
    await expect(rows.nth(4)).toContainText("/status");
    await expect(rows.nth(4).locator(".composer-menu-tag")).toHaveText("Command");
    await expect(field(page)).toHaveAttribute("aria-expanded", "true");
    await expect(field(page)).toHaveAttribute("aria-activedescendant", "composer-menu-0");
    // What follows the trigger narrows the list.
    await page.keyboard.type("wea");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("/weather");
  });

  test("F-071: choosing a row puts its chip in the message, and the chip is sent with the words", async ({
    page,
  }) => {
    await open(page);
    await record(page);
    await field(page).click();
    await page.keyboard.type("/");
    await page.keyboard.press("ArrowDown");
    await expect(field(page)).toHaveAttribute("aria-activedescendant", "composer-menu-1");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(field(page)).toHaveAttribute("aria-activedescendant", "composer-menu-3");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    const chip = page.getByTestId("token-chip");
    await expect(chip).toHaveText(/Bot skill\s*\/weather/);
    await expect(field(page)).toHaveValue("");
    // Nothing was sent by choosing.
    expect(await sends(page)).toEqual([]);
    await page.keyboard.type("for tomorrow in Lisbon");
    await page.keyboard.press("Enter");
    expect(await sends(page)).toMatchObject([{ text: "/weather for tomorrow in Lisbon" }]);
    await expect(chip).toHaveCount(0);
    await expect(page.getByTestId("outgoing")).toContainText("/weather for tomorrow in Lisbon");
  });

  test("#5062: a chosen skill stays with its chat's draft, in another bot's chat and over a restart, and is sent with the words", async ({
    page,
  }) => {
    await open(page);
    const chip = page.getByTestId("token-chip");
    const bot = (name: string) =>
      page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });
    await field(page).click();
    await page.keyboard.type("/weath");
    await page.keyboard.press("Enter");
    await page.keyboard.type("for tomorrow in Lisbon");
    await expect(chip).toHaveText(/Bot skill\s*\/weather/);

    await bot("Pip").click();
    await expect(field(page)).toHaveValue("");
    await expect(chip).toHaveCount(0);
    const answered = await answers(page);
    await bot("Otto").click();
    // The bot's list still has it, so it stays.
    await expect.poll(answered).toEqual(["weather"]);
    await settle(page);
    await expect(field(page)).toHaveValue("for tomorrow in Lisbon");
    await expect(chip).toHaveText(/Bot skill\s*\/weather/);

    await open(page);
    await expect(field(page)).toHaveValue("for tomorrow in Lisbon");
    await expect(chip).toHaveText(/Bot skill\s*\/weather/);
    await record(page);
    await field(page).press("Enter");
    expect(await sends(page)).toMatchObject([{ text: "/weather for tomorrow in Lisbon" }]);
    await expect(chip).toHaveCount(0);

    // Once sent it doesn't come back.
    await open(page);
    await expect(field(page)).toHaveValue("");
    await expect(chip).toHaveCount(0);
  });

  test("#5062: a chosen skill its bot no longer has comes back as the start of the words", async ({
    page,
  }) => {
    await open(page);
    await field(page).click();
    await page.keyboard.type("/weath");
    await page.keyboard.press("Enter");
    await page.keyboard.type("for tomorrow in Lisbon");
    await renameKept(page);
    await open(page);
    await expect(field(page)).toHaveValue("/forecast for tomorrow in Lisbon");
    await expect(page.getByTestId("token-chip")).toHaveCount(0);
    await record(page);
    await field(page).press("Enter");
    expect(await sends(page)).toMatchObject([{ text: "/forecast for tomorrow in Lisbon" }]);
  });

  test("#5062: what is typed after a name put back alone goes on after it", async ({ page }) => {
    await open(page);
    await field(page).click();
    await page.keyboard.type("/weath");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("token-chip")).toHaveCount(1);
    await renameKept(page);
    await open(page);
    await expect(page.getByTestId("token-chip")).toHaveCount(0);
    await field(page).press("End");
    await page.keyboard.type("for Friday");
    await expect(field(page)).toHaveValue("/forecast for Friday");
  });

  test("#5062: a message sent before the bot's list has answered goes once, with its chosen skill, and leaves the box empty", async ({
    page,
  }) => {
    await open(page);
    await field(page).click();
    await page.keyboard.type("/weath");
    await page.keyboard.press("Enter");
    await page.keyboard.type("for tomorrow in Lisbon");
    await renameKept(page);
    // Another of Otto's tasks is linked, which a send reads first.
    await page.evaluate(() => {
      const chips = Object.keys(localStorage).find((key) =>
        key.startsWith("clawtrate.draft-chips."),
      )!;
      const tasks = chips.replace(".draft-chips.", ".draft-tasks.");
      localStorage.setItem(tasks, JSON.stringify(["agent:otto:backup-check"]));
    });
    // The bot's list and that read are each held until the check lets them through.
    await page.addInitScript(() => {
      const w = window as unknown as Record<"answerList" | "answerLink", () => void> & {
        reading: boolean;
        texts: string[];
      };
      let fixture: { invoke: (command: unknown) => Promise<unknown> } | undefined;
      const list = new Promise<void>((done) => (w.answerList = done));
      const link = new Promise<void>((done) => (w.answerLink = done));
      w.reading = false;
      w.texts = [];
      Object.defineProperty(window, "clawtrateFixture", {
        configurable: true,
        enumerable: true,
        get: () => fixture,
        set(value: NonNullable<typeof fixture>) {
          const invoke = value.invoke.bind(value);
          value.invoke = async (command) => {
            const each = command as { type: string; text?: string };
            if (each.type === "readComposerMenu") await list;
            if (each.type === "linkTasks") {
              w.reading = true;
              await link;
            }
            if (each.type === "sendMessage") w.texts.push(each.text!);
            return invoke(command);
          };
          fixture = value;
        },
      });
    });
    const letThrough = (which: "answerList" | "answerLink") =>
      page.evaluate((name) => {
        (window as unknown as Record<string, () => void>)[name]!();
      }, which);
    await open(page);
    await expect(page.getByTestId("token-chip")).toHaveText(/\/forecast/);
    await field(page).press("Enter");
    await page.waitForFunction(() => (window as unknown as { reading: boolean }).reading);
    await letThrough("answerList");
    await settle(page);
    await letThrough("answerLink");
    const texts = () => page.evaluate(() => (window as unknown as { texts: string[] }).texts);
    await expect.poll(texts).toEqual([expect.stringMatching(/^\/forecast for tomorrow in Lisbon/)]);
    await settle(page);
    await expect(field(page)).toHaveValue("");
    await expect(page.getByTestId("token-chip")).toHaveCount(0);
  });

  test("F-071: with a skill or command chosen, / offers no second one: the gateway runs one per message", async ({
    page,
  }) => {
    await open(page);
    await record(page);
    await field(page).click();
    await page.keyboard.type("/");
    await page.getByRole("option", { name: /\/weather/ }).click();
    await expect(page.getByTestId("token-chip")).toHaveCount(1);
    await page.keyboard.type("/");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(field(page)).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Backspace");
    await page.keyboard.type(" in Lisbon");
    await page.keyboard.press("Enter");
    expect(await sends(page)).toMatchObject([{ text: "/weather in Lisbon" }]);
  });

  test("F-071: a list that could not be read is read again when the menu opens again, and a slower earlier read does not replace a later one", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (c: unknown) => Promise<unknown> };
        reads: number;
        releaseSlash?: () => void;
      };
      const fixture = w.clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      w.reads = 0;
      fixture.invoke = (command: unknown) => {
        const each = command as { type: string; trigger?: string };
        if (each.type !== "readComposerMenu") return invoke(command);
        if (each.trigger !== "/") return invoke(command);
        w.reads += 1;
        // The first "/" read fails; the third answers only when the check says so.
        if (w.reads === 1) return Promise.reject(new Error("Not connected to the gateway."));
        if (w.reads === 3)
          return new Promise<void>((resolve) => (w.releaseSlash = resolve)).then(() =>
            invoke(command),
          );
        return invoke(command);
      };
    });
    await field(page).click();
    await page.keyboard.type("/");
    await expect(page.getByRole("alert")).toContainText("Couldn't load the list");
    await page.keyboard.press("Escape");
    await field(page).fill("");
    await page.keyboard.type("/");
    await expect(page.getByRole("option", { name: /\/status/ })).toBeVisible();
    // A read of "/" still out when "@" is opened does not replace the "@" list.
    await page.keyboard.press("Escape");
    await field(page).fill("");
    await page.keyboard.type("@");
    await expect(page.getByRole("option").first()).toBeVisible();
    await field(page).fill("");
    await page.keyboard.type("/");
    await field(page).fill("");
    await page.keyboard.type("@");
    await page.evaluate(() => (window as unknown as { releaseSlash: () => void }).releaseSlash());
    await page.waitForTimeout(200);
    await expect(page.getByRole("option", { name: /\/status/ })).toHaveCount(0);
    await expect(page.getByRole("option").first()).toBeVisible();
  });

  test("F-071: Escape closes the menu and keeps the words; a chip is removed with its button or Backspace", async ({
    page,
  }) => {
    await open(page);
    await field(page).click();
    await page.keyboard.type("/sta");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(field(page)).toHaveValue("/sta");
    await field(page).fill("");
    await page.keyboard.type("/");
    await page.getByRole("option", { name: /\/status/ }).click();
    await expect(page.getByTestId("token-chip")).toHaveCount(1);
    await expect(field(page)).toBeFocused();
    await page.keyboard.press("Backspace");
    await expect(page.getByTestId("token-chip")).toHaveCount(0);
    await page.keyboard.type("/");
    await page.keyboard.press("Tab");
    await page.getByRole("button", { name: "Remove tide-table" }).click();
    await expect(page.getByTestId("token-chip")).toHaveCount(0);
    // A slash later in a sentence is only a slash.
    await field(page).fill("");
    await page.keyboard.type("either this /");
    await expect(page.getByRole("listbox")).toHaveCount(0);
  });

  test("F-071: a library skill's chip shows its name and whose it is, and the message runs it by its command", async ({
    page,
  }) => {
    await open(page);
    await record(page);
    await field(page).click();
    await page.keyboard.type("/tide");
    await expect(page.getByRole("option", { name: /tide-table/ })).toBeVisible();
    await page.keyboard.press("Enter");
    const chip = page.getByTestId("token-chip");
    await expect(chip).toHaveText(/Your skill\s*tide-table/);
    await page.keyboard.type("for Saturday");
    await page.keyboard.press("Enter");
    expect(await sends(page)).toMatchObject([
      { text: "/skill s_tide_tabl_5ace502a23c5418a9319 for Saturday" },
    ]);
  });

  test("F-071: a menu read that fails while the person types asks again for what they typed", async ({
    page,
  }) => {
    await open(page);
    await record(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
        failFirst?: () => void;
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      let reads = 0;
      w.clawtrateFixture.invoke = (command) => {
        const each = command as { type: string; trigger?: string; query?: string };
        if (each.type !== "readComposerMenu" || each.trigger !== "/") return invoke(command);
        reads += 1;
        // The first read is held, and fails once the person has typed more.
        if (reads === 1)
          return new Promise((_, reject) => (w.failFirst = () => reject(new Error("busy"))));
        const query = (each.query ?? "").toLowerCase();
        return Promise.resolve(
          [
            { kind: "skill", name: "zebra-deploy", description: null, insert: "/zebra-deploy" },
          ].filter((row) => !query || row.name.includes(query)),
        );
      };
    });
    await field(page).click();
    await page.keyboard.type("/zebra");
    await page.evaluate(() => (window as unknown as { failFirst: () => void }).failFirst());
    await expect(
      page.getByRole("listbox", { name: "Skills and commands" }).getByRole("option"),
    ).toHaveText([/zebra-deploy/]);
  });

  test("F-071: Enter and Tab while the menu reads again wait for its rows, and send nothing", async ({
    page,
  }) => {
    await open(page);
    await record(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
        answerTide?: () => void;
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      const full = Array.from({ length: 200 }, (_, n) => ({
        kind: "skill",
        name: `alpha-${n}`,
        description: null,
        insert: `/alpha-${n}`,
      }));
      w.clawtrateFixture.invoke = (command) => {
        const each = command as { type: string; trigger?: string; query?: string };
        if (each.type !== "readComposerMenu" || each.trigger !== "/") return invoke(command);
        if (!each.query) return Promise.resolve(full);
        // The re-read for what was typed past a full first page is held.
        if (each.query === "tide")
          return new Promise((done) => (w.answerTide = () => done(invoke(command))));
        return invoke(command);
      };
    });
    await field(page).click();
    await page.keyboard.type("/");
    const list = page.getByRole("listbox", { name: "Skills and commands" });
    await expect(list.getByRole("option")).toHaveCount(50);
    await page.keyboard.insertText("tide");
    await expect(page.getByText("Loading skills and commands…")).toBeVisible();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await expect(field(page)).toHaveValue("/tide");
    await expect(field(page)).toBeFocused();
    await page.evaluate(() => (window as unknown as { answerTide: () => void }).answerTide());
    await expect(list.getByRole("option")).toHaveText([/tide-table/]);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("token-chip")).toHaveText(/tide-table/);
    expect(await sends(page)).toEqual([]);
  });

  test("F-071: a typed /stop during a held re-read still sends at once", async ({ page }) => {
    await open(page);
    await record(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      const full = Array.from({ length: 200 }, (_, n) => ({
        kind: "skill",
        name: `alpha-${n}`,
        description: null,
        insert: `/alpha-${n}`,
      }));
      w.clawtrateFixture.invoke = (command) => {
        const each = command as { type: string; trigger?: string; query?: string };
        if (each.type !== "readComposerMenu" || each.trigger !== "/") return invoke(command);
        if (!each.query) return Promise.resolve(full);
        if (each.query === "stop") return new Promise(() => {});
        return invoke(command);
      };
    });
    await field(page).click();
    await page.keyboard.type("/");
    await expect(
      page.getByRole("listbox", { name: "Skills and commands" }).getByRole("option"),
    ).toHaveCount(50);
    await page.keyboard.insertText("stop");
    await expect(page.getByText("Loading skills and commands…")).toBeVisible();
    await page.keyboard.press("Enter");
    expect(await sends(page)).toMatchObject([{ text: "/stop" }]);
  });

  test("F-071: Enter on the menu's first read still sends a typed command without waiting", async ({
    page,
  }) => {
    await open(page);
    await record(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (command) => {
        const each = command as { type: string; trigger?: string };
        if (each.type === "readComposerMenu" && each.trigger === "/") return new Promise(() => {});
        return invoke(command);
      };
    });
    await field(page).click();
    await page.keyboard.insertText("/status");
    await expect(page.getByText("Loading skills and commands…")).toBeVisible();
    await page.keyboard.press("Enter");
    expect(await sends(page)).toMatchObject([{ text: "/status" }]);
  });

  test("F-071: a menu read that answers after the composer is gone asks nothing more", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
        reads: unknown[];
        answerFirst?: () => void;
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.reads = [];
      w.clawtrateFixture.invoke = (command) => {
        const each = command as { type: string };
        if (each.type !== "readComposerMenu") return invoke(command);
        w.reads.push(each);
        if (w.reads.length > 1) return invoke(command);
        // A full first page, which a narrower query would read again, held.
        const full = Array.from({ length: 200 }, (_, n) => ({
          kind: "skill",
          name: `alpha-${n}`,
          description: null,
          insert: `/alpha-${n}`,
        }));
        return new Promise((done) => (w.answerFirst = () => done(full)));
      };
    });
    await field(page).click();
    await page.keyboard.type("/zebra");
    // The view moves to another gateway: this composer goes, with focus still in its field.
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateFixture: {
            setState: (change: (state: { connection: object }) => object) => void;
          };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, gatewayUrl: "wss://other.example" },
      })),
    );
    await expect(field(page)).toHaveValue("");
    await page.evaluate(() => (window as unknown as { answerFirst: () => void }).answerFirst());
    await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
    expect(
      await page.evaluate(() => (window as unknown as { reads: unknown[] }).reads),
    ).toHaveLength(1);
  });

  test("F-071: typing a skill's name finds it when more than 200 entries precede it", async ({
    page,
  }) => {
    await open(page);
    await record(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      const all = [
        ...Array.from({ length: 249 }, (_, n) => ({
          kind: "skill",
          name: `alpha-skill-${String(n).padStart(3, "0")}`,
          description: null,
          insert: `/skill alpha-skill-${String(n).padStart(3, "0")}`,
        })),
        {
          kind: "skill",
          name: "zebra-deploy",
          description: "Deploy the release.",
          insert: "/zebra-deploy",
        },
      ];
      w.clawtrateFixture.invoke = (command) => {
        const each = command as { type: string; trigger?: string; query?: string };
        if (each.type !== "readComposerMenu" || each.trigger !== "/") return invoke(command);
        const query = (each.query ?? "").toLowerCase();
        const matched = query
          ? all.filter(
              (row) =>
                row.name.toLowerCase().includes(query) || row.insert.toLowerCase().includes(query),
            )
          : all;
        return Promise.resolve(matched.slice(0, 200));
      };
    });
    await field(page).click();
    await page.keyboard.type("/");
    const list = page.getByRole("listbox", { name: "Skills and commands" });
    await expect(list.getByRole("option")).toHaveCount(50);
    await expect(list.getByRole("option", { name: /zebra-deploy/ })).toHaveCount(0);
    await page.keyboard.type("zebra-deploy");
    await expect(list.getByRole("option")).toHaveCount(1);
    await expect(list.getByRole("option").first()).toContainText("/zebra-deploy");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("token-chip")).toHaveText(/Bot skill\s*\/zebra-deploy/);
    await page.keyboard.type("now");
    await page.keyboard.press("Enter");
    expect(await sends(page)).toMatchObject([{ text: "/zebra-deploy now" }]);
  });

  test("F-071: choosing a skill the task doesn't have yet attaches it before it is sent, says so in one line, and Undo takes it off", async ({
    page,
  }) => {
    await open(page);
    await offerAttach(page);
    await record(page);
    await field(page).click();
    await page.keyboard.type("/moon");
    const row = page.getByRole("option", { name: /moon-phase/ });
    await expect(row.locator(".composer-menu-tag")).toHaveText("Your skill");
    await page.keyboard.press("Enter");
    const line = page.getByTestId("skill-attached");
    await expect(line).toHaveText(/Attached moon-phase to this task\./);
    await expect(page.getByTestId("token-chip")).toHaveText(/Your skill\s*moon-phase/);
    await page.keyboard.type("for tonight");
    await page.keyboard.press("Enter");
    expect(await sends(page)).toMatchObject([
      { text: "/skill s_moon_phas_e65dd9b102714cd6a01b for tonight" },
    ]);
    expect((await sent(page)).filter((type) => type !== "readComposerMenu")).toEqual([
      "attachLibrarySkill",
      "sendMessage",
    ]);
    await line.getByRole("button", { name: "Undo: attached moon-phase to this task" }).click();
    await expect(line).toHaveText(/Detached moon-phase from this task\./);
    expect(await sent(page)).toContain("detachLibrarySkill");
    await line.getByRole("button", { name: "Dismiss" }).click();
    await expect(line).toHaveCount(0);
  });

  test("F-071: / reads the list again each time it opens, so a skill saved meanwhile is listed", async ({
    page,
  }) => {
    await open(page);
    await record(page);
    await field(page).click();
    await page.keyboard.type("/");
    await expect(page.getByRole("option").first()).toBeVisible();
    await expect(page.getByRole("option", { name: /moon-phase/ })).toHaveCount(0);
    await page.keyboard.press("Backspace");
    await expect(page.getByRole("option")).toHaveCount(0);
    // The person saves moon-phase elsewhere while this composer stays open.
    await offerAttach(page);
    await page.keyboard.type("/");
    await expect(page.getByRole("option", { name: /moon-phase/ })).toBeVisible();
    expect((await sent(page)).filter((type) => type === "readComposerMenu")).toHaveLength(2);
  });

  test("F-071: a chip waits while Undo takes its skill off, and goes when Undo can't be confirmed", async ({
    page,
  }) => {
    await open(page);
    await offerAttach(page);
    await record(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
        detached?: (answer: unknown) => void;
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (command) =>
        (command as { type: string }).type === "detachLibrarySkill"
          ? new Promise((resolve) => (w.detached = resolve))
          : invoke(command);
    });
    await field(page).click();
    await page.keyboard.type("/moon");
    await page.keyboard.press("Enter");
    const line = page.getByTestId("skill-attached");
    await expect(line).toHaveText(/Attached moon-phase to this task\./);
    await line.getByRole("button", { name: "Undo: attached moon-phase to this task" }).click();
    await field(page).click();
    await page.keyboard.type("for tonight");
    await page.keyboard.press("Enter");
    expect(await sends(page)).toEqual([]);
    // The detach's answer was lost: whether the task still has the skill isn't known.
    await page.evaluate(() =>
      (window as unknown as { detached: (answer: unknown) => void }).detached({ detached: false }),
    );
    await expect(page.getByTestId("token-chip")).toHaveCount(0);
    await expect(
      page.getByText("Clawtrate couldn't confirm moon-phase was detached."),
    ).toBeVisible();
    expect(await sends(page)).toEqual([]);
  });

  test("F-071: dismissing the attach line while Undo is still taking the skill off keeps its chip waiting", async ({
    page,
  }) => {
    await open(page);
    await offerAttach(page);
    await record(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
        detached?: (answer: unknown) => void;
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (command) =>
        (command as { type: string }).type === "detachLibrarySkill"
          ? new Promise((resolve) => (w.detached = resolve))
          : invoke(command);
    });
    await field(page).click();
    await page.keyboard.type("/moon");
    await page.keyboard.press("Enter");
    const line = page.getByTestId("skill-attached");
    await expect(line).toHaveText(/Attached moon-phase to this task\./);
    await line.getByRole("button", { name: "Undo: attached moon-phase to this task" }).click();
    await line.getByRole("button", { name: "Dismiss" }).click();
    await expect(line).toHaveCount(0);
    await field(page).click();
    await page.keyboard.type("for tonight");
    await page.keyboard.press("Enter");
    expect(await sends(page)).toEqual([]);
    await page.evaluate(() =>
      (window as unknown as { detached: (answer: unknown) => void }).detached({ detached: true }),
    );
    await expect(page.getByTestId("token-chip")).toHaveCount(0);
    expect(await sends(page)).toEqual([]);
  });

  test("F-071: while Undo is taking a skill off, / offers no skill to attach", async ({ page }) => {
    await open(page);
    await offerAttach(page);
    await record(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (command) =>
        (command as { type: string }).type === "detachLibrarySkill"
          ? new Promise(() => {})
          : invoke(command);
    });
    await field(page).click();
    await page.keyboard.type("/moon");
    await page.keyboard.press("Enter");
    const line = page.getByTestId("skill-attached");
    await expect(line).toHaveText(/Attached moon-phase to this task\./);
    await line.getByRole("button", { name: "Undo: attached moon-phase to this task" }).click();
    // Backspace takes the waiting chip away, so "/" can open again.
    await field(page).click();
    await page.keyboard.press("Backspace");
    await expect(page.getByTestId("token-chip")).toHaveCount(0);
    await page.keyboard.type("/moon");
    await page.keyboard.press("Enter");
    const attaches = await page.evaluate(
      () =>
        (window as unknown as { sent: Array<{ type: string }> }).sent.filter(
          (each) => each.type === "attachLibrarySkill",
        ).length,
    );
    expect(attaches).toBe(1);
  });

  test("F-071: a / read that started before Undo took a skill off doesn't list it after, and the menu reads again", async ({
    page,
  }) => {
    await open(page);
    await offerAttach(page);
    await record(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
        detached?: (answer: unknown) => void;
        answerMenu?: (rows: unknown) => void;
        menu?: "held" | "empty";
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (command) => {
        const type = (command as { type: string }).type;
        if (type === "detachLibrarySkill") return new Promise((done) => (w.detached = done));
        if (type === "readComposerMenu" && w.menu === "held")
          return new Promise((done) => (w.answerMenu = done));
        // After the detach the task lists no moon-phase at all.
        if (type === "readComposerMenu" && w.menu === "empty") return Promise.resolve([]);
        return invoke(command);
      };
    });
    await field(page).click();
    await page.keyboard.type("/moon");
    await page.keyboard.press("Enter");
    const line = page.getByTestId("skill-attached");
    await expect(line).toHaveText(/Attached moon-phase to this task\./);
    await line.getByRole("button", { name: "Undo: attached moon-phase to this task" }).click();
    await field(page).click();
    await page.keyboard.press("Backspace");
    await page.evaluate(() => ((window as unknown as { menu: string }).menu = "held"));
    await page.keyboard.type("/moon");
    await page.evaluate(() => {
      const w = window as unknown as { menu: string; detached: (answer: unknown) => void };
      w.menu = "empty";
      w.detached({ detached: true });
    });
    // The held read answers as the task was before the detach: the skill is its own.
    await page.evaluate(() =>
      (window as unknown as { answerMenu: (rows: unknown) => void }).answerMenu([
        {
          kind: "your-skill",
          name: "moon-phase",
          description: null,
          insert: "/skill s_moon_phas_e65dd9b102714cd6a01b",
        },
      ]),
    );
    await expect(page.getByText("Loading skills and commands…")).toHaveCount(0);
    await settle(page);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("token-chip")).toHaveCount(0);
  });

  test("F-071: an open / menu reads again when Undo can't be confirmed, and a read from before doesn't list the skill", async ({
    page,
  }) => {
    await open(page);
    await offerAttach(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
        detached?: (answer: unknown) => void;
        answerMenu?: (rows: unknown) => void;
        menu?: "held" | "after";
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (command) => {
        const type = (command as { type: string }).type;
        if (type === "detachLibrarySkill") return new Promise((done) => (w.detached = done));
        if (type === "readComposerMenu" && w.menu === "held")
          return new Promise((done) => (w.answerMenu = done));
        if (type === "readComposerMenu" && w.menu === "after")
          return Promise.resolve([
            { kind: "command", name: "status", description: null, insert: "/status" },
          ]);
        return invoke(command);
      };
    });
    await field(page).click();
    await page.keyboard.type("/moon");
    await page.keyboard.press("Enter");
    const line = page.getByTestId("skill-attached");
    await expect(line).toHaveText(/Attached moon-phase to this task\./);
    await line.getByRole("button", { name: "Undo: attached moon-phase to this task" }).click();
    await field(page).click();
    await page.keyboard.press("Backspace");
    await page.evaluate(() => ((window as unknown as { menu: string }).menu = "held"));
    await page.keyboard.type("/");
    await page.evaluate(() => {
      const w = window as unknown as { menu: string; detached: (answer: unknown) => void };
      w.menu = "after";
      w.detached({ detached: false });
    });
    const status = page.getByRole("option", { name: /status/ });
    await expect(status).toBeVisible();
    // The held read answers as the task was before Undo: the skill is its own.
    await page.evaluate(() =>
      (window as unknown as { answerMenu: (rows: unknown) => void }).answerMenu([
        {
          kind: "your-skill",
          name: "moon-phase",
          description: null,
          insert: "/skill s_moon_phas_e65dd9b102714cd6a01b",
        },
      ]),
    );
    await settle(page);
    await expect(page.getByRole("option", { name: /moon-phase/ })).toHaveCount(0);
    await expect(status).toBeVisible();
  });

  for (const detached of [true, false])
    test(`F-071: Undo ${detached ? "finishing" : "that can't be confirmed"} leaves an open @ menu as it is`, async ({
      page,
    }) => {
      await open(page);
      await offerAttach(page);
      await page.evaluate(() => {
        const w = window as unknown as {
          clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
          detached?: (answer: unknown) => void;
        };
        const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
        w.clawtrateFixture.invoke = (command) =>
          (command as { type: string }).type === "detachLibrarySkill"
            ? new Promise((done) => (w.detached = done))
            : invoke(command);
      });
      await field(page).click();
      await page.keyboard.type("/moon");
      await page.keyboard.press("Enter");
      const line = page.getByTestId("skill-attached");
      await expect(line).toHaveText(/Attached moon-phase to this task\./);
      await line.getByRole("button", { name: "Undo: attached moon-phase to this task" }).click();
      await field(page).click();
      await page.keyboard.press("Backspace");
      await page.keyboard.type("@");
      const bots = page
        .getByRole("listbox", { name: "Mention a bot, routine or task" })
        .getByRole("option");
      await expect(bots.first()).toBeVisible();
      const shown = await bots.count();
      await page.evaluate(
        (detached) =>
          (window as unknown as { detached: (answer: unknown) => void }).detached({ detached }),
        detached,
      );
      if (detached) await expect(line).toHaveText(/Detached moon-phase from this task\./);
      else
        await expect(
          page.getByText("Clawtrate couldn't confirm moon-phase was detached."),
        ).toBeVisible();
      await expect(bots).toHaveCount(shown);
      await expect(page.getByText("Loading bots, routines and tasks…")).toHaveCount(0);
    });

  test("F-071: Undo waits while a message with the skill's chip is on its way", async ({
    page,
  }) => {
    await open(page);
    await offerAttach(page);
    await record(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
        refuse?: () => void;
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (command) =>
        (command as { type: string }).type === "sendMessage"
          ? new Promise((_, reject) => (w.refuse = () => reject(new Error("Not connected."))))
          : invoke(command);
    });
    await field(page).click();
    await page.keyboard.type("/moon");
    await page.keyboard.press("Enter");
    const line = page.getByTestId("skill-attached");
    await expect(line).toHaveText(/Attached moon-phase to this task\./);
    await page.keyboard.type("for tonight");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("token-chip")).toHaveCount(0);
    await line.getByRole("button", { name: "Undo: attached moon-phase to this task" }).click();
    await page.evaluate(() => (window as unknown as { refuse: () => void }).refuse());
    await expect(page.getByTestId("token-chip")).toHaveCount(1);
    const detaches = await page.evaluate(
      () =>
        (window as unknown as { sent: Array<{ type: string }> }).sent.filter(
          (each) => each.type === "detachLibrarySkill",
        ).length,
    );
    expect(detaches).toBe(0);
  });

  test("F-071: Undo waits while a message with the skill's command is queued", async ({ page }) => {
    await open(page);
    await offerAttach(page);
    await record(page);
    await field(page).click();
    await page.keyboard.type("/moon");
    await page.keyboard.press("Enter");
    const line = page.getByTestId("skill-attached");
    await expect(line).toHaveText(/Attached moon-phase to this task\./);
    await page.keyboard.type("for tonight");
    await page.keyboard.press("Enter");
    expect(await sends(page)).toHaveLength(1);
    // The bot is busy, so the host holds the message until its run ends.
    const setStatus = (status: string) =>
      page.evaluate((status) => {
        const fixture = (
          window as unknown as {
            clawtrateFixture: {
              setState: (
                change: (state: {
                  transcripts: Record<string, { outbox: Array<{ status: string }> }>;
                }) => unknown,
              ) => void;
            };
          }
        ).clawtrateFixture;
        fixture.setState((state) => {
          const key = "agent:otto:disk-space";
          const transcript = state.transcripts[key]!;
          return {
            ...state,
            transcripts: {
              ...state.transcripts,
              [key]: {
                ...transcript,
                outbox: transcript.outbox.map((message) => ({ ...message, status })),
              },
            },
          };
        });
      }, status);
    await setStatus("queued");
    const undo = line.getByRole("button", { name: "Undo: attached moon-phase to this task" });
    await expect(undo).toHaveAttribute("aria-disabled", "true");
    await undo.click({ force: true });
    await settle(page);
    expect(await sent(page)).not.toContain("detachLibrarySkill");
    await setStatus("sent");
    await expect(undo).not.toHaveAttribute("aria-disabled");
    await undo.click();
    await expect(line).toHaveText(/Detached moon-phase from this task\./);
  });

  test("F-071: only the latest skill chosen sets the attach line, whichever answer comes first", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
        attached?: Record<string, (answer: unknown) => void>;
      };
      w.attached = {};
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      const offered = (name: string, id: string) => ({
        kind: "your-skill",
        name,
        description: null,
        insert: `/skill ${name}`,
        attach: { skillId: id, revision: "0123456789abcdef" },
      });
      w.clawtrateFixture.invoke = async (command) => {
        const each = command as { type: string; trigger?: string; skillId?: string };
        if (each.type === "attachLibrarySkill")
          return new Promise((done) => (w.attached![each.skillId!] = done));
        const answer = await invoke(command);
        if (each.type !== "readComposerMenu" || each.trigger !== "/") return answer;
        return [offered("moon-phase", "moon"), offered("star-chart", "star"), ...(answer as [])];
      };
    });
    await field(page).click();
    await page.keyboard.type("/moon");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("token-chip")).toHaveAttribute("aria-busy", "true");
    await page.keyboard.press("Backspace");
    await expect(page.getByTestId("token-chip")).toHaveCount(0);
    await page.keyboard.type("/star");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("token-chip")).toHaveText(/star-chart/);
    const answer = (id: string, command: string) =>
      page.evaluate(
        ({ id, command }) =>
          (window as unknown as { attached: Record<string, (answer: unknown) => void> }).attached[
            id
          ]!({ command }),
        { id, command },
      );
    const line = page.getByTestId("skill-attached");
    await answer("star", "s_star_chart");
    await expect(line).toHaveText(/Attached star-chart to this task\./);
    await answer("moon", "s_moon_phase");
    await settle(page);
    await expect(line).toHaveText(/Attached star-chart to this task\./);
  });

  test("F-071: a chip waits while its skill is still being attached, and goes with the message once it is", async ({
    page,
  }) => {
    await open(page);
    await offerAttach(page);
    await record(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
        attached?: (answer: unknown) => void;
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (command) =>
        (command as { type: string }).type === "attachLibrarySkill"
          ? new Promise((resolve) => (w.attached = resolve))
          : invoke(command);
    });
    await field(page).click();
    await page.keyboard.type("/moon");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("token-chip")).toHaveAttribute("aria-busy", "true");
    await page.keyboard.type("for tonight");
    await page.keyboard.press("Enter");
    expect(await sends(page)).toEqual([]);
    await page.evaluate(() =>
      (window as unknown as { attached: (answer: unknown) => void }).attached({
        command: "s_moon_phas_e65dd9b102714cd6a01b",
      }),
    );
    await expect(page.getByTestId("skill-attached")).toHaveText(
      /Attached moon-phase to this task\./,
    );
    await field(page).click();
    await page.keyboard.press("Enter");
    expect(await sends(page)).toMatchObject([
      { text: "/skill s_moon_phas_e65dd9b102714cd6a01b for tonight" },
    ]);
  });

  test("F-070: typing @ lists the bots and the gateway's routines, tagged, and puts the chosen name where it was typed", async ({
    page,
  }) => {
    await open(page);
    await record(page);
    await field(page).click();
    await page.keyboard.type("Ask @");
    const list = page.getByRole("listbox", { name: "Mention a bot, routine or task" });
    await expect(list.getByRole("option").filter({ hasText: "@Marlow" })).toContainText("Bot");
    await expect(list.getByRole("option").filter({ hasText: "@Morning disk check" })).toContainText(
      "Routine",
    );
    // "mar" would list the thread "Trip to the coast in March" too.
    await page.keyboard.type("marl");
    await expect(list.getByRole("option")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(field(page)).toHaveValue("Ask @Marlow ");
    await page.keyboard.type("about the plan");
    await page.keyboard.press("Enter");
    expect(await sends(page)).toMatchObject([{ text: "Ask @Marlow about the plan" }]);
  });
});

for (const size of SIZES) {
  for (const theme of THEMES) {
    test.describe(`composer menu ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      test("F-071: the / menu open over the composer", async ({ page }) => {
        await open(page, theme);
        await field(page).click();
        await page.keyboard.type("/");
        await expect(page.getByRole("option")).toHaveCount(6);
        await settle(page);
        await expect(page).toHaveScreenshot(`composer-menu-${theme}-${size.name}.png`);
      });
      test("F-071: a skill attached to the task from the / menu, its chip and its line with Undo", async ({
        page,
      }) => {
        await open(page, theme);
        await offerAttach(page);
        await field(page).click();
        await page.keyboard.type("/moon");
        await page.keyboard.press("Enter");
        await expect(page.getByTestId("skill-attached")).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`composer-skill-attached-${theme}-${size.name}.png`);
      });
    });
  }
}
