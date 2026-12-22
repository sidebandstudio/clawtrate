// The cards under a bot's reply that name the sites its words link (#4314): which links get one,
// what it shows and says, and when it comes. That nothing is fetched, that it opens as its link
// does, and which messages show it are in e2e-engine/link-sites.spec.ts; how a site is named, in
// packages/ui/test/link-sites.test.ts.
import { test, type Page } from "@playwright/test";
import type { TranscriptItem } from "../packages/core/src/index.ts";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";
import { onEngine, TASK, type Fixture } from "./link-chips-helpers.ts";

/** Otto's disk task on the engine, with a reply of these words at its end: its message. */
async function reply(page: Page, words: string) {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`);
  await onEngine(page);
  const item: TranscriptItem = {
    id: "h-link-sites:1",
    role: "assistant",
    timestamp: NOW.getTime(),
    model: null,
    blocks: [{ kind: "text", text: words }],
  };
  await page.evaluate(
    ({ task, item }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const transcript = state.transcripts[task]!;
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [task]: { ...transcript, items: [...transcript.items, item] },
          },
        };
      });
    },
    { task: TASK, item },
  );
  const message = page.locator('[data-item="h-link-sites:1"]');
  await expect(message.locator(".bubble").first()).toBeVisible();
  return message;
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The sites a reply links, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#4314: a link whose words name another site has a card with its address's real site, under the reply's words", async ({
      page,
    }) => {
      const message = await reply(
        page,
        "Sign in at [bank.example.com](https://bank.example.com@sign-in.example.org/account) today.",
      );
      const card = message.getByTestId("link-site");
      await expect(card).toHaveText("sign-in.example.org");
      await expect(card).toHaveAccessibleName("sign-in.example.org");
      const bubble = (await message.locator(".bubble").boundingBox())!;
      const box = (await card.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(bubble.y + bubble.height);
    });

    test("#4314: a very long name shows its end, is read out whole, and stays inside the screen", async ({
      page,
    }) => {
      const name =
        "good.example.com.secure-sign-in-and-account-checks.a-long-name-that-goes-on.bad.example";
      const message = await reply(page, `The [account page](https://${name}/account) is new.`);
      const card = message.getByTestId("link-site");
      await expect(card).toHaveText("….a-long-name-that-goes-on.bad.example");
      await expect(card).toHaveAccessibleName(name);
      await expect(card).toHaveAttribute("title", name);
      const box = (await card.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    });

    test("#4314: a name's parts and port stay in their order when its letters run right to left", async ({
      page,
    }) => {
      const message = await reply(page, "Open [the page](http://אבג.דהו.example:8080/) now.");
      const card = message.getByTestId("link-site");
      await expect(card).toHaveText("אבג.דהו.example:8080");
      const lefts = await card.evaluate((el) =>
        [...el.querySelectorAll("bdi > bdi")].map((part) => part.getBoundingClientRect().left),
      );
      expect(lefts).toHaveLength(4);
      expect(lefts).toEqual([...lefts].sort((a, b) => a - b));
    });
  });
}

test.describe("Which of a reply's links have a card", () => {
  test.use(contextFor(SIZES[0]!));

  test("#4314: a file, a mail address, an address in code and the links of a block's Preview have none", async ({
    page,
  }) => {
    const message = await reply(
      page,
      [
        "See [the report](sandbox:/out/report.docx), [a page](docs/page.html), pip@example.com,",
        "[write](mailto:pip@example.com) and `https://code.example/`.",
        "",
        "```",
        "https://block.example/",
        "```",
        "",
        "```markdown",
        "Read [the notes](https://preview.example/).",
        "```",
        "",
        "Then [the guide](https://tides.example/guide).",
      ].join("\n"),
    );
    await message.getByRole("tab", { name: "Preview" }).click();
    await expect(message.getByRole("link", { name: "the notes" })).toBeVisible();
    await expect(message.getByTestId("link-site")).toHaveText(["tides.example"]);
  });

  test("#4314: the same address twice has one card, and a list of twelve sources none", async ({
    page,
  }) => {
    const twice = await reply(
      page,
      "[The guide](https://tides.example/guide), and [the guide](https://tides.example/guide) again.",
    );
    await expect(twice.getByTestId("link-site")).toHaveText(["tides.example"]);
    const list = await reply(
      page,
      Array.from({ length: 12 }, (_, at) => `- [Source ${at}](https://source-${at}.example/)`).join(
        "\n",
      ),
    );
    await expect(list.locator(".bubble").getByRole("link")).toHaveCount(12);
    await expect(list.getByTestId("link-sites")).toHaveCount(0);
  });

  test("#4314: the card comes with the whole reply, never while the reply is written", async ({
    page,
  }) => {
    await openFixture(page, `scene=run-streaming&${OTTO_DISK}&panel=closed`);
    await onEngine(page);
    const setRun = (change: Record<string, unknown>) =>
      page.evaluate(
        ({ task, change }) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => {
            const transcript = state.transcripts[task]!;
            const runs = transcript.runs.map((run) =>
              run.id === "run-live" ? { ...run, ...change } : run,
            );
            return {
              ...state,
              transcripts: { ...state.transcripts, [task]: { ...transcript, runs } },
            };
          });
        },
        { task: TASK, change },
      );
    const text = "Read [the guide](https://tides.example/guide) first.";
    await setRun({ text });
    await expect(page.getByTestId("reply-writing")).toBeVisible();
    await expect(page.getByTestId("link-site")).toHaveCount(0);
    await setRun({ state: "completed", textComplete: true, text, endedAt: NOW.getTime() });
    const turn = page.getByTestId("live-turn");
    await expect(turn).toContainText("Read the guide first.");
    await expect(turn.getByTestId("link-site")).toHaveText(["tides.example"]);
  });
});
