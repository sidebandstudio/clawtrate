// #6798: first setup and New bot's last step say right over Create what a bot may do without asking
// and what a free model's maker may do with the chats, whole and uncovered with the form still at
// its top, at every size. The form still scrolls to its last control. The fixture is made the
// engine's in one write; OpenCode's models are made up.
import { test, type Locator, type Page } from "@playwright/test";
import type { CatalogModel, ClawtrateState, GatewayAccount } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, pictureOnly, settle } from "./fixture.ts";

const MAKER = "Free. Its maker may use your chats.";
const WORKS =
  "It can change or delete files and run commands on this Mac without checking with you.";
const FIRST_WORKS = "This bot can change or delete files and run commands without asking.";
const FIRST_ASKS = "This bot asks before it changes files or runs commands.";
const [FREE, PAID] = ["opencode/demo-free", "studio/standard"];

/**
 * The fixture as the engine's client has it, in one write: Codex and OpenCode ready, OpenCode with a
 * paid model it starts on and a free one, and the person's yes to its free models.
 */
const onOpenCode = (page: Page) =>
  page.evaluate(
    ([free, paid, note]) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      const account = (provider: string, title: string): GatewayAccount => ({
        ...{ id: `${provider}:${provider}`, provider, label: "Default", type: null, status: "ok" },
        ...{ expiresAt: null, kind: "subscription", made: null, keptBy: null },
        ...{ logoutSupported: false, title, detail: `Through ${title} on this Mac.` },
      });
      const model = (provider: string, id: string, name: string, more = {}): CatalogModel => ({
        ...{ provider, id, name, available: true, levels: [], defaultLevel: null, ...more },
      });
      clawtrateFixture.setState((state) => ({
        ...state,
        freeModelChoice: "chosen",
        connection: { ...state.connection, engine: true, computer: "this Mac" },
        accounts: {
          ...state.accounts,
          ...{ status: "ready", modelsStatus: "ready", error: null, defaultModel: null },
          bindings: [],
          accounts: [account("codex", "Codex"), account("opencode", "OpenCode")],
          models: [
            model("codex", "default", "Codex picks"),
            model("opencode", "default", "OpenCode picks", { startingModelId: paid }),
            model("opencode", paid!, paid!),
            model("opencode", free!, free!, { note }),
          ],
        },
      }));
    },
    [FREE, PAID, MAKER],
  );

/** First setup, or New bot on its last step, on OpenCode. */
async function form(page: Page, first: boolean) {
  await openFixture(
    page,
    first ? "scene=first-bot&access=admin&accounts=none" : `scene=main&${OTTO_DISK}&access=admin`,
  );
  await onOpenCode(page);
  const dialog = page.getByTestId("new-bot");
  if (first) await page.getByRole("button", { name: "Get started" }).click();
  else {
    await page.keyboard.press("ControlOrMeta+n");
    await dialog.getByRole("textbox", { name: "Name" }).fill("Viral");
    await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
    await dialog.getByRole("button", { name: "Next" }).click();
  }
  const plan = dialog.locator('[data-value="opencode:opencode"]');
  await expect(plan).toBeVisible();
  await plan.click();
  await expect(plan).toBeChecked();
  return dialog;
}

/** All of its words are on screen with nothing over them, and end above `below`. */
async function inSight(line: Locator, below: Locator) {
  await expect(line).toBeInViewport({ ratio: 1 });
  const seen = await line.evaluate((element) => {
    const words = document.createRange();
    words.selectNodeContents(element);
    const lines = [...words.getClientRects()];
    return {
      bottom: Math.max(...lines.map((each) => each.bottom)),
      hit: lines.every((each) =>
        [each.left + 2, (each.left + each.right) / 2, each.right - 2].every(
          (x) => document.elementFromPoint(x, (each.top + each.bottom) / 2) === element,
        ),
      ),
    };
  });
  expect(seen.hit).toBe(true);
  const gap = (await below.boundingBox())!.y - seen.bottom;
  expect(gap).toBeGreaterThanOrEqual(0);
  return gap;
}

for (const size of [
  { name: "1440x900", width: 1440, height: 900 },
  { name: "1280x720", width: 1280, height: 720 },
  { name: "1024x700", width: 1024, height: 700 },
  { name: "phone", width: 390, height: 844, phone: true },
])
  test.describe(`what to know before Create, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6765: the permission beside the job is in sight before Next and follows changes on Back", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`);
      await onOpenCode(page);
      await page.keyboard.press("ControlOrMeta+n");
      const dialog = page.getByTestId("new-bot");
      const job = dialog.getByRole("textbox", { name: "What is it for?" });
      const line = dialog.getByTestId("permission-line");
      const next = dialog.getByRole("button", { name: "Next" });
      const back = dialog.getByRole("button", { name: "Back to the picture" });
      const besideJob = async (text: string) => {
        await expect(job).toHaveAccessibleDescription(text);
        await expect(line).toHaveText(text);
        await expect(next).toBeInViewport({ ratio: 1 });
        const field = (await job.boundingBox())!;
        const gap = (await line.boundingBox())!.y - field.y - field.height;
        expect(gap).toBeGreaterThanOrEqual(0);
        expect(gap).toBeLessThan(16);
        await inSight(line, next);
      };
      await besideJob(WORKS);
      await dialog.getByRole("textbox", { name: "Name" }).fill("Heron");
      await job.fill("Keep the notes in order.\n".repeat(16));
      await besideJob(WORKS);
      await pictureOnly(page).toHaveScreenshot(`new-bot-before-next-${size.name}.png`);

      await next.click();
      await expect(line).toHaveText(WORKS);
      await inSight(line, dialog.getByTestId("create"));
      await dialog.getByRole("radio", { name: "Ask me first" }).click();
      await expect(line).toHaveCount(0);
      await back.click();
      await besideJob(
        "Heron asks you before it changes anything or runs a command that changes something.",
      );
      await pictureOnly(page).toHaveScreenshot(`new-bot-after-back-${size.name}.png`);
      await next.click();
      await dialog.getByRole("radio", { name: "Let it work without asking" }).click();
      await back.click();
      await besideJob(WORKS);
    });

    for (const first of [true, false])
      test(`#6798: ${first ? "first setup" : "New bot's last step"} keeps both notices in sight over Create without scrolling, each while its choice is on`, async ({
        page,
      }) => {
        const dialog = await form(page, first);
        const body = dialog.locator(".b-body");
        const create = dialog.getByTestId("create");
        const buttons = dialog.locator(".b-create-pair");
        const maker = dialog.getByText(MAKER, { exact: true });
        const works = dialog.getByText(first ? FIRST_WORKS : WORKS, { exact: true });
        const choose = async (id: string) => {
          await dialog.getByTestId("model-select").click();
          await page
            .getByRole("menu", { name: "Model" })
            .getByRole("menuitemradio", { name: id, exact: true })
            .click();
          await expect(page.getByRole("menu", { name: "Model" })).toHaveCount(0);
        };
        // A paid model says nothing of its maker.
        await choose(PAID!);
        await expect(maker).toHaveCount(0);
        await expect(works).toHaveCount(1);

        await choose(FREE!);
        await expect(dialog.getByTestId("model-select")).toHaveAccessibleDescription(MAKER);
        await expect(create).toBeEnabled();
        const ends = await body.evaluate((each) => each.scrollHeight - each.clientHeight);
        for (const to of [0, ends]) {
          await body.evaluate((each, to) => void (each.scrollTop = to), to);
          await expect(maker).toHaveCount(1);
          await expect(works).toHaveCount(1);
          expect(await inSight(maker, works)).toBeLessThan(16);
          expect(await inSight(works, buttons)).toBeLessThan(16);
          await expect(create).toBeInViewport({ ratio: 1 });
        }
        // Scrolled to its end, the form's last control is whole over the notices.
        const last = first
          ? dialog.locator('[data-starter="keeper"]')
          : dialog.getByTestId("first-request-line");
        await expect(last).toBeInViewport({ ratio: 1 });
        const { y, height } = (await last.boundingBox())!;
        expect(y + height).toBeLessThanOrEqual((await maker.boundingBox())!.y);
        expect(await dialog.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);

        await dialog.getByRole("radio", { name: "Ask me first" }).click();
        await expect(works).toHaveCount(0);
        await inSight(maker, buttons);
        await choose(PAID!);
        await expect(maker).toHaveCount(0);
        await dialog.getByRole("radio", { name: "Let it work without asking" }).click();
        await inSight(works, buttons);
      });

    for (const first of [true, false])
      test(`#6764: ${first ? "first setup" : "Runs on"} shows model, access and first request together before creating`, async ({
        page,
      }) => {
        const dialog = await form(page, first);
        const model = dialog.getByTestId("model-select");
        const ask = dialog.getByRole("radio", { name: "Ask me first" });
        const full = dialog.getByRole("radio", { name: "Let it work without asking" });
        const request = dialog.getByTestId("first-request");
        const create = dialog.getByTestId("create");
        const only = dialog.getByTestId("create-only");
        const job = dialog.getByRole("textbox", { name: "What is it for?" });
        const body = dialog.locator(".b-body");
        const plans = dialog.getByTestId("account-choices");
        const check = async () => {
          await settle(page);
          // The chosen plan is whole in its list, with no slice of a plan or heading over it.
          const seen = await plans.evaluate((list) => {
            const box = list.getBoundingClientRect();
            const rows = [...list.querySelectorAll('.b-group, [role="radio"]')].map((row) => {
              const { top, bottom } = row.getBoundingClientRect();
              return { top, bottom, chosen: row.getAttribute("aria-checked") === "true" };
            });
            return {
              cut: rows.filter((row) => row.top < box.top - 1 && row.bottom > box.top + 1).length,
              whole: rows.some(
                (row) => row.chosen && row.top >= box.top - 1 && row.bottom <= box.bottom + 1,
              ),
            };
          });
          expect(seen).toEqual({ cut: 0, whole: true });
          expect(await body.evaluate((node) => node.scrollTop)).toBe(0);
          for (const field of [model, ask, full, request, create]) {
            await expect(field).toBeInViewport({ ratio: 1 });
          }
          if (first) await expect(job).toBeInViewport({ ratio: 1 });
        };
        await expect(full).toBeChecked();
        await expect(only).toHaveCount(0);
        await check();
        if (first) await job.fill("Keeps my notes in order.");
        await model.click();
        await page.getByRole("menuitemradio", { name: FREE!, exact: true }).click();
        await request.fill("Which notes should I read first?");
        await expect(create).toHaveText("Create and ask");
        await expect(create).toHaveAttribute("data-variant", "primary");
        await expect(only).toHaveText("Create only");
        await expect(only).toHaveAttribute("data-variant", "quiet");
        await expect(only).toBeInViewport({ ratio: 1 });
        await check();
        const works = dialog.getByTestId("permission-line");
        await inSight(dialog.getByText(MAKER, { exact: true }), works);
        await inSight(works, create);
        const kind = first ? "first" : "second";
        await pictureOnly(page).toHaveScreenshot(`bot-${kind}-create-question-${size.name}.png`);
        await ask.click();
        if (first) {
          await expect(works).toHaveText(FIRST_ASKS);
          await inSight(works, create);
        } else await expect(works).toHaveCount(0);
        await check();
        await pictureOnly(page).toHaveScreenshot(`bot-${kind}-ask-first-${size.name}.png`);
      });
  });

// The smallest window the Mac app allows, what is left of it with text at 150%, and two phones.
for (const size of [
  { name: "900x560", width: 900, height: 560 },
  { name: "900x560 with text at 150%", width: 600, height: 373 },
  { name: "390 px", width: 390, height: 844, phone: true },
  { name: "320 px", width: 320, height: 568, phone: true },
])
  test.describe(`first setup at ${size.name}`, () => {
    test.use(contextFor({ ...size, height: 900 }));

    test("#7459: what the bot does without asking is whole in sight over Create whenever Create can be pressed, also with a long job", async ({
      page,
    }) => {
      const dialog = await form(page, true);
      const create = dialog.getByTestId("create");
      const line = dialog.getByText(FIRST_WORKS, { exact: true });
      const shortcut = dialog.getByRole("button", { name: "Ask me first" });
      const job = dialog.getByRole("textbox", { name: "What is it for?" });
      await dialog.getByTestId("model-select").click();
      await page.getByRole("menuitemradio", { name: FREE!, exact: true }).click();
      await page.setViewportSize({ width: size.width, height: size.height });
      const seen = async () => {
        await settle(page);
        await expect(create).toBeEnabled();
        await expect(create).toBeInViewport({ ratio: 1 });
        await expect(line).toHaveCount(1);
        await expect(shortcut).toBeInViewport({ ratio: 1 });
        await inSight(line, create);
      };
      const top = () => dialog.locator(".b-body").evaluate((body) => void (body.scrollTop = 0));
      await top();
      await seen();
      await inSight(dialog.getByText(MAKER, { exact: true }), line);
      await job.fill("Keeps my notes in order.\n".repeat(16));
      await top();
      await seen();
      // Opened again with that job, as it opens.
      await dialog.getByRole("button", { name: "Close" }).click();
      await expect(dialog).toHaveCount(0);
      await page.getByRole("button", { name: "Get started" }).click();
      await expect(job).toHaveValue(/^Keeps my notes in order\./);
      await seen();
      await pictureOnly(page).toHaveScreenshot(`first-bot-warning-${size.width}.png`);
      await create.focus();
      await page.keyboard.press("Shift+Tab");
      await expect(shortcut).toBeFocused();
      await page.keyboard.press("Enter");
      const status = dialog.getByRole("status").filter({ hasText: FIRST_ASKS });
      await expect(status).toBeFocused();
      await inSight(status, create);
      await pictureOnly(page).toHaveScreenshot(`first-bot-confirmation-${size.width}.png`);
      await expect(shortcut).toHaveCount(0);
      await expect(dialog.getByRole("radio", { name: "Ask me first" })).toBeChecked();
      await page.keyboard.press("Tab");
      await expect(create).toBeFocused();
      await dialog.getByRole("radio", { name: "Let it work without asking" }).click();
      await seen();
    });
  });

test.describe("the plan list in a narrow window", () => {
  test.use(contextFor({ name: "wide", width: 1280, height: 720 }));

  test("#6764: a chosen plan stays in view as the window narrows, also one taller than the list", async ({
    page,
  }) => {
    const dialog = await form(page, true);
    /** Codex with a long plan and one after it. Called again, it is the same plans read again. */
    const read = () =>
      page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => {
          const [codex, ...rest] = state.accounts.accounts.filter(
            ({ id }) => !["codex:long", "codex:next"].includes(id),
          );
          const plan = (id: string, title: string) => ({ ...codex!, id, title, label: title });
          const long = plan("codex:long", "The plan for the spring catalogue ".repeat(8).trim());
          const accounts = [codex!, long, plan("codex:next", "Next"), ...rest];
          return { ...state, accounts: { ...state.accounts, accounts } };
        });
      });
    await read();
    const plans = dialog.getByTestId("account-choices");
    const long = plans.locator('[data-value="codex:long"]');
    const next = plans.locator('[data-value="codex:next"]');
    /** How far the plan's top is from the list's, and whether all of it is in the list. */
    const seen = async (plan: Locator) => {
      const [list, row] = [(await plans.boundingBox())!, (await plan.boundingBox())!];
      const top = row.y - list.y;
      return {
        atTop: Math.abs(top) <= 1,
        whole: top >= -1 && top + row.height <= list.height + 1,
        tall: row.height > list.height,
      };
    };
    const narrow = { width: 480, height: 844 };
    await long.click();
    await expect(long).toBeChecked();
    await page.setViewportSize(narrow);
    await expect.poll(() => seen(long)).toEqual({ atTop: true, whole: false, tall: true });
    await next.click();
    await expect(next).toBeChecked();
    await expect.poll(() => seen(next)).toMatchObject({ whole: true, tall: false });
    const scrollTop = () => plans.evaluate((list) => list.scrollTop);
    await page.setViewportSize({ width: 1280, height: 720 });
    await settle(page);
    expect(await scrollTop()).toBe(0);
    await page.setViewportSize(narrow);
    await settle(page);
    await expect.poll(() => seen(next)).toMatchObject({ whole: true, tall: false });
    expect(await scrollTop()).toBeGreaterThan(0);
    // The plans read again leave the list where the person scrolled it.
    await plans.evaluate((list) => void (list.scrollTop = 0));
    await settle(page);
    expect(await scrollTop()).toBe(0);
    await read();
    await settle(page);
    expect(await scrollTop()).toBe(0);
    await expect(next).toBeChecked();
  });
});
