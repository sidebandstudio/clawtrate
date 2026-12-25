import { BOT_TEAM_CHAT_READERS } from "./bots/team-chat-reads.ts";
import { BOT_COMMANDS_READERS } from "./bots/agent-commands.ts";
import { BOT_CREATED_READERS } from "./bots/created.ts";
import { LEARNED_READERS } from "./bots/learned.ts";
import { OWN_SETTING_READERS } from "./bots/own-settings.ts";
import { BOT_TEAM_READERS } from "./bots/teams.ts";
import { BRIEF_READERS } from "./briefs/state.ts";
import { CHECKIN_READERS } from "./checkins/reads.ts";
import { UNREAD_ROUTINE_READERS } from "./checkins/unread.ts";
import { readAccess } from "./connections/log.ts";
import { IMPORT_STARTED_READERS } from "./import/started.ts";
import { TASK_READERS } from "./tasks/state.ts";
import { EXCHANGE_READERS } from "./tools/exchange.ts";
import { TOOL_READERS } from "./tools/record.ts";
import { SUBSCRIPTION_READERS } from "./subscriptions/record.ts";
import { TASK_CHANGE_READERS } from "./turns/changes.ts";
import { WORK_COUNT_READERS } from "./turns/counts.ts";
import { RUN_LIMIT_READERS } from "./turns/run-limit.ts";
import { WEEK_LIMIT_READERS } from "./turns/week-limit.ts";
import { USE_READERS } from "./turns/use.ts";
import type { Reader } from "./types.ts";

/** Built-in readers, one a read kind. */
export const READERS: Record<string, Reader> = {
  ...TASK_READERS,
  ...TOOL_READERS,
  ...EXCHANGE_READERS,
  ...BOT_TEAM_CHAT_READERS,
  ...CHECKIN_READERS,
  ...UNREAD_ROUTINE_READERS,
  "connection.log": readAccess,
  ...BRIEF_READERS,
  ...TASK_CHANGE_READERS,
  ...BOT_COMMANDS_READERS,
  ...BOT_CREATED_READERS,
  ...SUBSCRIPTION_READERS,
  ...IMPORT_STARTED_READERS,
  ...LEARNED_READERS,
  ...OWN_SETTING_READERS,
  ...WORK_COUNT_READERS,
  ...RUN_LIMIT_READERS,
  ...WEEK_LIMIT_READERS,
  ...USE_READERS,
  ...BOT_TEAM_READERS,
};
