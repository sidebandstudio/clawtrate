# Notifications on the desktop

When a bot finishes, or waits for the person, and they are not looking at it, the desktop app shows
a system notification on macOS and Windows; choosing it opens that exact task. This is the first
part of the notifications design (#76, #95): the events, the focus rule, opening a task, one switch
per bot, the system's permission, quiet hours and a task's own setting. Linux and the phone come
later (section 9).

Parity: F-204 (the notification and the focus rule), F-207 (opening the task, desktop part), F-202
(the per-bot switch, desktop part), F-203 and F-368 (quiet hours, desktop part), F-367 (a task's own
setting, desktop part).

## Contents

1. How it works
2. Shared rules
3. What notifies
4. Choosing a notification
5. The bot's switch
6. The system's permission
7. Quiet hours
8. A task's own setting
9. Later
10. For builders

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
| A bot whose Notifications switch is off, unless the task's own says On       | Sections 5 and 8                                 |
| A task whose own setting is Off                                              | Section 8                                        |
| Anything during quiet hours                                                  | Section 7                                        |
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
(a plugin, section 9). The file is read only when it is an ordinary file (a link, a folder or a
pipe is as none), and within 3 s of start (`MAX_NOTIFICATION_READ_MS`): past that, every bot is on
until the read ends, and reads of the switches answer. A change of a switch waits for the read
itself, however late, so it never replaces saved choices it hasn't read; if the read fails, the
change is refused ("Couldn't keep this: The notification settings saved on this device couldn't
be read.") and the file is left alone. The "i" beside the name says so: "Kept on this device." There is no
paragraph under the switch.

The row is shown only where the host notifies: the desktop app. The web preview and the iPhone app
show no row.

The same file keeps quiet hours (section 7) and the tasks' own settings (section 8), and nothing
else: switches, times and ids, never a bot's or a task's name or a conversation's words. It is
written whole at each change, as
`{"off":[…],"quiet":{"on":…,"from":{"hour":…,"minute":…},"to":{…}},"tasks":[{"gateway":…,"key":…,"session":…,"on":…}]}`.
Each field is read on its own: an unknown one is ignored, and one of the wrong kind or out of range
is as its default (`quiet.on` off, `from` 22:00, `to` 08:00), or left out (a bot id, a task's
entry), never the whole file. A file written before quiet hours, `{"off":[…]}` alone, reads as
quiet hours off and no task's own setting. The file is at most `MAX_NOTIFICATION_FILE_BYTES`,
which holds every bound at once.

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

## 7. Quiet hours

One setting for the app on this device, in Settings › Conversation, right after "Turn time limit":
a switch row, "Quiet hours", with its "i". Settings has no other notification setting (a bot's own
switch is in that bot's Settings tab, section 5), and quiet hours are not a bot's: they hold for
every bot, so they sit in the app's Settings, in the section about how the bots' turns run, and
the section's search line names them. Like the bot's switch, the row shows only where the host
notifies: the desktop app. The web preview and the iPhone app show none.

- **Off by default.** Turned on, two times show under the switch, "From" and "To", 22:00 and 08:00
  until changed. Each is an hour and a minute, on this device's clock in its own time zone. A start
  later than the end spans midnight: 22:00 to 08:00 is in force from 22:00 until 08:00 the next
  morning. In force at the start's minute, no longer at the end's. A start equal to the end is no
  quiet hours at all.
- **The "i"** says: "No notifications from the start to the end time, by this device's clock. When
  they end, you're told of any task still waiting for you. Kept on this device." There is no
  paragraph under the switch.
- **While they are in force, no notification is shown**, of any kind: no event, no "Finished."
  that was waiting its moment. Everything else is as it was: the sidebar's marks, the unread and
  waiting marks, the Dock's or the taskbar's count. A notification already on screen when they
  begin stays as the system has it.
- **When they end, what still needs the person is said, and nothing else.** For each task that at
  that moment waits on the person (a question or an approval still pending, by the engine's state
  as it is then), its notification is shown: "Has a question for you." or "Needs your approval.",
  under the same rules as any other (section 2): the bot's switch and the task's own setting, the
  bot on screen in a focused window, only rows read on the connection open now, and at most
  `MAX_NOTICES_SHOWN` of them, the most recently changed first. A run that finished or failed
  during quiet hours is not announced afterwards. Nothing is queued or kept for this: a task
  answered meanwhile says nothing, and a task that was waiting before they began and still waits is
  said again, since it still needs the person.
- **The end is found by one timer**, never by polling. The host keeps the time of the end it waits
  for (the end's next minute on the wall clock) and sets the timer for it. Whenever it looks at the
  clock (the timer, a wake, a state of the engine, a change of any setting) and finds that time
  passed, it handles that end exactly once, whether or not it ever saw the hours in force, and
  only then waits for the next. So a device asleep from before the start until after the end
  (the lid shut overnight) says, as it wakes, what still waits. A wake before the end says
  nothing; an end is never handled twice; with the switch off, or a start equal to the end, there
  is none. Every setting of the timer goes through that check first, so nothing that sets it again
  (a bot's switch saved after the end passed, say) loses an end not yet handled. When the timer
  goes off with the clock still before the end (the clock was set back), it is set again.
  Turning them off, or moving the end to a time already past, while they are in force ends them
  then.
- **With the engine not connected** at that moment (the app has only just woken), the end is
  handled at the first whole task list read on the connection that follows, once, and is not
  dropped.
- A change is the person's press and is kept at once; a save that fails puts the row back and says
  "Couldn't keep this on this device."

## 8. A task's own setting

In the task's Details, in the Work pane, after Model: a group "Notifications", with its "i", and one
select, named by the group's heading and showing its value alone, with three choices: the bot's own,
shown with what it is now ("Marlow's own (On)" or "Marlow's own (Off)", as a task's model shows what
it inherits), "On" and "Off". The bot's own is the default for every task.

- **On and Off take precedence over the bot's switch** for that task alone: a task set to On
  notifies while its bot's switch is off, and one set to Off doesn't while it is on. Quiet hours
  and the focus rule still apply to both.
- **The "i"** says: "For this task only. Quiet hours still apply. Kept on this device."
- **Kept on this device**, in the same file as the bots' switches (section 5), for the gateway and
  the task it was chosen on: the gateway by its identity, never its address alone, and the task by
  its key and its session's id, so a key that now holds another conversation has the bot's own
  again.
- **Drawn and offered only for a task read from the gateway connected now.** With the rows kept
  from before, or the gateway's identity not known yet, the row shows the bot's own and can't be
  changed. The host takes a choice only for a task its own state lists, read on the connection
  open now.
- **Bounded:** at most `MAX_TASK_NOTIFY_CHOICES` (64) tasks have their own setting on this device.
  It is set by hand, one task at a time, so 64 is far more than a person keeps, and the file stays
  small. At the bound a new choice is refused with "Only 64 tasks can have their own notification
  setting on this device.", and no earlier choice is dropped to make room; setting one back to the
  bot's own makes room.
- **Dropped only on proof that the gateway no longer has the task:** when a whole task list has
  been read on a gateway (on connecting, the read complete, with fewer rows than the engine keeps,
  and neither channel chats nor other tools' sessions hidden, so the list is the gateway's whole
  set), the choices of that gateway's tasks it doesn't list are dropped. Never after a partial,
  failed or cut read, never while either filter hides tasks from the list, never another
  gateway's, and never a choice saved after that read began (by the order of the engine's states,
  not the clock): a task made while the list was read isn't in it yet.
- A choice is the person's press and is kept at once; a save that fails puts the row back and says
  "Couldn't keep this on this device."

## 9. Later

- **Linux** (F-369): suppressed while the app is focused.
- **The question's own first line**, in place of "Has a question for you.", once it can be shown
  only where the person allows a conversation's words on the system's notifications.
- **Keeping the switch on the gateway**, with the person's preferences, so every device of theirs
  shares it: needs a plugin (F-202's gateway half). Until then the choice is this device's. The
  same holds for quiet hours and a task's own setting (F-203, F-367 and F-368's gateway halves).
- **The phone**: push is #77 and #108.
- **A deleted task's own setting** stays while either list filter is on (the engine then holds no
  whole set of the gateway's tasks to prove it gone), until the bound refuses a new one.
- **A completion learned while reconnecting to the same gateway** stays silent, as any read does;
  the task's next move notifies.
- **A task the gateway names no session for** makes no notification, since choosing it couldn't
  prove it opens that task.

## 10. For builders

- `packages/core/src/notifications.ts`: the events (`noticesBetween`, a pure comparison of two
  states with the view: the bot on screen, the window's focus, the bots switched off, the tasks'
  own settings, quiet hours in force) and the notifier that holds the previous state and the 1.5 s
  wait (`createNotifier`; its `waiting` says what still waits when quiet hours end, from
  `noticesWaiting`). Quiet hours by the wall clock: `inQuietHours`, `quietHoursEnd`. Which setting
  holds for a task: `taskNotifies`. A whole task list read just now, and the tasks' own settings it
  keeps: `wholeListRead`, `listedChoices`. Tests: `packages/core/test/notifications.test.ts`.
- `apps/desktop/src/main/notifications.ts`: the switches, quiet hours and the tasks' own settings
  kept in `notifications.json` in the app's settings folder (`readNotificationFile`: each field
  read on its own, an older file with only the bots' switches being quiet hours off and no task's
  own setting) (read only from an ordinary file, within `MAX_NOTIFICATION_READ_MS`, and changed
  only after that; staged in a file made new each time, never through a link, and never larger
  than it may be read), the system's answer, the pending choice (handed over only while it still
  names that very task, `noticeStillOpens`), the quiet hours' one timer for their end, and the six channels the window uses, each
  answering only the app's own page (`serveNotifications`); the system's notification behind `SystemNotifier`, so tests use a
  stand-in. The engine says whether a state comes from an event as it happens
  (`ClawtrateClient.handlingEvent`). `index.ts` wires Electron's `Notification` to it, and
  only for a person's own packaged app: a development build and every automated run show none
  (`systemNotifierFor`), and tells it when the device wakes (`powerMonitor`'s `resume`).
- The bridge gains `notifications` (`DesktopNotifications`), present only on the desktop; the fixture
  has a stand-in whose state the pictures choose.
- `packages/ui/src/bots/NotificationsRow.tsx`: the bot's row, quiet hours' row
  (`QuietHoursRow`, in `Settings.tsx`'s Conversation pane) and a task's own row
  (`TaskNotificationsRow`, in `WorkPanel.tsx`'s Details). `Shell.tsx` reports the bot on screen and
  opens a chosen task as its session (`shownConversation` in `selection.ts`); `Conversation.tsx` brings its card into view.
- A system notification cannot be pictured in the fixture; the pictures show the bot's row on and
  with the system off, quiet hours off and on, and a task's row with each choice and not offered.
