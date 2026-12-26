// A bot answers in a Slack channel, and its answer waits for its person in Clawtrate (#4187): found
// in the list, shown whole in the chat it came to, posted once, from here or from Slack's own card.
// The engine is the file's own (accounts-engine.ts) before a stand-in of the service behind Slack
// (packages/engine/test/chat-service-stand-in.ts): no workspace, channel or person is real.

import { expect, test, type Page } from "@playwright/test";
import { CHANNEL, chatService } from "../packages/engine/test/chat-service-stand-in.ts";
import { REPLY, startAccountsEngine } from "./accounts-engine.ts";

const transcript = (page: Page) => page.getByTestId("transcript");
const cardsIn = (page: Page) => transcript(page).getByTestId("service-card");
const need = (page: Page) => page.getByTestId("rail-need");
const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });

/** An engine with a bot, Wren, that its owner linked to the stand-in's channel #rota. */
async function linked() {
  let stop = (): void => {};
  const service = await chatService((end) => (stop = end));
  service.placeName = "#rota";
  const engine = await startAccountsEngine(
    { claude: true, codex: true },
    { chat: { origin: service.origin } },
  );
  const { owner } = engine;
  const { made } = await owner.command("bot.create", { name: "Wren", job: "", agent: "codex" });
  const botId = made[0]!;
  await expect.poll(() => owner.bot(botId)?.status).toBe("ready");
  const call = (kind: string, payload: Record<string, unknown>) =>
    owner.call(`serviceLinks.${kind}`, payload);
  const { request } = (await call("start", { service: "slack" })) as { request: string };
  await call("finish", { request, code: "good" });
  service.mention(request, CHANNEL);
  const { placeId } = CHANNEL;
  // Their direct messages stand to confirm first, until the mention gets here.
  await expect
    .poll(() => owner.state.serviceLinks?.linking)
    .toMatchObject({ step: "confirm", placeId });
  const { linkId } = (await call("confirm", { request, placeId, botId, replaces: null })) as {
    linkId: string;
  };
  const close = async () => {
    await engine.remove();
    stop();
  };
  return { close, engine, linkId, service };
}

test("#4187: an answer that waits for Slack is found in the list, shown whole in its chat and posted once; another person's app has no sign of it", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const { close, engine, linkId, service } = await linked();
  const away = await browser.newPage();
  try {
    await engine.openAsOwner(page);
    await engine.openPaired(away);
    service.deliver(linkId, { threadId: "100.1" });

    // Found without opening the bot, and opened from there.
    await expect(need(page)).toHaveAccessibleName(
      /^Approval: Post this in #rota on Slack\? Posting lets everyone in #rota see it\. From Wren · /,
    );
    await need(page).click();
    const card = cardsIn(page);
    await expect(transcript(page).getByTestId("message-via")).toHaveText("Your Slack account");
    await expect(card.getByRole("heading", { level: 2 })).toHaveText(
      "Post this in #rota on Slack?",
    );
    await expect(card).toContainText("Everyone in #rota sees it.");
    await expect(card.getByRole("article", { name: "The reply" })).toHaveText(REPLY);
    expect(service.texts()).toEqual([]);

    // The same chat on a paired app that nobody said is this person's.
    await botRow(away, "Wren").click();
    await away
      .getByRole("button", { name: /Is the light on\?/ })
      .first()
      .click();
    await expect(transcript(away).getByText(REPLY, { exact: true })).toBeVisible();
    await expect(cardsIn(away)).toHaveCount(0);
    await expect(need(away)).toHaveCount(0);

    await card.getByRole("button", { name: "Post", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(card).toHaveText("Posted in #rota.");
    await expect(card).toBeFocused();
    expect(service.texts()).toEqual([REPLY]);

    // Asked again in the same thread, and posted from Slack's own card while this one is open.
    service.deliver(linkId, { threadId: "100.1", text: "And now?" });
    await expect(cardsIn(page)).toHaveCount(2);
    const next = cardsIn(page).nth(1);
    await expect(next.getByRole("heading", { level: 2 })).toHaveText(
      "Post this in #rota on Slack?",
    );
    await expect.poll(() => service.cards().length).toBe(2);
    const pressed = { kind: "press", card: service.cards()[1]!.card, press: "post", threadId: "" };
    service.deliver(linkId, pressed as never);
    await expect(next).toHaveText("Posted in #rota.");
    expect(service.texts()).toEqual([REPLY, REPLY]);
  } finally {
    await away.close();
    await close();
  }
});

test("#4187: an engine that stops in the middle of Post never posts twice, and the chat says Slack didn't confirm it", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { close, engine, linkId, service } = await linked();
  try {
    await engine.openAsOwner(page);
    service.deliver(linkId, { threadId: "100.1" });
    await need(page).click();
    const card = cardsIn(page);
    await expect(card.getByRole("heading", { level: 2 })).toHaveText(
      "Post this in #rota on Slack?",
    );
    // Slack takes the post, and no word of it ever comes back.
    service.sending = ({ what }) => (what.as === "post" ? "silent" : { outcome: "posted" });
    await card.getByRole("button", { name: "Post", exact: true }).click();
    await expect(card.getByRole("heading", { level: 2 })).toHaveText("Posting…");
    await expect(card.getByRole("button")).toHaveCount(0);
    await expect.poll(() => service.texts()).toEqual([REPLY]);

    await engine.restart();
    await expect(card.getByRole("heading", { level: 2 })).toHaveText("Slack didn't confirm it");
    await expect(card).toContainText("Look in #rota before you post it yourself.");
    await expect(card.getByRole("button")).toHaveCount(0);
    expect(service.texts()).toEqual([REPLY]);
  } finally {
    await close();
  }
});
