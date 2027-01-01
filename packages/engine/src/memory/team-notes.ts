// A share names a note for as long as the note keeps its id. Its words stay in the bot's file.
import type { DatabaseSync } from "node:sqlite";
import { writeMeta } from "../schema.ts";
import type { Decider, Projector } from "../types.ts";

const PREFIX = "team-note:";
const key = (teamId: string, entryId: string) => PREFIX + teamId + ":" + entryId;
export const MAX_TEAM_NOTES = 5;
export type TeamNote = { teamId: string; entryId: string; botId: string };

export function sharedNotes(db: DatabaseSync, teamId?: string): TeamNote[] {
  const prefix = teamId === undefined ? PREFIX : key(teamId, "");
  // The prefix ends in ':'. Its immediate successor bounds a range on meta's primary key.
  return db
    .prepare("SELECT key, value FROM meta WHERE key >= ? AND key < ? ORDER BY key")
    .all(prefix, prefix.slice(0, -1) + ";")
    .map((row) => {
      const name = String(row.key);
      const end = name.lastIndexOf(":");
      return {
        teamId: name.slice(PREFIX.length, end),
        entryId: name.slice(end + 1),
        botId: String(row.value),
      };
    });
}

export const NOTE_DECIDERS: Record<string, Decider> = {
  // Engine-only, after the app's call has checked the exact item it listed.
  "teamNote.share"(state, { payload }) {
    const { botId, teamId, entryId } = payload;
    const team = state.botTeams().find((t) => t.id === teamId);
    if (
      !team ||
      typeof botId !== "string" ||
      typeof entryId !== "string" ||
      !team.members.some((m) => m.botId === botId) ||
      state.bot(botId)?.status !== "ready"
    )
      return { refused: "Choose a team this bot belongs to." };
    if (state.googleReads(botId).length)
      return {
        refused: "This bot may have read a Google account, so it can’t share notes with a team.",
      };
    const notes = state.sharedNotes(team.id);
    if (notes.some((n) => n.entryId === entryId)) return { events: [], effects: [] };
    if (notes.length >= MAX_TEAM_NOTES)
      return { refused: "A team can have up to five shared notes. Stop sharing one first." };
    return {
      events: [{ kind: "teamNote.shared", payload: { botId, teamId, entryId } }],
      effects: [],
    };
  },
  "teamNote.unshare"(state, { payload: { teamId, entryId } }) {
    const note =
      typeof teamId === "string" && state.sharedNotes(teamId).find((n) => n.entryId === entryId);
    return { events: note ? [{ kind: "teamNote.unshared", payload: note }] : [], effects: [] };
  },
};

export const NOTE_PROJECTORS: Record<string, Projector> = {
  "teamNote.shared"(db, { payload }) {
    const { teamId, entryId, botId } = payload as TeamNote;
    writeMeta(db, key(teamId, entryId), botId);
  },
  "teamNote.unshared"(db, { payload }) {
    const { teamId, entryId } = payload as TeamNote;
    db.prepare("DELETE FROM meta WHERE key = ?").run(key(teamId, entryId));
  },
};

/** Run inside a team or bot change, after replacing its members or deleting its rows. */
export function dropDepartedNotes(db: DatabaseSync) {
  db.prepare(`DELETE FROM meta WHERE key GLOB 'team-note:*'
    AND NOT EXISTS (SELECT 1 FROM bot_team_members
      WHERE team_id = substr(meta.key, ?, instr(substr(meta.key, ?), ':') - 1)
        AND bot_id = meta.value)`).run(PREFIX.length + 1, PREFIX.length + 1);
}
