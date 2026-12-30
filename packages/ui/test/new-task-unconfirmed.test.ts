// A Start as new task whose answer never came: the conversation it was sent from says so once, by
// the error's own fields, never its words, and asks the person to look before sending again.
import { describe, expect, it } from "vitest";
import { unconfirmedNewTask } from "../src/Composer.tsx";

const words =
  "Your bots' computer didn't confirm this. Check whether it changed before you try again.";
const TITLE = "Couldn't confirm your message was sent.";

describe("a new task whose message's answer never came", () => {
  it("F-282: says to check the new task when its task was made", () => {
    const error = Object.assign(new Error(words), { unanswered: true, taskMade: true });
    expect(unconfirmedNewTask(error, "Otto")).toEqual({
      title: TITLE,
      reason: "Check the new task before sending again.",
      wrap: true,
    });
  });

  it("F-282: says to check the bot's tasks when it isn't known whether its task was made", () => {
    const error = Object.assign(new Error(words), { unanswered: true });
    expect(unconfirmedNewTask(error, "Otto")).toEqual({
      title: TITLE,
      reason: "Check Otto's tasks before sending again.",
      wrap: true,
    });
  });

  it("F-282: never reads the case from the words, and offers no Try again", () => {
    const worded = Object.assign(new Error("Check the new task before sending again."), {
      unanswered: true,
    });
    const notice = unconfirmedNewTask(worded, "Otto");
    expect(notice.reason).toBe("Check Otto's tasks before sending again.");
    expect(notice).not.toHaveProperty("retry");
    // `taskMade` counts only beside `unanswered`.
    const alone = Object.assign(new Error(words), { taskMade: true });
    expect(unconfirmedNewTask(alone, "Otto").reason).toBe(
      "Check Otto's tasks before sending again.",
    );
  });
});
