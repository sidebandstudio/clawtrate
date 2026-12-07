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

/** What an agent is told of the engine's tools, for the start to append to the engine's rules. */
export const TOOLS_RULES =
  "The clawtrate tools act on the app for you: rename_bot changes your own name; ask_question " +
  "asks the person something and waits for the answer; start_task starts a new task of yours " +
  "with a first message; read_task reads one of your tasks or a task you started. When you " +
  "need the person to decide or tell you something, call ask_question; do not ask in your " +
  "reply and stop.\n";
