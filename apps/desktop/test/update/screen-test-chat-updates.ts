// The screen test's build alone has both: a test asks for chat updates, every other one sees the
// app as it ships. Main and the preload read the same answer.
export { observeUpdates } from "../../src/main/chat-updates.ts";
export const CHAT_UPDATES = process.env.UPDATE_SCREEN_TEST_CHAT === "on";
