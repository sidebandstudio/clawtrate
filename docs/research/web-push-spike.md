# The gateway's Web Push, sent to an endpoint of our own

Can an OpenClaw gateway's own Web Push reach an endpoint Clawtrate runs, and what does it send? This note answers that for [the phone notifications design](../design/push.md) (#77). It was observed on a development gateway on 2026-12-12, and the source was read in the same copy.

## What ran

- **OpenClaw 2026.10.6**, build `fe06181dc5ecc01cf8904abbfc26925925efefbc` (`dist/build-info.json`), the version the project pins. `hello-ok` reported `server.version` `2026.10.6`. The gateway sends with the `web-push` package, version 3.6.7.
- A named development instance, `pnpm dev-gateway start --instance push-spike`, seeded as usual. It was removed afterwards with `pnpm dev-gateway reset --instance push-spike`, which stopped its gateway, its scripted model and a leftover child by PID and deleted its state folder.
- **The endpoint**: an HTTPS server on `127.0.0.1`, on a port the system picked, with a certificate from a throwaway CA. It recorded each request's method, path, headers and body, and answered `201`, or `410` on paths under `/gone/`.
- **Trust for that CA only in this gateway.** The tool passes the gateway no `NODE_EXTRA_CA_CERTS` from the caller's shell. So `OPENCLAW_NODE` named a two-line script that sets `NODE_EXTRA_CA_CERTS` to the throwaway CA and runs Node. The tool links its instance's `node` to whatever `OPENCLAW_NODE` names, so only this instance's processes trusted the CA. OpenClaw keeps a `NODE_EXTRA_CA_CERTS` it is given (`dist/node-startup-env-*.mjs`). Node refuses a CA without `basicConstraints=CA:TRUE` and a key with explicit curve parameters, so both were made with named curves and the constraint.
- **The subscriber**: a P-256 key pair and a 16-byte secret made the way a browser makes them, so the probe could decrypt each body (RFC 8291 and RFC 8188, `aes128gcm`, one record) and check each VAPID signature.
- **Clients**: operator devices paired through the tool's own `openOperator`, each with a new key. "Phone" held the six standard scopes and disconnected partway through, as a closed app does. "Driver" held the same scopes and sent the messages. A third device held `operator.read` alone.
- **Runs**: the scripted model's directives `#text`, `#ask`, `#approve`, `#think-only` and `#model-error` in the seeded bots' tasks (Marlow, Pip, Otto), and two routines added with `cron.add` and run with `cron.run {mode: "force"}`.

## What was observed

### Subscribing

| Call                                                                       | Result                                                                                                     |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `push.web.vapidPublicKey {}`                                               | `{vapidPublicKey}`, a 65-byte P-256 key in base64url. Each gateway makes its own and keeps it in its state. |
| `push.web.subscribe` from a device with `operator.read` alone              | Refused: `missing scope: operator.write`.                                                                  |
| `push.web.subscribe` with an `http://` endpoint                            | Refused by the schema: the endpoint must match `^https://`.                                                |
| `push.web.subscribe` with `https://push.example.invalid/…`                 | Accepted. No host is checked at subscribe time. It was unsubscribed at once (`{removed: true}`).           |
| `push.web.subscribe` with the probe's endpoint                             | Accepted: `{subscriptionId}`. The subscription is bound to the calling device.                             |
| `push.web.preferences.get {endpoint}`                                      | `{durableIdentity: true, user, device, effective}`.                                                        |
| The defaults                                                               | Only `approvalRequested` is on. `agentFinished`, `agentQuestion` and `scheduledTaskFailed` are off. Detail `private`. Quiet hours off, 22:00 to 07:00 UTC. |
| `push.web.preferences.set {endpoint, scope: "device", preferences: {…}}`   | Accepted with every category on, `enabled: true`, `label: ""`. `effective` then had them on.               |

With the defaults, a finished run sent nothing. A client has to turn the categories on before it gets anything but approvals.

### What reached the endpoint

Every request was a `POST` with `Content-Type: application/octet-stream`, `Content-Encoding: aes128gcm` and an `Authorization: vapid t=<JWT>, k=<key>` header. The JWT was ES256. Its signature verified against `k`, and `k` equalled the gateway's `vapidPublicKey`. Its `aud` was the endpoint's origin, its `sub` `https://openclaw.ai` (the default when `OPENCLAW_VAPID_SUBJECT` is unset), and it expired about 12 hours later. Each body was one record (`rs` 4096, a 65-byte key id), 159 to 402 bytes, and decrypted with the subscriber's keys.

| What happened                                               | Phone       | Pushed | `TTL`   | `Urgency` | Decrypted payload                                                                                                                                                                  |
| ----------------------------------------------------------- | ----------- | ------ | ------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `push.web.test {}`                                          | connected   | yes    | 2419200 | normal    | `{"title":"OpenClaw","body":"Web push test notification"}`. No `Topic`.                                                                                                            |
| A run finished (`#text`) in Marlow's main task              | connected   | yes    | 300     | normal    | `{"title":"OpenClaw agent finished","body":"An agent completed its response.","tag":"openclaw-agent-finished-<runId>","renotify":false,"url":"chat/marlow"}`                         |
| A run finished in Pip's main task                           | closed      | yes    | 300     | normal    | The same, `"url":"chat/pip"`.                                                                                                                                                       |
| A run failed (`#think-only`, then `#model-error`)           | closed      | **no** | —       | —         | Nothing. Both runs ended with `chat` state `error`.                                                                                                                                |
| A question waits (`#ask`)                                   | closed      | yes    | 300     | normal    | `{"title":"OpenClaw needs an answer","body":"An agent has a question for you.","tag":"openclaw-question-<questionId>","renotify":false,"url":"ask/<questionId>"}`. It arrived 0.1 s after `question.requested`. |
| The question answered, the run finished                     | closed      | yes    | 300     | normal    | "agent finished", `"url":"chat/pip"`.                                                                                                                                               |
| An approval waits, raised by **another device's** run       | closed      | **no** | —       | —         | Nothing. The run that asked had been started by "driver".                                                                                                                          |
| An approval waits, raised by **the phone's own** run        | closed      | yes    | 1800    | high      | `{"title":"OpenClaw approval requested","body":"Open OpenClaw to review this request.","renotify":false,"tag":"openclaw-approval-<approvalId>","url":"approve/<approvalId>"}`. `TTL` is the time left before the approval expires. |
| That approval resolved                                      | closed      | yes    | 300     | high      | `{"title":"OpenClaw approval updated","body":"This approval is no longer pending.",…}`, with the same `tag`, `url` and `Topic` as the request.                                       |
| A routine's run finished (`#text`)                          | closed      | yes    | 300     | normal    | "agent finished", `"url":"chat/marlow/cron/<jobId>/run/<sessionId>"`.                                                                                                              |
| A routine's run with `#think-only`                          | closed      | yes    | 300     | normal    | "agent finished". The gateway reported the run `ok` with the summary `NO_REPLY`, not a failure.                                                                                    |
| A routine's run failed (`#model-error`)                     | closed      | yes    | 300     | high      | `{"title":"OpenClaw scheduled task failed","body":"A scheduled task needs attention.","tag":"openclaw-cron-failed-<jobId>","renotify":false,"url":"automations?job=<jobId>&run=<runId>"}` |
| A run finished in a task other than main, detail `detailed` | connected   | yes    | 300     | normal    | `"body":"pip: An agent completed its response."`, `"url":"chat/pip/push-spike-errand"` for the session key `agent:pip:push-spike-errand`.                                          |
| A question, detail `detailed`                               | connected   | yes    | 300     | normal    | `"body":"pip: An agent has a question for you."`. The `url` names the question alone.                                                                                              |

Events other than tests carried a `Topic` header: the first 32 characters of the SHA-256, in base64url, of the notification's `tag`. An approval's request and its update share one.

### Who gets a push, and when

- **A connected device gets pushed too.** The gateway checked no presence. The phone received "agent finished" while connected and after it disconnected. Nothing held a push while another client was in use.
- **An approval goes only to the device that started the run.** With every category on and all six scopes, the phone got no push for an approval raised by the driver's run. It got one, and the update after it, for an approval raised by its own run. The source agrees. Each send builds a stand-in client with only the scopes the category needs (`operator.approvals`, `operator.read`), so the `operator.admin` shortcut never applies. `isApprovalRecordVisibleToClient` then lets in only the approval's reviewer devices or its requester (`dist/approval-record-lookup-*.mjs`, `dist/web-push-authority-*.mjs`).
- **An approval needs a connected client that can review it.** In the first run neither connected client declared the `approvals` and `exec-approvals` caps. The gateway then refused the command instead of asking: `exec denied: Headless runs cannot wait for interactive exec approval.` No approval was raised, so nothing was pushed. With the driver connected with those caps, the approval was raised. A closed phone alone cannot be asked.
- **A failed run sends nothing.** Only a `chat` `final` that did not yield is "agent finished" (`resolveEventWebPushNotification`, `dist/server-start-*.mjs`). A routine's failure is its own category.
- **A 410 removes the subscription.** An endpoint that answered `410` to `push.web.test` was gone afterwards. `preferences.get` was refused with `subscription is not bound to this device`, and the next test did not send to it. Per the source, a `404` does the same. A refused connection does not: a subscription whose endpoint stopped listening stayed and was tried, and failed, on every later event.

### Where the payload falls short

- The text is the gateway's own, in English, and names OpenClaw. `private`, the default, names nothing. `identified` and `detailed` prefix the agent's id, such as `pip:`, not the bot's name. Message words, commands and errors never enter the payload, by design (`<openclaw>/docs/web/notifications.md`).
- `url` is a Control UI path, relative because the instance had no `gateway.publicOrigin`. It names the agent and session for a finished run, the question's id for a question, the approval's id for an approval, and the job and run for a routine. It names no gateway. A question's and an approval's paths name no bot or task.

## What it means for a relay to APNs

- An HTTPS endpoint of Clawtrate's, given to `push.web.subscribe`, receives every category above, encrypted to keys the subscriber chose. A relay that forwards to Apple's push service is plausible. **Unverified**: nothing was sent to Apple, and no iPhone decrypted a body.
- Whoever holds the subscription's private key can read the payload. If the phone holds it, the relay passes ciphertext and the iPhone needs a Notification Service Extension to decrypt it and write the alert. If the relay holds it, the relay reads the generic text, the ids and the agent ids.
- The endpoint URL is the only thing that says which phone a push is for. VAPID names the gateway's own key, which differs per gateway. So the endpoint has to carry an unguessable per-device handle.
- A phone with `operator.read` alone cannot subscribe. A phone has to subscribe and set its categories on each gateway it uses.

## Unverified

- Delivery to APNs, and decryption on an iPhone.
- `humanMentioned`, which needs signed-in user profiles on a multi-user gateway.
- Plugin approvals and approvals of other kinds; only exec approvals were raised.
- Gateways after 2026.10.6.
- A gateway with `gateway.publicOrigin` set, where `url` would be absolute.
- What `user`-scope preferences do on a gateway with operator roles. Only `device` scope was set.
