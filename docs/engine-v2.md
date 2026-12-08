# The engine

How the engine is built, how to run its tests, and where a change goes.

## What the engine is

The engine is a local program. It keeps a record of bots, tasks, messages and turns in one SQLite file. It serves that record to the app over one WebSocket. When a bot has to answer, it starts the agent program the person already has, `codex` or `claude`, and writes down what the program reports.

What it never does:

- It holds no sign-in. An agent program runs on the person's own settings and sign-in. The engine only starts it, and never opens anything inside an agent program's home. When it imports from another product, files that hold only sign-ins are never opened, and from a settings file that may also hold keys only the named fields are kept.
- It calls no model itself. Even a task's name is asked of the bot's own agent program.
- The `clawtrate-engine` program takes the owner's secret from a descriptor its parent passes (`--secret-fd`), never from an argument or an environment variable. A terminal is refused (see [Run the engine](#run-the-engine)).
- It listens on `127.0.0.1` unless told otherwise.
- When it imports from another product, it changes nothing that product keeps. Files are opened read-only. A database the other product has open is read the way SQLite lets a second program read it, which only marks the read in that database's shared-memory file.

## The packages

| Package                  | What it owns                                                                                                                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/engine`        | The engine: the record, the socket, the turns and the `clawtrate-engine` program. `@clawtrate/engine/wire` exports the frame types alone.                                                                                       |
| `packages/agents`        | The adapter interface, the Codex and Claude adapters, the scripted agent and the recording player.                                                                                                                              |
| `packages/import`        | Reads another product's home on this computer and changes nothing it keeps. The code names the two it reads `openclaw` and `hermes` (`readOpenClawHome`, `readHermesHome`). Only the engine's `import` folder uses it.          |
| `packages/engine-client` | The app's client of the engine. It says hello, follows the shell and the open tasks, folds frames into the `@clawtrate/core` state, and reconnects from the sequences it holds. A command it cannot answer gets `NotAvailable`. |

Inside `packages/engine/src`:

| Folder     | What it holds                                                                                                                                                                    |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bots`     | A bot is a folder under `<home>/bots`. This is the only code that makes, reads, changes or removes one. `files.ts` is the file code that never follows a link.                   |
| `tasks`    | Task commands and state (title, pin, archive, delete), each bot's main task (`main.ts`), and naming a task through its bot's agent (`naming.ts`).                                |
| `turns`    | The commands that start, steer, stop and answer turns (`commands.ts`), their rows (`state.ts`), and the runner that opens agent sessions and reports their events (`runner.ts`). |
| `checkins` | Messages a bot gets on a schedule: their commands, schedules, and the scheduler that fires them.                                                                                 |
| `tools`    | The tools a bot's agent can call on the engine, over MCP at `/mcp` on the engine's own HTTP server. One file a tool. Each session gets its own token.                            |
| `import`   | Copies the bots a person picks from another product's home into the record, through `packages/import`'s readers.                                                                 |
| `wire`     | The frames (`frames.ts`, which imports nothing, so app code can use it without Node), the scope tables (`scopes.ts`) and the frame size limit (`protocol.ts`).                   |

Open these files first:

| File           | What it is                                                                                                 |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `start.ts`     | `startEngine`: puts the record, the bots, the turns, the worker, the tools and the socket together.        |
| `record.ts`    | `EngineRecord`: commits a command, answers reads, follows a task, tells subscribers, starts the worker.    |
| `schema.ts`    | The numbered migrations, opening the database, and transactions.                                           |
| `server.ts`    | The WebSocket at `/ws`: hello, scopes, commands, reads, calls and follows.                                 |
| `bin.ts`       | The `clawtrate-engine` program.                                                                            |
| `real.ts`      | The real adapters and the environment the agent programs get. Tests never call it.                         |
| `situation.ts` | What a bot is told of where it is: when its session opens, and in a short note before each turn's message. |
| `rules.ts`     | The engine's own words to every agent, after the bot's own.                                                |

`commands.ts`, `state.ts` and `reads.ts` hold the built-in tables of deciders, projectors and readers. `effects.ts` and `worker.ts` run the work that happens after a commit.

## Run the tests

Node 26 and pnpm 11. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm --filter @clawtrate/engine typecheck
pnpm --filter @clawtrate/agents typecheck
pnpm --filter @clawtrate/import typecheck
pnpm --filter @clawtrate/engine-client typecheck
pnpm exec eslint packages/engine packages/agents packages/import packages/engine-client
pnpm exec prettier --check packages/engine packages/agents packages/import packages/engine-client
pnpm exec vitest run packages/engine/ --maxWorkers=2
pnpm exec vitest run packages/agents/ --maxWorkers=2
pnpm exec vitest run packages/import/ --maxWorkers=2
pnpm exec vitest run packages/engine-client/ --maxWorkers=2
```

A path is matched as text, so keep the trailing `/`: `packages/engine` alone also runs `packages/engine-client`. Some engine tests have 5 seconds and time out when every core runs a test file; `--maxWorkers=2` keeps them in time.

CI runs `pnpm lint`, `pnpm typecheck` and `pnpm test`, which cover the whole repository and take longer.

No test starts a real agent program or reads a real home. Two stand-ins take the agent's place:

- **The scripted agent** (`packages/agents/src/scripted.ts`). It plays one script a turn: say, work, ask, pause, end. An engine test passes it under a bot's agent kind, with a made-up environment:

  ```ts
  const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Hi", "Hi there."] }]] });
  const engine = await startEngine({
    home,
    ownerSecret,
    agents: new Map([["codex", agent]]),
    env: {},
  });
  ```

- **Recordings** (`packages/agents/test/recordings/<scenario>/<agent>_transcript.ndjson`, listed in `packages/agents/test/recordings.ts`). Each is one agent's traffic as JSON lines: a header, then frames the adapter must send and frames the player sends back. The adapter tests play them in place of the program (see [How an adapter starts an agent](#how-an-adapter-starts-an-agent)).

Tests make their folders with `tempDir` (`test/temp-dir.ts`). Each run gets its own temporary folder (`test/run-temp.ts`), and a run whose tests pass but leave something behind in it fails.

One test is the exception, and it is off unless you turn it on. `packages/engine/test/situation-real.test.ts` runs only when `CLAWTRATE_REAL_AGENTS` is `codex` or `claude`. It then starts that agent program, signed in as it already is on your computer. It needs that program installed and signed in.

## Run the engine

```sh
home="$(mktemp -d)/home"
secret="$(openssl rand -base64 33)"
sleep 2 | node packages/engine/src/bin.ts --home "$home" --secret-fd 3 3< <(printf '%s\n' "$secret")
```

It prints one line once it listens, then stops when its standard input ends:

```json
{ "port": 52346, "engineId": "3b3e8a60-dcc1-4a2d-9a0d-c235ae59e26e" }
```

- `--home <folder>`: the engine's folder, made when missing. It holds `record.sqlite` and `bots/`. The engine sets the folders to `0700` and the record to `0600`. One engine at a time runs in a home: a second one is refused with `Another engine is running in <home>.`
- `--secret-fd <n>`: a descriptor the parent passes, usually a pipe, 3 or more (0 to 2 are the engine's own). The engine reads the owner's secret up to its first line break, then closes it. A terminal is refused. The secret is at most 1024 bytes, at least 32 characters, and has at least 16 different characters.
- It stops when its standard input ends, or on `SIGTERM` or `SIGINT`. It closes every agent session it started. On a bad argument or secret it prints the reason on standard error and exits with 1.
- While a paired device or a tunnel entry points at it, the engine keeps its port and asks for the same one at its next start. When another program holds that port, it prints one line on standard error and exits with 3 (`PORT_TAKEN_EXIT` in `bin.ts`). It never moves to another port. A program that starts the engine can tell this exit from any other failure. Once no device and no tunnel entry points at it, the engine forgets the port.

The `3< <(…)` form is bash. A parent program passes the pipe as a fourth entry of the child's standard streams instead.

An empty home has no bots, so the run above starts no agent program. Once a bot exists and gets a message, the program uses `realAgents()`, which starts the person's own `codex` or `claude`. That needs the program installed and signed in on your computer. When an app connects, the engine checks whether each agent program is installed and signed in, by running that program's own version and status commands.

A program that runs the engine in its own process calls `startEngine` (`start.ts`) instead:

- `home` and `ownerSecret`, as above.
- `agents`: the adapter for each agent kind a bot can run on (`codex`, `claude`), as a `Map`. Tests pass the scripted agent.
- `env`: the environment an agent's program is started with. Nothing else reaches it.
- Optional: `host` (default `127.0.0.1`), `port` (0, the default, lets the system pick), `allowedHosts`, `allowedOrigins`, `importFrom` (without it, importing is not available), `clock`, and `computer` (what each bot is told of the computer it runs on).

It resolves with `{ port, engineId, close() }` once the socket listens.

### With no app: `serve` and `pair`

On a computer nobody sits at, these commands run the engine and let the first device in. They work on macOS and Linux; on Windows they say they are not available yet.

```sh
node packages/engine/src/bin.ts serve [--home <folder>] [--port <n>]
node packages/engine/src/bin.ts pair [--home <folder>] [--host <name[:port]> | --tailscale]
node packages/engine/src/bin.ts status [--home <folder>]
node packages/engine/src/bin.ts sharing off [--home <folder>]
node packages/engine/src/bin.ts tunnel off [--home <folder>]
```

- `serve` runs the engine in the foreground until `SIGTERM` or `SIGINT`, with the person's real agents and with agent set-up on, so a paired device may install an agent. It prints the home, the port, and that `pair` lets a device in.
- `serve` also lets the engine use Tailscale on that computer, through its tunnel (`src/tunnel/`, the calls `tunnel.on`, `tunnel.off` and `tunnel.look`). `pair --tailscale` adds the engine's entry, and `tunnel off` removes it; `pair` with no address only looks. `serve` prints one line each time its entry is added or removed.
- Nobody holds the owner's secret under `serve`, so no app can start an agent's sign-in there. An agent installed from a paired app is signed in by running its own sign-in command in a terminal on that computer. The agent's entry in the shell shows that command as `signInCommand` (`codex login` or `claude auth login`).
- Its home is `--home`, else `~/.clawtrate-engine`, apart from the app's own engine. Besides the record and `bots/`, it keeps `serve.json` (`0600`: the host `pair` was last given) and, while it runs, `control.sock`. A `serve.json` that cannot be read or understood fails `serve`, and the file is left as it is.
- Its port is `--port`, else the last one, else 4790. The engine keeps it in its record whether or not anything points at it, because a person's own tunnel may. A port in use fails the start, and so does one that anything answers on at `127.0.0.1` or `::1`, such as a program listening on every address. Either way `serve` prints the engine's one line and exits with 3. It never moves to another port.
- No owner's secret is kept or asked for. `serve` makes one at random for the run, in memory only, and nothing uses it.
- `control.sock` is how `pair` reaches a running engine. The home is `0700` and the socket `0600`, so being able to open it is the proof: the same user on the same computer, with no secret.
- That proof reaches further than `pair`. A code can be asked for this computer itself (`"host": null`), so any program running as that user, a bot's agent included, can let itself in as a device, with everything a paired device may do, across every bot. A bot whose agent already has the run of the computer gains nothing it did not have. An engine started by the app has no such socket.
- The tunnel is the same: such a program can send `tunnel-on`, then ask for a code, and so let in a device elsewhere on the tailnet. It could already run Tailscale's own command to that end; what is new is that opening the socket file is enough. `serve`'s line for each add and remove shows a person watching it a change they did not ask for.
- The socket takes one line of JSON and answers one, then closes. Each request is done as the owner:
  - `{"request":"code","host":…}` makes a code. With no `host`, the code carries the host the engine's tunnel serves it at; with none, the answer is `no-address` and no code is made.
  - `{"request":"status"}` answers the port, the engine's id, sharing, and the tunnel as the shell shows it, or `null` for an engine without one.
  - `{"request":"sharing-off"}` turns every device out.
  - `{"request":"tunnel-on"}` and `{"request":"tunnel-off"}` answer what `tunnel.on` and `tunnel.off` answer. Each has 60 seconds as a whole, its wait for its turn included; past them the command running is cut and the answer is `failed` with `slow`, or `pending` once the add has run. A code that waits on the tunnel's host as long is answered `slow`, and none is made. The commands wait longer than that for each.
- Anything else is refused. A request is at most 1024 bytes and must come within 5 seconds. A connection keeps its place until its answer is written, or, if it closed first, until its request's work has ended; it is then written nothing. A request whose connection closed before its work began is not done, but a client that leaves looks like one that only ended its writing side until its answer is written, so its work is done and the places bound how much there is. A client may end its writing side after its line, as a pipe into a socket tool does, and still gets its answer. What it sends after its answer is read and dropped until it closes, for a second at most, so the answer is never lost to a reset. At most 4 connections hold a place at once; one more is answered `busy`. A socket file left by an engine that died is removed once the home's lock is held; a link or a file at that path is refused. An engine started with `--secret-fd` opens no socket.
- `pair` prints a code, when it expires, the address, and a link a phone opens (`clawtrate://pair?host=<host>&code=<code>`). The address is `--host` (kept for next time), else the kept one, else the host the engine's own look finds serving its port on Tailscale, whether the engine added that entry or a person did by hand. A host is kept as a client sends it: lower case, and without `:443`. With none, no code is made and `pair` says what to pass.
- `pair --tailscale` turns the engine's entry on first and makes a code that carries its host. When Tailscale can't serve the engine, `pair` names the reason and the command to run by hand, and makes no code.
- `tunnel off` removes the entry the engine added. It leaves an entry it did not add, and one it added for an earlier port, and prints the command that removes each by hand.
- `status` prints the port, the engine's id and whether sharing is on; `sharing off` turns every device out.

#### Kept running: `service`

```sh
node packages/engine/src/bin.ts service install [--home <folder>]
node packages/engine/src/bin.ts service uninstall [--home <folder>]
node packages/engine/src/bin.ts service status [--home <folder>]
```

- `service install` makes `serve` a service of the person's own, started at login and started again when it stops. It installs a user-level service only, and nothing here needs or asks for administrator rights. On Windows it says it is not available yet.
- On macOS it is a launch agent, `~/Library/LaunchAgents/dev.clawtrate.engine.plist` (a label apart from the app's `dev.clawtrate.desktop`): run at load, kept alive, 5 seconds between starts, working in the person's home. It is loaded with `launchctl bootstrap gui/<uid>`, into the person's own session, so it runs while they are logged in on that Mac.
- On Linux it is a systemd user unit, `~/.config/systemd/user/clawtrate-engine.service` (or under `XDG_CONFIG_HOME`): restarted always, 5 seconds apart, at most 5 starts in 300 seconds, wanted by `default.target`. It is enabled and started with `systemctl --user`. It keeps running after a logout only with lingering on. `install` and `status` say whether it is on, off, or not known (the system did not say, with the command to check by hand: `loginctl show-user <user> --property=Linger`); the command that turns it on, `sudo loginctl enable-linger <user>`, is the person's to run. Its output goes to the log with `append:`, which needs systemd 240 or later; an older one ignores that setting and the output goes to the journal. A unit that failed to start 5 times within 5 minutes stays stopped until `service install` is run again or the user manager starts afresh, as at the next login.
- The service runs the program it was installed from: the Node program and the engine's entry file that ran `install`, with `serve --home <home>`. Moving or deleting either breaks it; `status` says so, and installing again repairs it. On Linux the Node program's path is the first word of `ExecStart`, which systemd takes with no variables and refuses with a backslash, a quote, `*`, `?` or `[` in it: such a path is refused at `install`. A launch agent runs its program with no shell, variables or globbing, so any path is taken there.
- Its environment is the `PATH` that `install` was run with, so it finds the same agent programs as that terminal, and `HOME`. No other variable is carried from the person's environment. The unit also sets one variable of its own, `CLAWTRATE_ENGINE_SERVICE=1`, which is how `serve` knows it runs under the service. That `PATH` stays as it was until the next `install`: a later change to the shell's `PATH` is not seen, and a program placed later in any folder on it is what the always-on service finds, so those folders should be the person's own. A `PATH` with an empty or relative entry is refused at `install`, with one line.
- Its output goes to `service.log` in the engine's home. When `serve` starts under the service (the unit's own variable is set and its output is that log) and the log is past 10 MB, the log is copied to `service.log.1`, the one older copy kept, and emptied. A `serve` run by hand, redirected or not, never has its output touched.
- `install` writes nothing while an engine already runs on the home, unless it is the service's own. The same unit already there is not written again, and when the system has not loaded it or it is not running, it is started; a different one of ours (the program moved, the home changed) is rewritten and the service restarted. A unit of ours that was edited by hand is rewritten. A link, a folder, or a file it did not write at the unit's path is left as it is. The unit is written to a new file and renamed into place, readable by all and owned by the person.
- With no `--home`, each command uses the home the unit names, else `~/.clawtrate-engine`, and the lines that say to install again name that home. A `--home` that differs from the unit's moves the service there, and `install` says so before it changes anything.
- `service uninstall` stops the service and removes its unit. The engine's home, its record and its bots stay. When the stop fails, the unit is removed only when the system says the service is not loaded (`launchctl print` exits with 113, "Could not find service") or not active (`systemctl --user show` says `LoadState=not-found` or `ActiveState=inactive`); otherwise it stays, and the command says why. The 113 is the code the system's tool gives for a service it cannot find; any other answer counts as not being able to tell, so the worst case is a unit left in place with a line saying why.
- `service status` says whether the unit is installed and what it runs; whether the system has it loaded and running, loaded and not running, or not loaded, with the line that repairs it; and whether the engine answers on its socket, with its port and sharing.
- Each program `service` runs is ended after 30 seconds or past 64 KB of output, and one cleaned line of what it said is printed.

## The record

Everything that changes the record is a command: `{ id, kind, payload, at }`. The caller gives the id and the time.

1. A **decider** (one a command kind) reads the state and returns events and effects, or a refusal. It is pure: no I/O, no clock, and ids only from the `newId` it is given.
2. `EngineRecord.commit` writes, in **one transaction**, the command's receipt, its events, the state rows each event's **projector** changes, and its queued **effects**. A command id already decided writes nothing and returns the first result, so a client can send a command again safely.
3. After the commit, subscribers hear the events in order. The socket sends them on.
4. The **worker** runs effects after the commit: one at a time in each task's lane, up to 8 lanes at once, with separate lanes for work that has no task. A handler's report is committed as a command with the id `effect:<effect id>`, so one effect can never report twice. A failed effect is tried 3 times, waiting 1 second, then 2. At start, what was running when the last process ended is run again, failed or cancelled.

Events older than a day are pruned once every state row reflects them. Receipts stay.

The tables, from `schema.ts`: `meta`, `receipts`, `events`, `effects`, `tasks`, `messages`, `turns`, `items`, `requests`, `bots`, `check_ins`, `check_in_runs`, `removed_check_in_sources`, `imports`, `imported_files` and `files`.

**Migrations** are the `MIGRATIONS` list in `schema.ts`, numbered from 1. Opening the record runs the ones it lacks, in order, in one transaction. A record written by a newer schema is refused with `RecordTooNewError` and left as it was. To add one, append `{ version: <last + 1>, sql }`. Never edit a migration once it is merged. SQLite cannot change a `CHECK` constraint in place, so make the table again, as version 10 does.

To add a command: write its decider in its folder (for example `tasks/commands.ts`) and a projector for each new event kind. Each folder's table is already spread into `DECIDERS` (`commands.ts`) and `PROJECTORS` (`state.ts`). Then give the kind a scope (see the next section). An effect kind needs a handler in the worker's `handlers` in `start.ts`.

## The wire

A client opens `ws://127.0.0.1:<port>/ws`. The `Host` header must be a loopback name with the port, unless `allowedHosts` says otherwise. A browser page's `Origin` must be allowed. Every frame is JSON text with a string `t`. The types are in `src/wire/frames.ts`. The decoder refuses a client frame with a missing field, an extra field or a wrong type.

| The client sends                                                                            | The engine answers                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hello` (first, once, within 10 s) with a `credential`, or `pair: { code, name }`           | `welcome` with `engineId`, `startId`, `version` and `scopes` (and `device: { id, token }` after a `pair`), or `refused` (`protocol`, `credential` or `malformed`) and the socket closes.                                                                                                                                         |
| `command`: changes the record                                                               | `result`: `ok`, `committed`, `sequence` and the ids it `made`, or `ok: false` with a `reason`.                                                                                                                                                                                                                                   |
| `read`: changes nothing                                                                     | `answer` with a `value`, or a `reason`.                                                                                                                                                                                                                                                                                          |
| `call`: changes something outside the record, at once (`bot.file.write`, `task.name.again`) | `answer`, once its work ends.                                                                                                                                                                                                                                                                                                    |
| `follow` the shell                                                                          | `shell`: the tasks not archived, without their messages, and the bots. Sent whole, and again after each change.                                                                                                                                                                                                                  |
| `follow` a task                                                                             | `task.snapshot` with its newest messages, turns at work and open requests. With `after`, the `task.events` since that sequence instead, unless they are more than 128 or 1 MiB, or already pruned. Then `task.events` as they commit, and `task.live` pieces of a reply while it streams (never stored; a piece may be dropped). |
| `unfollow`, `ping`                                                                          | Nothing, `pong`.                                                                                                                                                                                                                                                                                                                 |

**Scopes** are `read`, `operate`, `manage` and `owner`. `src/wire/scopes.ts` gives the scope each command, read and call kind needs. A kind missing from those tables is refused, even when the record has a decider for it. The owner's secret gives all four; a device session gives `read`, `operate` and `manage`, never `owner`. Command ids that start with `effect:` are kept for the worker.

### Devices

- `device.code.create` `{ host? }` (call, `manage`) answers `{ code, expiresAt, host }`: 20 characters of base32, good once for 5 minutes, kept only as a hash in memory, at most 5 alive. Making one turns sharing on. A device's code is for the host its own socket came in by; the owner may name any host or none. A host is kept as a client sends it in `Host`: lower case, and without `:443`.
- A `host` is answered for device sessions only, while a live code or a session holds it. The owner's secret is refused through it. A code that names a host is redeemed only through it, and its session is let in only through it; a code with none, and its session, only through the owner's hosts.
- `hello` with `pair` exchanges a code for a session; its token is in that `welcome` only, and kept only as a hash. Later hellos say the token as `credential`. A wrong, used or expired code is refused as a wrong credential is.
- A session no device takes up (by a hello with its token, or any frame on the socket that paired) ends 10 minutes after it was made. A session is refused 30 days after its last use, and ends then even with a socket open. `devices.list` (read, `manage`), `device.rename` and `device.revoke` (calls, `manage`); a revoked session's sockets get `refused` with `revoked` and close.
- `sharing.off` (call, `owner`) revokes every session and drops every code. With sharing off only the owner's secret is taken. The shell carries `sharing: { on, devices }`.

An exchange with a scripted agent, trimmed (`>` is the client):

```text
> {"t":"hello","protocol":1,"credential":"<owner's secret>"}
< {"t":"welcome","protocol":1,"engineId":"5a2f…","startId":"4f05…","version":"0.0.0","scopes":["read","operate","manage","owner"]}
> {"t":"follow","stream":"shell"}
< {"t":"shell","sequence":0,"tasks":[],"bots":[]}
> {"t":"command","id":"c-1","kind":"bot.create","payload":{"name":"Ada","job":"","agent":"codex"}}
< {"t":"result","id":"c-1","ok":true,"committed":true,"sequence":2,"made":["ada","d3d5…"]}
< {"t":"shell","sequence":2,"tasks":[{"id":"d3d5…","botId":"ada","isMain":true,…}],"bots":[…]}
> {"t":"follow","stream":"task","taskId":"d3d5…"}
< {"t":"task.snapshot","taskId":"d3d5…","sequence":3,"task":{…},"messages":[],"turns":[],…}
> {"t":"command","id":"c-2","kind":"message.send","payload":{"taskId":"d3d5…","text":"Hello"}}
< {"t":"task.events","taskId":"d3d5…","events":[{"sequence":4,"kind":"message.sent",…}]}
< {"t":"result","id":"c-2","ok":true,"committed":true,"sequence":5,"made":["c067…","db63…"]}
< {"t":"task.events","taskId":"d3d5…","events":[{"sequence":6,"commandId":"effect:db63…:1","kind":"turn.began",…}]}
< {"t":"task.live","taskId":"d3d5…","turnId":"db63…","messageId":"…","text":"Hi"}
< {"t":"task.events","taskId":"d3d5…","events":[{"sequence":9,"kind":"turn.ended",…}]}
> {"t":"read","id":"r-1","kind":"tasks.archived","payload":{"botId":"ada"}}
< {"t":"answer","id":"r-1","ok":true,"value":{"tasks":[],"next":null}}
```

Where a change goes:

- A new command kind: its scope in `COMMAND_SCOPES`.
- A new read kind: its scope in `READ_SCOPES`, and a reader in the record's `READERS` (`reads.ts`) or in the `readers` passed in `start.ts`.
- A new call kind: its scope in `CALL_SCOPES`, and a caller in the `callers` passed in `start.ts`.
- A new field on anything a client sees: its type in `src/wire/frames.ts`.

## How an adapter starts an agent

`packages/agents/src/adapter.ts` is the interface. Code above an adapter reads its capabilities and its events, and never asks which agent it is.

- `AgentAdapter`: `kind`, `capabilities()`, `openSession(input)`, and optionally `nameTask(input)`, one short call that returns a task's name.
- `openSession` takes the bot's folder (`cwd`), the instructions to append, the environment, the engine's tool server and its token, a session id to resume, the model, effort and permission mode, and values no event may show.
- `AgentSession`: `subscribe`, `startTurn`, `steerTurn`, `interruptTurn` (stop), `respond` (answer a question or an approval) and `close`.
- Events: `session` (starting, ready, closed, with the agent's own session id), `turn_started`, `message` (the whole text so far), `work_item`, `request` and `turn_ended` (finished, stopped, or failed with a kind such as `usage_limit` or `not_signed_in`).
- Capabilities: `canSteer`, `canResumeAfterRestart`, `permissionModes` and `hasSpeedOption`. An adapter offers only permission modes the agent enforces itself.

The two adapters:

- **Codex** (`src/codex/`) starts `codex app-server` from the PATH and speaks JSON lines over its standard input and output. The start is built in `src/codex/launch.ts`. The tool server's token goes in an environment variable, never on the command line. On Windows it finds `codex.cmd` and runs it through `cmd.exe`. `src/codex/protocol/` holds the protocol's types, with their own licence.
- **Claude** (`src/claude/`) runs Claude Code through `@anthropic-ai/claude-agent-sdk`, on the person's own `claude` found on the PATH. The start is built in `src/claude/launch.ts`, which lists every option it passes.

In a test, a recording takes the program's place. `playRecording(recording, { normalize })` returns a player with a `transport`. The Codex tests pass `CodexAdapter` a `start` that returns that transport (`test/codex/replay.ts`). The Claude tests pass `ClaudeAdapter` a `run` made by `replayClaudeQuery(player.transport)` (`test/claude/harness.ts`). `player.finish()` throws the first frame that did not match, or names what was left unplayed.

A new adapter would provide:

- a class that implements `AgentAdapter`, with honest capabilities;
- an option that lets a test replace the program (as `start` and `run` do), and recordings or a script for its tests;
- no event that shows a value from `secrets` or the tool server's token;
- its kind in `AGENTS` (`packages/engine/src/wire/frames.ts`) and its adapter in `realAgents()` (`real.ts`). `test/real.test.ts` checks that the two lists match.

## Working on the branch

- Branch from `clawtrate-engine-v2` and open your pull request against it.
- Keep changes to shared lists additive: the scope tables, `DECIDERS`, `PROJECTORS`, `READERS`, the `index.ts` exports and `MIGRATIONS`. Add your entries; don't reorder or rename others'.
- A schema change takes the next migration number. If another pull request takes the same number first, renumber yours.
- A field a client sees goes in `src/wire/frames.ts`.
- Each change comes with its tests, using the scripted agent or a recording.

## What is untested on Windows today

No code in the engine packages runs only on macOS. But CI runs their tests only in the `check` job, on Linux (`pnpm test`), and the engine's end-to-end specs (`pnpm e2e:engine`) only on Linux too. The `windows` and `macos` jobs run neither. So nothing below has run on Windows in CI.

Verified by reading the code:

- `packages/engine/src/home.ts` sets the home to `0700` and the record to `0600` with `chmod`. On Windows, `chmod` changes only the read-only flag, so these modes keep no one out there.
- `packages/engine/src/bots/files.ts` handles Windows on purpose. There is no `O_NOFOLLOW`, so a link swapped in before the open is opened, then refused by the check after it. Folders are not flushed after a rename. Device names such as `CON` and `NUL` are refused on every platform.
- `packages/agents/src/codex/launch.ts` finds `codex` through `PATH` and `PATHEXT` on Windows, and runs a `.cmd` or `.bat` through `cmd.exe /d /s /c` with its own quoting. `test/codex/launch.test.ts` checks this with a pretend Windows host, so it runs on any system.
- `packages/agents/src/claude/launch.ts` looks for `claude.exe` on Windows, and uses a different path per system for the managed tool-server file.
- `packages/import/src/hermes/homes.ts` also looks under `%LOCALAPPDATA%` on Windows. Its test passes `platform: "win32"`, so it runs anywhere.
- `packages/engine/src/bin.ts` stops on `SIGTERM` and `SIGINT`. On Windows, ending its standard input is the way to stop it.
- `packages/engine/src/bots/index.ts` makes a bot's folder by renaming a temporary folder into place, onto the empty folder that holds its name. Windows does not rename a folder onto one that is there, so there the empty folder is removed first.

Not settled by reading the code. A Windows contributor should check these first:

- `test/codex/process.test.ts` starts `test/codex/fake-codex.mjs` as the program. Windows does not run an `.mjs` file directly, so this test probably fails there.
- `test/claude/harness.ts` makes a fake `claude`, a `#!/bin/sh` script, and puts its folder on the PATH. On Windows the adapter looks for `claude.exe`, so the Claude adapter tests probably fail there.
- `packages/engine/test/start.test.ts` checks the `0700` and `0600` modes, and `packages/engine/test/bots/bots.test.ts` makes a folder unreadable with `chmod 000`. Both probably fail on Windows.
- Many engine and import tests make symbolic links (`symlinkSync`). On Windows that needs Developer Mode or an administrator.
- The engine and import refuse a file with more than one hard link (`nlink`). Whether Node reports `nlink` on Windows as these checks expect is untested.
- The lock on a home: the record is opened in SQLite's exclusive locking mode, and a busy or locked error means another engine holds it. The test for a second engine in one home has not run on Windows.
- Passing the secret as a fourth standard stream (`--secret-fd 3`) from a parent program on Windows.
- Stopping a program (`child.kill()` in `src/codex/transport.ts` and `src/name.ts`). When Codex runs through `cmd.exe`, ending `cmd.exe` may not end Codex. Not checked.
- The import readers open files with `O_NOFOLLOW` (`packages/import/src/files.ts`, `streams.ts`, `packages/engine/src/import/work.ts`). Whether each one checks again after the open on Windows, as `bots/files.ts` does, needs reading closely.
