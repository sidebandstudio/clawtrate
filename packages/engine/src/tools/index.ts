export {
  createToolEndpoint,
  MAX_CALLS_IN_FLIGHT,
  MAX_TOOL_REQUEST_BYTES,
  MAX_TOOL_RESULT_CHARS,
  MCP_PATH,
  TOOLS,
  type ToolEndpoint,
  type ToolEndpointOptions,
} from "./server.ts";
export { MAX_QUESTION_OPTIONS } from "./ask-question.ts";
export { MAX_TASKS_PER_TURN } from "./start-task.ts";
export { READ_TASK_MESSAGE_CHARS, READ_TASK_MESSAGES } from "./read-task.ts";

export { MAX_BOT_CHAIN, MAX_TASK_FILE_BYTES } from "./record.ts";
export { MAX_SENT_FILE_BYTES } from "./send-file.ts";
export { MAX_REPLY_CHARS } from "./message-bot.ts";
export { TASK_FILE_CHUNK_BYTES } from "./files.ts";

/** What an agent is told of the engine's tools, for the start to append to the engine's rules. */
export const TOOLS_RULES =
  "The clawtrate tools act on the app for you: rename_bot and set_bot_picture change your own " +
  "name and picture; send_file hands the person a file from your folder in this task; " +
  "ask_question asks the person something and waits for the answer; start_task starts a new " +
  "task of yours; message_bot sends a message to another bot; read_task reads one of your tasks " +
  "or a task you started. When you need the person to decide or tell you something, call " +
  "ask_question; do not ask in your reply and stop.\n";
