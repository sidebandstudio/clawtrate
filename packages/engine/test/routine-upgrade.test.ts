import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { migrateTo, openDatabase, RETRY_WEEK_MIGRATION } from "../src/schema.ts";
import { recordPath } from "./helpers.ts";

/** Make the older record directly, before retries, turns and schedules kept these facts. */
function upgrade(rows: string) {
  const path = recordPath();
  const before = new DatabaseSync(path);
  try {
    migrateTo(before, RETRY_WEEK_MIGRATION - 1);
    before.exec(rows);
  } finally {
    before.close();
  }
  const db = openDatabase(path);
  onTestFinished(() => db.close());
  return db;
}

it("#6472: upgrading keeps a waiting retry and leaves an old cancellation's weekly limit unknown", () => {
  const db = upgrade(`
    INSERT INTO retries(turn_id, task_id, message_id, subscription_id, at, state, why)
    VALUES ('first','task','one','plan',20,'cancelled','not-runnable'),
           ('next','task','two','plan',30,'scheduled',NULL);
  `);
  expect(db.prepare("SELECT at, state, why, week_json FROM retries ORDER BY at").all()).toEqual([
    { at: 20, state: "cancelled", why: "not-runnable", week_json: null },
    { at: 30, state: "scheduled", why: null, week_json: null },
  ]);
});

it("#6491: upgrading keeps a reported default model in the run and its event without guessing overrides or effort", () => {
  const db = upgrade(`
    INSERT INTO tasks(id,bot_id,title,status,created_at,updated_at,last_sequence)
      VALUES ('task','lead','Notes','done',1,9,2);
    INSERT INTO messages(id,task_id,role,text,status,created_at,ordinal,handed_at)
      VALUES ('one','task','person','First','complete',1,1,2),
             ('two','task','person','Second','complete',6,2,7);
    INSERT INTO turns(id,task_id,message_id,status,created_at,started_at,ended_at)
      VALUES ('a','task','one','finished',1,2,4), ('b','task','two','finished',6,7,9);
    INSERT INTO turn_attempts(turn_id,generation,phase,started_at,updated_at,model)
      VALUES ('a',1,'ended',2,4,NULL), ('b',1,'ended',7,9,'selected');
    INSERT INTO run_use(turn_id,ended_at,agent,model,reported,part)
      VALUES ('a',4,'codex','reported',1,0), ('b',9,'codex','default',1,0);
    INSERT INTO receipts(command_id,kind,accepted_at,result_sequence,status)
      VALUES ('end','turn.end',4,1,'accepted');
    INSERT INTO events(event_id,command_id,task_id,kind,occurred_at,payload_json)
      VALUES ('done','end','task','turn.ended',4,'{"turnId":"a","handed":true}');
  `);
  expect(db.prepare("SELECT ran_model, ran_effort FROM turns ORDER BY id").all()).toEqual([
    { ran_model: "reported", ran_effort: null },
    { ran_model: null, ran_effort: null },
  ]);
  expect(
    db.prepare("SELECT json_extract(payload_json, '$.ranModel') AS model FROM events").get(),
  ).toEqual({ model: "reported" });
});

it("#6496: upgrading distinguishes a kept team chat, a deleted chat with only a receipt, and a personal routine", () => {
  const db = upgrade(`
    INSERT INTO bots(id,name,picture_json,agent,permissions,created_at,status)
      VALUES ('lead','Lead','null','codex','full',0,'ready');
    INSERT INTO tasks(id,bot_id,title,status,created_at,updated_at,last_sequence)
      VALUES ('chat','lead','Review','idle',1,1,0);
    INSERT INTO bot_teams(id,name,lead_bot_id,route) VALUES ('team','Review','lead','open');
    INSERT INTO bot_team_members(team_id,bot_id,role,position) VALUES ('team','lead','Review',0);
    INSERT INTO bot_team_chats(task_id,team_id,route,members_json)
      VALUES ('chat','team','open','[{"botId":"lead","role":"Review"}]');
    INSERT INTO receipts(command_id,kind,accepted_at,result_sequence,status,made_json)
      VALUES ('made','botTeam.chat',1,1,'accepted','["deleted"]');
    INSERT INTO check_ins(id,bot_id,name,text,schedule_json,target,task_id,enabled,made_by,created_at)
      SELECT value,'lead','Review','Check totals','{}','one-task',value,1,'person',1
      FROM json_each('["chat","deleted","personal"]');
  `);
  const read = db.prepare("SELECT team_target, team_confirm_chat FROM check_ins WHERE id = ?");
  expect(JSON.parse(String(read.get("chat")!.team_target)).slice(0, 3)).toEqual([
    "chat",
    "team",
    "lead",
  ]);
  expect(read.get("deleted")).toEqual({ team_target: "unconfirmed", team_confirm_chat: null });
  expect(read.get("personal")!.team_target).toBeNull();
  expect(
    db
      .prepare(`SELECT command_id FROM receipts INDEXED BY receipts_by_team_chat
    WHERE kind = 'botTeam.chat' AND status = 'accepted' AND json_extract(made_json, '$[0]') = ?`)
      .get("deleted"),
  ).toEqual({ command_id: "made" });
});

const original = {
  id: "team",
  leadBotId: "lead",
  route: "open",
  goal: "Check totals",
  members: [
    { botId: "lead", role: "Collect" },
    { botId: "helper", role: "Check" },
  ],
};

/** Same clock time for every edit. Only the sequence tells which team the routine saw. */
function scheduled(
  team: typeof original,
  history:
    | "kept"
    | "personal"
    | "personal saved"
    | "personal pruned"
    | "pruned"
    | "unknown"
    | "another chat"
    | "old roles" = "kept",
) {
  const personal = history.startsWith("personal");
  const opening =
    history === "old roles"
      ? { ...original, members: [original.members[0]!, { botId: "helper", role: "Draft" }] }
      : original;
  const checkIn = {
    id: "repeat",
    target: personal ? "new-task" : "one-task",
    taskId: personal ? null : history === "another chat" ? "other" : "chat",
  };
  const task = history === "personal saved" ? "'solo'" : personal ? "NULL" : "'chat'";
  const db = upgrade(`
    INSERT INTO bots(id,name,picture_json,agent,permissions,created_at,status)
      VALUES ('lead','Lead','null','codex','full',0,'ready'),
             ('helper','Helper','null','codex','full',0,'ready');
    INSERT INTO tasks(id,bot_id,title,status,created_at,updated_at,last_sequence)
      VALUES ('chat','lead','Review','idle',1,1,0);
    INSERT INTO bot_teams(id,name,lead_bot_id,route,goal,revision)
      VALUES ('team','Renamed','lead','open','Check totals',3);
    INSERT INTO bot_team_members(team_id,bot_id,role,position)
      VALUES ('team','lead','Collect',0),('team','helper','Check',1);
    INSERT INTO bot_team_chats(task_id,team_id,route,members_json)
      VALUES ('chat','team','open','${JSON.stringify(opening.members)}');
    INSERT INTO receipts(command_id,kind,accepted_at,result_sequence,status,made_json)
      VALUES ('made','botTeam.chat',1,1,'accepted','["chat"]');
    INSERT INTO events(event_id,command_id,kind,occurred_at,payload_json)
      VALUES ('opened','made','botTeam.created',1,'${JSON.stringify({ team: opening })}'),
             ('changed','made','botTeam.changed',1,'${JSON.stringify({ team })}'),
             ('scheduled','made','checkin.created',1,'${JSON.stringify({ checkIn })}'),
             ('restored','made','botTeam.changed',1,'${JSON.stringify({ team: original })}');
    INSERT INTO check_ins(id,bot_id,name,text,schedule_json,target,task_id,enabled,made_by,created_at,started_by_task)
      VALUES ('repeat','lead','Review','Check totals','{}','one-task',${task},1,'bot',1,'chat');
    ${history.endsWith("pruned") ? "DELETE FROM events WHERE sequence <= 2;" : ""}
    ${history === "unknown" || history === "personal pruned" ? "DELETE FROM events;" : ""}
  `);
  if (history === "personal saved")
    expect(
      db.prepare("SELECT value FROM meta WHERE key='routine-first-task:repeat'").get(),
    ).toEqual({ value: "solo" });
  return db
    .prepare("SELECT team_target, team_confirm_chat FROM check_ins WHERE id='repeat'")
    .get()!;
}

const edits: [string, Partial<typeof original>][] = [
  ["role", { members: [original.members[0]!, { botId: "helper", role: "Draft" }] }],
  ["member", { members: [original.members[0]!, { botId: "other", role: "Check" }] }],
  ["lead", { leadBotId: "helper" }],
  ["route", { route: "lead" }],
  ["goal", { goal: "Write totals" }],
];
it.each(edits)(
  "#6496: restoring the opening %s after scheduling cannot confirm a different team on upgrade",
  (_, patch) => {
    expect(scheduled({ ...original, ...patch })).toEqual({
      team_target: "unconfirmed",
      team_confirm_chat: JSON.stringify(["chat", "team"]),
    });
  },
);

it("#6496: a name change keeps a proven destination, but a missing revision cannot confirm it", () => {
  for (const history of ["kept", "old roles"] as const) {
    const row = scheduled(original, history);
    expect(JSON.parse(String(row.team_target))[0]).toBe("chat");
    expect(row.team_confirm_chat).toBeNull();
  }
  expect(scheduled(original, "pruned")).toEqual({
    team_target: "unconfirmed",
    team_confirm_chat: JSON.stringify(["chat", "team"]),
  });
});

it("#6496: a missing or different original chat cannot be offered for confirmation", () => {
  for (const history of ["unknown", "another chat"] as const)
    expect(scheduled(original, history)).toEqual({
      team_target: "unconfirmed",
      team_confirm_chat: null,
    });
});

it("#6496: a fresh-task schedule made from a team chat and changed to reuse its first future task stays personal", () => {
  for (const history of ["personal", "personal pruned"] as const)
    expect(scheduled(original, history)).toEqual({ team_target: null, team_confirm_chat: null });
});

it("#6496: a fresh-task routine that already saved its first solo task keeps it on upgrade", () => {
  expect(scheduled(original, "personal saved")).toEqual({
    team_target: null,
    team_confirm_chat: null,
  });
});
