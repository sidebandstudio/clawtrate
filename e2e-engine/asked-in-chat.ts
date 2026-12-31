// A chat in which the person asks the bot Pip to change something in Settings or Computers (#3873),
// on an engine of the check's own (accounts-engine.ts). Pip's agent is scripted: a message of
// `#call <tool> <json>` lines has it call those of the engine's tools, each followed by what the
// tool answered. A second bot, Kit, sends Pip the same in a message, which nobody asked for.

import { expect, type Page } from "@playwright/test";
import type { startAccountsEngine } from "./accounts-engine.ts";
import { command } from "./seed.ts";

type Engine = Awaited<ReturnType<typeof startAccountsEngine>>;
type Call = readonly [tool: string, input: object];

const written = (calls: readonly Call[]) =>
  calls.map(([tool, input]) => `#call ${tool} ${JSON.stringify(input)}`).join("\n");

/**
 * The owner's app on `page`, in the chat of Pip, who asks before changes with `asks`; `more` bots are
 * there too. With `paired`, it is an app on another computer instead.
 */
export async function askingPip(
  page: Page,
  engine: Engine,
  {
    asks = false,
    more = [],
    paired = false,
  }: { asks?: boolean; more?: readonly string[]; paired?: boolean } = {},
) {
  let calls = 0;
  engine.plays.push((text, context = "") => {
    // Another bot's message that starts a task comes as that task's brief, ahead of the words.
    const words = text === "Answer the brief above." ? context : text;
    const called = [...words.matchAll(/^#call (\S+) (.+)$/gmu)];
    if (called.length === 0) return undefined;
    return called.map(([, tool, input]) => ({
      ...{ type: "tool" as const, id: `call-${++calls}`, tool: tool!, tell: true },
      input: JSON.parse(input!) as Record<string, unknown>,
    }));
  });
  const { url } = paired ? await engine.openPaired(page) : { url: await engine.openAsOwner(page) };
  const ids: Record<string, string> = {};
  for (const name of ["Pip", "Kit", ...more])
    ({ botId: ids[name] } = await command<{ botId: string }>(url, ({ connection }) => ({
      ...{ type: "createBot", name, avatar: null, account: null, provider: "claude" },
      ...{ model: "default", effort: null, job: "Keeps the notes." },
      permissions: asks && name === "Pip" ? "ask" : "full",
      stamp: { gatewayId: connection.gatewayId, target: connection.target },
    })));
  const row = (name: string) =>
    page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });
  const open = async (name: string) => {
    await row(name).click();
    await expect(row(name)).toHaveAttribute("aria-current", "true");
  };
  const field = page.getByTestId("composer-input");
  const transcript = page.getByTestId("transcript");
  /** Sent once the run before has ended, so it begins one of its own. */
  const send = async (text: string) => {
    await expect(page.getByRole("button", { name: /^Stop (Pip|Kit)$/ })).toHaveCount(0);
    await field.fill(text);
    await field.press("Enter");
  };
  const status = (words: string) =>
    page.getByTestId("engine-line").getByRole("status").getByText(words, { exact: true });
  const undo = (words: string) => page.getByRole("button", { name: `Undo: ${words}` });
  const card = page.locator('[data-testid="approval-card"][data-state="pending"]');
  await open("Pip");
  return {
    ...{ row, open, send, transcript, card, status },
    botId: ids.Pip!,
    /** What a bot said a tool answered: `words` are in it. */
    said: (words: string | RegExp) =>
      transcript.locator('.msg[data-role="assistant"]').filter({ hasText: words }),
    /** The person asks Pip for these, in one message. */
    ask: (...asked: Call[]) => send(written(asked)),
    /** The line of a change stands, and its Undo puts back what was there. */
    async undone(words: string, back: string) {
      await expect(status(words)).toBeVisible();
      await undo(words).click();
      await expect(status(back)).toBeVisible();
      await expect(undo(back)).toHaveCount(0);
    },
    /** The line of what can't be undone stands, without Undo. */
    async final(words: string) {
      await expect(status(words)).toBeVisible();
      await expect(undo(words)).toHaveCount(0);
    },
    /** The card that says all of `words` waits, and the person allows it. */
    async allow(...words: string[]) {
      for (const each of words) await expect(card).toContainText(each);
      await card.getByRole("button", { name: "Allow", exact: true }).click();
      await expect(card).toHaveCount(0);
    },
    /** Kit has Pip try a change that nobody asked for: Pip is refused with `words`, and says so. */
    async unasked(tool: string, input: object, words: string) {
      await open("Kit");
      const message = written([[tool, input]]);
      await send(written([["message_bot", { bot: "Pip", message, wait: true }]]));
      await expect(
        transcript.locator('.msg[data-role="assistant"]').filter({ hasText: words }),
      ).toBeVisible();
      await expect(card).toHaveCount(0);
    },
  };
}
