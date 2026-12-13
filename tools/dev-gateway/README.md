# Development gateway: provider accounts

The [development gateway guide](../../docs/development/dev-gateway.md) explains the development gateway itself: instances, the scripted model, the scenarios and their directives, the closed config contract and its guard, and how a named instance loads a plugin from this checkout's `plugins/`. This file covers what was added for provider accounts per bot ([`docs/design/bots.md`](../../docs/design/bots.md)): scripted accounts on an instance, a record of which account each request came from, failures scripted per account, scripted sign-ins through the gateway's own sign-in methods, and the lock subcommand.

The tool runs its own pinned OpenClaw, never the one on `PATH` ([Which OpenClaw it runs](../../docs/development/dev-gateway.md#which-openclaw-it-runs)); `pnpm dev-gateway start` installs it on first use.

Nothing here is a real provider, a real account or a real key. Every provider below is the instance's own scripted model on `127.0.0.1`, and every credential is a made-up development string.

## Starting an instance with accounts

```bash
pnpm dev-gateway start --instance acct --with-accounts --with-plugin clawtrate-dev-signin
pnpm dev-gateway reset --instance acct     # when you are done
```

`--with-accounts` is for named instances only; the default instance refuses it. `--with-plugin clawtrate-dev-signin` adds the scripted sign-ins and needs `--with-accounts` or `--first-bot`. Add `--no-seed` to skip the sample conversations.

Use `--first-bot` in place of `--with-accounts` to test setup on a gateway with only its own bot. The tool runs noninteractive onboarding with `--auth-choice skip`, then starts the gateway with the usual development restrictions. The fixture has no saved accounts, test key for the default model or sample conversations. With the sign-in plugin, sign in to Acme through Clawtrate before sending a message.

### What a `--with-accounts` instance contains

A `--first-bot` instance has the same scripted providers and none of the accounts below.

Two scripted providers besides `scripted`, both served by the instance's scripted model, with no key in their config entry:

| Provider | Models           | Model references           |
| -------- | ---------------- | -------------------------- |
| `acme`   | `dev-1`, `dev-2` | `acme/dev-1`, `acme/dev-2` |
| `globex` | `dev-1`          | `globex/dev-1`             |

And four accounts, saved before the gateway first starts, each by the gateway's own command line (`openclaw models auth paste-api-key` or `paste-token`, the credential on stdin):

| Account (profile id) | Label  | Kind (`type`) | Kept in          | Seen by   |
| -------------------- | ------ | ------------- | ---------------- | --------- |
| `acme:work`          | Work   | `api_key`     | the shared store | every bot |
| `acme:home`          | Home   | `api_key`     | the shared store | every bot |
| `globex:team`        | Team   | `token`       | the shared store | every bot |
| `acme:studio`        | Studio | `api_key`     | Otto's own store | Otto only |

Labels are `auth.profiles.<id>.displayName` in the config; `models.authStatus` returns them to admin connections only. `paste-token` rewrites its profile entry without a label, so the tool writes the labels back after saving. The seeded bots stay on `scripted/dev-1`; make a bot on an account with `agents.create {name, workspace, model: "acme/dev-1@acme:home"}` and give it `fallbacks: []` with `config.patch`, as New bot does.

**Credentials.** An account's credential names it: `clawtrate-dev-key.acme.work` is `acme:work`'s API key, `clawtrate-dev-token.globex.team` is `globex:team`'s token, and an OAuth sign-in's access credential is `clawtrate-dev-oauth.acme.<name>.<serial>`. That is how the scripted model knows which account a request came from, with no table to keep.

**The gateway's log** goes to `logs/gateway.jsonl` inside the instance (`logging.file`), so `logs.tail` serves this instance's failover decisions and nothing else.

### Account kinds

| Kind the design distinguishes                                                                | Made here | How                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API key                                                                                      | yes       | the start (`paste-api-key`), or the scripted API-key sign-in                                                                                                                               |
| Static token                                                                                 | yes       | the start (`paste-token`): `globex:team`                                                                                                                                                   |
| Subscription sign-in (`oauth`)                                                               | yes       | the scripted device-code and browser sign-ins below; a refreshable `oauth` profile with an expiry an hour ahead and an `@acme.example` email                                               |
| Added on the gateway                                                                         | yes       | every account the start saves: Clawtrate did not start their sign-in                                                                                                                       |
| Kept by one bot                                                                              | yes       | `acme:studio`, and any sign-in started for a bot other than `main`                                                                                                                         |
| A key bound to the provider entry (`models.authSetApiKey` on a configured provider)          | no        | it writes `models.providers.<p>.apiKey`, which the closed contract refuses: a bound key changes every bot's order (`profileOrderLocked: "provider-config"`), which the design never writes |
| Sign-in on the gateway's own machine (a `localhost:8080` callback)                           | no        | it needs a listener the gateway binds on its host and a browser that reaches it; the scripted sign-ins stay on the scripted model                                                          |
| The gateway's own browser callback (`ctx.oauth.authorize`)                                   | no        | offered only to a connection with a qualifying browser origin; the paste-back path is what a Clawtrate connection gets                                                                     |
| A provider's real OAuth (refresh against a real issuer, account-dependent catalogues, usage) | no        | needs a real provider                                                                                                                                                                      |

## Which account served

The scripted model records every chat completion it receives:

```bash
curl -s http://127.0.0.1:<scripted model port>/scripted/requests          # every request
curl -s "http://127.0.0.1:<port>/scripted/requests?since=<seq>"          # after a known one
```

```json
{
  "requests": [
    {
      "seq": 3,
      "at": 1794921969869,
      "account": "acme:home",
      "credential": "api_key",
      "model": "dev-1",
      "session": "agent:acct-second:main",
      "status": 200
    }
  ]
}
```

`account` is the account whose credential arrived, or `null`; `credential` is its kind (`api_key`, `token`, `oauth`), `other` for a credential no account has (the `scripted` provider's placeholder key) or `none`; `session` is the gateway session the request was for; `status` is the status the scripted model answered the request with: the account's scripted failure, a failure the conversation itself scripted (`#model-error`), or 200. A request with no credential at all is answered 401, as a real provider answers one. The port is in `pnpm dev-gateway status --instance <name>` (`scripted model`). The record is in memory and starts empty with every start.

## Failures per account

```bash
P=http://127.0.0.1:<scripted model port>
curl -s -X POST $P/scripted/accounts/fail  -H 'content-type: application/json' -d '{"account":"acme:work","status":429}'
curl -s -X POST $P/scripted/accounts/fail  -H 'content-type: application/json' -d '{"account":"acme:work","status":401,"times":1}'
curl -s -X POST $P/scripted/accounts/clear -H 'content-type: application/json' -d '{"account":"acme:work"}'
curl -s -X POST $P/scripted/accounts/clear -H 'content-type: application/json' -d '{}'      # every account
curl -s $P/scripted/accounts/failures
```

`status` is 401 (`authentication_error`, "Invalid API key (scripted)"), 402 (`insufficient_quota`, "You exceeded your current quota (scripted insufficient credits)") or 429 (`rate_limit_exceeded`, with `Retry-After: 1`). With `times`, that many requests from the account get the status and it heals by itself; without it, the account fails until cleared. The other accounts keep answering. With these messages the gateway reports `failoverReason` `auth`, `billing` and `rate_limit`. Add `"message"` to give a failure a message of its own (one line, at most 200 characters).

**Read the reason from the gateway, not from the status.** The gateway decides a failure's reason from its status and its message together. A 402 with no message, or with one it does not recognise ("The request was not accepted (scripted)"), is `billing`; a 402 whose message reads as a quota that resets, a temporary limit or a rate limit ("You exceeded your current quota (scripted)") is `rate_limit`. The account checks, since removed, asserted both.

Mind the gateway's cooldowns: after a failure it rests an account (30 seconds for the first auth or rate-limit failure, 10 minutes for the first billing failure, longer on repeats), during which it skips it for every bot that shares it. A rate-limited account is retried ten times with growing pauses before the run gives up, about two and a half minutes. A check that makes an account fail signs in an account of its own for that reason.

## Holding a task's replies

A check can hold the replies in one task, to act while the gateway waits on the model:

```bash
curl -s -X POST $P/scripted/hold -d '{"session":"agent:otto:<task>","action":"hold"}'
curl -s "$P/scripted/hold?session=agent:otto:<task>"   # {session, held, reached, waiting}
curl -s -X POST $P/scripted/hold -d '{"session":"agent:otto:<task>","action":"next"}'
curl -s -X POST $P/scripted/hold -d '{"session":"agent:otto:<task>","action":"release"}'
```

While the task is held, each reply streamed in it sends all its steps and then waits before its end. The gateway has the message's text and calls by then, but writes the message's row and runs its calls only at the end. `reached` counts the replies that got there since `hold`, and `waiting` those still waiting. `next` lets the oldest waiting reply end (409 when none waits), and `release` lets every one end and stops holding. A reply that waits five minutes fails and ends the task's hold, so a check that died frees the task and its later replies aren't held. A body that isn't an object with a `session` is answered 400.

## Scripted sign-ins

`plugins/clawtrate-dev-signin` gives the gateway three sign-in methods for `acme`. A client lists them in `models.authStatus` `providerCapabilities[].loginOptions[]`, starts one with `models.authLogin {sessionId, authChoice, agentId}` (admin), follows it with `wizard.next` and cancels it with `wizard.cancel`, exactly as it would a real provider's:

| `authChoice`                            | `loginOptions[].kind` | What the steps ask                                                                                                                                      | What is saved                      |
| --------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `clawtrate-dev-signin/acme-device-code` | `device-code`         | a `progress` step with `externalUrl` (the scripted page) and `deviceCode {code, expiresInMinutes: 15, message}`; the gateway polls                      | an `oauth` profile `acme:<name>`   |
| `clawtrate-dev-signin/acme-browser`     | `oauth`               | a `text` step, `sensitive: true`, placeholder "Code or address", with `externalUrl`; answer it with the code or the whole address the browser landed on | an `oauth` profile `acme:<name>`   |
| `clawtrate-dev-signin/acme-api-key`     | `secret`              | a `text` step, `sensitive: true`, for the key; answer it with `clawtrate-dev-key.acme.<name>`                                                           | an `api_key` profile `acme:<name>` |

Every successful sign-in then shows one client note ("Provider notes", `executor: "client"`), which the client acknowledges with `wizard.next {answer: {stepId, value: true}}` before the sign-in finishes with `{done: true, status: "done"}`.

**Playing the person.** Open the step's `externalUrl` in a browser: the scripted page has an account name field and Approve, Refuse and "Let it expire". Or answer from a test:

```bash
curl -s -X POST $P/scripted/signin/answer -H 'content-type: application/json' \
  -d '{"userCode":"4349-BE73","outcome":"approve","account":"travel"}'     # device: the step's code
curl -s -X POST $P/scripted/signin/answer -H 'content-type: application/json' \
  -d '{"state":"<state from the externalUrl>","outcome":"approve","account":"travel"}'   # browser
curl -s -X POST $P/scripted/signin/key-outcome -H 'content-type: application/json' \
  -d '{"key":"clawtrate-dev-key.acme.spare","outcome":"refuse"}'          # before typing that key
curl -s $P/scripted/signin/sessions                                        # every sign-in and its state
```

A browser answer returns `{code, redirectUrl}` (or only `redirectUrl` with `error=access_denied` for a refusal): paste either into the text step. Without an `account`, names are `signin1`, `signin2` and so on.

**Outcomes**, as `wizard.next` reports them once the sign-in ends:

| Outcome   | Device code                                                                                                                                                 | Browser                                    | API key                                                |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------ |
| Approved  | `{done: true, status: "done"}`                                                                                                                              | the same                                   | the same                                               |
| Refused   | `status: "error"`, `error: "Acme (scripted) refused the sign-in: The person refused the sign-in."`                                                          | `… refused the sign-in: access_denied`     | `… refused the sign-in: The provider refused the key.` |
| Expired   | `status: "error"`, `error: "Acme (scripted) sign-in expired: The code expired before the sign-in finished."` (also once 15 minutes pass unanswered)         | the same, when the pasted code has expired | `… sign-in expired: The key has expired.`              |
| Cancelled | `wizard.cancel` answers `{status: "cancelled", error: "cancelled"}`; the next `wizard.next` answers `{done: true, status: "cancelled", error: "cancelled"}` | the same                                   | the same                                               |

Refused, expired and cancelled sign-ins save nothing. A second `models.authLogin` while one runs is refused: "OpenClaw setup is already in progress; try again when it finishes." The gateway's own 25-minute limit and "ends with its connection" apply as for any sign-in.

**Where it lands.** A sign-in for `main` (which has no `agentDir` configured) goes to the shared store and every bot sees it; a sign-in for any other bot stays in that bot's own store.

**Whether it leaves an order.** A successful sign-in moves its account to the front of the bot's stored order for the provider when the bot has one. When the bot has none, the sign-in creates one only if the config lists accounts of that provider: the provider's `auth.order`, or else its entries in `auth.profiles`. The new order is the new account followed by that configured list. With no existing order and nothing configured, the sign-in creates none. A created order can hold a single account, even on a bot's first sign-in: when the account signed in is the only one the config lists. On an instance with accounts the config lists `acme:work`, `acme:home` and `acme:studio`, so a bot's first `acme` sign-in leaves it the order `[<new account>, acme:work, acme:home, acme:studio]`, `acme:studio` included although only Otto keeps it.

An order a sign-in left and an order the lock command set (below) are reported the same way, as `profileOrder` with `profileOrderStored: true`, and restrict a bot the same way; nothing in `models.authStatus` says which made it. A check keeps them apart by what it did, not by what it read.

**The plugin is trusted code for development instances only.** It runs inside the gateway like any `--with-plugin` plugin; read it before loading it. It contacts only `signinUrl`, which the tool sets to `/scripted/signin` on the instance's own scripted model. It checks the address of every request as `127.0.0.1` when the request is made, and never follows a redirect: a redirect ends the sign-in as a failure ("the scripted sign-in answered with a redirect, which this plugin never follows"), so a key or code it sends can reach no other address. It works only inside a named development instance this tool started: the gateway's state folder is `~/.openclaw-clawtrate-dev-<name>` with the profile `clawtrate-dev-<name>`, the tool's marker in it names that instance and this very gateway process, and the plugin's code lies inside that folder. On any other gateway it registers nothing and logs "clawtrate-dev-signin registers no sign-ins here: <why>"; each sign-in method and the refresh check the same evidence again before they run. Its contract addition is one setting of the kind `scripted-model-url` (below), and its manifest declares sign-ins for `acme` only. It sets `setup.requiresRuntime: false`: without it, the gateway took `acme` for a provider with a key-less direct route and, when a locked bot's only account failed, sent one more request to the provider with no credential at all.

## The lock

```bash
pnpm dev-gateway lock   --instance <name> --agent <bot> --provider acme acme:home
pnpm dev-gateway unlock --instance <name> --agent <bot> --provider acme
```

`lock` sets the bot's stored one-account order for the provider, the "Locked" of the design's section 10, by running the gateway's own command line on the instance: `openclaw models auth order set --provider <p> --agent <bot> <profileId>`; `unlock` runs `… order clear`. Both then read the order back with `… order get --json` and print it. They do what the gateway's owner does on the instance's OpenClaw version: before 2026.10.10 they run beside the running gateway; from 2026.10.10, whose command line refuses these commands while the gateway runs ("This command is offline-only"), they stop the instance's gateway alone, run them, and start it again on the same state and port, which takes as long as a start. Its clients reconnect by themselves. They act only on a named instance this checkout started whose gateway is running, never the default instance. Before running anything they read the instance's current config and resolve every account store the command could read or write (every configured `agentDir`, the bot's own store and the shared one), and refuse unless each is inside the instance's state folder, through real folders only, with no store file a link. They also refuse a bot, provider or account that is not a plain id (an account must belong to the provider). Clawtrate the application never runs this; the tool does, so that checks can. `models.authStatus {agentId}` then reports `profileOrder: ["acme:home"]` and `profileOrderStored: true`.

## What the gateway did

Observed with the account checks, since removed, on OpenClaw 2026.10.6, embedded runtime:

- **The rotation record** in `logs.tail` (each line is the gateway's JSON log line; the record is found by `event`):

  ```json
  {
    "event": "embedded_run_failover_decision",
    "decision": "rotate_profile",
    "stage": "assistant",
    "runId": "<the run's id>",
    "provider": "acme",
    "model": "dev-1",
    "sourceProvider": "acme",
    "sourceModel": "dev-1",
    "profileId": "sha256:<12 hex digits of SHA-256 of the failed account's id>",
    "failoverReason": "auth",
    "profileFailureReason": "auth",
    "providerRuntimeFailureKind": "auth_invalid_token",
    "rawErrorHash": "sha256:<12 hex digits>",
    "rawErrorPreview": "401 Invalid API key (scripted)",
    "attemptCount": 1,
    "retryCount": 0,
    "profileRotationCount": 0,
    "fallbackConfigured": false,
    "aborted": false,
    "timedOut": false,
    "tags": ["error_handling", "failover", "assistant", "rotate_profile"]
  }
  ```

  A locked bot's failed run leaves `decision: "surface_error"` with the locked account's hash instead.

- **`models.authStatus {agentId}`**, per provider: `provider`, `authProvider`, `displayName`, `status`, `profiles`, and `profileOrder` and `profileOrderStored` when the bot has a stored order (`profileOrderLocked` never appeared: nothing binds a key to a provider here). Per account, to an admin connection:
  - shared: `{"profileId":"acme:work","type":"api_key","status":"static","source":"inherited","displayName":"Work","logoutSupported":true}`
  - kept by Otto, in Otto's view: `{"profileId":"acme:studio","type":"api_key","status":"static","source":"saved","displayName":"Studio","logoutSupported":true}`
  - signed in: `type: "oauth"`, `status: "ok"`, an `expiry`
  - a read-only connection gets the same without `displayName`.
- **Read with `refresh: true`.** Without it, `models.authStatus` answers from a cached snapshot, and after a sign-in a bot that keeps no account of its own (`main`, Marlow, any bot made with `agents.create`) lists every shared account as `saved`. With `refresh: true` (allowed at `operator.read`) the shared accounts read `inherited` for every bot, `main` included, and only an account in the bot's own store reads `saved`.
- **A sign-in can leave an order.** A successful sign-in moves its account to the front of an order the bot has, or creates one from the configured `auth.order` or `auth.profiles` of the provider when that list is not empty, and creates none when there is no order and nothing configured (see [Whether it leaves an order](#scripted-sign-ins)). A created order can be a single account on a bot's first sign-in. `main`'s order did not reach other bots.
- **`agents.create`** writes an explicit `agentDir` (`<state>/agents/<id>/agent`) into the new bot's entry.
- **A locked run that fails** makes one request to its account (ten for 429) and ends in `error`; a bound run that rotates shows no event naming either account, only the log record.
