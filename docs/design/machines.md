# One home for your bots, each working on a machine you choose

One machine holds every bot: its record, tasks, memory and routines. The person picks the one that is always on. Each bot then has a "Works on" setting, which names the machine where its agent program runs and where its working folder is. This is the design for spike #2529. It builds nothing. Its sub-issues, #2530 to #2536, are built from it.

The maintainer settled the design direction on 2026-12-13. Each of the four open choices took answer A, and layout A was chosen for both Machines and Works on. `docs/decisions.md` records the rules, under "A machine bots work on: what it lets the home do" and "A machine bots work on: while it is away". **Established** marks what the repository shows today. **Decided** marks a settled choice, with the options considered in one line after it.

**What this doesn't decide.** Turning on running bots on another machine, and granting the new permission that allows it, is a separate decision. This design says how it works once that decision is made. It doesn't switch it on, and it grants nothing.

Two words are used here and never on a screen:

- **The home** is the machine whose engine holds every bot. The screens call it by its name, such as "Mac mini".
- **A working machine** is a machine that has joined the home as a place bots work. The home can be one too: a bot can work on the home itself.

The pictures are dark, at desktop 1440 and phone width 390, with fixture bots and today's tokens and words. Mac mini is the home. MacBook Pro is the Mac the app is open on, and MacBook Air is a working machine that isn't connected. Otto, Rue and Larkspur work on Mac mini, Pip and Quince on MacBook Pro, and Juniper and Yarrow on MacBook Air.

## The page to decide from

![Settings, Machines, layout A at 1440: Mac mini first with "Your bots live here", then MacBook Pro and MacBook Air, each naming the bots that work there.](machines/machines-a-list-dark-1440.png)

_Settings › Machines, layout A: the home first, then each machine bots work on. Switch is gone._

- **What runs where.** The whole agent program runs on the working machine, with that machine's own sign-in. The split is at `AgentAdapter` and `AgentSession`. Everything above them stays at home: the record, the runner, the answers to approvals and questions, routines and search.
- **How the home reaches a working machine.** The working machine dials out to the home over a route that exists today: the SSH forward, Tailscale or the local network. It joins with a work code, good once, and only with consent on both machines. SSH access or a paired phone never grants it. The machine keeps a switch and a permission ceiling of its own, and enforces both itself.
- **A working machine that is away.** A message the home has accepted waits, takes no running slot and can be cancelled. A routine that comes due is skipped and says the machine wasn't connected. A turn cut off before its outcome is known says so, and never restarts by itself.
- **Where a bot's files live.** Its identity, memory and skills stay at home. Its working folder is on the machine it works on.
- **The interface.** Machines keeps today's list and pages, and keeps the machines that run bots apart from paired devices. "Works on" is a new row beside "Runs on", which stays the subscription. A move shows the machine and what the bot runs on there before it commits, and Remove and Leave never choose a subscription. A bot's row in the sidebar doesn't change. The chat and Machines name the machine and when the home last heard from it.

## Contents

1. What is true today
2. What runs where
3. How the home reaches a working machine
4. A working machine that is away
5. Where a bot's files live
6. The interface
7. Open risks
8. What changes in the sub-issues
9. The parity rows

## 1. What is true today

**Established.**

- **The desktop works with one engine at a time.** Settings › Machines tags the machine in use "Your bots" and offers Switch for each other one (`machinesOf` in `packages/ui/src/setup/MachinesSection.tsx`). The other machine's bots leave the sidebar and keep running there.
- **Every bot runs where its engine runs.** The engine starts the person's own `claude` or `codex` with the bot's folder as its working folder. The real adapters are built in one place, `realAgents` in `packages/engine/src/real.ts`.
- **"Runs on" is the subscription**, not the machine (`packages/ui/src/bots/runs-on-words.ts`). No screen on the engine names a bot's machine. The machine shows only as one name for the whole app, in the sidebar's footer and the status strip.
- **No engine talks to another.** Every route today is a client dialling an engine: the desktop's own engine on loopback, `control.sock`, the SSH forward the desktop makes, Tailscale, and the local network's TLS door. There is no relay on the engine. Its only outbound requests are push and update.
- **Devices pair with a code**, good once for 5 minutes and kept only as a hash. A session row already stores its own scopes, and every device today gets `read`, `operate` and `manage` (`DEVICE_SCOPES` in `packages/engine/src/devices/devices.ts`). A command, read or call kind missing from the scope tables is refused.
- **Bring bots over** reads OpenClaw and Hermes on the engine's own machine. Nothing moves bots from one Clawtrate engine to another.
- **The iPhone holds one engine session.** It sees that engine's bots and shows no machine on a bot's profile.

When Clawtrate was a client of an OpenClaw gateway, a node ran a bot's commands while the model stayed on the gateway (#43, F-046). That design was removed in #2547. Three of its rules carry over: consent and the off switch live on the working machine, the machine has a credential of its own made with a one-use code, and the screens name only what was observed ("Last seen 5:31 PM", never "asleep").

## 2. What runs where

**Decided: the whole agent program runs on the working machine, split at `AgentAdapter`/`AgentSession`, with that machine's own sign-in.**

On the home, a remote adapter implements `AgentAdapter`. It forwards `openSession` and the session's six calls (`subscribe`, `startTurn`, `steerTurn`, `interruptTurn`, `respond`, `close`) over the working machine's link, and replays the events that come back. On the working machine, the real Claude Code and Codex adapters run unchanged, with that machine's own environment, `PATH`, program home and sign-in.

Why this seam:

1. **It is already small and plain.** The session is six calls, and its events are a closed set of plain data (`packages/agents/src/adapter.ts`). One input field, `engineToolCard`, is a function; it becomes a name table sent with the session, or a call back to the home.
2. **The runner needs no change.** It already treats a session as something that can close under it, and records every event under a deterministic id. Recovery, Stop, steering, approvals, questions, limits and outcomes work as they do today.
3. **Sign-ins never leave the machine that holds them.** The program, its sign-in and its own conversation store stay on the working machine. The home sends no environment, no program home and no secrets. This is what "The person's machine is theirs" in `AGENTS.md` asks.
4. **It can be tested.** The scripted agent can run behind a remote adapter on a second engine on one computer, which is the check #2531 names.

**Why running only the tools remotely doesn't fit.** Claude Code and Codex run their own built-in tools, such as editing a file or running a command, inside their own process. An adapter can allow or refuse a call, but it can't send one to another machine. Running only the tools on the laptop would mean replacing the program's built-in tools with Clawtrate's, which changes how the person's own program behaves. The turn would also run on the home's sign-in, not the laptop's. The program and its tools are one process on one machine.

**What crosses the link.**

| Item                                                 | Today                                      | With a working machine                                                       |
| ---------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------- |
| `openSession` and the session calls                  | in-process calls                           | small request frames, home to machine                                        |
| The program's events                                 | in-process callback                        | a stream, machine to home. The runner already treats them as program output  |
| Environment, `PATH`, program home, sign-in           | the engine's process                       | the working machine's own. Never sent                                        |
| The working folder                                   | the bot's folder under the engine's folder | under the working machine's own bots folder, named by bot id. Never a path   |
| Identity, memory and skills                          | the bot's folder                           | kept at home, copied into the working folder for a turn (section 5)          |
| Files the person sent                                | copied per task at home                    | copied to the working machine before the turn                                |
| The engine's tools for agents (`/mcp`)               | loopback on the engine                     | a loopback proxy on the working machine, forwarding to the home with a token |
| `send_file`, `set_bot_picture`, Files, changed files | read the folder at home                    | read the working folder through the working machine                          |

A turn still holds its task lane at home while it runs (`MAX_LANES` in `packages/engine/src/worker.ts`), so a remote turn costs the home what a local one does.

## 3. How the home reaches a working machine

### 3.1 The working machine dials out

**Decided.** The working machine opens the link to the home, so it needs no open port behind a router. It uses a route that exists today:

- **The SSH forward.** The desktop already makes one from the laptop to a box (`packages/machines`). It needs no new network path.
- **Tailscale**, from anywhere on the tailnet.
- **The local network**, at home only, through the TLS door with its pinned key.

No relay exists on the engine, and this design adds none. A relay would be new work, with its own issue.

The worker is a mode of the same engine program, `clawtrate-engine work`. On a Mac with the app, the app's engine process runs it; on a machine with no app, `service install` keeps it running as it does `serve`. It needs the agent adapters, the bot file code, the skill linker, a WebSocket client and the loopback tool proxy. It needs no record, no scheduler and no runner. One program is built, signed and updated.

A machine works for one home at a time. That keeps the switch and Leave to one name each: "Let Mac mini run bots here", "Leave Mac mini…".

### 3.2 Joining and leaving

**Decided: a work code, good once, and explicit consent on both machines.**

- **On the home**, a person with `manage` opens Add a machine and makes a work code, good once for 5 minutes. Making it is the home's consent. `control.sock` never makes one, because any program of that user on the home can open that socket, a bot's agent included.
- **On the machine that joins**, its person pastes the code under Settings › Machines › "Let another machine run bots here", and turns on "Let Mac mini run bots here". That press is the machine's consent. On a box with no app, its person runs the join command there with the code.
- **Nothing else grants it.** SSH access to a machine never lets the home run bots there: "Set up over SSH" installs Clawtrate on the box, and the box joins only with a work code confirmed there. A paired phone or app never gets the right to run bots either, and a work code never pairs a device. The two are different codes, different sessions and different lists (section 6.1).
- **The session a work code makes has one scope, `work`**, and nothing else.

Either side can end it at any time:

- **On the working machine:** the switch "Let Mac mini run bots here" turns off at once, there first. The machine refuses new turns itself and stops any running one, and keeps its session for turning on again. "Leave Mac mini…" forgets the session and closes the link.
- **On the home:** "Remove MacBook Air from Mac mini…" revokes the session (`device.revoke`). `sharing.off` revokes it too, with every other session.

When a machine leaves or is removed, the bots that worked there work on the home from their next task. Remove and Leave take effect at once, even while the machine is away, and neither chooses a subscription:

- A bot with a subscription on the home that the person chose for it before keeps it, as long as it is still signed in there.
- Any other bot starts no new work until the person chooses one. Its chat shows "Juniper needs a subscription on Mac mini before it can work there", with Choose…, and sending stays off. A routine that comes due is skipped, with the run status `skipped-no-subscription` and the line "Skipped: Juniper needs a subscription on Mac mini".
- A message that was waiting stays bound to the machine and subscription it was sent for. It never moves to the home on its own, and the person can cancel it.

Their working folders stay on the machine they left. Sign-ins stay on each machine throughout: joining, leaving and removing never move one.

Considered: SSH access alone; the joining machine making the code; this Mac joining in one press; a separate kind of member with its own key and table; the home dialling the machine.

### 3.3 What the `work` scope allows, and the ceiling the machine keeps

**Decided.** Joining lets the home run programs on that machine. The rules below hold on each side. Granting this scope at all is the separate decision named at the top.

On the home:

- `work` is in none of the scope tables and is not the follow scope. By today's rule that a missing kind is refused, a working machine sees no shell, no task and no other bot.
- The home sends a machine only the sessions of bots whose Works on names it. It accepts events only for sessions it opened there.

On the working machine, each rule written there and enforced there:

- It runs a program only in a folder under its own bots folder, named by bot id, never at a path the home sends.
- It uses its own environment and its own sign-in. It accepts no environment, program home or secrets from the home.
- It reads nothing outside that folder for the home. Files, search and `send_file` answer only inside it, through today's no-link file code.
- Its switch is checked before every session it opens, so turning it off refuses work even if the home keeps asking.
- **A permission ceiling of its own.** The machine's person sets the most a bot may do there, one of the engine's permission modes (`read-only`, `ask`, `auto-edit`, `full-access`). A session asked for above it runs at the ceiling, and the machine reports that it did, so the task can say so. The ceiling starts with no limit, so Clawtrate picks no asking policy for the person (F-156). The bot's own "Ask before changes" still applies; the stricter of the two wins.

Joining is still code execution on that machine, through the agent program. A home that is broken into can start a turn there. The ceiling and the switch are what the machine keeps.

## 4. A working machine that is away

The home sees a link as gone within about a minute: the engine pings every socket every 30 seconds (`PING_INTERVAL_MS`) and cuts one that sent nothing since the last ping. A disconnect alone can't tell sleep from a lost network or a closed app, so no screen says "asleep". The screens say "isn't connected", with "Last seen 5:31 PM": the last time the home heard from that machine (rule 17). Only the bots that work on that machine show any of it.

### 4.1 A message to a bot whose machine is away

**Decided: it waits.**

- The message shows "Waiting for MacBook Air" under it only once the home has accepted it, which is when it shows in the person's colour. Before that, it shows today's sending state.
- The turn stays queued and takes no running slot, so other bots carry on. Without that, eight waiting turns would stall every other bot, so the runner needs a hold-and-wake path.
- The person can cancel a waiting message, as they stop any queued turn.
- When the machine is back, waiting turns run in order. A waiting turn stays bound to the machine and subscription it was sent for. It never moves to another on its own, and a change to Works on applies from the bot's next task. To run it elsewhere, the person cancels it and sends it again.
- No push is sent for waiting.

Considered: refusing at once with Try again; running at home this once.

### 4.2 A routine that comes due

**Decided: skipped, and it says why.** The run reads "Skipped: MacBook Air wasn't connected", in today's `Skipped: ‹reason›` form with the stopped mark. It says the machine wasn't connected, never that it was asleep. It makes no task, message or turn. This needs a new run status, `skipped-away`. The run status list is a `CHECK` in the schema (`packages/engine/src/schema.ts`), so the table is made again.

Considered: waiting and running once when the machine is back; running at home; recording a failure.

### 4.3 A turn cut off mid-way

**Decided: failed, with the failure kind `machine-away`.**

- **"Stopped" means a confirmed stop.** It is used only when the person pressed Stop, or the machine's switch turned off, and the working machine reported the program's end before its link closed.
- **An end the home can't confirm is `failed`, kind `machine-away`.** When the home loses a machine's link while a turn runs there, it can't know how the turn ended. The task shows a centred line: "MacBook Air disconnected. We couldn't confirm how this run ended."
- **Its notification says the same, and no more.** A closed phone, and the desktop when it notifies, gets its own fixed sentence: "Disconnected. We couldn't confirm how this run ended." It never uses today's failed-turn sentence, "Couldn't finish.", and never says the run failed or stopped. The title is the bot's name, as for every notification.
- **It never restarts by itself.** The person sends the next message when they choose.
- **The working machine ends its own sessions** when it loses the home, after the same minute. Otherwise a laptop that wakes would keep a program editing files for a turn the home has already ended.
- **Late events are dropped.** When the machine comes back, events of a turn the home has ended are dropped, as the runner drops them today, and the turn's line stays as it is. Changes the bot made to its memory or skills still come home, by the rules of section 5.

Questions and approvals left open when the turn ends are treated differently.

- **A question stays open** (F-672), after a cut-off too. It settles only when the person answers it or presses Dismiss. A separate message from the person is not an answer. An answer given after the turn ended goes to the task as the answer to that question, as it does today, and the turn it starts runs on the bot's machine, or waits for it like any message.
- **An approval belongs to the turn that asked.** Once that turn has ended, `machine-away` included, the approval can't be granted: its card no longer offers Approve, and no answer to it lets a later turn act. If the bot still needs to do the thing, it asks again in a later turn, and that request is a new approval.

The failure kinds are a `CHECK` too, so `machine-away` makes that table again.

![Juniper's chat at 1440: the strip "MacBook Air isn't connected · last seen 5:31 PM" under the title, the line "MacBook Air disconnected. We couldn't confirm how this run ended.", and "Waiting for MacBook Air" under the newest message.](machines/away-chat-dark-1440.png)

_Juniper's chat while MacBook Air is away: the strip, a turn whose end couldn't be confirmed, and a message that waits. Juniper's row in the sidebar is unchanged; its task row says "Waiting"._

![Evening digest's runs at 1440: "Today 7:00 PM, Skipped: MacBook Air wasn't connected", then two runs marked Done.](machines/away-routine-dark-1440.png)

_A routine's runs: the 7:00 PM run was skipped, and says why._

## 5. Where a bot's files live

**Established.** A bot is one folder under the engine's folder. `bot.json` and `CLAUDE.md` are the engine's. `AGENTS.md`, `SOUL.md`, `MEMORY.md`, `USER.md`, `IDENTITY.md`, `memory/` and `skills/` are the bot's own. The bot's own files and its working folder are the same folder: the agent's working folder is the bot's folder.

**Decided: identity, memory and skills stay at home, and the working folder is on the machine the bot works on.**

- **At home:** the bot's identity and instructions (`AGENTS.md`, `SOUL.md`, `IDENTITY.md`, `USER.md`), its memory (`MEMORY.md`, `memory/`) and its skills (`skills/`). The home's copy is the one the app reads and edits, while the machine is away too.
- **On the working machine:** the working folder, under its own bots folder, named by bot id. Everything the bot makes or changes for its work lives only there.
- **For each turn**, the home sends the machine its current copy of identity, memory and skills, each with its hash. The machine writes them into the working folder, where the program looks for them, and the engine writes `bot.json` and `CLAUDE.md` there from the home's record. The program sees an ordinary folder.
- **At the turn's end**, the machine sends home the files among these that the bot changed, as one batch, each with the hash it was handed at the start.

How an interrupted write is recovered:

- **The home applies a batch in one step.** Every file in it lands, or none does. Each file is written whole, never in place.
- **The machine keeps a batch until the home confirms it.** If the link drops first, the machine sends it again as soon as it reconnects, before it takes a new turn. The home knows each batch by its turn and applies it once.
- **A cut-off turn still sends its batch.** The machine ends the program's session, then collects what it changed. A file the program left half-written comes home as it is, never mixed with the home's copy.
- **Working files are never copied.** A cut-off leaves them as the program left them. Nothing writes over them until the person sends the next message, because the turn never restarts by itself.

How a conflicting edit is recovered:

- **Between turns, the home's copy is the truth.** A person's edit at home is held to the hash they read, the rule `bot.file.write` already follows. An edit against a file that has since changed is refused, and the person sees the newer text.
- **A batch that meets a newer file at home keeps both.** If a person changed a file at home while the turn ran, the home keeps the person's version as the file and saves the bot's version beside it, named for its turn. The task says so in one centred line that names the file: "MEMORY.md was edited on Mac mini during this run. Pip's version is kept beside it." Nothing is lost, and no one's edit is silently undone.

![Pip's chat at 1440: Pip edited MEMORY.md, then the centred line "MEMORY.md was edited on Mac mini during this run. Pip's version is kept beside it."](machines/conflict-dark-1440.png)

_A conflicting edit: the person's version stays the file, Pip's is kept beside it, and the task says so._

Elsewhere:

- **Files and the changed-files list** read the working folder through the working machine. While it's away, the Files tab leads with "MacBook Air isn't connected" and "Juniper's working files show here when it's back", then lists identity, memory and skills under "On Mac mini".
- **Files the person sends** are copied to the working machine before the turn.
- **Changing Works on** starts a working folder on the new machine, with identity, memory and skills from home. The working files stay on the old machine. The agent's conversation starts fresh, because the program keeps it on the old machine; the runner already does this when the subscription changes.
- **Remove and Leave** leave the bots' working folders on the machine.

![Juniper's Files at 1440 while MacBook Air is away: "MacBook Air isn't connected", "Juniper's working files show here when it's back", then AGENTS.md, SOUL.md, MEMORY.md, memory and skills under "On Mac mini".](machines/files-away-dark-1440.png)

_Files while MacBook Air is away: identity, memory and skills come from Mac mini._

![The same Files tab at phone width.](machines/files-away-dark-phone.png)

_Files while the machine is away, at phone width._

Considered: the whole folder at home, sent to the machine for each turn and back; the whole folder on the machine, with the home keeping a copy.

## 6. The interface

The mockups for this design draw two layouts each for Machines and for Works on. Layout A was chosen for both. No screen says "asleep" or "home": the home is always called by its name (rules 17, 18 and 19).

### 6.1 Settings › Machines

**Layout A, list and pages,** keeps today's `MachinesList` and `MachinePage`, with the same card, rows, marks, tag, chevrons and foot link. The home comes first, with the grey line "Your bots live here". Each working machine follows, with a grey line naming its bots, "Pip and Quince work here", and its state: "Connected", or a grey dot with "Last seen 5:31 PM". Switch is gone, and so is "Not in use".

**Layout B, bots by machine,** is one page with no second level. Each machine is a card: a head row with its mark, name, grey line and state, a row for each bot with what it runs on, and a row of actions at the foot.

![Layout A at phone width: the same list, with the "This Mac" tag shortened to fit.](machines/machines-a-list-dark-phone.png)

_Layout A at phone width._

![Layout B at 1440: a card for Mac mini with Otto, Rue and Larkspur, and a card for MacBook Pro with the switch, Pip, Quince and "Leave Mac mini…".](machines/machines-b-cards-dark-1440.png)

_Layout B at 1440: each machine is a card with the bots that work on it._

![Layout B at phone width: the three machine cards, with Remove at the foot of MacBook Air's card.](machines/machines-b-cards-dark-phone.png)

_Layout B at phone width._

**Decided: layout A.** The reasons from the mockups:

- It keeps today's layout and chrome. The change to `MachinesSection.tsx` stays small: the list's words, Switch removed, and new cards on each page.
- It holds up as numbers grow. B lists every bot again, which the sidebar already does. With 15 bots, B is several screens of the 640 px Settings dialog, and Remove sits far from the machine it removes.
- It gives each action a place. The sign-ins, Remove and Leave sit on the page of the machine they belong to. B puts grey action pills inside long cards, and on a phone they wrap after a bot list.
- B's strength is seeing who works where at a glance. A keeps most of that in the list's grey line, with the full list one level down.

**Machines that run bots and paired devices stay apart.** Settings › Machines › Paired devices (F-157) lists the devices paired with the engine, with their state, rename and remove. It manages access to the engine. The machines list manages which computers may run bots. They have different codes, different sessions and different lists, and removing one never removes the other. A machine that runs bots never appears under Paired devices, and a paired device never appears in the machines list.

**Add a machine** becomes a page, not today's SSH sheet. A card of steps holds the work code, with Copy as the page's one filled button, and says where to paste it on the other machine. "Set up over SSH" keeps today's SSH run, which installs Clawtrate on the box. The box joins only with a code confirmed there.

![Add a machine at 1440: a 20-character code, "Good once, for 5 minutes", Copy, "Paste it on the other machine", and "Set up over SSH", whose line says it joins only with a code confirmed there.](machines/machines-a-add-dark-1440.png)

_Add a machine: make a code here, paste it on the machine that joins._

**This Mac's page** shows only on the working machine itself. It holds the switch "Let Mac mini run bots here", the bots that work here, this Mac's own sign-ins, "Bring your bots over" and "Leave Mac mini…". On any other device the page ends in Remove.

![MacBook Pro's own page at 1440: the switch "Let Mac mini run bots here", Pip and Quince, Claude Code signed in, Codex not signed in, "Bring your bots over" and "Leave Mac mini…".](machines/machines-a-this-mac-dark-1440.png)

_This Mac's page: its own switch, its own sign-ins, and Leave._

**A machine that is away** leads its page with "Not connected", "Messages to its bots wait until it's back" and "Last seen 5:31 PM". Remove works at once, while the machine is away too, and chooses no subscription (section 3.2). Its sheet reads "Juniper and Yarrow need a subscription on Mac mini before they can work there. Their working folders stay on MacBook Air." Each bot's row reads "No subscription chosen", or shows the subscription the person chose for it on Mac mini before, if that is still signed in there. Leave, on the working machine, says the same for its bots.

![MacBook Air's page at 1440 with the sheet "Remove MacBook Air from Mac mini?": Juniper and Yarrow need a subscription on Mac mini before they can work there, their working folders stay on MacBook Air, and each bot's row reads "No subscription chosen".](machines/machines-a-remove-dark-1440.png)

_Remove: it chooses no subscription, so Juniper and Yarrow need one on Mac mini._

![The same Remove sheet at phone width.](machines/machines-a-remove-dark-phone.png)

_Remove at phone width._

### 6.2 Works on, separate from Runs on

**Works on** is the machine where a bot's agent program runs. **Runs on** stays the subscription, as it is today, and offers only the subscriptions on the Works on machine. Each keeps one name for one thing (rule 19).

**Layout A, a row with a native menu.** New bot's Account step is titled "Where Marlow works". Its first group, "Works on", is one row with the system's popup menu of machines, each with a subtitle: "This Mac", "Your bots live here", "Last seen 5:31 PM". The second group, "Runs on", is today's list of subscriptions, read from the chosen machine, with "Signed in on MacBook Pro" under each. In a bot's settings, a new group "Where it works" holds the rows Works on and Runs on.

**Layout B, machine cards.** New bot shows a radio card for each machine, with its state. The chosen card unfolds to choose the subscription. A bot's settings have one row, Works on, with the subscription as its grey line, which opens a sheet that chooses both together. The separate Runs on row goes.

![Layout A, New bot at 1440: "Where Marlow works", the Works on row with its menu open on MacBook Pro, Mac mini and MacBook Air, and Runs on listing Claude Code and Codex.](machines/works-on-a-new-bot-dark-1440.png)

_Layout A at 1440: Works on is a row with the system's menu. Runs on lists MacBook Pro's subscriptions._

![Layout A, New bot at phone width, with the menu open.](machines/works-on-a-new-bot-dark-phone.png)

_Layout A at phone width._

![Layout B, New bot at 1440: a radio card for each machine, MacBook Pro chosen and unfolded to Claude Code and Codex.](machines/works-on-b-new-bot-dark-1440.png)

_Layout B at 1440: the chosen machine's card holds its subscriptions._

![Layout B, New bot at phone width.](machines/works-on-b-new-bot-dark-phone.png)

_Layout B at phone width._

**Decided: layout A.** The reasons from the mockups:

- It adds one row and leaves Runs on, its sheet, its limits and Settings › Providers as they are. B removes the Runs on row and rewrites its sheet, which `RunsOnSubscription.tsx`, the parity rows and the site docs all describe.
- A native menu is the platform's own control. It needs no new component, and the iPhone gets the same menu for #2536.
- In the common case every bot works on one or two machines, and the row costs one glance. B spends half the New bot sheet on machines the person rarely changes.
- B's strength is showing each machine's subscriptions before the choice. A shows them as soon as the machine changes, in Runs on below.

**A move shows where the bot goes and what it runs on there, before it commits.** Choosing another machine in Works on doesn't move the bot. It opens the sheet "Move Pip to Mac mini?", which reads "From its next task, Pip works on Mac mini, and its working files stay on MacBook Pro. Choose what it runs on there." and lists the subscriptions signed in on Mac mini.

- **One subscription there** is chosen already.
- **A subscription the person chose for Pip on Mac mini before** is chosen already, if it is still signed in there.
- **Several there, and none chosen before:** none is chosen, and "Move to Mac mini" stays off until the person picks one.
- **A name is not an account.** A subscription on another machine is its own sign-in and may spend another account's allowance, even when both say "Max". The sheet never chooses by a matching name.
- **A choice that is no longer available** leaves the move uncommitted. If the chosen subscription signs out there, or the machine stops being connected, before the move is made, Pip stays where it was and the sheet says why. A machine that isn't connected can't confirm its sign-ins, so a move to it stays off.
- **Nothing signed in there:** the sheet says today's words for that machine ("Claude Code isn't signed in on Mac mini, so it can't run this bot"), and Move stays off.

![Pip's settings at 1440 with the sheet "Move Pip to Mac mini?": Claude Code · Max and Codex · Pro, both signed in on Mac mini, neither chosen, and "Move to Mac mini" turned off.](machines/works-on-a-move-dark-1440.png)

_Moving Pip: Mac mini has two subscriptions, so the person chooses before Move turns on._

![The same move sheet at phone width.](machines/works-on-a-move-dark-phone.png)

_The move sheet at phone width._

The move takes effect from Pip's next task. A task that's running finishes where it started, today's rule for Runs on, and a waiting message stays bound to the machine and subscription it was sent for. After the move, the note reads "Pip works on Mac mini from its next task". In New bot, Runs on follows the same rule each time Works on changes: a subscription is chosen already only when that machine has just one.

![Pip's settings at 1440 after a move: the note "Pip works on Mac mini from its next task", Works on Mac mini, and Runs on Claude Code · Max, signed in on Mac mini.](machines/works-on-a-settings-dark-1440.png)

_A bot's settings after a move: Runs on is the subscription chosen in the sheet._

### 6.3 The header and the sidebar

- **A bot's row in the sidebar doesn't change.** It stays its picture and name (`visual-language.md` §7, #790), while its machine is away too.
- **A task row with a waiting message** shows "Waiting" where its time was.
- **The footer** reports the home, as it does today for the one machine.
- **Chat header.** While the bot's machine isn't connected, today's status strip shows under the title pill, with a neutral dot and no Retry: "MacBook Air isn't connected · last seen 5:31 PM". It names the machine and when the home last heard from it, and shows only in the chats of bots that work there.
- **The transcript** shows "Waiting for MacBook Air" under a message that waits, and "MacBook Air disconnected. We couldn't confirm how this run ended." for a turn cut off (section 4).

The machine a bot works on is always in its settings, under "Where it works". It isn't in the header while the machine is connected, which keeps the header to the bot and the task.

### 6.4 Moving this Mac's bots to the home

Someone with bots in the engine on their laptop moves them to the home through Bring bots over (#2535). The door is "Bring your bots over" on This Mac's page, with the line "Found 2 in Clawtrate on this Mac".

1. **Sources.** A new top row, "From Clawtrate on this Mac", with "2 bots on MacBook Pro". OpenClaw and Hermes stay. The lede reads "Bots come to Mac mini with their chats, memory and skills."
2. **Choose.** Columns "Works on" (MacBook Pro) and "Runs on" (this Mac's Claude Code · Max). Under the list: "Each bot keeps working on MacBook Pro, in the same folder." The button is "Move 2 bots to Mac mini".
3. **Landed.** "2 bots are on Mac mini", then "They still work on MacBook Pro, and their routines are on." The buttons are Done and Open Pip. There is no Undo: moving back is a separate flow.

![Choose at 1440: Pip and Quince ticked, each with its chats, routines and skills, Works on MacBook Pro, Runs on Claude Code · Max, and "Move 2 bots to Mac mini".](machines/move-choose-dark-1440.png)

_Choose: each bot keeps working on this Mac, in the same folder._

This Mac must have joined first, with a work code. If it hasn't, Choose leads with "MacBook Pro hasn't joined Mac mini" and "These bots can keep working here once it joins with a code", with "Join Mac mini…". The move button stays off until it has joined.

![Choose at 1440 before MacBook Pro has joined: the card "MacBook Pro hasn't joined Mac mini" with "Join Mac mini…", the two bots, and "Move 2 bots to Mac mini" turned off.](machines/move-not-joined-dark-1440.png)

_Moving bots before this Mac has joined: the move stays off until it joins with a code._
Each bot's identity, memory and skills move to the home, and its working folder stays where it is. Routines stay on because this Mac's own engine drops the bots once they land, so nothing runs twice. Nothing is deleted from this Mac until the home confirms the move. Both are claims the engine has to make true. No engine-to-engine move exists today; it is a new import source whose reader runs on the working machine's side of the link.

### 6.5 Approvals for each machine (F-156)

The permission ceiling of section 3.3 is a row on This Mac's page, and it shows only on the machine itself: the machine's person sets it, and the home can't. The other devices see it as a value on that machine's page. Each bot's own "Ask before changes" stays in its settings. A task whose turn ran at the ceiling says so in its event line.

The row is "Most a bot may do here", with the grey line "Applies to every bot that works on this Mac" and the system's menu as its value. It starts at "No limit"; the pictures show it set to "Ask before changes".

![MacBook Pro's own page at 1440: the switch, then "Most a bot may do here" set to "Ask before changes", then the bots that work here.](machines/limit-dark-1440.png)

_The permission limit, on the machine's own page._

![The same page at phone width.](machines/limit-dark-phone.png)

_The permission limit at phone width._

### 6.6 Two bots on one machine or folder (F-272)

**Two bots on one machine** is shown on the machine's page, under "Bots that work here", and in the list's grey line. A bot's settings name its machine and nothing more, the rule in `docs/decisions.md` that the same setting is not sharing: two bots set to one machine have the same setting, and the pages say only that.

**Two bots in one folder** can't happen. Each bot's working folder is named by its id under the machine's bots folder, as its folder is under the engine's folder today. The app's client already answers that no other bot shares a bot's folder (`packages/engine-client/src/commands/bot-admin.ts`), and that answer stays.

### 6.7 The iPhone

The iPhone joins the home as a paired device, so it sees every bot through it, with no change to how it joins.

- Home's Recent row shows "Waiting" in neutral text. The Bots rows don't change.
- The chat uses the same strip and lines. A routine's runs show the same line.
- A bot's profile gains "Where it works", with Works on as the same native menu as layout A, and the same move sheet before a move commits (#2536).
- The iPhone can't be a machine bots work on, and its pairing never grants that.

![iPhone chat: the strip "MacBook Air isn't connected · last seen 5:31 PM", the line "MacBook Air disconnected. We couldn't confirm how this run ended.", and "Waiting for MacBook Air".](machines/away-chat-iphone-dark.png)

_The iPhone: the same strip and lines as the desktop._

### 6.8 Where the chosen layouts bend the standard

Each is named here so the build can fix it or keep it on purpose.

- **Rule 15 (the state first)** is bent in A's list. A machine that isn't connected shows "Last seen 5:31 PM" instead of "Not connected", so the row's end stays on one line. Its page leads with "Not connected".
- **Rule 7** shrinks the tag "This Mac" to "This M…" at 390. That is the rule working as written, but the word reads badly. Dropping the tag below a width would read better.
- **Rule 20.** A's Add a machine card has two grey lines. It is a card of steps (a code, then where to paste it), which the rule allows.
- **Rule 22.** The iPhone is drawn only at regular size. Duo folded, upright and wide are not drawn, and neither is light.
- **The native menus** in layout A are drawn as illustrations. The app uses the system's popup menu.

## 7. Open risks

- **Joining is code execution on the working machine.** Any turn is a program run there. The machine needs its permission ceiling and switch, enforced there. Whether to allow it at all is the separate decision.
- **Turns left running.** A laptop that sleeps mid-turn and wakes may keep its program running after the home has ended the turn. The working machine must end those sessions itself.
- **Lanes.** A turn that waits for a machine while holding a lane would stall other bots, eight at a time. Waiting needs the hold-and-wake path.
- **Conflict copies pile up.** Each conflicting batch leaves a second version of a file at home. Nothing cleans them up yet.
- **Conversation continuity.** Changing Works on starts a fresh agent conversation, because the program's own store is on the old machine.
- **Subscriptions belong to each machine.** A subscription's program home is a folder on one machine, checked there before a turn. With working machines, subscriptions, their sign-in checks and their limits belong to each machine. That reaches into Usage and Providers.
- **Schema.** A new failure kind and two new run statuses each make a table again.
- **A bot left without a subscription.** After Remove or Leave, a bot with no subscription chosen on the home does nothing until the person chooses one. Only its chat and its routine runs say so.
- **A Mac home must stay logged in.** The engine's service on a Mac runs only while someone is logged in at its screen.
- **No engine-to-engine move exists** for #2535. Moving bots is new work.
- **`control.sock`.** Any program of the engine's user on the home can make a device code there, a bot's agent included. Work codes must never come from it.
- **How long a message waits.** No expiry is set: a message waits until the machine is back or the person cancels it, one for a machine that was removed included.

## 8. What changes in the sub-issues

Each sub-issue is rewritten to match these decisions. None is built before the separate decision to allow running bots on another machine.

**#2530, a machine joins your always-on engine.** Add the `work` scope and a work code that grants it alone, made only from a `manage` connection, never from `control.sock`, and never redeemable as a device pairing. Joining needs the code and the switch turned on there. Add the home-to-machine frame family on the existing socket, and `clawtrate-engine work` with reconnect. The working machine enforces its switch, its folder rule and its permission ceiling itself. The home lists machines from the `work` sessions, with each one's state and last seen time, apart from paired devices. Remove and Leave take effect at once and choose no subscription. A bot without a confirmed one on its new machine starts no new work: a message to it is refused, and a routine is skipped with `skipped-no-subscription`. Messages that were waiting stay bound to their machine and subscription. Engine tests cover joining, a code without consent, SSH access alone, the switch, and ending from either side, with two engines on one computer.

**#2531, a bot's turn runs on the machine it works on.** Add the remote adapter at `AgentAdapter`/`AgentSession`, the loopback tool proxy on the working machine, the copy of a turn's files before it starts, and `engineToolCard` as a name table. Keep identity, memory and skills at home and send them for each turn. Bring the bot's changes home as one batch per turn, applied once, kept on the machine until confirmed, with a conflict copy when the home's file changed meanwhile. Files and the changed-files list read the working folder through the machine. Tests run the scripted agent on a second engine: a turn's events land at home, Stop ends it, an approval waits for the person, and a batch survives a dropped link.

**#2532, a bot whose machine is away.** Add the hold-and-wake path, so a message the home accepted waits without a running slot, can be cancelled, and runs on its own machine and subscription when the machine is back. Add the run status `skipped-away` for routines, and the failure kind `machine-away` for a turn whose end couldn't be confirmed, each with its table made again, and the notification sentence "Disconnected. We couldn't confirm how this run ended." "Stopped" stays for a confirmed stop. The working machine ends its own sessions when it loses the home. A question left open stays answerable, and an approval left open can't be granted once its turn has ended. Tests drop a working machine mid-turn, send to one that is away, cancel a waiting message, and let a routine come due.

**#2533, Machines shows where bots live and where they work.** Build layout A: the home first with "Your bots live here", each working machine with its bots and last seen time, Switch and "Not in use" removed, and the list kept apart from Paired devices. Add a machine becomes a page with the work code and "Set up over SSH", which joins only with a code confirmed there. This Mac's page gets the switch, its sign-ins, the permission ceiling and Leave. Remove works at once, while the machine is away too, and chooses no subscription: its sheet names the bots that need one on the home and says their working folders stay, and it shows a subscription chosen before only if it is still signed in. Leave says the same on the working machine. UI tests and visual records for each state, with pictures dark first at 1440 and phone width.

**#2534, choose where a bot works.** Add Works on to New bot and a bot's settings as a row with the system's menu, under "Where it works", with Runs on reading the chosen machine's subscriptions. While a machine is away, add the chat strip with its name and last seen time, "Waiting" on the task row and under the message, and the line for a turn whose end couldn't be confirmed. The sidebar's bot row doesn't change. A move opens a sheet that shows the machine and its Runs on choice before it commits: one subscription there is chosen already, with several the person chooses, a matching name never chooses, and a choice that stops being available leaves the move uncommitted. A bot without a confirmed subscription shows the strip with Choose…, and sending stays off. A move takes effect from the next task. UI tests and an engine check, with F-046 in their titles.

**#2535, move this computer's bots to your always-on machine.** Add "From Clawtrate on this Mac" as a Bring bots over source, whose reader runs on the working machine's side of the link, once this Mac has joined with a work code. Each bot's identity, memory and skills move to the home. It keeps working on the laptop, in the same folder, with its routines on. The laptop's engine drops the bots only once the home confirms the move. Engine tests cover a move with tasks, memory and a routine, and one interrupted part way.

**#2536, see and change the machine a bot works on, on the iPhone.** Add "Where it works" to a bot's profile with Works on as a native menu and the same move sheet and rule as the desktop, "Waiting" on Recent, and the same chat strip and lines. The Bots rows don't change. Mobile tests and a Simulator check, with pictures on the iPhone and Duo folded, dark.

## 9. The parity rows

`docs/parity.md` says how each row is met on the engine. Every row stays `todo` until a check whose title begins with its id passes.

- **F-046** (each bot works on a machine the person chooses): Works on, in New bot, a bot's settings and the iPhone's bot profile, a move that shows its machine and subscription before it commits, and the machine in the chat's strip while it is away. #2534, #2536.
- **F-156** (approvals per machine): the permission limit on the machine's own page, enforced there. #2530, #2533.
- **F-272** (shared machine or folder): "Bots that work here" on a machine's page. The folder part reads that a bot's folder is its own. #2533.
- **F-274** (a folder per bot): the working folder on the machine the bot works on, and Files while that machine is away. #2531.
- **F-710** (new): joining with a work code and consent on both machines, ending it from either side, and the machines list apart from paired devices. #2530, #2533.
- **F-711** (new): a message that waits, a routine that is skipped, and a turn whose end couldn't be confirmed. #2532.
- **F-712** (new): the bot's changes to its memory and skills reach home once, after a dropped link too, and a conflicting edit keeps both versions. #2531.
- **F-713** (new): moving this Mac's bots to the home, and the move staying off until this Mac has joined. #2535.
