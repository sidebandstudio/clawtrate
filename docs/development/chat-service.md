# The channel service

The channel service stands between Slack or Discord and a person's engine. It lives in [`packages/chat-service`](../../packages/chat-service). A released engine connects to it at `https://chat.clawtrate.dev`, and only while a bot is linked or being linked. What the two say to each other is in [`chat-service.ts`](../../packages/core/src/chat-service.ts). What may be kept and sent is in [the engine guide](../engine-v2.md#slack-and-discord).

It has two kinds of rooms. An engine's room holds its socket, its links, the requests it began, the ids of its sends, those of what runs, those of questions it gave up because the engine's word came too late, and those of presses on Post or Don't post that the engine hasn't taken. An installation's room is one Slack workspace or one person on Discord. It holds which place belongs to which link, and Slack's sign-in, encrypted. On Cloudflare each room is a Durable Object ([`worker.ts`](../../packages/chat-service/src/worker.ts)). In the tests each is an object over one SQLite file ([`node-host.ts`](../../packages/chat-service/test/node-host.ts)).

## Settings

The host holds these by name. No value is in the repository. A service missing one of its own settings isn't offered.

| Setting                  | What it is                                                               |
| ------------------------ | ------------------------------------------------------------------------ |
| `CHAT_ORIGIN`            | The service's own `https` address. An engine's signature is bound to it. |
| `CHAT_SEAL_KEY`          | 32 random bytes in base64url. They encrypt Slack's sign-ins.             |
| `SLACK_CLIENT_ID`        | The Slack app's client id.                                               |
| `SLACK_CLIENT_SECRET`    | The Slack app's client secret.                                           |
| `SLACK_SIGNING_SECRET`   | What Slack signs each event with.                                        |
| `SLACK_READ_CHANNEL`     | `on` lets a bot read its linked channel. Anything else is off.           |
| `DISCORD_APPLICATION_ID` | The Discord app's id.                                                    |
| `DISCORD_PUBLIC_KEY`     | The key Discord signs each command with, in hex.                         |
| `DISCORD_CLIENT_SECRET`  | The Discord app's client secret.                                         |
| `DISCORD_LISTENER_KEY`   | The listener's public key. Without it there is no listener.              |
| `CHAT_DAY_REQUESTS`      | What the host allows in a day. Without it, the free plan's 100,000.      |

`SLACK_READ_CHANNEL` stays off. While it is, Clawtrate offers no Read channel, and the service refuses to turn it on or to read. Once it is `on`, the Slack app has to have `channels:history` and `channels:read` among its bot permissions. Only the person who turns Read channel on is asked for them. Turn it on only after a release of the Mac app that can turn Read channel off is out: an older one shows the switch and can't change it.

Slack sends events to `/slack/events` and presses and shortcuts to `/slack/actions`. Its message shortcut has the callback id `ask`. Discord sends commands to `/discord/interactions` and webhook events to `/discord/events`. The return addresses are `/slack/return` and `/discord/return`. `/discord/server` leads to Discord's page that adds the app to a server, so the app has to be a public one at Discord. `/open/slack` is the page that a button in Slack leads to, since those open only web addresses. It opens `clawtrate://connections/slack` and says in words where that is. `/open` is the same for a line that says a bot waits, in Slack and in Discord. It opens `clawtrate://open`, which names nothing and approves nothing. Clawtrate comes forward and shows “Needs you” even for a single request. Each connected computer adds its requests as it answers. Requests from another computer show its name. The person chooses a row to open its chat. The link never changes computers or opens a chat on its own. If nothing waits, the window stays as it was.

## Putting it up

The service has no public address of its own. A page at Cloudflare Pages stands in front of it ([`page`](../../packages/chat-service/page)). It holds nothing and passes every request on as it came, also the ones that open a socket. A Worker takes an address only from a domain that Cloudflare runs. A page takes one from any, by a CNAME record.

1. In `packages/chat-service`, run `wrangler deploy`. Then set each setting it needs with `wrangler secret put` and its name. [Wrangler](https://developers.cloudflare.com/workers/wrangler/) is Cloudflare's own tool and isn't installed with the repository.
2. In `packages/chat-service/page`, make the page once, then put it up:

   ```bash
   wrangler pages project create clawtrate-chat --production-branch main --force
   wrangler pages deploy public --branch main
   ```

   Without `--force`, Cloudflare makes a Worker of it, which can't have the address.

3. At Cloudflare, add the address to the page under Custom domains. Only then add the record where the domain is kept. In the other order the address shows an error.

The service answers only at `CHAT_ORIGIN`. The page also has addresses at `pages.dev`, one for each time it was put up, and nothing gets through at those.

When `CHAT_PROTOCOL` went up, put up the service first, then the releases: it can tell an older engine to update, and an older service can't tell a newer engine anything. People update on different days, so the service also has to take the version before it until two weeks after the release with the new one is out. `takes` in [`engine-room.ts`](../../packages/chat-service/src/engine-room.ts) decides that for a sign-in, for an open connection and for a file. It takes only its own version, so the change that raises it adds that. It has to be in what goes up first: an engine that was turned away comes back only after an hour.

### Stopping it

- **Slack alone:** run `wrangler secret delete SLACK_SIGNING_SECRET`. Within seconds the service refuses everything from Slack, and nobody can link it. An answer under way still arrives, and Unlink still works.
- **Discord alone:** stop the listener, then run `wrangler secret delete DISCORD_PUBLIC_KEY`. No answer under way arrives, and a line that says a bot works may stay. Unlink still works.
- **Everything:** stop the listener. Its connection stays open otherwise, and Discord goes on. Then, in `page`, run `wrangler pages deploy closed --branch main`. Within seconds no request gets through. A computer that is connected stays so, and an answer under way in Slack may still arrive. To open again, put `public` up and start the listener. Each computer comes back by itself.

After a longer stop, look at both apps' pages. Slack may have turned its events off, and Discord may have taken the service's addresses away.

When a key got out, make a new one:

- `SLACK_CLIENT_SECRET`, `SLACK_SIGNING_SECRET` and `DISCORD_CLIENT_SECRET` are made on the app's page at Slack or Discord and set here.
- The bot's login is made on the app's page at Discord. It goes into the listener's file `discord-login`. Then restart the listener.
- The listener's own key is made [with `openssl`](#the-listener). Restart the listener and set the public key it names as `DISCORD_LISTENER_KEY`.
- For `CHAT_SEAL_KEY`, first press Revoke Tokens on the Slack app's page, while the service still hears Slack, so that it can end the links. Then set a new one. Everyone links Slack again.

## Limits

Cloudflare's free plan counts every row written in a day, for the whole service. One IPv4 address or IPv6 network may open 10 engine sockets a minute and 500 a day. It may also open 60 link pages a minute and 200 a day, including returns from Slack and Discord. An engine may make 2,000 calls a day that write something and begin 40 links. The last 50 of those calls are for what already runs: no new question is taken then, and "done" still goes through after them. Anyone can make an engine's key, so an engine that nothing is linked to may send 300 frames a day. Then its socket is closed, and it is refused until its day is over. A person may send 300 things a day in one Slack workspace, and 300 at Discord. Nothing is written before an engine has signed in, and a room that keeps nothing any more is deleted. Each instance of the service keeps both limits on sockets in memory. Cloudflare also counts the one for a minute, for all instances in a data center together.

What runs is kept with the engine's socket, where it costs no row, and in the store only while the engine is gone. A question that ends within two minutes costs two more written rows for the alarm and no request. If the installation loses the answer to its handoff, it makes one more request with the same question. A repeat costs no second wait. A longer one costs one request and one written row every two minutes. An engine's room has one alarm, set for whatever comes first, and none of this while nothing runs. A run nobody ends is forgotten after 23 hours. An engine that signs in while something waits for it costs one more request for each link that waits. A link that ends at Slack or Discord costs two more written rows for the word to its engine. Its installation then looks again a minute later, also when that word arrived: one more request and two written rows, for all links that ended together. Each time the word has to go again costs that call, one more request and five more written rows. A press on Post or Don't post costs two written rows, as it is kept until the engine has taken it. A question that waits for its computer keeps its engine's room awake for up to two minutes, as its words are in memory alone. Questions that wait together share that time, and at most 150 a day wait for one computer. Each costs one more written row, which counts it. When the whole service starts again meanwhile, their person reads that they won't run. A Discord command or an “Ask” at Slack gets no such line, as the address for it is in memory only.

Once Cloudflare's day is used up it turns every request away, and nobody can be told why. So each instance counts what it costs and tells one room, the day's, after each thousandth of the day. That count is a rough one. From 90% of the requests, the time the rooms are awake, the rows written or the rows read on, nothing new is started: each person reads once an hour that Clawtrate has reached its limit for today. In a Discord server, where everyone reads it, the line gives no reason. What already runs still gets its answer, and Stop and unlinking still work. Cloudflare's day begins at midnight UTC.

The listener hears one person 40 times a minute and 100 times a day. Commands and presses have a limit of 300 a day together with those, so nobody can take a fifth of a day's rows or requests. Someone past a limit of the listener's reads once an hour that nothing runs. What everybody says together goes to the service at no more than 900 messages a minute. Of one engine or one person, one file goes to Discord through the listener at a time and one more waits.

[`question.test.ts`](../../packages/chat-service/test/question.test.ts) measures what one question costs, and fails when a change makes it cost more or less. Rows written run out first. An engine that waits costs nothing: Cloudflare answers its pings, and its room sleeps. Cloudflare also counts the time a room is awake, about 28 hours a day for all rooms together, and a room with a timer or unfinished work stays awake. The day's count includes this time (`Awake` in [`day.ts`](../../packages/chat-service/src/day.ts)). So start a timer of a room's own with `after`, and work that goes on with `background`. Clear every timer once it isn't needed, and don't use `AbortSignal.timeout` in a room: its timer can't be cleared.

## The listener

Discord sends mentions and direct messages only over a connection that stays open, signed in as the app's bot. The listener is the small program that holds it ([`src/listener`](../../packages/chat-service/src/listener)). It connects out to Discord and to the service, and opens no port. It keeps no message: what the service hasn't taken yet waits in memory, for two minutes from when it was written at most. Then it's gone. Its person reads that Clawtrate couldn't answer it, unless the service may have it all the same. They read that line once an hour at most, so nobody is told of a second one within it. One that Discord hands over later than that starts nothing. The IDs of messages and who wrote each stay for three minutes from when they were written, because Discord says only the ID of one that is deleted. Once a minute the listener forgets the expired ones, the counts for a minute and a day whose time is up, and who read a notice an hour ago. Where the app was given permissions, Discord makes a role for it under the app's own name. When someone names a role in a server, the listener asks Discord for that server's roles, once an hour, or a minute later when Discord couldn't say. Whoever picked the app's role is told to pick the app. The two ends check each other's words against [`protocol.ts`](../../packages/chat-service/src/listener/protocol.ts), which lists the only calls the service can ask for.

A line that says a bot works, and the line of an answer that is ready, are kept with a nonce before they are posted, and with the message's id once Discord has said it. When nobody here heard that answer, the same post goes again with the same nonce: Discord then gives the message it already made. It knows a nonce for a few minutes only, so the room's alarm looks for such a line a minute after its post, and nobody asks for it after three. That is one more alarm for a line, also where the id came at once: a direct message costs one more request and six more written rows for it. An offer of a new chat in a direct message is kept the same way. The alarm doesn't look for it, as its words aren't kept: it is asked for as it is settled.

It needs Linux with systemd and Node 26.

1. Build the one file it runs from:

   ```bash
   pnpm --filter @clawtrate/chat-service listener:build
   ```

   Put `packages/chat-service/dist/listener.mjs` at `/opt/clawtrate-listener/listener.mjs`, owned by root.

2. Make a system user `clawtrate-listener` with no shell and no home. In `/etc/clawtrate-listener`, make `settings` with the line `CHAT_ORIGIN=` and the service's address, `discord-login` with the bot's login, and the listener's own key. The last two belong to that user with mode `0600`. The listener doesn't start when anyone else may read them.

   ```bash
   openssl genpkey -algorithm ed25519 -out key.pem
   ```

3. Put [`clawtrate-listener.service`](../../packages/chat-service/deploy/clawtrate-listener.service) in `/etc/systemd/system` and start it. Its first line gives the public key for `DISCORD_LISTENER_KEY`.

To update it, replace the one file and restart the unit. Do that together with the service when `CHAT_PROTOCOL` went up: one of another version doesn't get in. Discord keeps what was said meanwhile for a few minutes, and the listener goes on where it was. For that it keeps a file in `/run`, in memory: the ID of its session at Discord, Discord's address to resume it at and the number of the last message, and for three minutes the ID of each message with who wrote it, where and when. The file holds no words, no names and nothing of the files sent. A stop deletes it. After a restart or a cut, a message Discord sends late stays in the listener until Discord has sent everything that was missed. One that was deleted meanwhile goes no further, and nobody is told anything of it. When Discord has ended the session it sends nothing of what was missed. What the service hadn't taken by then is lost, because no words are kept. A deletion it missed then isn't told either, so a question the service already had can still be answered.

Run one listener at a time. When a second one signs in at the service, the first ends with 78 and doesn't come back by itself. One on another machine doesn't have the first one's file: what still waited in the first is lost, and the service isn't told when a message the first one heard is deleted. Keep the machine's clock right: the listener reads when a message was written from its ID. After a change of `DISCORD_LISTENER_KEY`, `CHAT_ORIGIN` or `CHAT_PROTOCOL` the service closes a connection signed in before it, and the listener has to sign in again.

Once a minute it writes one line of counts:

```
discord=1 service=1 heard=12 asked=31 waiting=0 dropped=0 megabytes=78
```

`discord` and `service` say whether each connection is up. `waiting` are messages the service hasn't taken, and `dropped` those that were given up. No line ever holds a message, a name or an id.

The unit starts it again after a failure, but not when it ends with 78. Then a setting is wrong, another listener took its place, or Discord refused the app and said why with a number: 4004 is a wrong login, also one that Discord stopped taking since, 4013 and 4014 a permission that isn't on for the app. Trying again by itself would only use up the 1,000 sessions a day that Discord allows.

The app needs no message content permission. In a server its bot needs View Channels, Send Messages, Send Messages in Threads, Create Public Threads and Attach Files.

## Tests

```bash
pnpm exec vitest run packages/chat-service
```

They use stand-ins alone. The Slack and Discord ones refuse any call the service isn't meant to make. The listener's tests are in [`test/listener`](../../packages/chat-service/test/listener), with a stand-in for Discord's gateway on loopback that cuts, refuses and repeats.
