import { expect, it } from "vitest";
import { TOOLS_RULES, TOOLS_RULES_ELSEWHERE } from "../src/tools/index.ts";
import { makeBot } from "../src/tools/make-bot.ts";
import { MAIN_CHAT_MARKDOWN } from "../src/wire/frames.ts";

it("#8638: the side-task reply offers the main chat without calling make_bot or naming a bot", () => {
  expect(MAIN_CHAT_MARKDOWN).toBe("[Open main chat](clawtrate-chat:main)");
  for (const words of [TOOLS_RULES, makeBot.description]) {
    expect(words).toContain(
      `only from your main chat. End that reply with this exact Markdown link: ${MAIN_CHAT_MARKDOWN}`,
    );
  }
  expect(TOOLS_RULES_ELSEWHERE).not.toContain(MAIN_CHAT_MARKDOWN);
});
