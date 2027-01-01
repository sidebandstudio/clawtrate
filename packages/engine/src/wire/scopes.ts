import { createHash, timingSafeEqual } from "node:crypto";
import { IN_APP_UPDATE } from "../update-calls.ts";
import type { Scope } from "./protocol.ts";

/**
 * The scope each command kind needs from a client. A kind not here is refused, even when the
 * record has a decider for it, so a new command is never open by accident. No table here names
 * `work`: a machine bots work on is refused every kind, and sees no shell, task, bot or device.
 */
export const COMMAND_SCOPES: Readonly<Record<string, Scope>> = {
  "task.create": "operate",
  "message.send": "operate",
  // Settles a message.send whose answer never came, by its own id.
  "message.settle": "operate",
  "task.branch": "operate",
  "task.handTo": "operate",
  "turn.stop": "operate",
  // Scheduling a retry and moving to try again are the engine's own until clients can show a
  // retry apart from a waiting message: no client may send either yet.
  "turn.retry.cancel": "operate",
  // The person's own message sent again at the reset, as a new one, which every app can show.
  "message.at-reset": "operate",
  "queued.cancel": "operate",
  "queued.send-now": "operate",
  "queued.send-with": "operate",
  "queued.take-back": "operate",
  "message.delete": "operate",
  "message.unlink": "operate",
  "message.react": "operate",
  "request.answer": "operate",
  "request.skip": "operate",
  "task.rename": "operate",
  "task.suggestions.dismiss": "operate",
  "task.pin": "operate",
  "task.mark": "operate",
  "task.archive": "operate",
  "task.restore": "operate",
  "tasks.archive": "operate",
  "tasks.restore": "operate",
  "task.delete": "operate",
  "task.model.set": "operate",
  "task.main.new": "operate",
  "bot.create": "manage",
  "bot.duplicate": "manage",
  "bot.rename": "manage",
  "bot.rename.undo": "manage",
  "bot.runs-on.undo": "manage",
  "bot.run-setting.undo": "manage",
  // Any bot's change from its chat to one of the settings `setting-changes.ts` lists, undone from its
  // line: the server holds it to that setting's own command's right too.
  "setting.undo": "manage",
  "bot.make.undo": "manage",
  "bot.update": "manage",
  // Where a bot works, and on what there: as `bot.update` changes what it runs on.
  "bot.relocate": "manage",
  "bot.picture": "manage",
  "bot.remove": "manage",
  "bot.restore": "manage",
  "bot.purge": "manage",
  // A bot team's settings: its bots gain nothing by it, but who works together is a setting.
  "botTeam.create": "manage",
  "botTeam.update": "manage",
  "botTeam.pause": "manage",
  "botTeam.remove": "manage",
  "botTeam.restore": "manage",
  // Its chat is a task of its lead's, opened and stopped as any task is.
  "botTeam.chat": "operate",
  "botTeam.stop": "operate",
  // An app's records are anyone's who may use its bot; what the app is, and who uses it, a setting.
  "app.write": "operate",
  "app.undo": "operate",
  "app.values.set": "operate",
  "app.opened": "operate",
  "app.pin": "operate",
  "app.save": "manage",
  "app.save-page": "manage",
  "app.rename": "manage",
  "app.remove": "manage",
  "widget.remove": "manage",
  "app.restore": "manage",
  "app.purge": "manage",
  "app.version.use": "manage",
  "app.version.setAside": "manage",
  "app.access.set": "manage",
  "import.start": "manage",
  "import.stop": "manage",
  "import.undo.bot": "manage",
  "import.undo.task": "manage",
  "subscription.add": "manage",
  "subscription.rename": "manage",
  "subscription.remove": "manage",
  // A bot's add, which its tool alone makes (`subscription.add.bot`), undone from its line.
  "subscription.add.undo": "manage",
  "subscription.default.set": "manage",
  // It lets a program run on a folder again: the owner's own press, never a paired device's.
  "subscription.home.confirm": "owner",
  "checkin.create": "manage",
  "checkin.team.create": "manage",
  "checkin.update": "manage",
  "checkin.enable": "manage",
  "checkin.confirmTeam": "manage",
  "checkin.disable": "manage",
  "checkin.skip": "manage",
  "checkin.keep": "manage",
  "checkin.remove": "manage",
  "checkin.restore": "manage",
  "checkin.line.undo": "manage",
  "checkin.run": "operate",
  "checkin.run.reviewed": "operate",
  // A call is the task's messages, said instead of typed: what sends a message starts and ends one.
  "call.start": "operate",
  "call.settle": "operate",
  "call.end": "operate",
  "call.heard": "operate",
  "call.feedback": "operate",
  "grant.set": "owner",
  "grant.remove": "owner",
  "settings.set": "manage",
  // Their name on the cards of a shared engine: never set by anyone else.
  "owner.name.set": "owner",
  // The people of a shared engine: only an Owner changes a role or removes someone, and only the
  // original owner takes a routine as theirs, whatever the scope (`devices/roles.ts`).
  "person.role.set": "manage",
  "person.remove": "manage",
  "checkin.claim": "manage",
  // Settles an import.start whose answer never came, by its own id: see `import.started`.
  "import.settle": "manage",
};

/** The scope each read kind needs. A kind not here is refused, as for commands. */
export const READ_SCOPES: Readonly<Record<string, Scope>> = {
  "bot.files": "read",
  "bot.file": "read",
  // A bot's memory items in every scope, the person's profile among them, with who saved each.
  "bot.memory": "read",
  // The person's profile alone, with who saved each item.
  "profile.memory": "read",
  // One of their items as its file holds it, which an edit starts from (#6382).
  "bot.memory.source": "manage",
  "profile.memory.source": "manage",
  // One item a bot replaced in a turn: what it was, what it is, and what it reads now.
  "bot.memory.change": "read",
  // The item one call of `remember` saved, as it is now (#6687).
  "bot.memory.remembered": "read",
  // What a bot has of what a person gave it, and the text of one file it was given (#3857).
  "bot.references": "read",
  // Who last changed each part of what a bot goes by, and who else may, to the owner alone.
  "bot.changes": "read",
  "bots.changers": "read",
  // The bots others deleted, to the owner alone.
  "bots.deleted": "read",
  // Whoever may delete a bot may put one back.
  "bots.removed": "manage",
  // What the bot's program was told to always allow before the engine kept the list.
  "bot.kept-always": "manage",
  "bot.reference": "read",
  // The bot's skills that it works without while it asks first, by name.
  "bot.skills.unused": "read",
  // How the files an answer read stand now, for those named alone (#3867).
  "bot.references.check": "read",
  // What a bot gets when its next turn starts in a task: its memory and instructions among it.
  "task.context": "read",
  "bot.picture": "read",
  "tasks.missing": "read",
  "tasks.archived": "read",
  "messages.search": "read",
  "task.waiting": "read",
  "task.history": "read",
  // What the task's bot handed over with send_file, newest first: names, types and sizes.
  "task.handed": "read",
  // Every message between the task's bot and one other that the task's own requests started.
  "task.exchange": "read",
  // One step of a turn, with its detail as kept: what a snapshot carries of a newer one.
  "task.item": "read",
  // They read another product's folder on this computer.
  "import.homes": "manage",
  "bot.folder.preview": "manage",
  "import.preview": "manage",
  "import.result": "manage",
  // What became of an import.start, by its command's exact id: started, refused, settled or none yet.
  "import.started": "manage",
  "task.file": "read",
  "messages.saved": "read",
  "checkins.list": "read",
  "checkin.get": "read",
  "checkin.created": "manage",
  "checkin.files": "manage",
  "checkin.team": "manage",
  // What became of a bot.create or a bot.duplicate, by its command's exact id.
  "bot.created": "manage",
  "checkin.removed": "read",
  "checkin.runs": "read",
  "checkin.runs.old": "read",
  "checkins.runs": "read",
  "checkins.unread": "read",
  // Whether the team chat a held routine was made for can be used again, and what may be done.
  "checkin.teamRecovery": "read",
  // The same of any routine whose next run would be held for its team.
  "checkin.nextTeam": "read",
  // How many runs started since a time, by bot, routine and source: counts, never a share.
  "work.counts": "read",
  // What runs used by hour or day, by bot, subscription and model: as their programs reported it.
  "usage.buckets": "read",
  // A bot's runs today, against its limit.
  "bot.runs": "read",
  // A bot's tokens this week, against its weekly limit.
  "bot.week": "read",
  // The bot teams, and what deleting one bot for good would take from them.
  "botTeams.list": "read",
  "botTeam.entries": "read",
  "botTeam.asked": "read",
  "bot.teams": "read",
  "app.get": "read",
  "app.source": "read",
  "app.records": "read",
  "app.changes": "read",
  "app.activity": "read",
  "app.export": "read",
  "apps.removed": "read",
  // Why a bot may not answer, from the record and the last look at each program: Get help.
  "help.check": "read",
  // Whether T3 Code is on this computer, never where: what the row in Connections is there for.
  "t3code.look": "read",
  "connection.log": "owner",
  "devices.list": "manage",
  // The people here, their devices and the open invites; never a Member's to see.
  "people.list": "manage",
  "machines.list": "manage",
  // The list of what a task's agent made, changed or removed: names and what happened to each.
  "task.files": "read",
  // A file's bytes and the bot's folder: opening the bot's folder needs operate.
  "task.files.file": "operate",
  "bot.workspace": "operate",
  "bot.workspace.file": "operate",
  "bot.workspace.search": "operate",
  // What the bot's agent offers to run by name: names and the program's words for them.
  "bot.commands": "read",
  "skills.inventory": "read",
  // A skill of the bot's own folder: its instruction file.
  "bot.skill": "read",
  // The skills bots share: the list, one skill's text, and who changed or switched it.
  "library.skills": "read",
  "library.skill": "read",
  // Every file of a skill with its text, a bot's own among them: as `bot.workspace.file`.
  "library.files": "operate",
  "library.history": "read",
  // Each bot's own skills, none of them a copy of a shared one.
  "library.own": "read",
  // What became of a removed subscription's folder, and where it is on the engine's computer.
  "subscription.removal": "manage",
};

// A paired manager gets only the listed Mac operations, only on a host that offers them.
const MAC_CALLS = {
  "computer.set": "owner",
  // One task's own yes, ended.
  "computer.task.end": "owner",
  // What a bot may do on this Mac, and its own change of that, put back.
  "computer.level": "owner",
  "computer.level.undo": "owner",
  "computer.settings": "owner",
  "computer.view": "owner",
  "computer.control": "owner",
  "computer.input": "owner",
} as const;

/** Those of a host that offers no view of its screen. */
const MAC_ACCESS_CALLS: ReadonlySet<string> = new Set([
  "computer.set",
  "computer.task.end",
  "computer.level",
  "computer.level.undo",
  "computer.settings",
]);

/**
 * The scope each call kind needs: a request answered at once that changes something outside the
 * record. A kind not here is refused, as for commands.
 */
export const CALL_SCOPES: Readonly<Record<string, Scope>> = {
  // What this connection's app understands, said before a task is sent to it: it gives nothing.
  "connection.understands": "read",
  // That a task this connection follows is only held, not read: a reply there is left unread.
  "task.unseen": "read",
  // That somebody is at a chat this connection follows: their own phones aren't told of its answer.
  "task.present": "read",
  "message.save": "operate",
  // The owner was told of deleted bots (`bots.deleted`); from anyone else it does nothing.
  "bots.deleted.said": "read",
  "connection.connect": "owner",
  "connection.reconnect": "owner",
  "connection.scope.add": "owner",
  "connection.scope.remove": "owner",
  "connection.finish": "owner",
  "connection.cancel": "owner",
  "connection.disconnect.ask": "owner",
  "connection.disconnect": "owner",
  "connection.forget": "owner",
  "connection.refresh": "owner",
  // Slack and Discord (`chat/service.ts`), which also asks whose device it is: the original owner's
  // or an Owner's, and for a link that is there, the person's who made it.
  "serviceLinks.start": "manage",
  "serviceLinks.channel": "manage",
  "serviceLinks.finish": "manage",
  "serviceLinks.confirm": "manage",
  "serviceLinks.cancel": "manage",
  "serviceLinks.bot": "manage",
  "serviceLinks.use": "manage",
  "serviceLinks.read": "manage",
  "serviceLinks.unlink": "manage",
  "serviceLinks.retry": "manage",
  "serviceLinks.waiting": "manage",
  "serviceLinks.run": "manage",
  "serviceLinks.post": "manage",
  "serviceLinks.dismiss": "manage",
  "serviceLinks.again": "manage",
  ...MAC_CALLS,
  // The menu bar's Stop computer use, from Settings: never a paired manager's.
  "computer.stop": "owner",
  "bot.file.write": "manage",
  // One of the entries `bot.kept-always` lists, taken out of its file.
  "bot.kept-always.remove": "manage",
  // Sharing a bot note with its team and stopping that share.
  "bot.memory.share": "manage",
  "bot.memory.unshare": "manage",
  // One memory item changed or removed, saved as the person's.
  "bot.memory.item": "manage",
  // One item's source changed, only while its file is as it was listed (#6382).
  "bot.memory.edit": "manage",
  // One item removed as it was listed, and its Undo (#6390).
  "bot.memory.remove": "manage",
  "bot.memory.put-back": "manage",
  // An item a bot forgot, put back from its archive as the bot saved it.
  "bot.memory.restore": "manage",
  // An item a bot replaced, put back as it was while it still reads what the bot replaced it with.
  "bot.memory.revert": "manage",
  // A selection of the person’s notes, saved together or taken back.
  "bot.memory.import": "manage",
  "bot.memory.undo-import": "manage",
  // One memory item added, saved as the person's.
  "bot.memory.add": "manage",
  // One added as the person typed it (#6451). An engine from before refuses it, and flattens nothing.
  "bot.memory.write": "manage",
  // One item of the person's profile changed or removed, or added, with no bot named.
  "profile.memory.item": "manage",
  "profile.memory.edit": "manage",
  "profile.memory.remove": "manage",
  "profile.memory.put-back": "manage",
  "profile.memory.add": "manage",
  "profile.memory.write": "manage",
  // A file of the person's given to a bot to use, or taken out of its files again (#3857).
  "bot.reference.add": "manage",
  "bot.reference.remove": "manage",
  // A skill of the bot's own made, or archived, from its settings.
  "bot.skill.add": "manage",
  "bot.skill.remove": "manage",
  "bot.skill.remove-checked": "manage",
  // A skill a bot made or changed in a turn, archived, or put back as it was; or one removed, put back.
  "bot.skill.undo": "manage",
  // A skill shared and switched on for bots, edited, renamed, switched, deleted or brought back: what
  // changes a bot's own skills needs.
  "library.share": "manage",
  "library.edit": "manage",
  "library.rename": "manage",
  "library.switch": "manage",
  "library.delete": "manage",
  "library.delete-checked": "manage",
  "library.restore": "manage",
  "library.undo": "manage",
  // A change a bot made to its own job, instructions or Ask before changes, put back as it was.
  "bot.setting.undo": "manage",
  "task.name.again": "operate",
  // One question asked of a subscription's agent outside any bot or task, its stop, and which
  // subscriptions can answer one: what lets a person send a message.
  "agent.ask": "operate",
  "agent.ask.stop": "operate",
  "agent.ask.subscriptions": "operate",
  // A person's file, a piece at a time, for a message to carry; and one put and not sent, kept for
  // its message or removed.
  "file.put.begin": "operate",
  "file.put.piece": "operate",
  "file.put.end": "operate",
  "file.keep": "operate",
  "file.drop": "operate",
  "agents.look": "read",
  // Usage opened: each signed-in program whose plan's limits were last read a while ago is asked.
  "limits.read": "read",
  // It installs a program on the engine's computer; a paired app may.
  "agent.install": "manage",
  "agent.update": "manage",
  // They start and stop a program's own sign-in, which opens a browser on the engine's computer:
  // only the owner's own app, never a paired device.
  "agent.sign-in": "owner",
  "agent.sign-in.stop": "owner",
  // A sign-in for a person at another computer opens nothing here: a paired app may start it, and
  // only its starter may send its code or stop it (the owner may stop it too). A call's scope is
  // its kind's, never its payload's, so these are calls of their own.
  "agent.sign-in.away": "manage",
  "agent.sign-in.code": "manage",
  "agent.sign-in.away.stop": "manage",
  "device.code.create": "manage",
  // A code for someone new, taken back, or for another device of someone here. `manage` is not
  // enough: a Manager invites Members only, a device nobody was given no one (`devices/invites.ts`).
  "person.invite": "manage",
  "person.invite.cancel": "manage",
  "person.device.code": "manage",
  "device.revoke": "manage",
  "device.join.answer": "manage",
  // Where the calling device itself runs, said by that device's socket alone.
  "device.here": "read",
  "device.rename": "manage",
  "device.owner.set": "owner",
  // Another device's mark, taken back and never given: it lowers what that device may do, and whoever
  // manages the devices may remove it anyway.
  "device.owner.unmark": "manage",
  // The calling device asks to be marked as the owner's own; only the owner can mark it.
  "device.owner.ask": "read",
  // The calling device's own mark, and no other's: read, or taken back.
  "device.owner.get": "read",
  "device.owner.drop": "operate",
  // A work code lets a machine run bots: made only on a connection with `manage`, never by the
  // control socket, which any program of this user on this computer can open.
  "machine.code.create": "manage",
  "machine.remove": "manage",
  // Lets a linked machine bring its own engine's bots here for a while: a person's consent here.
  "machine.move.allow": "manage",
  // The models a linked machine's programs list, asked of them again when told to.
  "machine.models": "manage",
  // Moves this engine's bots to the engine this computer joined, and drops them here.
  "bots.move": "manage",
  // A device's own push address, set or cleared by that device's socket alone.
  "device.push.set": "read",
  "device.activity.set": "read",
  "device.push.clear": "read",
  // It turns every device out, and only the owner's own app can let one in again.
  "sharing.off": "owner",
  // They add or remove an entry in the tunnel program on the engine's computer.
  "tunnel.on": "owner",
  "tunnel.off": "owner",
  "tunnel.look": "read",
  // They open or close the engine's listener on the local network: the person at this computer
  // alone, as for the tunnel, never a paired device away from it.
  "lan.on": "owner",
  "lan.off": "owner",
  // It makes a new key for the engine, which no device paired before knows: as for the network.
  "key.renew": "owner",
  // Whether the bots of a copied engine work here (`copied.ts`).
  "copied.answer": "manage",
  // The engine's own update from its signed feed, which names nothing else: a paired app, a phone
  // among them, may ask for it, as it may install an agent's program. Only the update itself runs
  // anything, and it stops the bots' running turns only when asked to (`now`). Only while the
  // switch is on: a kind with no scope gets the answer of one never heard of, whoever asks.
  ...(IN_APP_UPDATE && {
    "engine.update.check": "manage",
    "engine.update": "manage",
  }),
};

/** What following a stream needs. */
export const FOLLOW_SCOPE: Scope = "read";

const OWNER_SCOPES: readonly Scope[] = ["read", "operate", "manage", "owner"];

export function commandScope(kind: string): Scope | undefined {
  return Object.hasOwn(COMMAND_SCOPES, kind) ? COMMAND_SCOPES[kind] : undefined;
}

export function readScope(kind: string): Scope | undefined {
  return Object.hasOwn(READ_SCOPES, kind) ? READ_SCOPES[kind] : undefined;
}

export function callScope(
  kind: string,
  macComputer: boolean | "access" = false,
  virtualScreen = false,
): Scope | undefined {
  if (virtualScreen && kind === "computer.view") return "manage";
  if (macComputer === "access" && MAC_ACCESS_CALLS.has(kind)) return "manage";
  if (macComputer === true && Object.hasOwn(MAC_CALLS, kind)) return "manage";
  return Object.hasOwn(CALL_SCOPES, kind) ? CALL_SCOPES[kind] : undefined;
}

const digest = (text: string): Buffer => createHash("sha256").update(text).digest();

/** The scopes the owner's secret gives, or undefined for any other credential. */
export function credentialScopes(
  credential: string,
  ownerSecret: string,
): readonly Scope[] | undefined {
  // Digests have one length, so the comparison takes the same time whatever was sent.
  return timingSafeEqual(digest(credential), digest(ownerSecret)) ? OWNER_SCOPES : undefined;
}
