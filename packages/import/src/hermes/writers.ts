// Who wrote what stands in a person's place in a Hermes chat, by the service and the kind of chat its
// session keeps (gateway/session.py `SessionSource`, gateway/config.py `Platform`); never by its text.
// A chat in a Terminal or an app has none: Hermes keeps its own prompts there as it keeps typed words.
import type { OpenClawWriter } from "../types.ts";
import { record, text } from "./why.ts";

type Row = Record<string, unknown>;

const WEBHOOKS = new Set(["webhook", "msgraph_webhook"]);
/** The services Hermes takes messages from (also plugins/platforms/), other agents and rooms of bots. */
const SERVICES = new Set(
  `telegram discord whatsapp whatsapp_cloud slack signal mattermost matrix email sms bluebubbles relay
   buzz google_chat irc line ntfy photon raft simplex teams feishu wecom wecom_callback dingtalk qqbot
   weixin yuanbao a2a bot_room`.split(/\s+/),
);
/** The kinds of chat one person writes in. */
const ONE = new Set(["dm", "private"]);

function originOf(session: Row): Row {
  try {
    return record(JSON.parse(String(session.origin_json)));
  } catch {
    return {};
  }
}

/** Whether a session's chat was one to one, as it says itself. */
export const isDirect = (session: Row): boolean => ONE.has(text(session.chat_type) ?? "");

/** Who wrote each message in the person's place of a session's chat; undefined where it isn't said. */
export function writerIn(session: Row): ((message: Row) => OpenClawWriter) | undefined {
  const source = text(session.source) ?? "";
  const kind = text(session.chat_type);
  const origin = originOf(session);
  const name = text(origin.user_name);
  const named = name !== undefined && { name };
  if (WEBHOOKS.has(source)) return () => ({ who: "webhook", ...named });
  const several = kind !== undefined && !ONE.has(kind);
  if (!several && !SERVICES.has(source)) return undefined;
  // The session names one person, whose chat it is. A group's is one person's when its key ends with them.
  const person = text(origin.user_id_alt) ?? text(origin.user_id);
  const theirs = several
    ? person !== undefined && text(session.session_key)?.endsWith(`:${person}`) === true
    : kind !== undefined;
  // Only what came through the service has its id there; Hermes's own prompts have none.
  return (message) => ({
    who: "person",
    ...(theirs && text(message.platform_message_id) !== undefined && named),
  });
}
