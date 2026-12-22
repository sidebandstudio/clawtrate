import { expect, it, vi } from "vitest";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { chatMenuRows } from "../src/presentation/chat-menu.ts";
import { barBack, barTaskInfo, chatBarActions } from "../src/presentation/vertical-bar.ts";

it("F-622: the native Back item carries its test ID, placement and action", () => {
  const back = vi.fn();
  const leading = barBack("Back to bots", back);

  expect(leading).toMatchObject({
    id: "back",
    symbol: "chevron.backward",
    title: "Back to bots",
    group: "leading",
    enabled: true,
  });
  leading.press();
  expect(back).toHaveBeenCalledOnce();
});

it("F-668: a chat puts quiet Back and More controls in the same order on the rail", () => {
  const back = vi.fn();
  const more = vi.fn();
  const menu = { offer: 1, rows: chatMenuRows(3, true, (text) => text) };
  const items = chatBarActions("Back to bots", back, "More chat actions", menu, more);
  expect(items.map(({ id, group, quiet }) => ({ id, group, quiet }))).toEqual([
    { id: "back", group: "leading", quiet: true },
    { id: "chat-more", group: "leading", quiet: true },
  ]);
  expect(items[1]?.menu).toEqual(menu);
  items[0]!.press();
  const choice = { offer: 1, id: "details" } as const;
  items[1].choose(choice);
  expect(back).toHaveBeenCalledOnce();
  expect(more).toHaveBeenCalledExactlyOnceWith(choice);
});

it("F-622: Task info carries the redacted bot name and the title pill's hint", () => {
  const secrets = createSecrets();
  secrets.learn("connection", JSON.stringify({ token: "fixture-secret" }));
  const press = vi.fn();
  const action = barTaskInfo("Bot fixture-secret", secrets.redact, press);

  expect(action).toMatchObject({
    id: "title-pill",
    title: "Task info",
    label: `Bot ${REDACTED}`,
    hint: "Opens task info",
  });
  action.press();
  expect(press).toHaveBeenCalledOnce();
});
