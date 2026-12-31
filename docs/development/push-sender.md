# The push sender

The push sender takes the engine's notifications to Apple's push service (APNs). It lives in [`packages/push-sender`](../../packages/push-sender). It runs at `https://push.clawtrate.dev`, which every released engine is built with, those in the Mac and Windows betas' own apps too (`PUSH_SENDER_URL` in `apps/desktop/packaging/beta-files.ts`) and every TestFlight build registers with (`EXPO_PUBLIC_CLAWTRATE_PUSH_URL`). Its APNs signing key is limited to `dev.clawtrate.mobile` and never enters the repository.

## Widgets and Live Activities

The phone sends `POST /register` with `{ apnsToken, environment, for?, address? }`. Use a hex token and `development` or `production`. Register each token separately. Keep the returned `{ address }` and include it when that token changes. Omitting `for` means `alerts`, including for registrations made before the upgrade. An address keeps its purpose. Registering the same token and purpose without its address replaces the old address and drops any data under it.

| `for`            | Token                     | APNs push type | Topic after `dev.clawtrate.mobile` |
| ---------------- | ------------------------- | -------------- | ---------------------------------- |
| `alerts`         | App                       | `alert`        | No suffix                          |
| `widgets`        | WidgetKit                 | `widgets`      | `.push-type.widgets`               |
| `activity-start` | ActivityKit push-to-start | `liveactivity` | `.push-type.liveactivity`          |
| `activity`       | One running Live Activity | `liveactivity` | `.push-type.liveactivity`          |

Check the engine's welcome separately for each feature. Send `widgets` with the brief `key` when it says `pushWidgets: true`. Send `activityStart` with the brief `key` when it says `pushActivities: true`. Each `device.push.set` replaces the registration, so include every address and choice the phone still wants. The phone can omit the alert `address` when it sends either of the other addresses. A 410 drops only the address that failed. When ActivityKit supplies or replaces a running activity's token, register it as `activity` and call `device.activity.set` with `{ turnId, address }` on the same paired device. Use the turn id in the activity’s attributes, even if the same task has started another turn. A sender that returns 400 or 404 for a new push disables both new kinds on that phone until its next set. Alerts keep working.

### Widget refresh

The engine sends `POST /` with `{ address, engineId, sealed?, startedAt?, revision? }`. A phone gives all its computers one address, so the sender stores the latest sealed snapshot of each engine, of the last four, before asking [WidgetKit to refresh](https://developer.apple.com/documentation/widgetkit/updating-widgets-with-widgetkit-push-notifications). APNs gets only `{"aps":{"content-changed":true}}` at priority 5. Omitting `sealed` requests a reload without replacing the snapshot.

The extension sends `POST /widgets` with `{ address }`. A 200 gives `{ sealed: [ … ] }`, one for each engine, with caching disabled. A 204 means no current snapshot. A 410 means the address is gone or belongs to another purpose. Treat the address as a secret. The sender never returns a snapshot for a token. It discards snapshots after seven days or when their address goes away.

Open each with the phone's brief key as in [Brief.swift](../../apps/mobile/config/briefs/Brief.swift). The unpadded base64url value holds one RFC 8291 `aes128gcm` record with a fresh salt and ephemeral P-256 key. Read the record size from the header. Inflate the raw DEFLATE payload. The UTF-8 JSON is `{ engineId, startedAt, revision, sequence, asOf, widgets: [{ id, botId, taskId, widget }], working: [{ botId, taskId, turnId, state, since }] }`, with each `widget` a complete `ShownWidget`, `state` `working` or `needsYou` and `since` in Unix seconds. `sequence` is how far the engine's record had come. The phone ages the working list from `asOf`, the engine’s time in Unix milliseconds when it read the list. Replace both lists together, including when they are empty. To fit 48 KiB, the engine drops later moments first, then widgets.

The sender, app and extension compare engine start time in Unix milliseconds first, then the revision within that start. Each widget shell and push gets the next revision. Only a strictly newer pair replaces a snapshot. This lets a restored engine with a shorter record start over, while a delayed upload from a previous start loses. An older engine without either field can replace only unversioned data. The outer engine code is specific to the pairing. The two numbers reveal restart timing and the order and volume of snapshots, without identifying a person or disclosing the content.

The engine sends at most once per minute per phone and reads the newest list at the end of a burst. If the sender is busy, throttles a request, fails or gives no answer, the engine retries after one minute and then two minutes. Each attempt reads the latest list. The sender allows four reloads per address per minute, for two computers and for network delays. It limits reads to ten per address and twenty per client per minute. Even a read with an unknown address counts against the client’s limit. Apple [budgets widget pushes](https://developer.apple.com/videos/play/wwdc2025/278/) and may delay reloads. Its [typical 40 to 70 daily refreshes](https://developer.apple.com/documentation/widgetkit/keeping-a-widget-up-to-date) for frequently viewed widgets are no guarantee of push delivery. Use timeline entries for predictable changes.

### Live Activities

The engine sends `POST /` with `{ address, event, state, since, route }`. Only `activity-start` accepts `start`. Only `activity` accepts `update` and `end`. Start and update take `working` or `needsYou`. End takes `done`, `stopped` or `failed`. The sender puts the current Unix time in `aps.timestamp` and the event in `aps.event`. Every event includes `content-state` with `state` and `since`, the run's start in Unix seconds. Start adds `attributes-type: BotActivity`, `attributes` with the sealed route and `input-push-token: 1` for iOS 18 and later. Starts and updates expire after one hour.

[ActivityKit requires an alert at start](https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications). A working start says “Working”. Only `needsYou` uses priority 10 and says “Needs you”. Other pushes use priority 5, which Apple excludes from its hourly update budget. Apple gives no fixed hourly count. The sender allows ten starts per hour, ten urgent pushes per hour and ten updates or ends per minute per address. It drops an activity address after [twelve hours](https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities).

The engine gives widgets and activities four requests at a time, leaving all sixteen alert slots free. When a send fails temporarily it retries the latest activity state up to five times. It doubles the wait from one second and waits a minute after a 429. For starts, the sender passes on an explicit 429 or 503 from Apple so the engine can retry. The engine never repeats a start after a lost reply or a 502, since Apple might have accepted it.

### What passes through the sender

The sender sees APNs tokens, environments, addresses, timing, sizes and, for activities, a sealed route and fixed status words. The engine seals the four ids to the phone once and keeps that route through the end, even across a restart. Without a route it sends nothing. The sender cannot read a widget's words or the phone's key. Apple gets no widget data. The sender logs no bodies, addresses or tokens. Keep request and response bodies out of proxy logs too.

The store keeps alerts in the original table so an older sender can still register phones after a rollback. It allows 100,000 alert addresses and another 100,000 for widgets and activities together. New registrations over the limit get 429. Alerts have their own registration allowance. Widgets and activities share a separate one. Each allows 20 registrations per hour per client address and 1,000 per hour across all clients.

Each widget address holds one snapshot per engine for up to four engines. The sender keeps the 1,024 newest snapshots across all addresses and evicts the oldest first. Even if every registration uses a made-up token and sends the full 48 KiB, the encoded snapshots take at most 64 MiB together.

## Payload limits

[APNs caps each payload at 4,096 bytes](https://developer.apple.com/documentation/usernotifications/generating-a-remote-notification). Requests to the sender have the same limit except a widget push to `POST /`, which allows 69,632 bytes. Up to 65,536 characters hold 48 KiB of sealed data, including the 103 bytes of overhead. Deploy the sender at `push.clawtrate.dev` before rolling out engines that send longer briefs. The old sender rejects a sealed brief over 1,024 characters.

A brief holds up to 1,500 graphemes and 1,625 UTF-8 bytes. Web Push adds 103 bytes (21 for the header, 65 for the public key, one delimiter and a 16-byte tag). The 1,728 bytes encode to 2,304 base64url characters (`MAX_BRIEF_CHARS`). The largest APNs envelope takes 1,746 bytes with the longest fixed alert, `disconnected`'s, `mutable-content` and three 256-character ids that each need JSON escaping. The total is 4,050 bytes, 46 below APNs' 4,096-byte limit. An approval's `turnId` and `requestId` add its answer category and the two ids. When those would take the envelope over 4,096 bytes, the sender leaves all three out and keeps the brief, so the notification only opens the task.

## Run it against the stand-in

```bash
pnpm --filter @clawtrate/push-sender stand-in
```

This starts the sender on `127.0.0.1:8787` (`CLAWTRATE_PUSH_PORT` changes it) and a stand-in APNs on another loopback port. The stand-in has a P-256 key made for this run. The key and the database go in a temporary folder that is removed when you stop it with Ctrl-C. Nothing reaches Apple. The stand-in prints a fixed line for each push it takes.

Register a made-up token, then push to the address you get back:

```bash
ADDRESS=$(curl -s -X POST http://127.0.0.1:8787/register \
  -d '{"apnsToken":"'"$(printf 'ab%.0s' {1..32})"'","environment":"development"}' \
  | node -e 'process.stdin.on("data", (d) => console.log(JSON.parse(d).address))')
curl -i -X POST http://127.0.0.1:8787/ \
  -d '{"address":"'"$ADDRESS"'","kind":"question","engineId":"e1","botId":"b1","taskId":"t1","botName":"Pip"}'
```

The second call answers `200`, and the stand-in prints "The stand-in APNs took a push." An address the sender doesn't know answers `410`.

The engine takes only an `https://` address from `CLAWTRATE_ENGINE_PUSH_URL`, so it can't be pointed at this plain-HTTP sender by hand. The end-to-end test does it with TLS on loopback and a certificate it makes for the run (below).

## Run it for real

`pnpm --filter @clawtrate/push-sender start` reads these settings and refuses to start, naming the setting, when one is missing:

| Setting                        | What it is                                                            |
| ------------------------------ | --------------------------------------------------------------------- |
| `CLAWTRATE_PUSH_APNS_KEY_FILE` | The APNs signing key, the `.p8` file Apple gives.                     |
| `CLAWTRATE_PUSH_APNS_KEY_ID`   | That key's id.                                                        |
| `CLAWTRATE_PUSH_APNS_TEAM_ID`  | The Apple team id.                                                    |
| `CLAWTRATE_PUSH_DATABASE`      | The SQLite file that keeps addresses and tokens.                      |
| `CLAWTRATE_PUSH_PORT`          | Optional. The port on `127.0.0.1`, 8787 by default.                   |
| `CLAWTRATE_PUSH_APNS_ORIGIN`   | Optional. A stand-in APNs for both environments, in place of Apple's. |

It listens on loopback only, in plain HTTP. A TLS proxy on the same machine goes in front of it and must set `X-Forwarded-For`: the sender counts each phone's registrations by that header's last entry, since every request reaches it from the proxy.

## Tests

```bash
pnpm exec vitest run packages/push-sender
```

- [`sender.test.ts`](../../packages/push-sender/test/sender.test.ts) covers registering, each kind's alert and custom keys, unknown and gone addresses, the limits, the Node entry's settings, and that no log line holds a token, an address, a name or a body.
- [`engine.test.ts`](../../packages/push-sender/test/engine.test.ts) starts a real engine with the address `pushUrlFrom` reads from `CLAWTRATE_ENGINE_PUSH_URL`, and checks that a finished turn reaches the stand-in APNs. It puts the sender behind TLS on `127.0.0.1` with a certificate that `openssl` makes for the run, and adds that certificate to Node's trusted ones for the test (`tls.setDefaultCACertificates`). It needs `openssl` on the `PATH`.
- The stand-in APNs is [`test/apns-stand-in.ts`](../../packages/push-sender/test/apns-stand-in.ts): HTTP/2 in the clear on loopback. It checks each push's ES256 token against its own key.
