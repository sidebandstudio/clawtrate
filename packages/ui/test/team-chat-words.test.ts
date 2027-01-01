// What a bot team's chat says of who can see it (#4322).
import { expect, it } from "vitest";
import { TEAM_CHAT_WORDS } from "../src/TeamChat.tsx";

it("#4322: who sees what is said of a chat by how its bots talk, and names both ways to send", () => {
  const { sees } = TEAM_CHAT_WORDS;
  expect(sees("Pip", true, "lead")).toBe(
    "Your messages go to Pip, or to the bot you name with @. From this chat, each other bot sees only what it's asked, the goal and its own part. Joining shares no logins, accounts or other chats. Bots here also get the notes shared with this team.",
  );
  expect(sees("Pip", false, "lead")).toContain("only what it's asked and its own part.");
  expect(sees("Pip", true, "open")).toBe(
    "Your messages go to Pip, or to the bot you name with @. Any bot on the team may see messages here, including details from your accounts. Helpers may get only part of the chat. Joining shares no logins, accounts or other chats. Bots here also get the notes shared with this team.",
  );
});
