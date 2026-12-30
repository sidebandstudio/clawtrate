import { expect, it } from "vitest";
import { TEAM_PAGE_WORDS } from "../src/settings/BotTeams.tsx";
import { TEAM_CHAT_WORDS } from "../src/TeamChat.tsx";
import { TEAM_BOX_WORDS } from "../src/team-chat/at-team.tsx";
import { SWITCHED_WORDS } from "../src/team-chat/TeamStart.tsx";

// A helper asked to check a draft may have missed an earlier requirement.
function expectPossibleAudience(words: string) {
  expect(words).toContain("Any bot on the team may see messages");
  expect(words).not.toMatch(/everyone (on the team )?reads|every bot reads|gets the whole chat/i);
}

function expectAccountWarning(words: string) {
  expectPossibleAudience(words);
  expect(words).toContain("including details from your accounts");
  expect(words).toContain("Helpers may get only part of the chat.");
}

it("#6524: Team chat settings warn about account details without sharing access", () => {
  expect(TEAM_PAGE_WORDS.chooseOpenRoute("Fern")).toContain("Fern answers");
  expectAccountWarning(TEAM_PAGE_WORDS.openReads);
  expect(TEAM_PAGE_WORDS.permissions).toBe(
    "Each bot keeps its own permissions. Joining a team shares no logins or private chats.",
  );
});

it("#6524: Who can see this separates the recipient, exposed details and account access", () => {
  const words = TEAM_CHAT_WORDS.sees("Fern", true, "open");
  expect(words).toContain("Your messages go to Fern, or to the bot you name with @.");
  expectAccountWarning(words);
  expect(words).toContain(
    "Joining shares no logins, accounts or other chats. Bots here also get the notes shared with this team.",
  );
});

it("#6524: the empty chat names the default answerer and warns who may see messages", () => {
  const words = TEAM_BOX_WORDS.first("Fern");
  expect(words).toContain("Fern answers, or the bot you name with @.");
  expectPossibleAudience(words);
});

it("#6524: naming one helper chooses who answers without making the message private", () => {
  const words = TEAM_BOX_WORDS.goesTo("Birch");
  expect(words).toContain("Only Birch answers.");
  expectPossibleAudience(words);
});

it("#6524: the switch notice explains the lead and direct @ messages in the old chat", () => {
  for (const empty of [false, true]) {
    const words = SWITCHED_WORDS.body("Fern", empty);
    expect(words).toContain("In this chat, your messages still go to Fern by default.");
    expect(words).toContain("Start a message with @ to send just that message to another bot.");
    expect(words).toContain("messages in the Team chat.");
    expectPossibleAudience(words);
    expect(words.includes("It starts empty.")).toBe(empty);
  }
});

it("#6524: Through the lead still limits helpers to their assignment and any goal", () => {
  for (const goal of [false, true]) {
    expect(TEAM_CHAT_WORDS.sees("Fern", goal, "lead")).toBe(
      "Your messages go to Fern, or to the bot you name with @. " +
        `From this chat, each other bot sees only what it's asked${goal ? ", the goal" : ""} and its own part. ` +
        "Joining shares no logins, accounts or other chats. Bots here also get the notes shared with this team.",
    );
  }
});
