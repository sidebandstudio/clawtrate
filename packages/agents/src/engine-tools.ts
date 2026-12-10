// The engine's own tools, as the adapters see them when a bot asks first: which of them run with
// no card. The engine's tool server is known by the name the
// engine gives it at launch (`TOOL_SERVER_NAME`), never by a tool's name alone.

/** The name each program knows the engine's own tool server by. */
export const TOOL_SERVER_NAME = "clawtrate";

/**
 * The engine's tools that need no card when asking: each reaches only the person or the bot
 * itself. A tool not listed asks, so a tool added later asks until it is put here.
 */
export const OWN_TOOLS: ReadonlySet<string> = new Set([
  // Puts a question to the person; the person's answer is all it does.
  "ask_question",
  // Hands the person a file from the bot's own folder, in the task they are reading.
  "send_file",
  // Changes the bot's own name, with a line in the task the person can undo.
  "rename_bot",
  // Changes the bot's own picture.
  "set_bot_picture",
  // Starts a task of the bot's own, whose turns ask first as this one's do.
  "start_task",
  // Reads a task the engine lets this bot read; it changes nothing.
  "read_task",
]);
