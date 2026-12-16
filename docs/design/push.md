# Notifications on the iPhone

When the app is closed, the iPhone tells the person that a bot finished, that it waits for them, or that a routine reported back. Choosing the notification opens that task. This document picks the route a notification takes to the phone, lays out what one may say for the owner to choose, and sets when permission is asked, what shows when notifications are off, what a tap opens, the app icon's badge, quiet hours and Live Activities. It follows [the desktop design](notifications.md) wherever the phone can.

It is a proposal for #77. The routes were checked against the engine's code and tests and against a development gateway (the Web Push spike). Nothing here has reached an iPhone yet.

Parity: F-011, F-205, F-206, F-207 (iOS part), F-247, F-370, F-401, F-402, F-405, and the iPhone halves of F-202, F-203, F-367 and F-368. F-396's phone warning uses the same route.

## Contents

1. Where things stand
2. The route
3. What a notification says
4. Asking, turning off, opening, the badge and quiet hours
5. Live Activities
6. The order to build
7. What each backend can do, and what is shown
8. For builders

## 1. Where things stand

- **The desktop notifies, with no service and no push.** The desktop host compares each state with the one before and shows a system notification ([notifications.md](notifications.md), sections 1 to 3). The four sentences are `NOTICE_WORDS` in `packages/core/src/notifications.ts`.
- **The iPhone has nothing.** `apps/mobile/app.json` and `apps/mobile/package.json` have no `expo-notifications`, no `aps-environment` entitlement and no `UIBackgroundModes`. Nothing asks for permission or sets a badge.
- **The engine already notifies a closed device** (`packages/engine/src/devices/push.ts`, merged in #2212; [engine-v2.md](../engine-v2.md#notifications-to-a-closed-phone)). A device sets a push address with `device.push.set {address}` at the `read` scope. For each of four moments (`question`, `approval`, `finished`, `failed`), the engine sends `{address, kind, engineId, botId, taskId, botName}` and nothing else to the sender named by `CLAWTRATE_ENGINE_PUSH_URL`. It skips a device that has a socket open at that moment. A `410` drops the address. A routine's own run never sends `finished`. **No sender exists, no build names one, and the phone never calls `device.push.set`.**
- **An OpenClaw gateway's Web Push reaches an endpoint of ours** (the spike, on 2026.10.6). It sends generic English words about OpenClaw. A failed run sends nothing, and an approval reaches only the device whose run asked for it. APNs from the gateway itself is for OpenClaw's own iPhone app only (gateway-capabilities.md, section 16).
- **Nothing in `plugins/` or `packages/relay-protocol` sends a push.**

## 2. The route

### 2.1 The three candidates

|                                   | Engine, then our sender, then APNs                                          | Gateway Web Push, then our relay, then APNs                                                                                                                             | A `clawtrate-push` plugin, then our sender, then APNs |
| --------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| New code on the person's computer | None. The engine sends today.                                               | None. The gateway sends today.                                                                                                                                          | A plugin on their gateway, with a security review.    |
| New code Clawtrate runs           | The sender.                                                                 | The sender, with a Web Push intake.                                                                                                                                     | The sender.                                           |
| Shown to work                     | The engine's half, by its tests (`packages/engine/test/push.test.ts`).      | The gateway's half, live on a development gateway.                                                                                                                      | Nothing. Its hooks on 2026.10.6 are unverified (#87). |
| Moments                           | Question, approval, finished, failed. A routine's finished run is not sent. | Finished, question, a routine that failed, and approvals only for runs the phone started. A failed run is never sent. Categories are off until the phone turns them on. | Whatever it is written to send.                       |
| What it names                     | The engine, the bot, the task, the bot's name.                              | The agent id and the session in a Control UI path, or the question's or approval's id. No gateway.                                                                      | Whatever it is written to send.                       |
| A phone with the app open         | Skipped.                                                                    | Pushed as well.                                                                                                                                                         | Could be skipped.                                     |
| What the phone must hold          | `read`: `device.push.set` is a `read` call.                                 | `operator.write` to subscribe, and a way to decrypt the payload.                                                                                                        | The write tier (#87).                                 |
| Live Activities                   | Possible with more engine moments (section 5).                              | Not possible: no run start or progress, and no ActivityKit token.                                                                                                       | Possible, with more plugin code.                      |

### 2.2 The choice: the engine's route

The phone is notified by the engine, through a sender Clawtrate runs, through Apple's push service (APNs).

- **Half of it exists and is tested.** It carries what opening the right task needs: `engineId`, `botId` and `taskId` (F-405).
- **It sends the moments the app already names, in its own words.** That includes a failed run, and it skips a phone that has the app open.
- **Nothing new runs on the person's computer.** The sender is the one new piece, and every candidate needs it.
- **The engine is where the bots run** in the desktop app since #2298.

An OpenClaw gateway gets notifications later, through the same sender with a Web Push intake. No plugin is needed for that ([section 6](#6-the-order-to-build), step 8). The limits in the table hold there and are shown as they are (section 7). The plugin is not built. It would put code on the person's gateway to fill gaps the engine's route does not have. It comes back only if gateway owners need approvals from other devices' runs, or failed runs, on their phones.

### 2.3 What runs where

- **The person's computer:** the engine, built with `CLAWTRATE_ENGINE_PUSH_URL` naming the sender (`packages/engine/scripts/build.ts` takes it). The engine makes outbound HTTPS requests to the sender. Nothing listens.
- **Clawtrate's sender, one small service:**
  - It holds the APNs signing key for the app's bundle id `dev.clawtrate.mobile`. The key is the owner's secret and never enters the repository.
  - `POST /register` from the app takes `{ apnsToken, environment }` and answers `{ address }`. The address is a random handle of at least 128 bits, kept with the token. A later `POST /register` with the same address and a new token replaces the token, since iOS can hand the app a new one. The phone gives that address as `address` in the same body; one the sender doesn't know gets a new address. `environment` is the app's `aps-environment`, `development` or `production`.
  - `POST /` takes the engine's body, looks up the handle, writes the alert (section 3) and sends it to APNs. The engine's ids go along as custom keys for the tap (section 4.3). An unknown handle answers `410`. So does an APNs `410 Unregistered` or `400 BadDeviceToken`, after which the handle is dropped, so the engine drops the address.
  - It keeps handles and tokens and nothing else. It never logs a body, a name or an address. It limits how often each handle can be pushed.
- **The iPhone:** permission, APNs registration with the `aps-environment` entitlement, `/register`, then `device.push.set {address}` on the engine it is paired with, on every connection. It calls `device.push.clear` when notifications are off, and it forgets the address with the engine.
- **Apple:** delivers the alert, and reads what is in it.

**What this costs.** A service to host, keep up and protect from abuse, plus the APNs key to look after. An address is a bearer handle. An engine that holds it can make the phone show the sender's fixed words, and nothing more. The engine drops it when the phone's session there is revoked or ends. The sender sees engine ids, bot and task ids, bot names, when each moment happened, and the phone's IP address when it registers. Apple sees the alert. A bot's name is more than the relay's rule allows, which is metadata and nothing else ([decisions.md](../decisions.md#remote-access-the-relay-protocol)). Option B in section 3 removes it: the engine stops sending `botName`, and the phone names the bot from its own list.

### 2.4 The phone lets go of its socket in the background

The engine skips a device with a socket open. iOS suspends an app in the background within seconds. Its socket stays open on the engine's side until the engine's ping (`PING_INTERVAL_MS`, 30 s) finds it silent and cuts it. A run that ends in that window notifies no one. So the app closes its engine socket when it goes to the background and opens it again when it comes back. No such handler exists today. In `apps/mobile/src`, `AppState` is followed only for setup codes, the bot's computer, a run's end and gateway reads.

## 3. What a notification says

The owner wants brief-style notifications: short, plain summaries of what a bot did or needs. The desktop rule says a notification carries no words of a bot or a gateway ([notifications.md](notifications.md), section 2), because the system shows it outside the app, on a locked screen too. Brief-style needs some of the bot's words. **This document does not change the rule. The owner chooses below, and notifications.md changes only after that.**

### 3.1 Today's rule on the phone

The sender writes the alert from the kind and the bot's name. The title is the bot's name, cleaned as the desktop cleans it. The text is one of the desktop's four sentences:

| Engine `kind` | Text                      |
| ------------- | ------------------------- |
| `finished`    | "Finished."               |
| `question`    | "Has a question for you." |
| `approval`    | "Needs your approval."    |
| `failed`      | "Couldn't finish."        |

The desktop puts the task's name on the line above. The engine's body has no task name, so the phone shows none until an extension on the phone can look it up (option B). A routine's result sends nothing today. A routine's run that left a reply in its task gets a fifth kind, `routine`, with the text "Finished a routine." A run that ended with nothing to say sends nothing. Whether the engine can tell those apart is unverified: `packages/engine/src/checkins` has no mark for a quiet end.

### 3.2 What brief-style would show

Fixture bots, for illustration:

| Moment         | Title  | Text                                              | Where the words come from                                                                         |
| -------------- | ------ | ------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| A run finished | Otto   | Cleared 14 GB of old transcodes on the media box. | The first sentence of the bot's last reply, cleaned and cut to 120 characters. No model is asked. |
| A question     | Pip    | Which route on Saturday?                          | The question's first line, which notifications.md section 9 already names.                        |
| An approval    | Otto   | Wants to list the files in its folder.            | The approval card's plain-words line, as the app shows it. Never the raw command.                 |
| A routine      | Marlow | Morning digest: two notes need an answer.         | The routine's name and the first sentence of its reply.                                           |
| A run failed   | Ada    | Couldn't finish.                                  | Fixed. A failure's words come from the agent or a provider and can hold anything.                 |

### 3.3 The options

- **A. Fixed words only, as today.** Safe on a locked screen, and it says little. It is all an OpenClaw gateway's Web Push can carry, since the gateway keeps every message word out of the payload.
- **B. The bot's words, encrypted from the engine to the phone.** The phone gives the engine a public key with its address. The engine encrypts the brief to it, in the Web Push format (`aes128gcm`, the same encryption the spike decrypted). The sender and Apple see only ciphertext. A Notification Service Extension on the phone decrypts it and writes the alert. The sender also puts the fixed sentence in, so if the extension fails or runs out of time, iOS shows that. It costs a Swift extension using CryptoKit, a key per install shared between the app and the extension through the keychain, an engine change, and a 4 KB limit, which a brief fits easily.
- **C. The bot's words, fetched by the phone when the push arrives.** The push carries ids. The extension connects to the engine and reads the task. Nothing new travels through the sender. It costs a Swift client of the engine's protocol, with the device's credential and the local network's pin, inside an extension with little memory. It fails whenever the phone can't reach the engine, such as away from home with a pairing made on the local network only.
- **D. The bot's words in the clear through the sender.** The sender and Apple read every word. Not recommended.

### 3.4 The locked screen

Separate from B and C:

- **iOS's Show Previews** (Always, When Unlocked, Never) is the person's setting, per app. With previews hidden, the locked screen shows the app's name and the category's hidden-preview text (`hiddenPreviewsBodyPlaceholder`). Clawtrate sets that text to the fixed sentence, so a locked phone says "Finished." and nothing of the bot. Which choice iOS starts with is unverified here.
- **With Always**, the bot's words are on the locked screen for anyone holding the phone.
- **Clawtrate's own switch**, "Show what bots say", sits in the phone's Settings › Notifications and is kept on this device. Off, the phone shows option A's words even where B is built.

**Recommendation, for the owner to accept or change:** B, with the switch, the fixed sentence as the hidden-preview text, and the fixed sentence as the fallback. The switch's default is the owner's call. On fits "brief-style is essential". Off keeps today's rule for everyone who doesn't choose. The desktop keeps its rule until the desktop gets the same switch.

## 4. Asking, turning off, opening, the badge and quiet hours

### 4.1 Asking (F-011)

- **When:** the first time the person sends a message from this phone. That is during the first run, when they start waiting on a bot. It is not at launch or during pairing. Only the system's dialog is shown, with no dialog of Clawtrate's before it, as on the desktop ([notifications.md](notifications.md), section 6).
- **What:** alerts, sounds and the badge. Not provisional delivery, and not time-sensitive or critical alerts, which need entitlements.
- **Yes:** the app registers with APNs, then with the sender, then calls `device.push.set` on its engine.
- **No:** nothing more is asked. Settings shows the state (4.2).

### 4.2 "Notifications are off" (F-206)

The phone's Settings gets a group, "Notifications", after Appearance:

| iOS says          | The group shows                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Not asked yet     | A row "Notifications", "Not asked yet". Pressing it shows the system's dialog.                                                                         |
| Allowed           | A row "Notifications", "On", which opens the Notifications page (4.5).                                                                                 |
| Off for Clawtrate | "Notifications are off" and a button "Open Settings", which opens Clawtrate's notification page in iOS Settings (`openNotificationSettingsURLString`). |

The app reads the system's answer again each time it comes to the foreground. Off calls `device.push.clear`. On again sets the address again. Nothing nags: there is no banner elsewhere and no repeated request, as on the desktop.

### 4.3 Opening (F-207, F-405)

The sender puts `engineId`, `botId`, `taskId` and `kind` in the notification as custom keys. The phone keeps one engine session (`engineSessions` in the iOS host) and runs on it from the start (`startRuntime` in `apps/mobile/src/runtime.ts`). Its connection's `gatewayId` is the `engineId` the engine gave in `welcome`. A tap:

1. Brings the app forward, or opens it.
2. Once the engine has said `welcome`, compares its id with `engineId`. If they match and the engine lists the task, opens the task. For a question or an approval, it scrolls to the oldest card that waits and focuses it, as the desktop does.
3. If the ids differ (the phone has paired with another engine since), or the task is gone, opens Home and nothing else. The desktop does the same when its gateway has changed.

The app opens a task only after the engine it is connected to lists it, so a wrong id from the sender can never open another engine's task. On an OpenClaw gateway (step 8 of section 6), the sender keeps which gateway each subscription belongs to and adds its identity. The phone opens the task under that gateway, switching to it among its saved gateways if needed (F-405).

### 4.4 The badge

The desktop's badge counts unread tasks (`apps/desktop/src/main/badge.ts`). The phone's counts the same thing.

- When the app goes to the background, it sets the count it knows (`setBadgeCount`, iOS 16 and later).
- While the app is closed, pushes don't change the badge at first, because the sender can't count. The badge can say less than is true. It never says more.
- With the extension from option B, each push's task joins a list the app left in the shared container. The badge becomes the app's count plus the tasks newly notified that were not already unread.

### 4.5 Quiet hours, a bot's switch and a task's own setting

An extension cannot drop a notification without Apple's filtering entitlement (`com.apple.developer.usernotifications.filtering`, granted on request). So the phone's choices are applied before anything is sent, on the engine:

- `device.push.set` takes the phone's choices with its address: `{ address, quiet?: { from, to, timeZone }, off?: botIds, tasks?: { taskId, on }[] }`. They are kept on the device's row, as the address is, and checked at the moment of sending, by the phone's time zone.
- They mean what they mean on the desktop ([notifications.md](notifications.md), sections 5, 7 and 8). Quiet hours run from a start to an end and may span midnight. During them nothing is sent, and nothing is kept for later. A task's own On or Off takes precedence over its bot's switch. The app's own marks change as always.
- The phone's Settings holds the choices and sends them again on each change and each connection.
- The Notifications page, opened from the "Notifications" row once iOS allows them, has "Show what bots say" first in a build with briefs. Below it are five switches, all on until switched off: Task completed, Bot asks a question, Approval required, Task failed and Scheduled routines, sent as `offKinds`. An engine whose welcome lacks `pushKinds` would refuse `offKinds`, so the phone doesn't send them there. The page shows the five switches with the saved values, unable to change, and one grey line, "Choosing by kind isn't available yet." A newer engine gets the saved kinds when it connects.
- Each bot's profile has a "Notifications" switch under "Ask before changes", on until switched off, with the grey line "On this iPhone." It shows only once iOS allows notifications, and a bot switched off goes in `off`.
- iOS's Focus and Scheduled Summary are the person's and apply on top.
- On an OpenClaw gateway, the gateway's own device preferences apply: `quietHours {enabled, startMinute, endMinute, timeZone}` and an `agentIds` allow list. A task has no setting there.
- Sending what was silenced once quiet hours end (F-368's second half) comes later.

### 4.6 While the desktop is in use (F-205, F-370)

F-205 asks that finished runs skip the phone while the desktop app is in use, and that questions and approvals reach it about three minutes later. The engine knows which sockets are open, not whether anyone is using them. Later, the desktop can tell the engine when its window last had input. The engine would then hold `finished` for the phone and send a question or approval three minutes late unless it was answered by then. Until then, F-370 holds every time: the phone is notified as usual. An OpenClaw gateway pushes whoever is connected (the spike).

## 5. Live Activities (F-247, F-401, F-402)

**On the engine: possible, later.** ActivityKit updates an activity while the app is closed only through APNs pushes of type `liveactivity`, sent to that activity's push token. On iOS 17.2 and later, a push-to-start token lets the server start an activity. The phone would give the engine those tokens. The engine would send moments for a run starting, its status phrase, a card waiting and the run ending. The sender would send them as `liveactivity` pushes. It costs a widget extension (SwiftUI, added to the Expo app by a config plugin), new engine calls and moments, `liveactivity` pushes in the sender, and keeping within the update budget iOS gives each app. The status phrase raises the same locked-screen question as section 3. None of this was tried here. It rests on Apple's documentation.

**On an OpenClaw gateway: not possible.** Web Push carries no run start and no progress, and the gateway takes no ActivityKit token (gateway-capabilities.md; the F-247 row). The phone shows no Live Activity there, and says nothing as if it could.

Activities for dictation and voice chat need no push. They belong with the voice work.

## 6. The order to build

1. **The sender:** registration, the engine's intake, APNs, and a stand-in APNs for its tests. The owner decides where it runs and holds the key.
2. **The engine's build names the sender** (`CLAWTRATE_ENGINE_PUSH_URL`; the build already takes it).
3. **The iPhone:**
   - the entitlement and the notification module;
   - asking at the first send (F-011);
   - registering, then `device.push.set` and `device.push.clear`;
   - the Settings group (F-206);
   - opening from a tap (F-207, F-405);
   - closing the socket in the background (2.4).
4. **Words:** option A's fixed sentences with the bot's name, and the engine's `routine` kind.
5. **The badge** that the app sets (4.4).
6. **The engine's filters:** quiet hours, a bot's switch and a task's own setting (F-202, F-203, F-367 and F-368, iPhone halves).
7. **Brief-style** as the owner chooses in section 3: for option B, the engine's encryption, the extension, the switch and the badge's extension half.
8. **OpenClaw gateways:**
   - the sender's Web Push intake;
   - the phone subscribes on each gateway (`operator.write`) and turns the categories on;
   - the alert is written from each payload's `tag` prefix.
9. **The desktop in use** (F-205).
10. **Live Activities** (F-247, F-401, F-402).

## 7. What each backend can do, and what is shown

| Fact                                                                                             | What the phone shows                                                                                                                      |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| The engine sends `question`, `approval`, `finished` and `failed` to a phone with no socket open. | The four sentences (or the brief, per section 3), titled with the bot's name.                                                             |
| The engine sends nothing for a routine's finished run today.                                     | Nothing until the `routine` kind exists.                                                                                                  |
| The engine's body names no task.                                                                 | No task name until an extension looks it up.                                                                                              |
| A gateway's Web Push needs `operator.write` to subscribe.                                        | A read-only connection to a gateway gets no notifications. Its Settings group says so: "Notifications need full control of this gateway." |
| A gateway pushes an approval only to the device whose run asked.                                 | Approvals for runs started elsewhere show in the app, never as a notification.                                                            |
| A gateway pushes nothing for a failed run.                                                       | No "Couldn't finish." from a gateway.                                                                                                     |
| A gateway's payload is generic English text that names OpenClaw.                                 | The sender writes Clawtrate's own sentences from the `tag` prefix and never passes the gateway's words on.                                |
| A gateway accepts no ActivityKit token.                                                          | No Live Activity for a gateway's runs.                                                                                                    |

## 8. For builders

- **The engine:** `packages/engine/src/devices/push.ts` holds the kinds, the body, the retry, the `410` rule and `PUSH_URL_ENV`. `packages/engine/src/address.ts` holds the build's address. Its tests are `packages/engine/test/push.test.ts`, which use the stand-in sender `test/push-sender.ts`. A new field on `device.push.set` goes through `wire/scopes.ts` and `src/wire/frames.ts`, as [engine-v2.md](../engine-v2.md#devices) lists.
- **The sender** is `packages/push-sender`, and [its development page](../development/push-sender.md) says how to run it against a stand-in APNs. [decisions.md](../decisions.md#the-push-sender) records what its build settled.
- **The words** are `NOTICE_WORDS` in `packages/core/src/notifications.ts`. The sender uses the same four, so the phone and the desktop say the same thing, and adds the routine's own (`PUSH_WORDS` in `packages/push-sender/src/handler.ts`).
- **The phone:** `apps/mobile/app.json` (entitlement and plugin), `apps/mobile/src/engine.ts` and `runtime.ts` (where the engine's client is made, and where `device.push.set` goes), `apps/mobile/src/screens/Settings.tsx` (the group, after Appearance) and `apps/mobile/src/App.tsx` (the tap, and the socket in the background).
- **OpenClaw gateways:** the payloads, headers, defaults and limits are in the spike.
- **Parity:** once the owner agrees, F-205, F-247 and F-405 should name this route in place of "proposed P3 `clawtrate-push` or a Web Push relay". Their statuses stay as they are.
- **Unverified:** delivery through APNs, every iOS behavior above (it rests on Apple's documentation, not on a device), the sender's hosting, and how an engine tells a routine's quiet run from one with a result.
