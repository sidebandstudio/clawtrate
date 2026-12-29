# The push sender

The push sender takes the engine's notifications to Apple's push service (APNs). It lives in [`packages/push-sender`](../../packages/push-sender). It runs at `https://push.clawtrate.dev`, which every released engine is built with, the Mac app's own too (`PUSH_SENDER_URL` in `apps/desktop/packaging/release-beta.ts`) and every TestFlight build registers with (`EXPO_PUBLIC_CLAWTRATE_PUSH_URL`). Its APNs signing key is limited to `dev.clawtrate.mobile` and never enters the repository.

## Payload limits

The engine and the sender each cap the HTTP request body at 4,096 bytes. Deploy the sender at `push.clawtrate.dev` before rolling out engines that send longer briefs. The old sender rejects a sealed brief over 1,024 characters.

A brief holds up to 1,500 graphemes and 1,625 UTF-8 bytes. Web Push adds 103 bytes (21 for the header, 65 for the public key, one delimiter and a 16-byte tag). The 1,728 bytes encode to 2,304 base64url characters (`MAX_BRIEF_CHARS`). The largest APNs envelope takes 1,746 bytes with the longest fixed alert, `disconnected`'s, `mutable-content` and three 256-character ids that each need JSON escaping. The total is 4,050 bytes, 46 below APNs' 4,096-byte limit. An approval's `turnId` and `requestId` add its answer category and the two ids. When those would take the envelope over 4,096 bytes, the sender leaves all three out and keeps the brief, so the notification only opens the task.

## Run it against the stand-in

```bash
pnpm --filter @clawtrate/push-sender stand-in
```

This starts the sender on `127.0.0.1:8787` (`CLAWTRATE_PUSH_PORT` changes it) and a stand-in APNs on another loopback port. The stand-in has a P-256 key made for this run. The key and the database go in a temporary folder that is removed when you stop it with Ctrl-C. Nothing reaches Apple. The stand-in prints each push it takes.

Register a made-up token, then push to the address you get back:

```bash
ADDRESS=$(curl -s -X POST http://127.0.0.1:8787/register \
  -d '{"apnsToken":"'"$(printf 'ab%.0s' {1..32})"'","environment":"development"}' \
  | node -e 'process.stdin.on("data", (d) => console.log(JSON.parse(d).address))')
curl -i -X POST http://127.0.0.1:8787/ \
  -d '{"address":"'"$ADDRESS"'","kind":"question","engineId":"e1","botId":"b1","taskId":"t1","botName":"Pip"}'
```

The second call answers `200`, and the stand-in prints the alert "Clawtrate: Has a question for you." with the four custom keys. An address the sender doesn't know answers `410`.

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
