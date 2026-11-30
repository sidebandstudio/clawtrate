# Notifications on the desktop

When a bot finishes, or waits for the person, and they are not looking at it, the desktop app shows
a system notification on macOS and Windows; choosing it opens that exact task. This is the first
slice of the notifications design (#76, #95): the events, the focus rule, opening a task, one switch
per bot, and the system's permission. Quiet hours, a task's own override, Linux and the phone come
later (section 7).

Parity: F-204 (the notification and the focus rule), F-207 (opening the task, desktop part), F-202
(the per-bot switch, desktop part).

## Contents

1. How it works
2. Shared rules
3. What notifies
4. Choosing a notification
5. The bot's switch
6. The system's permission
7. Later
8. For builders

## 1. How it works

The desktop host already holds everything a notification needs: the engine runs in it, and every
task's status, the bots' names and the open tasks' cards are in its state. The host compares each
new state with the one before and, for each task whose status moved to one of the events in section
3, makes one notification from what the state already holds. Nothing is asked of the gateway and
nothing leaves the device: no service, no push.

The interface tells the host one thing, which bot's conversation is on screen, and the host knows
whether its window is focused. The window may be closed (the app keeps running on macOS): the host
still notifies, and choosing a notification opens the window.

## 2. Shared rules

- **Title:** the bot's name, taken only from a bot list read on the connection the task's rows were
  read on; otherwise "Clawtrate", and nothing of another gateway's. **Text:** the task's name on the
  first line when the task has one (a bot's main conversation has none), then one of four fixed
  sentences (section 3).
- **No words of a bot or of a gateway.** A notification is drawn by the system outside the app, on a
  locked screen too, and a line of a conversation can hold anything: it carries no reply, no
  question and no failure's words. The bot's name and the task's name lose every format character
  (direction overrides and isolates, zero-width marks), are made one line (control characters and
  line breaks become spaces) and cut to 120 characters; a name with nothing left is as none. The
  text as a whole is at most 144.
- **One notification per event.** A task notifies when its status moves, not while it stays. A run
  that ends and asks at once gives one notification, the one that needs the person: a "Finished."
  waits 1.5 s, and is let go the moment its task's status changes at all (waiting, failed, running
  again), whether or not that change notifies and whoever is looking.
- **Nothing for what the person watched.** With the window focused, the bot on screen does not
  notify (its row in the sidebar shows the change beside it). Every other bot still does. With the
  window in the background, minimised or closed, every bot notifies.
- **Only on the gateway it happened on.** Both states compared show task rows read on the same
  connection of the same gateway, not kept from the one before. When the gateway changes (another
  address, or another gateway answering at the same one) every task is seen anew and anything held
  is dropped. A connection that is not up never notifies.
- **Only what happens while connected.** A change that arrives as its own event of the gateway
  notifies. What a read brings, the list read on connecting or connecting again, or a read to catch
  up (the questions and approvals waiting), never does: no burst of old questions after the computer
  wakes.
- **A run's end is said once it is known.** OpenClaw 2026.11.10 ends a quiet answer and a failure
  alike (the row `failed`, marked not to show); the engine reads the task's history to tell them
  apart and shows it done meanwhile. A run whose end arrived as an event is not "Finished." while
  that check is under way: nothing is shown until it settles, then "Finished." for a quiet answer
  or "Couldn't finish." for a failure, as that event's news, on the same connection and only for
  that run (`ClawtrateClient.outcomePending`). A check on connecting or catching up stays silent.
- **What came before is the starting point.** The engine's state when the host starts following it,
  and any state that arrives while the saved switches load, is what the first state after it is
  compared with: nothing from before notifies, and nothing after it is lost.
- Words follow `visual-language.md`: plain, short, a full stop at the end of a sentence.

## 3. What notifies

| The task's status moves                             | The notification's text   | Card         |
| --------------------------------------------------- | ------------------------- | ------------ |
| From working or waiting to done                     | "Finished."               | —            |
| To waiting for a question                           | "Has a question for you." | The question |
| To waiting for an approval                          | "Needs your approval."    | The approval |
| To failed (a run that failed, or a message not run) | "Couldn't finish."        | —            |

Never notifies:

| What happens                                                                 | Why                                              |
| ---------------------------------------------------------------------------- | ------------------------------------------------ |
| A run starts, or works on                                                    | Nothing to do yet                                |
| A run is stopped                                                             | Someone stopped it: nothing waits for the person |
| A task is listed for the first time, or the list is read again on connecting | Not an event, a reading                          |
| A question or an approval read to catch up after connecting                  | Not an event, a reading                          |
| A task the gateway names no session for                                      | Choosing it couldn't prove it opens that task    |
| A task stays in the same status (a second question while one waits)          | One notification per event                       |
| The bot on screen, with the window focused                                   | The person is looking at it                      |
| A bot whose Notifications switch is off                                      | Section 5                                        |
| Any task while the system has notifications off                              | Section 6                                        |

## 4. Choosing a notification

Choosing it brings the app forward, or opens its window, and opens that task, on the gateway it came
from: the same as choosing the task in the sidebar. The notification names the task by its key and
its session's id. The host hands it to the window only while the engine's state still has that
task: the same gateway, its rows read on the connection open now, and the key still holding that
session. The window opens it as that session, so a list a moment behind never shows the key's newer
conversation in its place. If the key now belongs to another conversation, or the task is gone,
nothing opens. When the event has a card (a question, an approval), the conversation scrolls to the oldest card that waits and focuses it, as "Review" and ⌘J
do. If the app is on another gateway by then, it comes forward and opens nothing. A notification is
let go once chosen or closed; the host keeps at most 16 shown at once for their choice, the oldest
closed first.

## 5. The bot's switch

A bot's Settings tab gains a group, "Notifications", with one switch row of the same name, after
Memory. It is on for every bot. Turning it off stops that bot's notifications on this device; nothing
else changes (the sidebar's marks and the dock's count stay).

The choice is kept on this device, in the desktop app's own settings, until the gateway can keep it
(a plugin, section 7). The file is read only when it is an ordinary file (a link, a folder or a
pipe is as none), and within 3 s of start (`MAX_NOTIFICATION_READ_MS`): past that, every bot is on
until the read ends, and reads of the switches answer. A change of a switch waits for the read
itself, however late, so it never replaces saved choices it hasn't read; if the read fails, the
change is refused ("Couldn't keep this: The notification settings saved on this device couldn't
be read.") and the file is left alone. The "i" beside the name says so: "Kept on this device." There is no
paragraph under the switch.

The row is shown only where the host notifies: the desktop app. The web preview and the iPhone app
show no row.

## 6. The system's permission

No dialog of Clawtrate's own is shown before the system's. The first time a notification would be
shown, the system asks the person, in its own dialog (macOS; Windows shows notifications without
asking). After that the host knows the system's answer from each notification it shows:

| The system           | What the bot's row shows                                                                                                                                                                                                                                                |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Not asked yet, or on | The switch, and the "i": "Kept on this device."                                                                                                                                                                                                                         |
| Off for Clawtrate    | The switch as the person set it, a warning mark on the "i", and in its card: "Your system has notifications off for Clawtrate. Turn them on in System Settings › Notifications › Clawtrate." (macOS) or "… in Settings › System › Notifications › Clawtrate." (Windows) |

Nothing nags: no banner, no dialog, no repeated request. The host keeps trying the system with each
event, so turning notifications back on in the system's settings works from the next event on, and
the mark goes.

## 7. Later

- **Quiet hours** (F-203, F-368): a start and end time in the person's time zone.
- **A task's own override** (F-367): inherit, on, off.
- **Linux** (F-369): suppressed while the app is focused.
- **The question's own first line**, in place of "Has a question for you.", once it can be shown
  only where the person allows a conversation's words on the system's notifications.
- **Keeping the switch on the gateway**, with the person's preferences, so every device of theirs
  shares it: needs a plugin (F-202's gateway half). Until then the choice is this device's.
- **The phone**: push is #77 and #108.
- **A completion learned while reconnecting to the same gateway** stays silent, as any read does;
  the task's next move notifies.
- **A task the gateway names no session for** makes no notification, since choosing it couldn't
  prove it opens that task.

## 8. For builders

- `packages/core/src/notifications.ts`: the events (`noticesBetween`, a pure comparison of two
  states with the view: the bot on screen, the window's focus, the bots switched off) and the
  notifier that holds the previous state and the 1.5 s wait (`createNotifier`). Tests:
  `packages/core/test/notifications.test.ts`.
- `apps/desktop/src/main/notifications.ts`: the switch kept in `notifications.json` in the app's
  settings folder (read only from an ordinary file, within `MAX_NOTIFICATION_READ_MS`, and changed
  only after that; staged in a file made new each time, never through a link, and never larger
  than it may be read), the system's answer, the pending choice (handed over only while it still
  names that very task, `noticeStillOpens`), and the four channels the window uses, each answering only the app's own page
  (`serveNotifications`); the system's notification behind `SystemNotifier`, so tests use a
  stand-in. The engine says whether a state comes from an event as it happens
  (`ClawtrateClient.handlingEvent`). `index.ts` wires Electron's `Notification` to it, and
  only for a person's own packaged app: a development build and every automated run show none
  (`systemNotifierFor`).
- The bridge gains `notifications` (`DesktopNotifications`), present only on the desktop; the fixture
  has a stand-in whose state the pictures choose.
- `packages/ui/src/bots/NotificationsRow.tsx`: the row. `Shell.tsx` reports the bot on screen and
  opens a chosen task as its session (`shownConversation` in `selection.ts`); `Conversation.tsx` brings its card into view.
- A system notification cannot be pictured in the fixture; the pictures show the row on and with the
  system off.
