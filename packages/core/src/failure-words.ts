// Words a refused or failed action says, which screens show and compare against.

/** Why forgetting a gateway was refused: another viewer chose a different one meanwhile. */
export const GATEWAY_CHANGED_MESSAGE = "The selected gateway changed. Choose again.";
/** What an open task says when its live updates couldn't be started, after the tries again. */
export const LIVE_UPDATES_NOT_STARTED = "Live updates for this task couldn't be started.";
/** What an open task says once the engine has it no more. */
export const NO_SUCH_TASK = "This task no longer exists.";
/** Why a write stamped on an earlier connection target is not sent (`requireSameGateway`). */
export const CONNECTION_CHANGED =
  "The connection changed since this screen was read, so nothing was sent. Look again, then try again.";
/** The same refusal on the engine, where there is no gateway to name. */
export const CHANGED_WHILE_CHOOSING = "This changed while you were choosing. Choose again.";
/** What a person reads of a press that couldn't be asked of the engine, with no connection (#7254). */
export const ENGINE_AWAY =
  "Clawtrate isn't connected to your bots' computer right now. Try again once it is.";
/**
 * The same of an answer that never came: it may have taken. "didn't confirm" is what screens tell it
 * by where the error's name is lost.
 */
export const ENGINE_UNCONFIRMED =
  "Your bots' computer didn't confirm this. Check whether it changed before you try again.";
/** How Try again says first that its copy went, where the message that never ran may still be there. */
export const SENT_AGAIN = "Your message was sent again.";
/** What the Effort menu says when the bot's effort was changed elsewhere since it was drawn. */
export const EFFORT_CHANGED_ELSEWHERE =
  "The effort was changed elsewhere. Choose again if you still want yours.";
/** A change to a bot's settings that was refused, or didn't go, with nothing more to say. */
export const CHANGE_NOT_SAVED = "That change wasn't saved.";
/** A Create answered again under its id, as after a lost answer, whose bot was removed since. */
export const MADE_THEN_REMOVED = "The bot was made, then removed.";
/** Why a Create from a bot's suggestion was refused where its card can't be used any more. */
export const BOT_PROPOSAL_ANSWERED = "A bot was already made from that suggestion.";
export const BOT_PROPOSAL_EARLIER = "There is a newer suggestion in that chat. Use that one.";
export const BOT_PROPOSAL_GONE = "That suggestion is no longer there.";
/** Whether `said`, why a Create was refused, is that its card can't be used. */
export const isProposalRefused = (said: string): boolean =>
  [BOT_PROPOSAL_ANSWERED, BOT_PROPOSAL_EARLIER, BOT_PROPOSAL_GONE].some((why) =>
    said.includes(why),
  );
/**
 * What the strip adds when bots and tasks couldn't be loaded and the gateway's last answer to
 * every read that failed was one it marks as passing (`answerKind`): only then is it true.
 */
export const DISCOVERY_NOT_READY = "The gateway wasn't ready.";
/** Why a client with `adminOnRequest` asks for admin only at a protected address. */
export const ADMIN_NEEDS_PROTECTED = "Admin access needs an encrypted address.";
