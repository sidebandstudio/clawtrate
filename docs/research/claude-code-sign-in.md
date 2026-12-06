# Claude Code's sign-in on the gateway's computer

What OpenClaw's finder and its activation do for Claude Code (#934). Read from the installed packages of 2026.10.6, 2026.11.10, 2026.11.11, 2026.11.12, 2026.11.13 and 2026.12.1. Activation was also run on development gateways of 2026.10.6, 2026.11.10 and 2026.12.1, with the scripted stand-in in `tools/dev-gateway/src/claude-code-stand-in.mjs` in place of Claude Code. The finder was never run on a person's computer: it looks into the computer's own tools, apps and saved sign-ins.

## The finder: `openclaw.setup.detect`

`operator.admin`, listed in the hello's `features.methods` on every version above. Its Claude Code row is the same on each:

```json
{
  "kind": "claude-cli",
  "modelRef": "claude-cli/claude-opus-5-5",
  "label": "Claude Code",
  "detail": "installed; login status unverified",
  "recommended": false,
  "brandId": "claude"
}
```

The row comes from `probeLocalCommand("claude")`, which only checks that the program is installed. It has no `credentials` field, so the finder doesn't say whether Claude Code is signed in. No version returns an email address or any other detail of the sign-in.

## The activation: `openclaw.setup.activate`

`operator.admin`, listed on every version above, so 2026.10.6 can do this too. Clawtrate sends `{kind: "claude-cli", agentId: <bot>, modelRef: <the finder's model>}`.

1. The gateway stages the bot's model as `anthropic/<model>` (`anthropic/claude-opus-5-5`), run by the `claude-cli` runtime.
2. It runs one test turn through Claude Code. The turn has 90 seconds (`SETUP_INFERENCE_TEST_TIMEOUT_MS`). The gateway hashes Claude Code's package before and after the turn, and refuses a program that isn't installed as a package (`executable cannot be bound to one durable absolute owner`).
3. Only when the turn answers does it write the config, in one change:
   - `agents.entries.<bot>.model`: the model as a string when the bot had none, otherwise only `primary` changes and the bot's fallbacks stay;
   - `agents.entries.<bot>.models["anthropic/claude-opus-5-5"].agentRuntime = {id: "claude-cli"}`, merged into any entry the bot already had for that model;
   - an empty entry for the model in `agents.defaults.models`, only when that list already names models.
4. It answers `{ok: true, modelRef: "anthropic/claude-opus-5-5", latencyMs, lines}`.

It writes no auth profile, keeps no credential and turns on no session catalogue unless asked. The credential stays with Claude Code on the gateway's computer.

There is no method that undoes an activation. Clawtrate puts it back with one `config.patch` held to the config it read: the bot's earlier model, the runtime entry removed (or set back to what it was), and the list entry removed when the activation added it and it is still empty (`AccountsEngine.undoSwitchToClaudeCode`). Each is put back only while it is still as the activation left it.

## When it doesn't switch

- **Signed out or expired.** The test turn fails, and the answer is `{ok: false, status: "auth", error}`. The error tells the person to run Claude Code's `/login`. Nothing is written. Clawtrate says it in its own words from `status` and never shows the command.
- **Busy.** One setup runs at a time. A second is refused, and nothing is written.
- **The first Anthropic model on a gateway.** On a gateway whose config names no Anthropic model anywhere, activation is refused after the test turn: the change would also turn on the Anthropic plugin, which needs a restart, and activation requires the change to apply at once (`requireImmediateApplication`). It rolls back, and the client gets an `UNAVAILABLE` refusal. Once any bot or the default names an Anthropic model, activation works. The same on 2026.10.6, 2026.11.10 and 2026.12.1.

## The other way on 2026.10.6

The same switch can be made through settings alone: a `config.patch` that sets the bot's Anthropic model and that model's `agentRuntime` to `claude-cli`. That is #1657's route ("Use an existing sign-in", `docs/decisions.md`). It runs no test turn, so it can't say whether Claude Code is signed in, and Clawtrate takes it only on a gateway proved to be on this Mac, where the host can ask Claude Code itself.
