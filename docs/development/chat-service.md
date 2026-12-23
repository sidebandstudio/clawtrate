# The channel service

The channel service stands between Slack or Discord and a person's engine. It lives in [`packages/chat-service`](../../packages/chat-service). It isn't deployed, and nothing connects to it yet. What the two say to each other is in [`chat-service.ts`](../../packages/core/src/chat-service.ts). What may be kept and sent is in [the engine guide](../engine-v2.md#slack-and-discord).

It has two kinds of rooms. An engine's room holds its socket, its links, the requests it began and the ids of its sends. An installation's room is one Slack workspace or one person on Discord. It holds which place belongs to which link, and Slack's sign-in, encrypted. On Cloudflare each room is a Durable Object ([`worker.ts`](../../packages/chat-service/src/worker.ts)). In the tests each is an object over one SQLite file ([`node-host.ts`](../../packages/chat-service/test/node-host.ts)).

## Settings

The host holds these by name. No value is in the repository. A service missing one of its own settings isn't offered.

| Setting                  | What it is                                                               |
| ------------------------ | ------------------------------------------------------------------------ |
| `CHAT_ORIGIN`            | The service's own `https` address. An engine's signature is bound to it. |
| `CHAT_SEAL_KEY`          | 32 random bytes in base64url. They encrypt Slack's sign-ins.             |
| `SLACK_CLIENT_ID`        | The Slack app's client id.                                               |
| `SLACK_CLIENT_SECRET`    | The Slack app's client secret.                                           |
| `SLACK_SIGNING_SECRET`   | What Slack signs each event with.                                        |
| `DISCORD_APPLICATION_ID` | The Discord app's id.                                                    |
| `DISCORD_PUBLIC_KEY`     | The key Discord signs each command with, in hex.                         |
| `DISCORD_CLIENT_SECRET`  | The Discord app's client secret.                                         |
| `CHAT_DAY_REQUESTS`      | What the host allows in a day. Without it, the free plan's 100,000.      |

Slack sends events to `/slack/events` and presses and shortcuts to `/slack/actions`. Its message shortcut has the callback id `ask`. Discord sends commands to `/discord/interactions` and webhook events to `/discord/events`. The return addresses are `/slack/return` and `/discord/return`.

## Limits

Cloudflare's free plan counts every row written in a day, for the whole service. One address may open 10 engine sockets a minute and 500 a day. An engine may make 2,000 calls a day that write something and begin 40 links. A person may send 300 things a day in one Slack workspace, and 300 at Discord. Nothing is written before an engine has signed in, and a room that keeps nothing any more is deleted. The limit on sockets is kept in memory, so it slows one address down and doesn't stop many. Before the service is deployed, set a rate limit at Cloudflare for `/engine/` and `/link/` too.

Once Cloudflare's day is used up it turns every request away, and nobody can be told why. So each instance counts what it costs and tells one room, the day's, after each thousandth of the day. That count is a rough one. From 90% of the requests, the rows written or the rows read on, nothing new is started: each person reads once that Clawtrate has reached its limit for today. What already runs still gets its answer, and Stop and unlinking still work. Cloudflare's day begins at midnight UTC.

[`question.test.ts`](../../packages/chat-service/test/question.test.ts) measures what one question costs, and fails when a change makes it cost more. Rows written run out first. An engine that waits costs nothing: Cloudflare answers its pings, and its room sleeps. Cloudflare also counts the time a room is awake, and a room with a timer stays awake. So clear every timer once it isn't needed, and don't use `AbortSignal.timeout` in a room: its timer can't be cleared. The day's count doesn't include this time.

## Tests

```bash
pnpm exec vitest run packages/chat-service
```

They use stand-ins alone. The Slack and Discord ones refuse any call the service isn't meant to make.
