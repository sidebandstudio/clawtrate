// A message written one thing a line (#6453): its lines are drawn as lines, a person's and a
// reply's, also with bold or code in them. Sentences wrapped at a width, a list, a quote and code
// read as before.
import { test } from "@playwright/test";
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
} from "./fixture.ts";

const REQUEST = "Name three fields.\n\nMAP=\nTRAIL=\nTOWN=";
const PLAIN = "MAP=red-valley\nTRAIL=dry\nTOWN=oak-hill\n\nGate one  \nGate two\nGate three.";
const FIELDS = "**Trail:** red\n**Town:** `oak-hill`";
const WRAPPED =
  "Take the **red trail** while it is dry, and turn back at the old mill before\nit gets dark.";
const FORMATTED = [
  FIELDS,
  WRAPPED,
  "- A long item\n  carries on.",
  "> Quoted words\n> carry on.",
  "```\na = 1\nb = 2\n```",
].join("\n\n");

for (const size of SIZES.filter(({ name, phone }) => phone || name === "1440")) {
  test.describe(`A message's lines at ${size.name}`, () => {
    test.use(contextFor(size));

    test(`#6453: lines are drawn as lines, and wrapped sentences run on as before (${size.name})`, async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`);
      await page.evaluate(
        ({ texts, at }) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: {
              setState(change: (state: ClawtrateState) => ClawtrateState): void;
            };
          };
          const key = "agent:otto:disk-space";
          clawtrateFixture.setState((state) => ({
            ...state,
            transcripts: {
              ...state.transcripts,
              [key]: {
                ...state.transcripts[key]!,
                items: texts.map((text, n) => ({
                  id: `lines-${n}`,
                  role: n === 0 ? ("user" as const) : ("assistant" as const),
                  messageId: `lines-${n}`,
                  timestamp: at + n * 1000,
                  model: null,
                  blocks: [{ kind: "text" as const, text, messageId: `lines-${n}` }],
                })),
                runs: [],
                calls: [],
                live: null,
                hasMore: false,
              },
            },
          }));
        },
        { texts: [REQUEST, PLAIN, FORMATTED], at: NOW.getTime() - 600_000 },
      );
      const words = page.locator(".transcript .bubble [data-markdown]");
      await expect(words).toHaveCount(3);
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`message-lines-dark-${size.name}.png`);
      // Text matchers collapse the very line breaks under test.
      expect(await words.nth(0).innerText()).toBe(REQUEST);
      expect(await words.nth(1).innerText()).toBe(PLAIN.replace("one  ", "one"));
      const wrapped = words.nth(2);
      expect(await wrapped.locator("> p").nth(0).innerText()).toBe("Trail: red\nTown: oak-hill");
      expect(await wrapped.locator("> p").nth(1).innerText()).toBe(
        WRAPPED.replaceAll("**", "").replace("\n", " "),
      );
      expect(await wrapped.locator("li").innerText()).toBe("A long item carries on.");
      expect(await wrapped.locator("blockquote").innerText()).toBe("Quoted words carry on.");
      expect(await wrapped.locator("pre").innerText()).toBe("a = 1\nb = 2");
    });
  });
}
