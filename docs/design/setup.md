# Setting up

How a new person gets from a first launch to a connected, read-only Clawtrate: one question, "Where does OpenClaw run?", then Clawtrate looks there and says what it found. It replaces the address-and-token form as the first screen and keeps that form, unchanged, under "Advanced". This is the fourth part of the design, after `visual-language.md`, `conversation.md`, `bots.md` and `work-pane.md`, in the same language and with the same tokens.

What must be true is in `docs/parity.md`, rows F-491 to F-517 with F-001, F-003 and F-009. What the gateway, OpenClaw's installer and `ssh` do is in `docs/research/setup-flow.md`; every state below names the fact it rests on, and section 17 lists them. Section 19 is for builders.

The yardstick is one person's daily case: OpenClaw on a development box, the desktop app on a laptop, "Another computer", the SSH name of the box, and it works, with no Tailscale step, no token typed and no command run by hand on the box. Everything below is measured against that, and against a person who has never run OpenClaw.

This flow installs software, opens tunnels and approves access, so one rule sits above the rest: **where something cannot be proven safe from what is known, the app does less and says so.** A path that ends in "do this one step yourself; here is the exact command" is acceptable. A path that does something on a person's computer on a guess is not.

Four facts from the research shape the design:

- **A first pairing on the gateway's own computer, or through an SSH forward to it, is approved by the gateway without a prompt**, and ends with exactly the scopes the device asks for (research §1, §3).
- **Clawtrate does not read the gateway's shared token.** OpenClaw's commands refuse to show it to a program. The same user could read OpenClaw's configuration file, and the design deliberately does not. Instead the host makes a one-time setup code on the gateway's computer and redeems it at once, after the person's consent (research §1, §3).
- **A setup code is a bearer credential with a ceiling, not a read-only credential.** On loopback a `--limited` code was redeemed for read and write when both were asked for. A `--voice-node` code was redeemed for read, or for read and Talk, and refused write; it is meant for voice clients and carries a node role. So Clawtrate uses `--voice-node` only privately in the host, redeemed at once for its own read request (research §3.1). The one code Clawtrate hands out is a limited code for a phone (§12). Its ceiling is the node role and, of the operator scopes, approvals, questions, read, `operator.talk.secrets` (reading Talk settings with their secrets) and write; and a device that says it is OpenClaw's own phone app is paired by the code alone, with no approval (live on 2026.10.6 and 2026.11.12). So whoever holds it can connect without the owner's approval, and the host says so before it is made.
- **Asking for more than read access through `device.scopes.requestUpgrade` always waits for approval**, even on the gateway's own computer (research §2). In this version the person approves it on the gateway's computer with the command Clawtrate shows, for the named profile.

The prototype walks every path of this version to its outcome: `prototype/setup.html`, with the state in the address (`prototype/README.md`). The styles are in `prototype/css/setup.css`, the behaviour in `prototype/js/setup.js`, and `prototype/tools/checks/setup.mjs` clicks through every walk and asserts where each click leads, as well as the words and structure of every state.

## Contents

1. How the pieces fit
2. Shared rules: safety, the host's confirmation, routes, components, input
3. The first screen
4. Looking on this computer: what "found" means
5. Another computer: the field, the SSH settings Clawtrate uses, the host key
6. What the look found
7. Connecting, with nothing typed
8. The forward's life
9. Approving a request
10. Setting OpenClaw up (macOS and Linux, on this computer)
11. Removing OpenClaw, or leaving it (not in this version)
12. Connect a phone
13. A setup code on the desktop, and the iPhone's first screen
14. Private access with Tailscale (read-only in this version)
15. Several routes to one gateway
16. Widths, themes, keyboard, screen readers, motion
17. What each fact drives
18. Parity rows
19. For builders
20. Not covered here

## 1. How the pieces fit

```
first launch (desktop)            "Where does OpenClaw run?"
  This computer                     look here: find the gateway, its version and its state
                                    (on Windows: Advanced, or another computer)
  Another computer                  one field: an SSH host or alias; the host confirms the account, host and port
    first contact                     the host key, captured without signing in; the host confirms trust
  Have a setup code?                enter a code with a verified encrypted address; then approval on the gateway
  Advanced                          the address-and-token form, as it was (connect.html)
what the look found               one screen, one primary action, or none
  running, tested version           Connect: the host confirms the pairing, then pairs read-only
  running, untested version         Advanced
  installed, proven stopped         Start OpenClaw (the host confirms)
  not found (macOS, Linux, here)    Set up OpenClaw (what is checked and what isn't; the host confirms)
  not found (another computer)      not offered in this version
the app                           read-only; the status strip says when a forward is being restored
  access bar (bots.md §2)           the profile-qualified approve command to run on the gateway's computer
  Settings, Gateway                 the route, Private access with Tailscale (read-only), Remove this gateway
first launch (iPhone)             Scan or Paste a setup code; review the address; wait for approval
```

The first screen keeps what the old one had: the product's mark, the name, the slogan and the row of bots along the foot (`visual-language.md` §10). Only the form below the slogan changes.

## 2. Shared rules

### Safety, as rules

Written so that a builder cannot read them two ways. Every screen below obeys all of them, and section 19 says how.

1. **The interface gains no power.** It may ask the host to look on this computer. Everything that registers a device, mints a code, runs anything on another computer or changes any computer or gateway is an operation the host prepares, shows in its own confirmation dialog, and runs only after that dialog's answer (below). The interface cannot run one by calling the host.
2. **Every argument is validated before use** against the patterns of section 19, which never admit a leading `-`, spaces, quotes or shell characters. Anything else is refused before any program starts.
3. **SSH runs only with a configuration the host writes.** The host reads the person's SSH configuration as a file and takes a short list of settings from it (section 5). A host whose settings use anything else is refused by name. `ssh` is started with `-F <that configuration>` and the host's fixed options, so nothing in the person's files can run a command, forward another port or weaken host-key checking. The host supplies a private app-data directory whose path remains under its control while the SSH route is in use. Before enabling SSH setup, the host must establish that its app-data directory and ancestors cannot be redirected by another account. The remote account is a trust boundary: sshd starts every remote command through the account's login shell, whose startup files run first. Before any remote script runs, the host's dialog names the full resolved account, host and port, and says "This uses the remote account's SSH login environment." Where the account or route can't be trusted, the person uses a setup code or Advanced instead.
4. **Nothing typed and nothing received is ever interpreted by a shell that Clawtrate chooses.** On the other computer the remote command is always the constant `/bin/sh -s`, and the script arrives on its standard input. The script is a constant of the app; the only values in it are a port and a request id that the host itself read and validated. On this computer no shell is used at all.
5. **Read access first.** Every first connection asks for `operator.read` alone. A code the host makes for its own connection is a `--voice-node` code, used only privately by the host and redeemed at once; it is never given to the interface or handed out. The host accepts the first device token only when the gateway granted the operator role and exactly `operator.read`, and stages it in memory until then (section 7).
6. **No credential in a log, a state snapshot, an error message, a process list or the interface,** on either computer: none in a program's arguments or environment, none in a temporary file, none in tracking or a crash report. Program output is parsed by the host, in memory and within size limits, into typed facts; raw output and free-form messages from programs are never kept or shown. What is shown is fixed copy: the step, the error category and the numeric exit code. There are two named exceptions, each deliberate: OpenClaw keeps an issued code in its own state until the code is used or expires, and there is no command to revoke it; and a code the person pastes is in the interface because they typed it, and is sent to the host once, never stored or logged.
7. **What another computer says is data.** Versions, ports, paths, addresses, names and messages are bounded in size, checked against the expected shape, and shown as text. A remote string never becomes a link, a command or a path the host runs.
8. **A host key is trusted only as one act**: the key the computer presented is captured without signing in, its fingerprint is shown, and those same key bytes are pinned after the host's confirmation. From then on the route accepts that key only. A changed key is never replaced by itself (section 5).
9. **Clawtrate removes and stops only what it owns**, and proves ownership first (section 11). A gateway, a service, a folder or a Tailscale route someone else made is never stopped, changed or removed.
10. **An untested OpenClaw version, or a gateway the look couldn't resolve, goes to Advanced.** No code is minted for it and nothing is run on that computer for the person.
11. **Every operation names the selected profile**: the default profile's commands carry no `--profile`, Clawtrate's own carry `--profile clawtrate`.

### The host's confirmation

Every operation that registers a device or changes something is confirmed in a dialog the host draws itself (a native dialog on the desktop), never in the page. The page leads up to it: the screen says what will happen, and its button asks the host. The host then:

1. Prepares the operation from its own state: the exact computer (the full resolved destination: account, host and port, and the name the computer reported), the route, the gateway instance, the parameters, and the facts it observed in the last look.
2. Shows the dialog with those exact words. Some operations add a checkbox the person must tick first; replacing a host key is one.
3. On the answer, reads the facts again; if anything differs from what the dialog showed, nothing runs, and the page says "This changed since you looked. Look again."
4. Runs the operation once. The prepared operation expires after 2 minutes, cannot be repeated, and cannot be changed by the page. A retry is a new operation with a new confirmation, on the same computer.

| Operation             | The dialog's message                                                  | Its detail                                                                                                |
| --------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Use an SSH account    | Look for OpenClaw as you@devbox.example, port 22?                     | "This uses the remote account's SSH login environment."                                                   |
| Trust a host key      | Trust devbox's key?                                                   | The fingerprint; "Clawtrate will connect to devbox only while it presents this key."                      |
| Replace a trusted key | Replace devbox's trusted key?                                         | Both fingerprints; checkbox "I checked the new key on devbox itself"                                      |
| Pair                  | Pair this device read-only with the default gateway on this computer? | "The gateway saves this device."                                                                          |
| Start                 | Start OpenClaw on this computer?                                      | The service's name; "It keeps running after Clawtrate closes."                                            |
| Set up                | Set up OpenClaw on this computer?                                     | "Clawtrate downloads and sets up OpenClaw for your account only. It connects this Mac with full control." |
| Remove a route        | Remove devbox from Clawtrate?                                         | What is forgotten, and what keeps running                                                                 |

The web preview host has no native dialogs, so it offers none of these operations. A browser viewing it is on another device, so looking on this computer is off there unless the host is started with an explicit option, and then it looks only in a sandbox (`docs/decisions.md`, "Setting up on this computer").

### Routes

A **route** is how Clawtrate reaches one gateway: the unit Clawtrate saves, and the unit a device token is kept for. Each route has its own token (section 15, `docs/decisions.md`).

| Route         | Made by                          | Its identity                                                                                                         | A shell on the gateway's computer |
| ------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| This computer | "This computer"                  | The OpenClaw profile and its port                                                                                    | Yes, the host's own               |
| SSH           | "Another computer"               | The pinned host key, the resolved SSH target and the gateway's port on that computer; never the forward's local port | Yes, over SSH                     |
| Address       | "Have a setup code?", "Advanced" | The address                                                                                                          | No                                |

### Components used

| Component                                                           | From                               | Used for                                                    |
| ------------------------------------------------------------------- | ---------------------------------- | ----------------------------------------------------------- |
| The connection screen's column, mark, name, slogan and bots         | `visual-language.md` §10           | Every setup screen                                          |
| Pill field (`.input`), primary, default and quiet buttons           | `visual-language.md` §4            | Every control                                               |
| The pairing screen, its command block, copy button and waiting line | `visual-language.md` §10           | Commands, codes, waits, and a pasted code's pending pairing |
| Choice list (`.b-choices`), note (`.b-note`), dialog (`.b-dialog`)  | `bots.md` §2                       | The first question, notes, Settings                         |
| The access bar and its states                                       | `bots.md` §2, `conversation.md` §3 | Asking for more access, with the approve command            |
| The status strip                                                    | `visual-language.md` §11           | A forward being restored; a route that changed              |
| Fact block (`.facts`)                                               | `visual-language.md` §9            | What was found                                              |

### New components

Each is defined once, in `prototype/css/setup.css`, from existing tokens.

| Component                               | What it is                                                                                                                                                                                                                                                                                                                                                                                             | Tokens                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| Step list (`.s-steps`)                  | A vertical list of steps, each a 20 px mark and its words (15). Waiting: a hollow ring in `--text-faint`. Running: the working arc in `--text` (a still ring when motion is reduced) and, after 10 s, the elapsed time (13, faint, tabular). Done: a check in `--text-muted`. Failed: a cross in `--danger` with the step's words in `--danger`. A list, whose running step has `aria-current="step"`. | `--text`, `--text-faint`, `--danger` |
| Fingerprint (`.s-print`)                | A host key's fingerprint: its label (13, faint) over the value in mono, 14 px, in groups of eight, on `--bg-inset`, radius 14, with a copy button. Two of them side by side, or stacked on a phone, compare a pinned key with a new one.                                                                                                                                                               | `--font-mono`, `--bg-inset`          |
| Device code (`.s-device`)               | A device's id shown as two groups of four characters ("7C41-D2E0"), mono, 17 px, so that two screens can be compared by eye.                                                                                                                                                                                                                                                                           | `--font-mono`                        |
| Found card (`.s-found`)                 | What the look found: a 44 px empty mark, a title (17/500), a fact block of at most five rows, and the screen's one primary action under it.                                                                                                                                                                                                                                                            | `--bg-bubble`                        |
| Host dialog (`.s-host`, prototype only) | The prototype's picture of the host's native confirmation: a small sheet with the app's icon, the message, the detail, an optional checkbox, and the buttons. It is a stand-in; the app shows a real native dialog.                                                                                                                                                                                    | `--bg-raised`, `--shadow-pop`        |

No new tokens.

### Input

- Every setup screen is one column; Tab follows reading order; the screen's primary action is the default button, so Enter in its one field is that action.
- Back is the first control of every screen that has somewhere to go back to, including every wait, and keeps what was typed: Back from "Looking on you@devbox.example" returns to the field with "you@devbox.example" still in it.
- In the first screen's choice list, Up and Down move between the two rows, and Home and End go to the ends.
- A screen that changes its content moves focus to its new title (`tabindex="-1"`), and the page's polite live region announces the title.
- A dialog keeps focus inside, makes everything behind it inert, closes with Escape (or Cancel), and returns focus to the control that opened it.
- Copy follows the pairing screen: a check for 1.5 s and "Copied."; when the clipboard refuses, the text is selected and the region says how to copy it.

## 3. The first screen

**Desktop, first launch, and whenever no gateway is saved** (F-001, F-491).

- The mark, "Clawtrate" (28/600), and "Your OpenClaw agents, orchestrated." (15, muted).
- "Where does OpenClaw run?" (17/500), the screen's heading.
- One choice list with two rows, each opening the next screen (a chevron at its end):
  - "This computer", with "Clawtrate looks for OpenClaw here." under it.
  - "Another computer", with "A computer you reach with SSH, such as a server or a desktop at home." under it.
- Under the list, two quiet links on one line: "Have a setup code?" and "Advanced". "Advanced" opens the address-and-token form exactly as it was built (`connect.html`, F-493). In the packaged Mac app the form also shows `setup-effortless.md` §2's consent line above Connect for a `wss://` address that isn't loopback, where the first pairing asks for full control (F-522).
- One hint (13, faint): "New to OpenClaw? Choose where it should run, and Clawtrate offers to set it up there." On Windows the hint is "New to OpenClaw? Choose Another computer to use or set up OpenClaw on a Mac or a Linux computer." (section 10).

The person never chooses between "I already use OpenClaw" and "I am new to OpenClaw"; those are the two results of the look (section 6). The row of bots stands along the foot as before, and is hidden below 640 px of height.

## 4. Looking on this computer: what "found" means

"This computer" starts the look at once on macOS and Linux. There is nothing to confirm, because looking changes nothing. On Windows the look doesn't run: until an existing install's native executable entry is proved, "This computer" leads to the Windows card of section 6, which offers Advanced.

**Which gateways the look covers.** OpenClaw's default profile, and the profile Clawtrate installs (`clawtrate`, section 10). Other profiles can be reached with "Advanced"; the look names them when it sees them (below), and does not connect to them.

**What the host runs**, each with its own time limit, all read-only, never through a shell:

| Step                                  | Program and arguments                                                                                                                                                                                                                                                     | Limit         | Gives                                                                                                                                                                                                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Find OpenClaw                         | The first of these that exists and is a regular executable file: Clawtrate's own install (`<app data>/openclaw/bin/openclaw`), `~/.openclaw/bin/openclaw`, `/opt/homebrew/bin/openclaw`, `/usr/local/bin/openclaw`, `~/.local/bin/openclaw`, `~/.npm-global/bin/openclaw` | 2 s           | A path from that list, or none                                                                                                                                                                                                                       |
| Version                               | `openclaw --version`, once, for the first profile looked at                                                                                                                                                                                                               | 10 s, 4 KiB   | `OpenClaw 2026.10.6 (fe06181)`, checked against the shape `OpenClaw <yyyy>.<m>.<d>`                                                                                                                                                                  |
| The gateway                           | `openclaw gateway status --json` for each profile looked at (with `--profile clawtrate` when that install exists)                                                                                                                                                         | 20 s, 256 KiB | The service as reported (label, loaded, state) and whether the status associates it with this gateway, the port, the configured bind, the config path, the addresses it probed and answered on, `rpc.ok` and the version the running gateway reports |
| Auth mode                             | `openclaw config get gateway.auth.mode --json` for each profile looked at                                                                                                                                                                                                 | 10 s, 4 KiB   | The configured sign-in mode, and nothing secret                                                                                                                                                                                                      |
| Other gateways                        | `openclaw gateway status --json --deep`, once, for the first profile, read for `extraServices` only                                                                                                                                                                       | 20 s, 512 KiB | Names of other OpenClaw services, shown and not used                                                                                                                                                                                                 |
| Signs of OpenClaw without its program | Whether `~/.openclaw` exists and whether a service named `ai.openclaw.gateway` or `openclaw-gateway.service` is registered                                                                                                                                                | 2 s           | Whether OpenClaw seems set up                                                                                                                                                                                                                        |

**What "found" means.** A gateway is found when all of these are known: which profile (`default` or `clawtrate`), its config path, its port and its configured bind, its auth mode, and an `rpc.ok` answer that carries its version, probed and answered at exactly `ws://127.0.0.1:<port>`, from the one listener on that endpoint that the host can identify, with the service's reported config, when the status reports one, the same as the CLI's (`docs/decisions.md`, "Connect goes to an exact local endpoint"). The service is a separate fact: named only when the status reports it and associates it with this gateway. Anything less is one of the other results of section 6, and nothing is offered on it but what that result allows. A program that answers `--version` is not a gateway; a running service is not a gateway that answers.

**The results**, from what the steps gave:

| Result                    | When                                                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Running, tested           | Found, and the running gateway's version is 2026.10.6                                                                                                  |
| Running, untested         | Found, with another version                                                                                                                            |
| Too old                   | The reported version is below the version this Clawtrate offers for automatic setup, or the handshake is refused with a protocol mismatch              |
| Installed, proven stopped | A program and a registered service that is loaded and stopped, and nothing listening on its port                                                       |
| Set up, program missing   | No program in the list, but `~/.openclaw` or the service exists                                                                                        |
| Can't tell                | A step timed out, a program answered with something of the wrong shape, or the gateway didn't answer while its service runs (an auth refusal included) |
| Not found                 | No program, no `~/.openclaw`, no service: a bounded search that missed                                                                                 |
| Not token sign-in         | Found, but `gateway.auth.mode` is `password`, `none` or `trusted-proxy`                                                                                |

**What the person sees** in place of the choice list: Back, the title "Looking on this computer", and a step list: "Finding OpenClaw", "Checking its version", "Asking the gateway". It usually takes one to three seconds. After 8 s the screen adds "Still looking. A gateway that has just started can take a while to answer." Back stops the look; the host ends its programs by PID.

## 5. Another computer: the field, the SSH settings Clawtrate uses, the host key

**The field** (F-495). Back, the title "Another computer", and one pill field labelled "SSH host or alias", with the placeholder "devbox or you@devbox.example". Under it (13, faint): "Clawtrate uses your SSH keys and the host's settings from your SSH configuration, and never asks for a password." The primary button is "Look there", and under it two quiet links, "Have a setup code instead?" and "Advanced".

- **Accepted**: an alias from the person's SSH configuration, a host name, or `user@host`, matching the pattern of section 19. A value that fails says "That isn't an SSH host or alias Clawtrate can use." under the field, and nothing runs.
- **Remembered computers**, at most three, appear above the field only once one has worked: rows such as "you@devbox.example" with "OpenClaw 2026.10.6 · last used today".
- **The full destination** (account, host and port, as resolved from the person's configuration) is shown, as text, in every name that comes before consent: the account dialog, the titles of the look, and the failure notes.

**The SSH settings Clawtrate uses.** The host reads the person's SSH configuration file (`~/.ssh/config` and the files it includes) as text, finds the `Host` block for the name typed, and takes only these settings from it: `HostName`, `User`, `Port`, `IdentityFile`, `IdentitiesOnly`, `CertificateFile`, `IdentityAgent` and `PubkeyAuthentication`. It writes one validated value per directive into its own configuration, which contains no forwards, with its fixed options (section 19), and starts `ssh -F <that file>`. The person's file is never handed to `ssh` as an input configuration, and `ssh -G` is not used. With no IdentityFile configured, Clawtrate looks for id_rsa, id_ecdsa, id_ecdsa_sk, id_ed25519 and id_ed25519_sk under your home and adds each existing eligible file explicitly. With no eligible file, it sets IdentityFile none. Clawtrate also checks the companion paths OpenSSH can derive from each key.

A block that uses any other setting that matters is refused before anything connects, and the screen says which setting and why, with a direct "Advanced" link. These are refused: `Match`, `ProxyCommand`, `ProxyJump`, `LocalCommand`, `PermitLocalCommand`, `LocalForward`, `RemoteForward`, `DynamicForward`, `SendEnv`, `SetEnv`, `ForwardAgent`, `ForwardX11`, `StrictHostKeyChecking`, `UserKnownHostsFile`, `GlobalKnownHostsFile`, `KnownHostsCommand`, `UpdateHostKeys`, `HostKeyAlias`, `ControlMaster`, `ControlPath`, `RemoteCommand` and `Include` inside a matching block.

| Refused setting                                                                               | The note                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ProxyJump`, `ProxyCommand`                                                                   | **devbox is reached through another computer.** "Clawtrate doesn't connect through jump hosts yet. Use a setup code made on devbox, or Advanced."                                                   |
| A command or a forward (`LocalCommand`, `RemoteCommand`, `*Forward`, `Match`)                 | **devbox's SSH settings run a command or open other forwards.** "Clawtrate only opens one forward, with no commands of yours. Add a plain alias for devbox to your SSH configuration and use that." |
| Host-key settings (`StrictHostKeyChecking`, `*KnownHosts*`, `UpdateHostKeys`, `HostKeyAlias`) | **devbox's SSH settings change how its key is checked.** "Clawtrate checks host keys its own way. Add a plain alias for devbox and use that."                                                       |

On macOS and Linux Clawtrate can use a selected key-agent socket to sign in, without forwarding it. BatchMode does not prompt for a passphrase. On Windows Clawtrate leaves the bundled client's default agent setting in place. Agent sign-in through that default and an explicitly configured pipe remain unverified.

**The account, confirmed before anything runs there.** "Look there" opens the host's dialog "Look for OpenClaw as you@devbox.example, port 22?", with the detail "This uses the remote account's SSH login environment." (rule 3). Cancel returns to the field, where the setup code and Advanced links stay.

**The look over SSH.** Back, the title "Looking on you@devbox.example", and a step list: "Reaching devbox", "Finding OpenClaw", "Checking its version", "Asking the gateway". The host runs `ssh -F <its file> <fixed options> -- clawtrate-route-<id> /bin/sh -s` with the LOOK script on standard input (section 19). The script looks only in fixed places, like section 4, prints one JSON line per fact, and stops after 30 s. The host reads at most the largest whole output the script can print, plus a bounded allowance for what login files print first, and validates each fact.

**The three failures.** `ssh` exits with 255 for all three; the host tells them apart from its error output, in memory, and keeps only the category and the one cause in brackets (research §7). Each failure replaces the step list with a note with a direct "Advanced" link, and the field stays filled.

| Failure                | Note (title, then sentence)                                                                                                                                                                                 | Next                                                                                                                                                                        | Actions                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Cannot be reached      | **Can't reach you@devbox.example** · "Nothing answered at devbox.example, port 22 (connection refused)." The words in brackets are one of: connection refused, no such name, timed out, network unreachable | "Check the name and that the computer is on."                                                                                                                               | "Try again" (primary, a new confirmation), Back, Advanced |
| Sign-in refused        | **you@devbox.example didn't accept your key** · "The SSH sign-in for you@devbox.example was refused."                                                                                                       | "Check that your key is on that computer. A key with a passphrase has to be in your SSH agent first." On Windows, add "Key-agent sign-in has not been verified on Windows." | "Try again" (primary, a new confirmation), Back, Advanced |
| Host key not known yet | Below                                                                                                                                                                                                       |                                                                                                                                                                             |                                                           |

Anything else `ssh` reports is "ssh stopped (exit 255)", fixed copy, with no line of its output.

**First contact: the key, as one act** (rule 8). When the computer's key is in neither Clawtrate's own file nor the person's known-hosts file, the host connects once with `-NT`, `StrictHostKeyChecking=accept-new` into an empty capture file, under the route's own alias, and with `PreferredAuthentications=none`, and closes the connection as soon as the key is written. The probe offers no credentials and opens no session (research §7.2). The screen then shows:

- the title "Is this devbox?", and "This is the first time Clawtrate connects to devbox. Its key is below. If you can, compare it with the key devbox itself shows before you trust it."
- the fingerprint of that captured key: "ED25519" over `SHA256:Q3v8Lw0e Xk2Rj9Ta Nf5Hc1Ub Ym7Pd4Gs Zi6Ko2Ea Vr8`.
- a disclosure, "How to compare": "On devbox, in a session you already trust, `ssh-keygen -lf` with the key file shows its fingerprint. The file depends on the key's type, for example `/etc/ssh/ssh_host_ed25519_key.pub`."
- the primary button "Trust this key…", which asks the host (the dialog "Trust devbox's key?"), and the default button Back.

On confirmation the host moves exactly the captured record (its resolved endpoint, algorithm and key bytes; never a fingerprint from the page) into Clawtrate's own known-hosts file, under the route's alias. Every later connection runs with `StrictHostKeyChecking=yes` and that file alone, so it accepts that key only. Then the look continues.

**A key the person already trusts.** Before creating the route's pin, the host looks up prior normal trust for the resolved host and port, without the route's alias: a strict connection with the person's known-hosts file and `-v`. When it succeeds, `ssh` names the file and line that matched ("Found key in …:2"), and the host stores that verified literal key under the route's alias, so the route is pinned from then on (research §7.2). A certificate-authority or marker line is never treated as literal pin bytes; such a host goes through first contact.

**A changed key.** A `--danger` note, **devbox's key has changed**: "The key devbox presented is not the one Clawtrate trusted. This happens when a computer is reinstalled, and it is also what someone between you and devbox would cause. Clawtrate won't connect until you decide." The host captures the new key the same way, without signing in. The screen shows both fingerprints, "Trusted" and "Presented now", with the date the trusted one was pinned. Actions: "Try again" (primary) and Back, and, as a quiet button, "Replace the trusted key…". That opens the host's dialog "Replace devbox's trusted key?", with both fingerprints and the checkbox "I checked the new key on devbox itself"; Replace stays unavailable until it is ticked. Nothing ever replaces the key by itself, and a key in the person's own known-hosts file is never edited.

## 6. What the look found

One screen for both computers. The title says where ("On this computer", "On you@devbox.example"), a found card says what was found, and there is one primary action, or none.

| Result                                      | Card                                                                                     | Facts                                                                                                                                                                                                                                                 | Primary                                   | Also                                                                                                                                                                  |
| ------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Running, tested**                         | A check mark, "OpenClaw is running"                                                      | Version "2026.10.6"; Profile "default"; Listens "On this computer only" ("On devbox only"); Service, as observed: "LaunchAgent, starts when you log in" (macOS), "systemd user service, starts with your session" (Linux), or "None, started by hand" | "Connect" (the host confirms the pairing) | "Connect pairs this computer with the gateway as a device that can only read, and the gateway keeps it. Sending or changing anything is asked for later." (13, faint) |
| **Running, untested**                       | The running card, with a `--warn` note                                                   | "OpenClaw 2026.9.37 isn't the version this Clawtrate is tested with (2026.10.6). Use Advanced to connect to it."                                                                                                                                      | "Use Advanced"                            | "How to update" opens a disclosure with `openclaw update` and "Run it yourself when you're ready."                                                                    |
| **Too old**                                 | A cross mark, "This OpenClaw is too old for Clawtrate"                                   | "OpenClaw 2026.6.2 speaks an older protocol than Clawtrate needs. Update it, then look again."                                                                                                                                                        | "Look again"                              | "How to update"                                                                                                                                                       |
| **Installed, proven stopped**               | A pause mark, "OpenClaw is installed but not running"                                    | Version; Service: "LaunchAgent, stopped"; Port: "Nothing listening on 18789"                                                                                                                                                                          | "Start OpenClaw" (the host confirms)      | Start is shown only for this result                                                                                                                                   |
| **Set up, program missing**                 | A warning mark, "OpenClaw seems to be set up here, but Clawtrate can't find its program" | "Clawtrate looked in the usual places. If you installed OpenClaw somewhere else, use Advanced, or run `openclaw gateway status` here to see where it is."                                                                                             | none                                      | Back                                                                                                                                                                  |
| **Can't tell**                              | A warning mark, "Clawtrate couldn't tell what is on this computer"                       | "Asking the gateway didn't finish in time." or "OpenClaw answered in a way Clawtrate doesn't understand."                                                                                                                                             | "Use Advanced"                            | "Look again" (quiet)                                                                                                                                                  |
| **Not found** (macOS, Linux, this computer) | An empty mark with a plus, "Clawtrate didn't find OpenClaw here"                         | none                                                                                                                                                                                                                                                  | "Set up OpenClaw here"                    | "It runs on another computer" (quiet)                                                                                                                                 |
| **Not found** (another computer)            | An empty mark, "Clawtrate didn't find OpenClaw here"                                     | "Setting OpenClaw up on another computer isn't offered in this version."                                                                                                                                                                              | none                                      | Back, and "Use a setup code" and "Advanced" (quiet)                                                                                                                   |
| **Windows, this computer**                  | An empty mark, "Use Advanced on Windows"                                                 | "Clawtrate can't yet look for OpenClaw on Windows. It doesn't set OpenClaw up on Windows either: OpenClaw's Windows installer can change Node.js or PATH and installs OpenClaw globally."                                                             | "Use Advanced"                            | "Use another computer"; a link, "OpenClaw's own install instructions", which opens docs.openclaw.ai in the browser                                                    |
| **Not token sign-in**                       | A warning mark, "This gateway uses another way to sign in"                               | "Clawtrate connects by itself only to gateways that use a token. Use Advanced."                                                                                                                                                                       | none                                      | "Advanced"                                                                                                                                                            |
| **Other gateways seen**                     | Under any card, a neutral note                                                           | "Clawtrate also saw another OpenClaw service here (OpenClaw Gateway (work)). It connects only to the default gateway and its own; use Advanced for others."                                                                                           |                                           |                                                                                                                                                                       |

**Start OpenClaw** (F-497). Offered only when the selected service is proven stopped. The host's dialog: "Start OpenClaw on this computer?", with the detail "Starts the LaunchAgent ai.openclaw.gateway. It keeps running after Clawtrate closes." On confirmation: a step list, "Starting the gateway" and "Asking the gateway", then the running card. If it doesn't come up, a `--danger` note: "**OpenClaw didn't start.**" and the classification in words (`service-missing`: "The service isn't installed."; `startup-blocked`: "The gateway reported a problem when starting."; `not-listening`: "Nothing is listening yet."), with "Try again" (a new confirmation). The host records that it started this gateway (rule 9).

## 7. Connecting, with nothing typed

"Connect" on a running gateway of the tested version (F-492, F-496) opens the host's dialog "Pair this device read-only with the default gateway on this computer?" (over SSH: "…on you@devbox.example?"), with the detail "The gateway saves this device." Nothing is minted or registered before the answer.

**On this computer**, after confirmation:

1. The host reads `gateway status --json` and the auth mode again for the selected profile, each within its limit, and goes on only if they match what the dialog named. Then it runs `openclaw qr --json --voice-node --url ws://127.0.0.1:<port>` (20 s, 16 KiB), `<port>` from the look, with the selected profile. It parses the result in memory, decodes the code's bootstrap token, and checks the code's address is exactly that loopback address.
2. The host's client connects to `ws://127.0.0.1:<port>` with that bootstrap token, asking for `operator.read`.
3. The gateway approves the first pairing without a prompt and returns a device token. The host stages the token in memory and writes it only if the gateway granted the operator role and exactly `["operator.read"]`; anything else (another role, no scopes, more scopes) writes nothing, closes the connection, and Connect fails as "The gateway granted something other than read access, so Clawtrate disconnected." The bootstrap token is forgotten either way.
4. Bots load, and the app opens read-only. The route is not yet grouped by the gateway's identity (section 15).

**Over SSH**, the same, with two differences. The code is made on devbox by the CODE script through the pinned connection, and before step 2 the host starts the forward (`ssh -N -L 127.0.0.1:<free port>:127.0.0.1:<port>`, section 8) and connects through it.

**What the person sees** after confirmation.

- On this computer: Back, the title "Connecting", and a step list: "Making a one-time code", "Pairing this computer, read-only", "Loading your bots".
- Over SSH: Back, the title "Connecting to you@devbox.example", and a step list: "Making a one-time code on devbox", "Opening a private connection to devbox", "Pairing this computer, read-only", "Loading your bots".

It takes one to three seconds; then the app opens read-only, with the access bar where a write would be (`conversation.md` §3). Back during connecting stops it and returns to the found card. If the device was already paired by then, it stays paired and the next Connect reuses it.

**The shared token** stays in OpenClaw's configuration on the gateway's computer. Clawtrate never reads it and never asks for it outside "Advanced", where the person may type it themselves (F-494).

**If the gateway asks before every device** (`gateway.nodes.pairing.autoApproveLocal: false`): the connect returns `PAIRING_REQUIRED`, and the pairing screen of `visual-language.md` §10 appears with the profile-qualified approve command (section 9).

**Failures** (F-009, F-492), in fixed copy:

| Fact                                                      | Note                                                                                 | Actions                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------- |
| `openclaw qr` failed                                      | **Couldn't make a one-time code.** "OpenClaw exited with code 1."                    | "Try again" (a new confirmation) |
| The code was refused (`AUTH_BOOTSTRAP_TOKEN_INVALID`)     | **The one-time code didn't work.** "Clawtrate makes a new one when you try again."   | "Try again" (a new confirmation) |
| Other than the operator role and exactly read was granted | **The gateway granted something other than read access, so Clawtrate disconnected.** | Back                             |
| The forward could not start                               | the SSH failure of section 5                                                         | as there                         |
| Nothing answered on the port                              | **Nothing answered on port 18789.** "The gateway may have just stopped."             | "Look again"                     |
| The pairing was rejected or expired                       | the pairing screen's own states (F-009)                                              | as there                         |

## 8. The forward's life

Each SSH route has one forward, owned by the host: one `ssh -N -L` process per route, started on connect, its PID recorded, always with the pinned key (F-498, F-499).

| Event                                          | What `ssh` does (research §7)                                                               | What the host does                                                                                                                                                                                     | What the person sees                                                                                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| The computer sleeps, or the network changes    | Exits 255 with "Timeout, server … not responding." or "Connection … closed by remote host." | Starts the forward again at once on wake or on a network change, otherwise after 1, 2, 4, 8 and 16 s, then every 30 s; each time with the pinned key, and after hello it checks the gateway's identity | The status strip: **Restoring the connection to devbox** · showing saved messages, with "Retry now"; then **Connected to devbox again** for 4 s |
| The local port was taken meanwhile             | Exits 255, "Address already in use"                                                         | Picks another free port and starts again                                                                                                                                                               | Nothing more                                                                                                                                    |
| devbox stops answering for good                | Exits 255 each time                                                                         | Keeps the backoff                                                                                                                                                                                      | After 2 minutes, **Can't reach devbox** · the cause, with "Retry now"                                                                           |
| The key changed                                | Exits 255, "REMOTE HOST IDENTIFICATION HAS CHANGED"                                         | Stops retrying                                                                                                                                                                                         | **devbox's key has changed**, with "Review", which opens section 5's screen                                                                     |
| A different gateway answers (another identity) |                                                                                             | Disconnects, and drops this route's device token                                                                                                                                                       | **This address now leads to a different gateway**, with "Review"                                                                                |
| The gateway on devbox stopped                  | The forward stays up; each connection through it fails                                      | Runs the LOOK script once. If the forwarded connection fails, the host says the port didn't answer. It shows "OpenClaw stopped" only when the LOOK reports the service stopped                         | **OpenClaw stopped on devbox**, with "Start" when it is proven stopped (the host confirms)                                                      |
| Clawtrate quits                                |                                                                                             | Ends its `ssh` processes by PID                                                                                                                                                                        |                                                                                                                                                 |

After OpenSSH reports that it is setting up the local listener, Clawtrate probes the allocated loopback port with a credential-free HTTP request. A complete status line establishes that the port answered as HTTP at that moment. The probe alone does not verify who owns that listener. A credential-free probe confirms that the forward's loopback port answered as HTTP, and a repeated LOOK confirms that the pinned SSH account still reports the expected service at that moment, while the listener's ownership and the gateway's identity remain unverified.

**Removing the route** (Settings, Gateway, "Remove this gateway…") goes through the host's dialog "Remove devbox from Clawtrate?", with the detail "Clawtrate disconnects, forgets this route and its pinned key, and leaves OpenClaw on devbox running." When Clawtrate's record says it started or installed that gateway, the dialog adds a checkbox, unticked: "Also stop OpenClaw on devbox (Clawtrate started it)." The forward is stopped by its PID; the gateway is stopped only with the box ticked, and never when Clawtrate didn't start it.

## 9. Approving a request

Wherever the gateway waits for its owner (F-500): the access bar's "Requested" state (`bots.md` §2), the pairing screen of section 7, a pasted code's pairing (section 13) and the iPhone's waiting screen.

In this version the approval is manual. The page shows the approve command for the selected profile, in the command block with its copy button, and says where to run it: "On devbox, approve this request for the default profile:" over `openclaw devices approve e5eb4aa8-175f-40f1-bc7a-8f15cfc40942` (Clawtrate's own profile: `openclaw --profile clawtrate devices approve …`). On an address route, where Clawtrate doesn't know the profile: "Run this on the gateway's computer, with `--profile <name>` if the gateway doesn't use the default profile." The waiting line and "Check now" follow the pairing screen; the waiting and retry state is as built.

A device paired with less before full control isn't sent up one tier at a time: in the packaged Mac app, at a protected address, it is offered full control once, and its one request waits here like any other (`setup-effortless.md` §6, F-500).

"Approve from here", which would run the approve command for the person, is not in this version: OpenClaw's approve command can follow a compatible replacement of the request, so the exact request, device, role and scopes can't yet be enforced at the moment of approval (research §2). It waits for that check (F-500, `todo`).

## 10. Setting OpenClaw up on this Mac

A person's packaged Mac app offers **Set up OpenClaw here** when the look finds no installation. The information button names the versions and download sources, the app-data folder, the separate `clawtrate` profile, the service that starts at login, the download checks and how to remove OpenClaw. It explains that npm fetches dependencies Clawtrate does not verify and that their code runs with the account's permissions. The main button goes straight to the native confirmation. Its answer expires after two minutes. The host checks the local files again before starting.

The host checks the OpenClaw 2026.11.12 npm tarball against its published SHA-512 integrity and the appropriate Node.js 24.22.1 archive against its published SHA-256. Both URLs are pinned. A redirect, incomplete download or mismatch ends the attempt before either archive is extracted. A download also ends after 60 seconds without data, after 30 minutes in all, or past 512 MiB. The host replaces two functions in the verified installer only when each appears once and matches its pinned hash. They make the installer use the checked Node.js and a private temporary folder. npm installs OpenClaw from the checked tarball and fetches dependencies from the public registry. Clawtrate does not pin those dependencies.

The steps are “Download and check OpenClaw 2026.11.12”, “Install Node.js and OpenClaw”, “Set up the gateway” and “Start and check”. OpenClaw sets up token sign-in on a free loopback port without asking for a provider account or key. Clawtrate turns Bonjour and Tailscale exposure off in the new profile before the service starts and leaves the wide-area DNS domain unset. That profile can enable discovery later. It installs the profile's user service. Clawtrate checks what the service runs and waits for an answer. The file check immediately before service installation narrows the window in which a service can appear. The read-back refuses a service definition that does not match the checked program and port.

Once the local look proves the new profile and port, Clawtrate pairs with full control using the same checks as [local connect](setup-effortless.md#3-connect-to-openclaw-on-this-mac). The native confirmation covers that connection. Clawtrate starts no connection to a different profile or port on that consent. On macOS, the checked runtime's Git command uses an installed Git directly or returns unavailable. OpenClaw can create a workspace without Git history. In the [clean-Mac check](https://github.com/sidebandstudio/clawtrate/pull/981), Apple’s Git stub was not run and no developer-tools dialog appeared. No local-network permission window appeared.

Setup waits up to 240 seconds for the new gateway to answer, with up to 90 seconds for each status query. Turning discovery off has 90 seconds and runs once more if that runs out. The active step shows its elapsed time after ten seconds. The look and first pairing after installation share two retries for a timed-out native helper. Each additional invocation uses the existing two-second deadline.

Failures use fixed copy and offer a retry. Before onboarding, a fresh attempt can remove files it proves the earlier attempt made. That clean-up moves the attempt's program folder and record into a folder of its own and removes it; if Clawtrate stops between those moves, the next look can't find that folder yet and says something is already there. Making such a stop findable is tracked on #1043. While a program an attempt started may still be running (its process group outlived the step, and a signal to the group still finds it), Clawtrate moves and removes nothing of any attempt and offers no new setup, nor Continue or Remove: the card says the program is still running, and Try again looks again until the group has ended. A gateway that answers, Clawtrate's own included, is offered as usual, with Connect and no recovery. A status read at “Start and check” whose group outlives it ends setup there at once, with the attempt's files kept, so no later read can finish setup while it runs. Nor does setup end as installed while any other command of the attempt that outlived itself may still run; once its group has ended, a failure says what happened to the files. Any other step whose program outlives it (the service's install, onboarding, its settings, the service's start) ends the same way: the files are kept and the card says a program is still running, with no Continue or Remove. A service manager's answer whose program outlived it is never taken as no service. This holds after Clawtrate is quit, force-quit or the computer restarts, by a lock rather than by anything remembered. Every command an attempt runs on this computer's own disk is watched by a keeper (the service manager's checks have none, and a command whose keeper fails to start runs without one: the record then drops `lock`, so a later look holds it by the 16-minute rule), a small detached process that holds a shared lock on `openclaw-install.lock` in Clawtrate's app data while any process of the command's process group is left; the command itself never has the lock, so a gateway the service manager starts never holds it. The system drops a lock when its last holder ends. A look tries the lock without keeping it, and every clean-up or removal moves folders or bookkeeping only while it holds the lock whole; where the lock file isn't there yet, the clean-up makes it and takes the lock in the same step, so no command can take it shared in between; it does so on this computer's own disk even when it finds neither an attempt nor a lock file, so a command that starts while it runs is kept out. Once nothing of the attempt is left, the clean-up removes the lock file while it still holds it, so nothing of the install stays in Clawtrate's app data; every taker of the lock checks afterwards that its open file is still the one the path names (macOS: the descriptor against the path; Linux: the `flock`'s descriptor 3 against the path) and starts over if it isn't, so two can never hold it on two different files. A look writes nothing: it takes the lock whole only to clear removal bookkeeping, or to take away a lock file left after something else removed the attempt. Any other look opens the lock file without making it, asks the service manager without a keeper, and clears nothing, an empty removal folder included; on Linux it gives `flock` a descriptor it opened, never the path, so a file removed meanwhile isn't made again. The lock file stays beside an installed OpenClaw and goes when the install is removed (by the clean-up that removes it, or by the first look after an uninstall outside Clawtrate); a look never makes or removes it while the install is there. A clean-up puts staged folders back only after reading the removal's receipt again under the lock. Clawtrate gives up its own copy of a command's shared lock only once the keeper has started; when the keeper can't start, the app keeps it until the command's process group has ended, and at once, while the command runs, writes the install record again without `lock`, so a later app process applies the 16-minute rule to it. The record says `lock` only while every command of the attempt has had a keeper. Where the lock can't tell, an unfinished attempt (its program folder in place or already staged for removal) counts as still running until nothing of it has changed for 16 minutes, its longest step's limit and stop, and is then offered as on `main`. "Nothing of it" is its record, program, profile, staging and removal folders and everything in them, links not followed, read on each look up to 50,000 entries (an install's own tree is well under it; past it, the newest change seen so far stands). This applies to an attempt whose record has no `lock` (a build without the lock, or a command whose keeper didn't start), any attempt when Clawtrate's app data isn't on this computer's own disk, where a lock can't be trusted, and any attempt where the lock can't be tried or read (Linux without util-linux `flock`, or a lock file this account can't open). There commands run without a keeper and moves take no lock. Covered, with the still-running card and nothing moved:

- a program of the attempt, or one it started, still running after Clawtrate was quit, force-quit or lost power, until its process group has no member left;
- a look, Continue or Remove while such a program runs, in this app process or a later one: the service is not taken as absent and neither Continue nor Remove is offered;
- a removal stopped part way: nothing is staged, sent to the Trash or put back while the lock is held;
- an attempt whose app data isn't on this computer's own disk (a network share), where a lock can't be trusted, for 16 minutes after it last changed.

What it doesn't cover is listed below, after how the keeper works.

**How the keeper is started.** Right after a command's process starts, Clawtrate's main process starts `/bin/sh -c 'n=0; e=$2; case $e in ""|*[!0-9]*) e=72000 ;; esac; case $1 in ""|*[!0-9]*) while [ "$n" -lt "$e" ]; do sleep 0.1; n=$((n + 1)); done; exit 0 ;; esac; while [ "$n" -lt "$e" ]; do m=$(kill -0 "-$1" 2>&1) || case $m in *"No such process"*) exit 0 ;; esac; sleep 0.1; n=$((n + 1)); done' clawtrate-keeper <group id> 72000`. Nothing waits for it: the command already runs, under the app's own copy of the lock until the keeper has it. It runs with the environment `PATH=/usr/bin:/bin` and nothing else, in a process group and session of its own (`detached`), with standard input, output and error on `/dev/null`. Its only other descriptor, number 3, is the shared lock, which Clawtrate opened just before the command started and closes once the keeper has it. On Linux it is `/usr/bin/flock -s <lock file> /bin/sh -c '<the same loop>' clawtrate-keeper <group id> 72000`, and before the command starts a `flock -s -n` of the app's takes the lock shared (or the command doesn't start, as on macOS) and keeps it until the command's group has ended. The keeper asks with signal 0, which delivers nothing, whether the group still has a member, every tenth of a second, and exits when `kill` says "No such process" (the keeper has no locale, so these are the C locale's words), or after 72,000 asks, two hours, a time no install reaches: past it, as on `main`, nothing holds. When Clawtrate's runner has itself seen the group end, it ends the keeper's own process group then rather than at its next ask, and counts it let go only once nothing of that group is left. Any other answer, "Operation not permitted" for members left that are another account's (a `sudo` a script ran) among them, and a group id that isn't a number, keep it holding: a keeper that can't ask fails closed, and the still-running card stays rather than a clean-up moving files under a program, for at most the keeper's two hours. The call has no `--`, which `dash` (`/bin/sh` on Debian and Ubuntu) refuses. It is a system program, like the `/usr/bin/tar`, `/bin/bash` and `/bin/launchctl` the install already runs from the app; it is never Clawtrate's own binary.

**Why the keeper is sound where remembered process numbers were not.**

- **Nothing is looked up again later.** The keeper starts while the command's process group exists, and watches that group without a gap until it has no member left. It never needs to tell one process from a later one with the same number. A later app process doesn't need the group's number at all: it only tries the lock, and the system knows who holds it. The guard is the lock, not the record: the record is written again only to drop `lock` when a keeper didn't start, which makes a later look stricter (the 16-minute rule), never looser.
- **The group's leader exits but a member lives on:** the keeper watches the group, not its leader, so it keeps the lock (tested with a Node program whose own child outlives it).
- **The keeper itself is killed** (from Activity Monitor, say): the system drops its lock, and a later app process no longer sees the program. That is what `main` does today; while this app process runs, its own runner still knows the group.
- **A number given out again:** a process group's number isn't given out while the group has a member. In the tenth of a second after the last member exits, a new process could take that number and lead a group of its own. The keeper would then keep the lock until that group ends, or its two hours pass: a hold that lasts too long, never one that ends too soon.

**What remains, how a person would meet it, and what they would see.**

- **A program of the attempt that detaches into a session of its own.** This happens only if the installer, npm or a package's install script starts a background process that leaves its group; OpenClaw's own detached helpers restart a service that is already running, which setup doesn't do. That program holds no lock: after Clawtrate is reopened, Continue or Remove is offered while it may still run, as on `main` today.
- **A check of the service manager made while a clean-up holds the lock.** Remove and start again asks `launchctl` whether the service is there while it holds the lock whole, so that check has no keeper of its own. If such a check hangs and Clawtrate quits, a later look doesn't see it. That program is `launchctl`, which writes none of the attempt's files, so nothing it could touch is moved under it.
- **Clawtrate stops between starting a command and starting its keeper.** These are two calls made one after the other, a moment apart. Only a crash or a force-quit in that moment leaves that command unwatched; after reopening, setup behaves as on `main`.
- **App data on a network share.** A person whose home folder is on a server, with an earlier attempt there, sees the still-running card ("A program an earlier setup started is still running") until nothing of that attempt has changed for 16 minutes; after that they are offered Continue or Remove and start again, as on `main`. A setup with no earlier attempt works as before. The 16 minutes are counted from the folders' times as the server keeps them, so a server whose clock is far behind this Mac's shortens the wait, down to `main`'s behaviour.
- **A killed keeper, a program that detaches itself, sleep, a build without the lock**, as on `main`, one line each: a keeper killed after it took the lock drops it while the command may still run, and a later app process no longer sees that program; a program that leaves its group into a session of its own holds no lock; while the Mac sleeps the keeper's asks pause with it, and its two hours count asks, so a sleep only lengthens a hold; a build without the lock ignores it, and its attempts (no `lock` in the record) are held by the 16-minute rule.
- **Between one command and the next, and the moves outside the whole lock.** An attempt is claimed by the lock only while one of its commands runs; between commands, and for the moves the table below lists as holding nothing, it is claimed by being the one install the app is running. A new `Installer` is made for each look and each install, in the main process, by the factory `setupInstaller` returns (`apps/desktop/src/main/index.ts:339`, `new Installer` at `:345`), on macOS. One acts at a time: `SetupController` refuses a second action while one runs (`busy`, `apps/desktop/src/setup/controller.ts:218`, set at `:781`; `installing`, `:426`), and a look that a newer one replaced publishes nothing (`attempt`, `:489`). One app owns a data folder (`app.requestSingleInstanceLock()`, `main/index.ts:823`), and the web host's `SetupController` (`apps/desktop/src/web-host/main.ts:117`) is given no installer, so it never installs. When the app dies, its installer stops with it; what is left is its child programs, which the keeper covers. A look already inside its recovery when a newer install starts runs on beside it, as on `main`; its moves take the whole lock where it can be taken.
- **Linux without util-linux `flock`.** Setting up isn't offered on Linux. Where it runs (the stand-ins), the lock can't be tried: an earlier attempt holds on the still-running card until nothing of it has changed for 16 minutes, and is then offered as on `main`; commands run without a keeper, and moves take no lock.

**Every move of an attempt, and what it holds.**

| Move                                                                                                                                                                        | Where                             | Holds                                                                                                                  | Why it can't meet a live shared holder                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Reservation and its rollback: the program folder made exclusively, the folder's record, the record linked into place; on failure each unlinked or removed by identity       | `reserve`, `undo`                 | nothing                                                                                                                | Only what it made a moment before, in a folder it made exclusively (so no earlier attempt's folder was there); no command of the attempt has started.                                                  |
| A file made new and its own partial copy unlinked by identity when its write fails: the owner marker, the Git shim, the two npm config files                                | `writeNew`                        | nothing                                                                                                                | A file it made exclusively a moment before, between commands whose groups have ended (the Git shim before the Node.js check, the npm files before the installer, the owner marker after onboarding).   |
| Download moves: the checked files renamed into the program folder, the staging folder removed                                                                               | `beforeOnboarding`                | nothing                                                                                                                | Its own attempt before its first watched command; only the service manager's checks ran, which have no keeper.                                                                                         |
| The checked installer patched in place                                                                                                                                      | `beforeOnboarding`                | nothing                                                                                                                | After both unpack commands ended with their groups gone (a step whose group outlives it stops setup with the files kept), before the installer runs.                                                   |
| Stage renames: the record replaced by a scratch copy                                                                                                                        | `writeStage`                      | nothing                                                                                                                | Between commands: every earlier command of the run ended with its group gone, or the step stopped with the files kept.                                                                                 |
| The record written again without `lock` when a keeper didn't start                                                                                                          | `rewriteStage`                    | the app's own shared copy, beside its own command                                                                      | The one move beside a live shared holder, and that holder is this run's own command: the record is Clawtrate's, which no program of the attempt reads or writes, replaced whole with one flag dropped. |
| The empty profile folder removed before onboarding                                                                                                                          | `unmake`                          | nothing                                                                                                                | The empty folder this run made, when onboarding hasn't started or never started (no process); `rmdir` takes only that empty folder. The attempt then goes by the early clean-up.                       |
| The early clean-up: program folder, record and staging folder moved into a quarantine folder, put back or removed; then the reservation's scratch link unlinked by identity | `discard`                         | the whole lock where it can be taken; past the 16-minute rule, as on `main`, where it can't                            | —                                                                                                                                                                                                      |
| Remove and start again: receipt, moves into the bundle, Trash, record unlink, bookkeeping                                                                                   | `prepareRemoval`, `finishRemoval` | the whole lock where it can be taken; past the 16-minute rule, as on `main`, where it can't                            | —                                                                                                                                                                                                      |
| The restore: staged folders put back, bookkeeping cleared                                                                                                                   | `restoreRemoval`                  | the whole lock where it can be taken; past the 16-minute rule, as on `main`, where it can't                            | —                                                                                                                                                                                                      |
| A look's clear-ups: a receipt, an empty bundle, an empty removal folder                                                                                                     | `recoveryHeld`                    | the whole lock where it can be taken; past the 16-minute rule, as on `main`, where it can't; a reading look skips them | —                                                                                                                                                                                                      |
| The lock file's own unlink                                                                                                                                                  | `withLock`                        | the whole lock, checked against the path                                                                               | —                                                                                                                                                                                                      |

**What it costs in time.** Measured on the stand-ins on this Mac, ten installs each way, medians, a whole install watched (keepers) against unwatched (no lock file given to the runner). Before the waits were removed: 1,864 ms against 737 ms; each watched command waited for its keeper to let go before its result (up to a second), the service manager's checks included. After: 701 ms against 711 ms, inside the noise. A command now never waits on its keeper: the lock's descriptor is opened before it starts (0.07 ms), the keeper is started without waiting for it (0.2 to 1.5 ms to its start), and the result comes once the command's group has ended. A taker of the whole lock, and a look's check of the lock, wait for this app's keepers whose groups have just ended: a first check at once, then up to 500 more, 20 ms apart (`KEEPER_GONE_CHECKS`, `KEEPER_GONE_CHECK_MS`), ten seconds counted rather than timed, so a Mac that sleeps in the middle checks again once it wakes. The runner ends those keepers itself, so the wait is a few milliseconds. Only a keeper's group still alive ten seconds after it was told to end runs the count out: then the lock reads held as before, setup stops with the files kept ("changed"), and the app's log says `[install] a keeper had not let go after 500 waits`. The mount lookup that tells whether the app data is on this computer's own disk takes 4 to 10 ms, once per install. The service manager's checks have no keeper. Each command writes one line to the app's log: `[install] command <id> took <ms> ms (lock: <ms> ms before, <ms> ms after)`.

If service installation fails and leaves no service, Clawtrate verifies the new profile’s ownership, moves the program and profile folders to the Trash, and clears the install record. Once onboarding succeeds, Clawtrate records the profile and its identity. If setup stops there, Continue verifies the checkpoint and finishes service setup. Remove and start again checks for the same profile and an absent service before moving both folders together to the Trash. If the move fails, Clawtrate keeps the attempt and offers Continue. If removal was interrupted while the folders were being moved, the next look names the saved location and offers to put them back or finish moving them. When a matching service remains, Continue checks it without reinstalling it. Records that name an OpenClaw an earlier Clawtrate pinned stay Clawtrate's own when both name the same version and it is one of `INSTALL_OPENCLAW_VERSIONS` (2026.11.10, 2026.11.11 and 2026.11.12; none is ever taken out): Continue finishes such an attempt as that version, with the program already there and nothing downloaded, and a new attempt always installs the pin. An unproven replacement is left in place. Cancelling a running install and removing an installed gateway from Settings are separate work. The Linux installer is covered by stand-ins. Install is offered on macOS.

## 11. Removing OpenClaw, or leaving it (not in this version)

Removing OpenClaw is `todo` (F-514): it waits until each attempt's ownership is proved, including an install stopped before its owner file was written. When it comes, it works as follows, and reports only verified cleanup.

**Ownership, proven again before anything is removed.** All of these must hold, or nothing is removed and the page says "Clawtrate can't prove it installed this OpenClaw, so it won't remove it.":

- the install record in the program folder, the owner file in the profile's state folder and Clawtrate's own record carry the same id;
- the profile is `clawtrate`;
- the service's label is the profile's own;
- the service's command runs the program in Clawtrate's program folder.

**The page** names the computer by the full destination and the name it reports, and lists exactly what will be removed: the service, the program folder, and the gateway's settings, bots and conversations in `~/.openclaw-clawtrate`, with a checkbox, unticked: "Keep the gateway's settings, bots and conversations". The host's dialog repeats the list. What runs is `openclaw --profile clawtrate uninstall --service --yes --non-interactive`, with `--state --workspace` unless Keep is ticked, then removal of the program folder. The host then checks each item and reports exactly what is left, including the LaunchAgent's file that macOS moves to the Trash (research §6.8) and any log file.

**Leaving it**: removing the Clawtrate app does not remove OpenClaw. The install's sheet says so once.

## 12. Connect a phone

Settings, Gateway, "Connect a phone", on a desktop connected with admin whose host draws its own dialogs (F-506). The gateway makes the code itself (`device.pair.setupCode`, admin), so it works over every route, with no command. Clawtrate makes only limited codes.

**Who may ask, and on which connection.** Only the app's own page asks for a code: the current window's top frame on the app's committed document, checked when the command arrives, at the moment each request leaves for the gateway (after the dialog's yes and after every other wait, with no wait between the check and the send), and again before an answer goes back. A page that went, reloaded or was replaced in between gets nothing, and nothing more is asked of the gateway. The screen reads its connection when it opens: the gateway, the target and the connection's hello count, a number the client raises at every hello and never a clock value, so two connections never share it. Every request goes out only on that very connection, so a reconnect, even to the same gateway, ends the command with nothing made. Reading a code's use and removing the device it let in follow the same rules. The web host has no dialog of its own and refuses all three.

**Only kinds cross from the host.** Every outcome of the three is a value with a kind (made, cancelled, loopback, refused, an address the phone refuses, a disagreeing code, ended, gone, elsewhere, failed): nothing is thrown out of the host's handler, and no words of the gateway's or the engine's leave the host for this screen by any path.

**Before a code is made**: the title "Connect a phone", "Make a code here, then scan or paste it in Clawtrate on the phone and approve the phone here. It connects to devbox.example.", and "The phone will ask to" with the four Clawtrate's phone asks for with a limited code, in the words of the approve sheet: "Read bots, tasks and conversations", "Send messages and stop runs", "Decide what a bot asks to run", "Answer a bot's questions". "Make a code" is primary.

**The host's dialog**: "Make a code to connect a phone to devbox.example?", with the detail "Anyone who has this code in the next 10 minutes can connect as one of your devices without your approval, read your bots, tasks and conversations, send messages and stop runs, approve what a bot asks to run, answer its questions and read your voice settings with their keys. Show it only to your own phone." and the button "Make Code". The detail says the whole of what the gateway grants anyone who presents the code (OpenClaw 2026.10.6 and 2026.11.12), not only what Clawtrate's phone asks for: a device that says it is OpenClaw's own phone app is paired by the code alone, as a node and an operator with read, write, approvals, questions and `operator.talk.secrets`. Only on its yes is the gateway asked, for `{bootstrapProfile: "limited", includeQr: false}`. A code the gateway answers that isn't `limited`, has expired, lives longer than 11 minutes (`MAX_PHONE_CODE_LIFE_MS`) or is longer than its QR can draw (`MAX_PHONE_CODE_CHARS`) is dropped and never shown; so is one whose connection ended before it came back.

**The code**, drawn on the device: a QR of `{setupCode, access}`, both from the gateway's answer, dark squares on a light ground in either theme; the code in mono with a copy button that copies only on its press; "Expires at 20:41." and "It leads to devbox.tailnet.example, a Tailscale name." (or "an encrypted address"), the address and expiry the phone's parser reads inside the code, which doesn't promise the phone can reach it; the dialog's sentence again; and "A setup code stays valid until it is used or expires, even after you close where it was shown." The code is in the screen's own state only: never in the app's state, storage or a log line, and gone when the screen closes.

**Never a code Clawtrate's phone refuses.** Before a code is shown it goes through the phone's own parser (`parseSetupCode`). A code for a plain `ws://` address, or an address that isn't valid, isn't shown, and no QR: "A phone can reach this gateway only at an encrypted address or a Tailscale name, so no code is shown.", with "Close". A code whose own address or expiry isn't the one the gateway answered beside it isn't shown either: "The gateway's answer didn't agree with its own code, so no code is shown.", with "Close". The code leaves the screen at the earlier of the two expiries.

**Devices asking**, while the code is shown: "Waiting for the phone to ask.", then each waiting device. One that asks for no more than the four opens the approve sheet (`setup-effortless.md` §5), where its code is compared and picked; on this screen the sheet says only fixed sentences, never the gateway's words ("The gateway refused. Nothing was approved.", "Clawtrate couldn't read the request again before approving it. Nothing was approved.", "Clawtrate couldn't send this. Nothing was approved."). One asking for more says "Asks for more than this code allows, so it isn't approved here." and has no button.

**When the code leaves the screen.** It leaves at once, and the screen offers "Make a new code", when:

- a phone is approved from this screen: "The phone is connected." The gateway never reports a code used by a phone it let in through a request, so this is the moment the desktop knows; that approval retires only the code it was shown with;
- any device is approved on this gateway while the code is shown, anywhere (another screen, another of the person's devices, the gateway's command line), as the client learns by the gateway's event or by a list read that finds a device newly paired: "A device was approved while this code was shown, so the code isn't shown any more." The gateway doesn't say which request used a code, so any approval counts;
- the gateway reports it used (below);
- it expires: "This code has expired.";
- the connection it came from is no longer the live one, compared on the gateway, the target and the connection's hello, not on a disconnected state being drawn: "The connection this code came from has ended, so the code isn't shown any more.";
- reading its use fails `MAX_PHONE_CODE_READ_FAILURES` (3) times in a row: "Clawtrate can no longer tell whether this code was used, so it isn't shown any more."

**After an approval takes the code off**, here or anywhere, its text, its QR and anything they can be rebuilt from leave the screen and every state at once; only its setup id, which is not a credential, is kept, with the connection it came from and its own expiry. Its use is still read, at the same pace, on the same connection and with the same checks at each request, until the first of: a read names a device that used exactly this code with limited access; the code expires; its use can't be read 3 times in a row; the connection is no longer the live one; the screen closes; a new code is made. A read that names the device makes this the used screen below, with "Remove it", exactly as when the read comes first. That is the ordinary order: a device the code alone let in is announced at once by the gateway's event as approved, before the next read. Until then the screen says what it says ("A device was approved while this code was shown, so the code isn't shown any more." or "The phone is connected."); when the reading ends with no use named, it stays as it is. One code is followed at a time, and a late answer about an earlier code never marks a newer one.

**A code that let a device in by itself.** While the code is shown, and after an approval took it off (above), the screen asks `device.pair.setupStatus` every 2 seconds, on the connection the code came from. An answer is taken only when it names this code's setup id and `limited` access. The gateway reports a code used only when it paired a device by the code alone, so used means a device came in without anyone's approval. The screen then says: "This code let in ‹name› (reported) without your approval." and "If that wasn't your phone, remove it.", with "Remove it", which removes exactly that device on the connection the code came from: the gateway is asked again, on that connection, which device used exactly this code, and only that device is removed (`device.pair.remove`), with the paired list read back on the same connection without it; that ends its tokens ("Removed. That device can no longer connect."; if it fails, "Clawtrate couldn't remove it. Remove it in Settings, Machines."). An answer for an earlier screen never marks a newer one. OpenClaw has no way to withdraw a code, so this is what a person has.

**A gateway that listens only on its own computer** makes no code: the gateway refuses, and the screen says "This gateway listens only on its own computer, so a phone can't reach it. No code was made." and "To reach it from a phone, turn on Tailscale Serve for OpenClaw on the gateway's computer, then make a code again:" over `openclaw config set gateway.tailscale.mode serve && openclaw gateway restart` in the command block, with "Add --profile <name> after openclaw if the gateway doesn't use the default profile." This sentence is used only for loopback.

**A refusal** keeps the screen as it was before the code, with one fixed sentence by the kind of failure, never the gateway's own words: "The gateway didn't make a code." when the gateway refused or answered with no code Clawtrate shows, "Clawtrate couldn't make a code." when the request failed before it answered.

## 13. A setup code on the desktop, and the iPhone's first screen

**On the desktop** (F-508): "Have a setup code?" on the first screen, beside "Advanced", where the host takes codes. It is the first screen's only change; Another computer doesn't change. Back, the title "Use a setup code", and one field (mono, three lines), labelled "Setup code", with the placeholder "Paste a setup code". The field's text goes to the host once, which decodes and validates it. A code is not sent to any computer before Connect, and it is never stored or logged: it is in no state, answer, log line, error or file, and the page gets only the host name and the expiry, both as the code itself says them. The host holds it in memory for one Connect; after Connect, Cancel, another read, its own expiry, or a read whose page left before its answer, it is gone.

**One gateway, the one named.** A code is used only if every address in it is the same host and the same port; one that names more than one gateway is refused when it is read, and nothing is dialled. The line under the field, "Connecting to …" and the pairing screen all name exactly what is dialled: the host, with its port whenever it isn't 443. The connect goes to that one address and no other, its retries included.

**Connect uses the code the person was shown.** Each read's answer carries a random id the host made for it, and Connect names that id: the host connects only if the code it holds is that read's, and otherwise sends nothing. The line and Connect are for exactly the text the read was made from: editing the field takes both away at once.

**Only the app's own page.** The desktop answers the three commands (read, Connect, Cancel) itself, only for the app's own window's committed document while it is still that page: checked when a command arrives, when the code is claimed, and, with no wait between the check and each, before every socket of its connect (its retries included), the frame that carries the code, the write of the device token and the write of the chosen gateway; and again before the answer goes back. A failed check ends the attempt: nothing more is sent, nothing is stored, and what it stored is removed. The check belongs to the attempt and ends with it: once the gateway granted the pairing and both writes are done, nothing of the attempt is consulted any more, and the connection reconnects as one made any other way does, whatever became of the page.

**An attempt that ends without a pairing leaves storage as it found it, and touches only what its own writes touched.** Before its first write it notes, in this process only, what the device token's key and the settings' key held, and the one record the token's write retires for that same address (an earlier build's saved credential for it). An undo, for whatever reason (Cancel, the page gone, a refusal, an error), puts back exactly those, each only while the store still holds what the attempt wrote there, so what another writer saved meanwhile stays; nothing else in the store is read, rewritten or rolled back. Every step is tried even if one fails, and the store then holds the attempt's write only at the key whose undo failed.

**Leaving undoes it.** Cancel at any point of the attempt (a storage read of its own included: no socket opens after it), and "Use another gateway" on the pairing screen while a code's request waits or retries, end the attempt the same way (a Disconnect meant for another gateway leaves it alone): nothing more is sent, and neither the device token nor the gateway is kept, whichever comes first, the press or a retry.

**Only where it can work.** The link is drawn, and the host takes codes, only where the app keeps the paired device's token in secure storage (the condition core checks before it pairs: today not on Windows and not in some macOS configurations). Elsewhere the link isn't drawn and the commands answer a kind. Every outcome is a value with a kind, never a word of the gateway's or the engine's; the screens say only the fixed sentences below. The web host refuses all three.

**What the host accepts**, before any credential is sent: a well-formed code (`url`, `bootstrapToken` and `expiresAtMs`, each of the right type); a `wss://` address with a valid TLS certificate the host can verify for that name; no user name or password, query or fragment in the address, and no path other than `/`; not a loopback name or address (`localhost`, `127.0.0.0/8`, `::1`) for a code from another computer; not expired; and no redirect when connecting. Anything else is refused.

| The host found                                                                                                                                        | Line                                                                                                      | Connect     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------- |
| A valid code, with a verified encrypted address, not expired                                                                                          | "Connects to gateway.example, over an encrypted connection. Expires at 20:41."                            | Available   |
| A code with a `ws://` address, a loopback address, credentials, a query or fragment in the address, or an address whose certificate can't be verified | "That address can't be used safely. Clawtrate needs an encrypted address that isn't this computer's own." | Unavailable |
| Expired                                                                                                                                               | "This code has expired. Make a new one on the gateway's computer."                                        | Unavailable |
| Not a well-formed code                                                                                                                                | "That isn't a setup code Clawtrate can use."                                                              | Unavailable |
| A code marked for full access (`access: "full"`); a limited code, or one that doesn't say, is taken                                                   | "This code gives full access, which Clawtrate doesn't take. Ask for a limited code."                      | Unavailable |
| A code naming more than one gateway (another host, or another port of the same host)                                                                  | "This code names more than one gateway, so Clawtrate won't use it."                                       | Unavailable |
| The host couldn't read it                                                                                                                             | "Clawtrate couldn't read this code."                                                                      | Unavailable |

The host reads the text a moment after the person stops typing, holds the code in memory for one Connect, and answers only the address's host name and the expiry. Connect sends nothing from the page but the request to connect; when the host can't start it (no code held, one already connecting, or a failure of its own), the screen says "Clawtrate couldn't connect with this code." under the field. While the code is sent, the screen is titled "Connecting to gateway.example", with "Sending the code to the gateway."

Off loopback the gateway does not approve a device by its code alone (research §3), so Connect ends on the pairing screen: "Approve this device", naming the validated address, with the approve command (section 9), the request id and this computer's device code (`visual-language.md` §10). This is a first pairing of this device, as the app's own client (`gateway-client`, operator), asking for read, write, approvals and questions, whatever the code allows; never for the voice settings' secrets or a node role, and never as OpenClaw's own phone app. It is not a request for more access. The connect goes only to the code's `wss://` address, its certificate checked for that name against the trusted roots whatever the process's environment says, through no proxy, and no redirect is followed; a process told to skip certificate checks opens no socket for a code. A gateway that pairs the device at once opens the app, and nothing says anyone approved it.

**One attempt per code.** In one run of the app a code is tried once, across screens, until it expires; the host remembers only a digest of it, in memory (`MAX_TRIED_CODES`, 32). A Cancel between the two storage writes of a pairing (the device token, the chosen gateway) leaves neither.

**How a connect with the code can end without a pairing**, each with "Use another code" (primary), which returns to an empty field, and Back:

| The connect ended                                                              | Line                                                               |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| The gateway refused the code (invalid, expired, revoked and used answer alike) | "This code didn't work. Ask for a fresh one."                      |
| Tried already in this run                                                      | "This code was already used here. Ask for a fresh one."            |
| Expired while connecting                                                       | "This code has expired. Make a new one on the gateway's computer." |
| Nothing answered at its address                                                | "Nothing answered at gateway.example."                             |
| The request ended without approval                                             | "This request is no longer pending."                               |
| The gateway speaks an older protocol                                           | "This OpenClaw is too old for Clawtrate."                          |
| Anything else                                                                  | "Clawtrate couldn't connect with this code."                       |

**On iPhone** (F-001, F-507), first launch:

- The mark, the name, the slogan, then "Connect to your OpenClaw" (17/500).
- "Scan a setup code" (primary, opens the camera), and "Paste a setup code" (default).
- A hint: "Get a setup code from the gateway's owner, made on the gateway's computer."
- "Advanced" (quiet link): the address-and-token form.

After a scan or a paste comes a review screen, with Back: the title "Connect to devbox?", the validated address ("This code leads to devbox.tailnet.example, over an encrypted connection."), the expiry, and "Connect" (primary) and "Cancel". Nothing connects until Connect. The same validation applies as on the desktop.

**Waiting for approval**, with Back: the title "Waiting for approval", the validated address, "Ask the gateway's owner to approve this iPhone. Its device code is:", the device code "7C41-D2E0", and the approve command (section 9) with the request id. The waiting line follows. Approval opening the app read-only (F-509) is not proven off loopback yet; the prototype draws that end state only as a labelled future example.

## 14. Private access with Tailscale (read-only in this version)

Settings, Gateway, on a route with a shell, shows a row "Private access with Tailscale", with "Set up private access on the gateway using OpenClaw's Tailscale instructions" and a link to `https://docs.openclaw.ai/gateway/tailscale`. There is no switch, and Clawtrate changes nothing about Tailscale in this version (F-510 to F-512, `todo`).

When the switch comes, it must verify which gateway owns a route and that a setting was actually put back; it never infers "restored" from having written a command, or "this gateway" from a health response (research §8).

## 15. Several routes to one gateway

One gateway can be reached by several routes: this computer, SSH, an address on the local network, a Tailscale address (F-513). This is built after the iPhone work, as the owner ordered, and it is designed now so that nothing before it has to change.

**Each route pairs for itself.** A route uses its own device token and no other: silently for this computer and SSH, by a setup code and approval otherwise.

**No automatic reuse where the gateway can't be authenticated first.** On a route whose gateway can't be authenticated before the token is sent (an address without verified TLS, as Advanced may have), Clawtrate doesn't send the saved token by itself; it waits for the person to reconnect. On this computer and over SSH the token goes only to the gateway's port on a computer that is authenticated first, this one or devbox by its pinned key, and Clawtrate sends it by itself there, as section 8 does when it restores a forward: that is the local boundary OpenClaw trusts when it pairs a loopback connection silently (research §1, §5). It doesn't prove which process holds the port. Another account on that computer could take it while the gateway is stopped, and the identity check after hello then drops the route's token, after it was sent.

**Grouping and continuity.** After each connection the host reads `gateway.identity.get`. Routes that report the same identity are one gateway in the rail and in Settings. A route that reports a different identity than it did before is not that gateway any more: the host disconnects, drops that route's token, and the strip says "This address now leads to a different gateway". A credential is never sent on a route because another route reported the same identity (research §5).

**Failover and failback.** Settings, Gateway lists the gateway's routes in an order the person can change, with "In use" on one:

- Clawtrate connects over the first route, in that order, that answers, accepts that route's own token and reports the identity recorded for it; one that doesn't answer within 3 s is skipped, and so is a route where the token isn't sent by itself (above), until the person reconnects over it.
- While connected over a later route, it checks the earlier ones it may use by itself on a network change, on wake, and every minute, and moves back as soon as one works. The move keeps everything open, as a reconnect does.
- A route whose sign-in is refused is marked "Sign-in refused", with "Pair again".

**Adding a route** is a button, "Add route", that pairs over the new route. A route the gateway reports about itself (its Tailscale address) is offered as a suggestion, never added by itself.

## 16. Widths, themes, keyboard, screen readers, motion

| Concern                            | Rule                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1440 and 1100 px                   | The 360 px column centred on the stage, as `visual-language.md` §10; dialogs centred                                                                                                                                                                                                                                  |
| 800 px                             | The same; the bots along the foot scale as the connection screen's do                                                                                                                                                                                                                                                 |
| Phone (390 px, and the iPhone app) | The column fills the width less 16 px a side; rows are 64 px, buttons 48 px; the bots hide below 640 px of height; dialogs become sheets (`bots.md` §2); fingerprints stack                                                                                                                                           |
| Light and dark                     | Tokens only                                                                                                                                                                                                                                                                                                           |
| Keyboard                           | Section 2, Input: reading order, Up and Down in the choice list, Enter as the primary action, Escape as Back on a step screen and Cancel in a dialog, focus kept in a dialog and returned after it                                                                                                                    |
| Screen readers                     | Each screen's title is its heading and takes focus when it appears; the step list is a list with the running step `aria-current="step"` and each step's state in its name ("Asking the gateway, running"); failures are `role="alert"`, other notes `role="status"`; fingerprints and device codes are read in groups |
| Reduced motion                     | The running step's arc is a still ring; the waiting dot stops pulsing; nothing slides                                                                                                                                                                                                                                 |
| Branding                           | Clawtrate's mark and bots only; OpenClaw and Tailscale named in text, with no logo or colour of theirs                                                                                                                                                                                                                |

## 17. What each fact drives

| Fact                                                                               | Source (research) | Shown                                                                                          |
| ---------------------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------- |
| No program in the fixed places, no `~/.openclaw`, no service                       | §6.4, §6.9        | "Clawtrate didn't find OpenClaw here"                                                          |
| No program, but state or a service                                                 | §6.9              | "OpenClaw seems to be set up here, but Clawtrate can't find its program"                       |
| `openclaw --version`, `gateway.version` from `gateway status --json`               | §6.4              | The version; tested, untested or too old                                                       |
| `service.label`, `loaded`, `runtime.status`                                        | §6.4, §6.8        | The service fact, as observed; Start only when proven stopped                                  |
| `gateway.port`, `bindMode`, `rpc.ok`                                               | §6.4              | "OpenClaw is running", or "installed but not running"                                          |
| `extraServices` (with `--deep` only)                                               | §6.9              | "Clawtrate also saw another OpenClaw service here"                                             |
| `ssh` exit 255 and its error output                                                | §7                | The three failures; "key has changed"; anything else "ssh stopped (exit 255)"                  |
| The capture file written with `-NT`, `accept-new`, `PreferredAuthentications=none` | §7.2              | The fingerprint of first contact; "Presented now"                                              |
| `Found key in <file>:<line>`, from a lookup on the resolved host and port          | §7.2              | A key the person already trusts, pinned silently                                               |
| `openclaw qr --json --voice-node`, host-private                                    | §3.1              | Connect's code, never shown                                                                    |
| The operator role and exactly `operator.read` granted                              | §1, §3.1          | Connected, read-only                                                                           |
| `AUTH_BOOTSTRAP_TOKEN_INVALID`                                                     | §3                | "The one-time code didn't work"                                                                |
| `device.scopes.requestUpgrade` request id, pending                                 | §2                | The access bar's Requested state with the profile-qualified command                            |
| `install-cli.sh` NDJSON step names, Node step `skip`                               | §6.2, §6.8        | The install's steps; "The installer didn't use the checked Node.js"                            |
| Installed `entry.js` equals the checked tarball's                                  | §6.8              | (a check of the builder's tests, not a screen)                                                 |
| Onboarding JSON `ok`, `classification`                                             | §6.3              | "Set up the gateway" done or failed                                                            |
| `gateway.identity.get`                                                             | §5                | Routes grouped; "leads to a different gateway"                                                 |
| HTTP 403 `proxy_attribution_required`                                              | §3                | "The gateway only accepts connections through a proxy it trusts" (shown on Advanced's failure) |

## 18. Parity rows

The rows this design governs are in `docs/parity.md`. Statuses do not change. In this version:

- **F-500 and F-507** stay `todo`. **F-506** is built (§12): a limited code, after the host's dialog. F-500 now carries `setup-effortless.md` §6, whose offer for a remote pairing is built; this Mac's upgrade waits for §3's send gate.
- **F-510 to F-512** stay `todo`: the Tailscale row is read-only, with OpenClaw's own instructions.
- **F-501 to F-505** are on this Mac; remote setup, cancelling (F-502) and removal (F-514) wait for their proofs. **F-517** is for installing on Windows, `todo`.
- **F-513** keeps ordered failover and failback, with one token per route.
- **F-003 and F-009** keep their `desktop done` scope for what the existing check drives.

## 19. For builders

### What each part uses

| Screen                          | Existing                                                    | New                      |
| ------------------------------- | ----------------------------------------------------------- | ------------------------ |
| First screen                    | The connection column, mark, bots, choice list, quiet links | none                     |
| Looking, connecting, setting up | The connection column, notes, disclosure                    | Step list                |
| Another computer                | `.input`, notes, the copy button                            | Fingerprint              |
| What the look found             | Fact block, notes, buttons                                  | Found card               |
| Approving a request             | The access bar, the pairing screen                          | Device code              |
| Settings, Gateway               | Settings frame (`bots.md`), notes                           | none                     |
| iPhone first screen             | The connection column                                       | Device code              |
| Every confirmation              | none                                                        | The host's native dialog |

### What the host does

**Commands the interface may send.** Reads run at once; everything that registers, mints, runs remotely or changes is a two-step operation that only the host's dialog completes.

| Command                                 | Kind    | Does                                                                                                                                      |
| --------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `setup.look {where: "here"}`            | read    | Section 4; returns the typed facts of section 17                                                                                          |
| `setup.cancel {lookId}`                 | read    | Ends the host's local process for the look by PID. On an SSH route, remote command exit is unconfirmed.                                   |
| `setup.readCode {text}`                 | read    | Decodes and validates a pasted code in the host; returns its address, expiry and validity, never its token                                |
| `setup.prepare {operation, routeId, …}` | prepare | Builds the operation from the host's own state and shows the host's dialog; the interface gets only "confirmed", "cancelled" or "changed" |

Operations: `sshAccount {destination}` (then the look over SSH), `trustKey`, `replaceKey`, `pair`, `start`, `install`, `removeRoute {stopGateway}`. A retry is a new `setup.prepare`.

**Validated arguments** (rule 2):

| Value                    | Pattern                                                                                                                                                                                        |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SSH destination          | `^(?:[A-Za-z0-9_][A-Za-z0-9._-]{0,63}@)?[A-Za-z0-9][A-Za-z0-9.-]{0,252}$`: the user, when present, never starts with `-`; the host never starts with `-` or `.`; no `:`, `/`, spaces or quotes |
| Request id               | `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`                                                                                                                               |
| Port                     | An integer from 1024 to 65535, read from `gateway status --json`                                                                                                                               |
| Fingerprint              | `^SHA256:[A-Za-z0-9+/]{43}$`, computed by the host from captured key bytes, never taken from the interface                                                                                     |
| Version                  | `^OpenClaw (\d{4})\.(\d{1,2})\.(\d{1,3})( \([0-9a-f]{7,12}\))?$`                                                                                                                               |
| Address in a pasted code | Section 13: `wss://` with a verified certificate; no credentials, query, fragment or path; not loopback; no redirect                                                                           |
| A remote path            | One of the fixed candidate paths, compared exactly                                                                                                                                             |

**SSH, the host's configuration.** The host writes one file per route, with one directive per line and one validated value per directive, paths resolved and checked to stay under the person's home, and no configuration syntax or expansion characters in any value:

```
Host clawtrate-route-<id>
  HostName <HostName from the person's block, or the typed host>
  User <User>
  Port <Port>
  IdentityFile <one line for each>
  IdentitiesOnly <value>
  CertificateFile <one line for each>
  HostKeyAlias clawtrate-route-<id>
  UserKnownHostsFile <app data>/known_hosts
  GlobalKnownHostsFile none
  StrictHostKeyChecking yes
  UpdateHostKeys no
  BatchMode yes
  ConnectTimeout 10
  ServerAliveInterval 15
  ServerAliveCountMax 3
  ExitOnForwardFailure yes
  ClearAllForwardings yes
  ForwardAgent no
  ForwardX11 no
  PermitLocalCommand no
  ControlMaster no
  ControlPath none
  RequestTTY no
```

`ClearAllForwardings yes` holds for the looks and commands. The dedicated forward invocation alone adds `-o ClearAllForwardings=no`, so its one `-L` is kept; the file itself contains no forwards (research §7). For first contact, the host runs `-NT` with `StrictHostKeyChecking accept-new`, `UserKnownHostsFile <a new empty capture file>`, `PreferredAuthentications none` and `NumberOfPasswordPrompts 0`, and closes the connection after capture: the probe offers no credentials and opens no session. To find a key the person already trusts, it checks the resolved host and port, without `HostKeyAlias`, against the person's `~/.ssh/known_hosts` with `-v`, reads only the lines `Server host key:`, `is known and matches`, `Found key in` and the failure lines (accepting `\r\n` line ends), and then stores the verified literal key under the route's alias; certificate-authority and marker lines are never pinned. On Windows the program is `%WINDIR%\System32\OpenSSH\ssh.exe`.

**Programs**, each started with an argument array, never through a shell, each with the selected profile:

| Program                         | Arguments                                                                                                                   | When                                                                |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `ssh`                           | `-F <file> [-v] -- clawtrate-route-<id> /bin/sh -s`, a script on standard input                                             | Every remote step, after the account's confirmation                 |
| `ssh`                           | `-F <file> -o ClearAllForwardings=no -N -L 127.0.0.1:<free port>:127.0.0.1:<port> -- clawtrate-route-<id>`                  | The forward                                                         |
| `ssh-keygen`                    | `-lf <capture file>`                                                                                                        | The fingerprint of captured key bytes                               |
| `openclaw`                      | `[--profile clawtrate] --version`; `[--profile clawtrate] gateway status --json [--deep]`                                   | This computer, reads                                                |
| `openclaw`                      | `[--profile clawtrate] qr --json --voice-node --url ws://127.0.0.1:<port>`                                                  | This computer, Connect, after the host's dialog                     |
| `openclaw`                      | `[--profile clawtrate] gateway start`                                                                                       | This computer, after the host's dialog                              |
| `/bin/bash`                     | `<program folder>/install/install-cli.sh --json --runtime-only --npm --version <checked tarball> --prefix <program folder>` | Install, macOS and Linux, after the host's dialog and the pre-check |
| `<program folder>/bin/openclaw` | `--profile clawtrate onboard …` (section 10)                                                                                | Install                                                             |

**The install's environment**: `NPM_CONFIG_USERCONFIG` and `NPM_CONFIG_GLOBALCONFIG` each point at its own empty file (npm refuses one file for both, research §6.8); `npm_config_registry=https://registry.npmjs.org/`; `PATH` is the system's plus the prefix; nothing else of the person's environment is passed, and no credential is in it.

**Scripts over SSH**, constants in the host's source. Each is POSIX `sh`, starts with `set -eu`, takes its only values (a port of digits, a request id of hex and hyphens) from assignments the host writes after validating them, and prints one JSON line per fact.

- LOOK finds the program in the fixed places only; prints `uname -s`, `uname -m`, `uname -n`, `--version`, `gateway status --json`, and whether `~/.openclaw` and a service exist.
- CODE runs `openclaw qr --json --voice-node --url "ws://127.0.0.1:$port"` for the selected profile.
- START and STOP follow the same pattern, one fixed OpenClaw command each.

**Remote output**: bounded per script (for the LOOK, its largest whole output and a separate allowance for login noise) and 30 s, parsed line by line as JSON; a line that isn't valid JSON of the expected shape ends the step as "Can't tell".

**What the host keeps**: routes (section 2), each with its own device token, its pinned key in Clawtrate's own known-hosts file, and the gateway's identity; the records of installs and started gateways. Of a failed step it keeps only the typed record: step, error category and exit code. Bootstrap and device credentials stay out of tracking, snapshots and child environments.

**Telling a proxy refusal apart.** After a connect fails before any frame, the host sends one plain HTTP upgrade request to the same address and reads its status: `403` with `proxy_attribution_required` is the proxy refusal (research §3).

**`docs/decisions.md`** says, under "Connecting to the gateway", what changes with routes when package 2 is built: one token per route, and the identity check after every connection, with the existing generation checks kept through every wait.

### What the engine supplies

| Need                                                           | Supplied by                                                                                                                                                                                                                                                                                                                                                        | Notes                                                                              |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Connect with a bootstrap token                                 | The host's client: `connect({url, bootstrapToken})`, passed to the pinned lifecycle's `buildPlan({bootstrapToken})`                                                                                                                                                                                                                                                | Never in the interface; dropped after hello                                        |
| Write the first token only for exact read                      | The host's persistence boundary. The pinned SDK stores the device token before `onHelloOk`, and the core runs `acceptHello` before `handleHello`, so a check after hello is too late. The host stages the receipt in memory, keeps generic store and reconnect callbacks from publishing it, and writes it only for the operator role with exactly `operator.read` | Tests: a wrong role, zero scopes, extra scopes and cancellation each write nothing |
| A device token per route                                       | The token store keyed by route                                                                                                                                                                                                                                                                                                                                     | Section 15                                                                         |
| The gateway's identity per route                               | `gateway.identity.get`, already read                                                                                                                                                                                                                                                                                                                               | Grouping and continuity                                                            |
| `PAIRING_REQUIRED`, the upgrade's request id, this device's id | As today                                                                                                                                                                                                                                                                                                                                                           | The approve command uses them                                                      |

### Order

The packages, in this order, each with checks of its security and failure cases as well as its happy path:

1. **This computer, found** (F-491 to F-494, F-515, F-516): the first screen; the look and what "found" means; the pairing consent; Connect with a host-private voice-node code; the token written only for exact read; Advanced.
2. **Another computer over SSH** (F-495 to F-499): the configuration subset and its refusals; the account's confirmation; the LOOK script; the three failures; first contact, an already trusted key, a changed key; the forward and its life. Checks run against an `sshd` the test starts.
3. **Setting up on this computer, macOS and Linux** (F-501 to F-505): ownership; the fail-closed verified chain; the steps. A real install runs only on hosted runners. Cancelling, removal and setting up over SSH follow their proofs.
4. **A computer without SSH, and the iPhone** (F-507 to F-509): the validated code entry; the pending screens; the manual, profile-qualified approval.
5. **Several routes** (F-513), after the iPhone work: per-route pairing, grouping and continuity, failover and failback.

### The prototype's states and walks

`setup.html?screen=<id>`, with the shared `theme`, `width`, `motion` and `chrome` parameters, and `returning=1` for a return visit. The bar's "State" menu lists every state. The check walks these paths by clicking, and asserts each destination:

| Walk                            | From                    | Through                                                                                                  | To                                                         |
| ------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| This computer, found            | `first`                 | `looking-here`, `found`, the host's pairing dialog, `connecting-here`                                    | the app, read-only                                         |
| Another computer, known key     | `there`                 | the host's account dialog, `looking-there`, `found-there`, the host's pairing dialog, `connecting-there` | the app, read-only                                         |
| Another computer, first contact | `there` (a new host)    | the host's account dialog, `hostkey`, the host's trust dialog, `looking-there`                           | `found-there`                                              |
| A changed key                   | `hostkey-changed`       | the host's dialog with its checkbox                                                                      | `looking-there`                                            |
| Another computer, nothing there | `there` (an empty host) | the host's account dialog, `looking-there`                                                               | `notfound-there`                                           |
| This computer, nothing there    | `notfound`              | `install-confirm`, the host's dialog, `installing`                                                       | `found`                                                    |
| A failed install                | `install-failed`        | Back                                                                                                     | `notfound`                                                 |
| Windows, this computer          | `first` on Windows      | "This computer"                                                                                          | `notfound-windows`, then "Use another computer" to `there` |
| A pasted code                   | `code`                  | an invalid code (Connect unavailable), a valid one                                                       | `code-pairing`, naming the address                         |
| The iPhone                      | `iphone`                | `iphone-review`                                                                                          | `iphone-waiting`                                           |
| Advanced                        | `first`                 | "Advanced"                                                                                               | `connect.html`, the form as built                          |

`iphone-done` is drawn as a labelled future example: no walk reaches it.

## 20. Not covered here

- Setting OpenClaw up on Windows (F-517), on musl Linux or FreeBSD, or on another computer over SSH; cancelling a setup; removing OpenClaw (F-514).
- Approving for the person (F-500), and the Tailscale switch (F-510 to F-512).
- SSH through a jump host (`ProxyJump`, `ProxyCommand`), and settings outside the subset of section 5. The person uses a setup code or Advanced.
- OpenClaw profiles other than the default and `clawtrate`: Advanced reaches them.
- Updating OpenClaw from Clawtrate, and changing the gateway's bind.
- A relay of Clawtrate's own: this design has none, and nothing in it depends on one.
- "Another computer" over SSH on iPhone.
- The pairing screen itself, which `visual-language.md` §10 keeps as it is.
