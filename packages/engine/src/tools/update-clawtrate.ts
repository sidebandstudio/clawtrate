// The Clawtrate tools for the update of the engine the bot runs on, as the Update engine card in
// Settings › Updates does it. Looking for one changes nothing. An update once the bots finish starts
// at once when the owner's own message began the run; one that stops what is running always asks
// first, on a card. The engine sees it through after the run that asked (`asked-update.ts`), and the
// task says how it went, after the restart too. The app's own update is the person's.
import {
  UPDATE_ENDS_HERE,
  UPDATE_PLACE,
  UPDATE_WORDS,
  type AskedUpdates,
} from "../asked-update.ts";
import { settingRefusal } from "../setting-refusal.ts";
import { settingNotTheOwner } from "../setting-changes.ts";
import { ownersTurn } from "../turns/speaker.ts";
import { UPDATE_CALL, UPDATE_KEY } from "../update-calls.ts";
import { callScope } from "../wire/scopes.ts";
import { CHANGED } from "./asking.ts";
import { ask, heldToRun, runAsks } from "./change-setting.ts";
import { defineTool, refuse, type ToolContext } from "./tool.ts";
import { z } from "zod";

export const UPDATE_TOOL_WORDS = {
  notHere: "Clawtrate can't update itself here. Nothing was changed.",
  notChecked: (why: string) => `Clawtrate couldn't look for an update. ${why} ${UPDATE_ENDS_HERE}`,
  byApp: (computer: string | undefined) =>
    `The Clawtrate app${computer === undefined ? "" : ` on ${computer}`} brings its own updates, this part ` +
    "included. Call check_app_update now, with download true when the person asked for the update " +
    "itself, and tell them only what it answers.",
  begun: "Clawtrate is being updated already. The task where that was asked says how it ends.",
  waiting:
    "An update is waiting for the bots to finish already. The task where it was asked says how it " +
    "ends.",
  noneWaits: "No update a bot was asked for is waiting. Nothing was changed.",
  tooLate: "The update has begun, so it can't be called off.",
  notAsked:
    "You can call it off only when the person asks you to in the chat. Nothing was changed.",
} as const;

/** The engine's own update, for a run whose words are all the owner's; else refuses. */
function held(context: ToolContext): { updates: AskedUpdates; turnId: string } {
  const { updates, record, turnId } = context;
  heldToRun(context);
  if (turnId === undefined || !record.view((state) => ownersTurn(state, turnId)))
    return refuse(settingRefusal(settingNotTheOwner(UPDATE_PLACE), { place: "updates" }));
  return updates === undefined ? refuse(UPDATE_TOOL_WORDS.notHere) : { updates, turnId };
}

/** The version offered and the one running, or the sentence that says there is none to go to. */
async function newer(context: ToolContext, updates: AskedUpdates) {
  const found = await context.waitsFor(updates.check());
  const computer = context.computerName?.();
  // The app there updates it, and the tool for that app is another: nothing failed.
  if (found.result === "failed" && found.reason === "not-packaged" && found.inApp)
    return UPDATE_TOOL_WORDS.byApp(computer);
  if (found.result === "failed") return refuse(UPDATE_TOOL_WORDS.notChecked(updates.why(found)));
  if (found.result === "current") return UPDATE_WORDS.newest(computer, found.current);
  if (found.result === "updated") return UPDATE_WORDS.atNextStart(computer, found.to);
  return { from: found.current, to: found.newest, computer };
}

export const checkForUpdate = defineTool({
  name: "check_for_update",
  description:
    "Looks for a newer version of Clawtrate for the computer you run on, as Settings › Updates " +
    "does. It changes nothing. Use it when the person asks about that computer by name. For " +
    '"update Clawtrate" or "is there an update?" call check_app_update first: it looks for the ' +
    "Clawtrate app they are writing from, which this doesn't. Returns the version it is on and the one that is out.",
  input: {},
  async run(_input, context) {
    const found = await newer(context, held(context).updates);
    if (typeof found === "string") return found;
    const on = found.computer === undefined ? "" : ` on ${found.computer}`;
    return `Clawtrate${on} is on ${found.from}. ${found.to} is out: update_clawtrate updates it.`;
  },
});

export const updateClawtrate = defineTool({
  name: "update_clawtrate",
  description:
    "Updates Clawtrate on the computer you run on to the newest version, as Update engine in " +
    'Settings › Updates does. Use it only when the person asks for it there; for "update ' +
    'Clawtrate" alone, check_app_update comes first. It restarts Clawtrate there. ' +
    "This usually takes about a minute. With a long chat history it can take longer. when idle, the " +
    "usual one, waits until no bot is at work, you included, so finish your reply after it. when " +
    "now stops every run at once, yours too, so it always asks the person on a card; use it only " +
    "when they said not to wait. It doesn't update the Clawtrate app " +
    "they are writing from: check_app_update downloads that. The task shows a line now, and " +
    "another after the restart that says whether it worked, so don't say yourself that it did. " +
    "cancel_update calls off one that still waits. Returns what was started, or why nothing was.",
  input: {
    when: z
      .enum(["idle", "now"])
      .describe("idle: once no bot is at work. now: at once, stopping every run."),
  },
  ownCard: true,
  async run({ when }, context) {
    const { updates, turnId } = held(context);
    const now = when === "now";
    const standing = () => {
      const at = updates.standing();
      if (at === "left") return UPDATE_TOOL_WORDS.begun;
      return at === undefined || now ? undefined : UPDATE_TOOL_WORDS[at];
    };
    const already = standing();
    if (already !== undefined) return already;
    const found = await newer(context, updates);
    if (typeof found === "string") return found;
    const { from, to, computer } = found;
    heldToRun(context);
    if (now || context.checks?.asks(context) || runAsks(context, callScope(UPDATE_CALL))) {
      await ask(context, UPDATE_KEY, { card: UPDATE_WORDS.card(computer, to, now) });
      // Allow does what the card showed: one that came out meanwhile is another version.
      const still = await newer(context, updates);
      if (typeof still === "string") return still;
      if (still.to !== to) return refuse(CHANGED);
      heldToRun(context);
    }
    const since = standing();
    if (since !== undefined) return since;
    const { botId, taskId, record } = context;
    const { receipt, events } = context.commit("engine.update.asked.bot", {
      ...{ botId, taskId, turnId, from, to },
      ...(computer !== undefined && { computer }),
      ...(!now && record.turnsRunning(turnId) && { waits: true }),
    });
    if (receipt.status === "refused") return refuse(receipt.error ?? UPDATE_TOOL_WORDS.notHere);
    updates.begin(turnId, now);
    context.checks?.repaired(context, () => true);
    const said = String(events.find((event) => event.kind === "message.sent")!.payload.text);
    return (
      `${said} The task shows a line saying so, and one that says how it went after the restart. ` +
      (now
        ? "It stops this run too, so end your reply now."
        : "It begins once no bot is at work, so finish your reply.")
    );
  },
});

export const cancelUpdate = defineTool({
  name: "cancel_update",
  description:
    "Calls off an update of Clawtrate that a bot was asked for with update_clawtrate and that still " +
    "waits for the bots to finish, as Cancel in Settings › Updates does for one the person asked for " +
    "there. Use it when the person asks. One that has begun can't be called off. Returns what was " +
    "done.",
  input: {},
  ownCard: true,
  run(_input, context) {
    const { updates } = held(context);
    if (runAsks(context, callScope(UPDATE_CALL), false)) return refuse(UPDATE_TOOL_WORDS.notAsked);
    const at = updates.standing();
    if (at === "begun" || at === "left") return refuse(UPDATE_TOOL_WORDS.tooLate);
    if (!updates.callOff()) return refuse(UPDATE_TOOL_WORDS.noneWaits);
    return "The update was called off. The task where it was asked shows a line saying so.";
  },
});

/** The tools for the engine's own update. */
export const UPDATE_TOOLS = [checkForUpdate, updateClawtrate, cancelUpdate];
