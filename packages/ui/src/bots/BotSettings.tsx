// A bot's settings, in the Work pane's Settings tab (bots.md sections 8 to
// 11): what it runs on, model and effort, and the Account page: the account,
// its kind and state, and changing it.

import {
  accountWord,
  type AccountsState,
  type Bot,
  type ConnectionState,
  type HostInfo,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useBridge } from "../bridge.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { BackIcon, ClockIcon } from "../icons.tsx";
import { AccountChoices } from "./AccountChoices.tsx";
import { settleBotSettingsRequest, settlement, useBotSettingsRequest } from "./settings-request.ts";
import { ModelAllowedLine } from "./ModelAllowedLine.tsx";
import { BotFastMode } from "./FastModeSwitch.tsx";
import { BotAskFirst } from "./AskFirstSwitch.tsx";
import { RunsOnSheet, SubscriptionRow } from "./RunsOnSubscription.tsx";
import { ModelPair, rowFor, useModelList } from "./ModelPair.tsx";
import { copyOffer, copyUnavailable } from "./copy-words.ts";
import { ManageGroup } from "./DeleteBot.tsx";
import { connectionKey, RunsOnPage, RunsOnRow, usePlacement } from "../machines/RunsOn.tsx";
import { DesktopState, type DesktopKept } from "../machines/DesktopState.tsx";
import { BotMemory, MemoryRow } from "../memory/BotMemory.tsx";
import { BotInstructions, InstructionsRow } from "./Instructions.tsx";
import { StartTasksRow } from "./StartTasks.tsx";
import { NotificationsRow } from "./NotificationsRow.tsx";
import { NameChanges } from "./NameLine.tsx";
import { JobRow } from "./JobRow.tsx";
import { Note, StateDot, useGranted } from "./parts.tsx";
import {
  accountInSentence,
  accountName,
  effortFor,
  firstModel,
  kindWord,
  levelWord,
  providerName,
  stateWord,
} from "./words.ts";
import { engineMachine } from "../format.ts";

type View = "main" | "account" | "change" | "runs" | "memory" | "instructions";

export function BotSettings({
  bot,
  accounts,
  bots,
  tasks,
  transcripts,
  connection,
  info,
  visible,
  announce,
  usagePage = null,
  extraGroups = null,
  onDeleteBot = null,
  onDuplicateBot = null,
  onExportBot = null,
}: {
  bot: Bot;
  accounts: AccountsState;
  bots: readonly Bot[];
  tasks: readonly Task[];
  transcripts: Record<string, Transcript>;
  connection: ConnectionState;
  info: HostInfo;
  visible: boolean;
  announce: (text: string) => void;
  /** A page that replaces the tab's content while it is open (the Usage page). */
  usagePage?: ReactNode;
  /** Groups after the Model group on the tab's first page (Usage). */
  extraGroups?: ReactNode;
  /** Opens Delete bot… for this bot; absent where the host offers no delete. */
  onDeleteBot?: (() => void) | null;
  /** Opens Duplicate <Bot> for this bot; absent where the host offers no copy. */
  onDuplicateBot?: (() => void) | null;
  /** Opens Export <Bot> for this bot. */
  onExportBot?: (() => void) | null;
  /** Unused: the Connect page it opened from was the gateway's. */
  onMessage?: (() => void) | null;
}) {
  const bridge = useBridge();
  const [view, setView] = useState<View>("main");
  const [pick, setPick] = useState<string | null>(null);
  const [pickModel, setPickModel] = useState<string | null>(null);
  const [pickEffort, setPickEffort] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [effortNote, setEffortNote] = useState<string | null>(null);
  // The sheet that moves the bot to another subscription.
  const [moving, setMoving] = useState(false);
  // The page's clock: an account's state ages while the page stays open, and with every change of
  // the connection.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const frame = requestAnimationFrame(() => setNow(Date.now()));
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      cancelAnimationFrame(frame);
      clearInterval(timer);
    };
  }, [connection.status, connection.connectedAt]);
  const rootRef = useRef<HTMLDivElement>(null);
  // A gateway's grant of admin, for the held "Where <Bot> runs" page alone.
  const granted = useGranted(connection);
  const admin = connection.canAdmin;
  // Where a bot runs is a gateway's machines (held while e2e/machines.spec.ts drives "Where Otto
  // runs" on a gateway): the engine runs every bot on its own computer.
  const engine = connection.engine === true;
  const computer = connection.computer ?? "this computer";
  const binding = accounts.bindings.find((each) => each.botId === bot.id) ?? null;
  // The bot's model, and Change account's provider: each read when opened and held by this
  // screen only.
  const mainProvider = binding?.provider ?? null;
  const changeChosen = pick ?? binding?.account ?? null;
  const changeProvider = accounts.accounts.find((a) => a.id === changeChosen)?.provider ?? null;
  // Each pair counts as shown only while its page is on screen: Settings is the tab in view, and
  // Usage isn't standing in for the page.
  const onScreen = visible && usagePage === null;
  const mainModels = useModelList(mainProvider ?? "", connection, onScreen && view === "main");
  const changeModels = useModelList(
    changeProvider ?? "",
    connection,
    onScreen && view === "change",
  );
  const account = binding?.account
    ? (accounts.accounts.find((a) => a.id === binding.account) ?? null)
    : null;
  const word = binding ? accountWord(binding) : null;
  const name = bot.name;
  const nameChangesKey = JSON.stringify([connection.gatewayId, connection.target, bot.id]);
  // Where the bot runs (controls.md section 14): read while the tab shows its first page or that page.
  const placement = usePlacement(
    bot.id,
    connection,
    !engine && visible && (view === "main" || view === "runs"),
  );
  const nameOf = (id: string) => bots.find((each) => each.id === id)?.name ?? id;
  // The gateway desktop's failed prepare, kept while these settings live for this bot on this
  // connection, and each opening of the page where it shows.
  const desktopFor = `${bot.id}\n${connectionKey(connection)}`;
  const [desktopKept, setDesktopKept] = useState<{ key: string; kept: DesktopKept }>({
    key: desktopFor,
    kept: null,
  });
  const keptNow = desktopKept.key === desktopFor ? desktopKept.kept : null;
  const runsOpen = visible && view === "runs";
  const [runsShowing, setRunsShowing] = useState(0);

  // The tab reads the accounts when it is first shown, and again, once, for a bot the
  // last read did not have (one another client made since).
  const shown = visible;
  const unread = accounts.status === "ready" && !accounts.bindings.some((b) => b.botId === bot.id);
  useEffect(() => {
    if (shown && (accounts.status === "idle" || unread))
      void bridge.send({ type: "refreshAccounts" }).catch(() => {});
  }, [shown, accounts.status, unread, bot.id, bridge]);

  // Another bot: back to the tab's first page.
  const [forBot, setForBot] = useState(bot.id);
  if (forBot !== bot.id) {
    setForBot(bot.id);
    setView("main");
    setPick(null);
    // Another bot's save may still be out: its error and its wait are that bot's, not this one's.
    setError(null);
    setSaving(false);
  }

  // Every connect clears the connection's id until its identity read answers, the reconnect that
  // brings an access grant too. The memory page stays through that; only another one replaces it.
  const [memoryGateway, setMemoryGateway] = useState(connection.gatewayId);
  if (connection.gatewayId !== null && connection.gatewayId !== memoryGateway)
    setMemoryGateway(connection.gatewayId);

  // The page is reused for every bot (#721): focus asked for one bot never lands on the next one's.
  const drawnBot = useRef(bot.id);
  useLayoutEffect(() => {
    drawnBot.current = bot.id;
  });
  // A save answers only while it is the latest one on the bot that sent it: one sent before a
  // switch away and back would otherwise end the wait, show its error, or move the page of the
  // save after it.
  const saveAttempt = useRef<object | null>(null);
  useLayoutEffect(() => {
    saveAttempt.current = null;
  }, [bot.id]);
  const focusIn = useCallback((selector: string) => {
    const forBot = drawnBot.current;
    requestAnimationFrame(() => {
      if (drawnBot.current === forBot)
        rootRef.current?.querySelector<HTMLElement>(selector)?.focus();
    });
  }, []);
  // A request's control pressed as a person would press it, in view first: what it opens (a
  // field, a menu, a page) opens there.
  const pressIn = useCallback((selector: string) => {
    const forBot = drawnBot.current;
    requestAnimationFrame(() => {
      if (drawnBot.current !== forBot) return;
      const control = rootRef.current?.querySelector<HTMLElement>(selector);
      if (!control) return;
      control.scrollIntoView?.({ block: "nearest" });
      control.focus();
      control.click();
    });
  }, []);
  // Where the accounts Change account offers were read (`AccountsState.readOn`): its choices come
  // from that read and go with its stamp. After a reconnect the accounts stay until read again, and
  // the identity that answered can be known first. When they are read on another connection, a
  // choice made from the earlier read is let go, and the new read's stamp goes with the next one.
  const [choicesRead, setChoicesRead] = useState(() => accounts.readOn ?? shownStamp(connection));
  const readKey = accounts.readOn
    ? `${accounts.readOn.gatewayId}\n${accounts.readOn.target}\n${accounts.readOn.connectedAt}`
    : null;
  const [choicesFrom, setChoicesFrom] = useState(readKey);
  if (choicesFrom !== readKey) {
    setChoicesFrom(readKey);
    setPick(null);
    setPickModel(null);
    setPickEffort(null);
    setChoicesRead(accounts.readOn ?? shownStamp(connection));
  }
  const go = (next: View, focus: string = "[data-bs-focus]", pick: string | null = null) => {
    // From an answer, `bot` is the bot it was asked for (#781): once another is drawn, its page stays.
    if (drawnBot.current !== bot.id) return;
    setView(next);
    setError(null);
    if (next === "change" && view !== "change")
      setChoicesRead(accounts.readOn ?? shownStamp(connection));
    setPick(pick);
    setPickModel(null);
    setPickEffort(null);
    focusIn(focus);
  };

  // "Change model" or "Change account" under a message the bot couldn't run (#663), or "Set what
  // it's for" (#1444): the model menu or the job's field on the first page, or the Account page,
  // shown once. "Connect an account" was the gateway's sign-in: the Account page stands for it.
  const request = useBotSettingsRequest();
  const [requestShown, setRequestShown] = useState(0);
  // Another bot: a request still open for the bot left is applied again when its page is back.
  const [requestBot, setRequestBot] = useState(bot.id);
  if (requestBot !== bot.id) {
    setRequestBot(bot.id);
    setRequestShown(0);
  }
  if (request && request.seq !== requestShown && request.botId === bot.id) {
    setRequestShown(request.seq);
    setView(request.part === "model" || request.part === "job" ? "main" : "account");
    setError(null);
    setPick(null);
  }
  // Settled once its own bot's page is drawn (`settlement`): while the accounts are still read
  // there is none yet, and another bot's page never settles it.
  useEffect(() => {
    if (!request || request.seq !== requestShown) return;
    const root = rootRef.current;
    const done = settlement(request, bot.id, (selector) => {
      const found = root?.querySelector<HTMLElement>(selector);
      return !found ? null : found.matches(":disabled") ? "disabled" : "usable";
    });
    if (!done) return;
    settleBotSettingsRequest(request);
    if (done.focus) (done.press ? pressIn : focusIn)(done.focus);
  });
  // What settles a request can be drawn by a part of the page on its own (the job's row, once its
  // read comes back), with no render of this page after it: while a request waits here, a change
  // in the page draws it again, so it is checked again (#1647).
  const [, setRedrawn] = useState(0);
  const waiting = request !== null && request.seq === requestShown && request.botId === bot.id;
  useEffect(() => {
    const root = rootRef.current;
    if (!waiting || !root || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => setRedrawn((n) => n + 1));
    observer.observe(root, { subtree: true, childList: true, attributes: true });
    return () => observer.disconnect();
  }, [waiting, view]);

  if (usagePage)
    return (
      <div ref={rootRef} className="b-tab" data-testid="bot-settings">
        {usagePage}
      </div>
    );
  // --- Where the bot runs (controls.md section 14): its own read, whatever the accounts do --
  if (view === "runs") {
    return (
      <div ref={rootRef}>
        <RunsOnPage
          // Another bot, connection or access: the old page and any form on it go.
          key={`${bot.id}\n${connectionKey(connection)}`}
          botId={bot.id}
          botName={name}
          read={placement.read}
          reload={placement.reload}
          begin={placement.begin}
          beginWorkspace={placement.beginWorkspace}
          commandsCurrent={placement.commandsCurrent}
          nameOf={nameOf}
          connection={connection}
          info={info}
          // The grant is detected here, where a reconnect's new scopes and connect time don't
          // remount the detector, not inside the page that this key does remount.
          granted={granted}
          announce={announce}
          onBack={() => go("main", "[data-bs='runs-on']")}
          desktop={
            <DesktopState
              bridge={bridge}
              botId={bot.id}
              online={runsOpen && connection.status === "connected"}
              showing={runsShowing}
              kept={keptNow}
              onKeep={(next) =>
                setDesktopKept((before) => ({
                  key: desktopFor,
                  kept: next(before.key === desktopFor ? before.kept : null),
                }))
              }
            />
          }
        />
      </div>
    );
  }

  if (view === "instructions") {
    return (
      <div ref={rootRef} className="b-tab" data-testid="bot-settings">
        <BotInstructions
          // Another bot or connection: another page, and no answer of this one's lands on it.
          key={`${bot.id}\n${connection.gatewayId ?? ""}\n${connection.target}`}
          botId={bot.id}
          name={name}
          connection={connection}
          info={info}
          visible={visible}
          announce={announce}
          onBack={() => go("main", "[data-bs='instructions']")}
        />
      </div>
    );
  }

  const instructionsRow = (
    <InstructionsRow
      botId={bot.id}
      connection={connection}
      visible={visible && view === "main"}
      onOpen={() => go("instructions")}
    />
  );

  if (view === "memory") {
    return (
      <div ref={rootRef} className="b-tab" data-testid="bot-settings">
        <BotMemory
          key={`${bot.id}\n${connection.gatewayUrl ?? ""}\n${connection.deviceId ?? ""}\n${memoryGateway ?? ""}\n${connection.target}`}
          botId={bot.id}
          visible={visible}
          name={name}
          connection={connection}
          info={info}
          announce={announce}
          onBack={() => go("main", "[data-bs='memory']")}
        />
      </div>
    );
  }

  // Where a bot runs is the gateway's machines: the engine runs every bot on its own computer.
  const runsOnRow = !engine && (
    <RunsOnRow
      botName={name}
      read={placement.read}
      nameOf={nameOf}
      onOpen={() => {
        // The page reads the gateway each time it opens.
        placement.reload();
        setRunsShowing((n) => n + 1);
        go("runs");
      }}
    />
  );
  const manage = (
    <ManageGroup
      bot={bot}
      onDelete={onDeleteBot}
      onDuplicate={onDuplicateBot}
      onExport={onExportBot}
      duplicateReason={copyUnavailable(
        name,
        copyOffer(connection, info),
        engineMachine(connection),
      )}
    />
  );

  // The engine keeps no account binding to wait for: until the bot's is read, its other rows.
  if (!binding) {
    return (
      <div ref={rootRef} className="b-tab" data-testid="bot-settings">
        {instructionsRow}
        <MemoryRow onOpen={() => go("memory")} />
        <NotificationsRow botId={bot.id} name={name} announce={announce} />
        <StartTasksRow botId={bot.id} transcripts={transcripts} />
        {extraGroups}
        {runsOnRow}
        <NameChanges key={nameChangesKey} bot={bot} announce={announce} />
        {manage}
      </div>
    );
  }

  const provider = binding.provider;
  const sub = (title: string, from: string) => (
    <div className="b-subhead">
      <button
        type="button"
        className="icon-button"
        data-variant="quiet"
        aria-label="Back to settings"
        onClick={() => go("main", from)}
      >
        <BackIcon />
      </button>
      {/* "Connect an account" lands here, on its heading. */}
      <h3 tabIndex={-1} data-bs-focus="" data-bs-connect="">
        {title}
      </h3>
    </div>
  );

  // --- The tab's first page --------------------------------------------------------------
  if (view === "main") {
    const model = binding.model;
    // Where the page shown was read: a restored copy has the same bot ids.
    const shownOn = accounts.readOn ?? shownStamp(connection);
    const saveModel = async (nextModel: string, nextEffort: string | null) => {
      setError(null);
      try {
        await bridge.invoke({
          type: "setBotModel",
          botId: bot.id,
          model: nextModel,
          effort: nextEffort,
          stamp: await screenStamp(bridge, shownOn),
        });
        announce(nextModel !== model ? "Model saved" : "Effort saved");
      } catch (failure) {
        setError(
          `Couldn't save the model: ${failure instanceof Error ? failure.message : String(failure)}`,
        );
      }
    };
    // The effort alone, for the model this menu was drawn for: the host writes nothing if the
    // bot's model has moved since (#799).
    const saveEffort = async (drawn: { provider: string; model: string }, nextEffort: string) => {
      setError(null);
      try {
        await bridge.invoke({
          type: "setBotEffort",
          botId: bot.id,
          ...drawn,
          effort: nextEffort,
          stamp: await screenStamp(bridge, shownOn),
        });
        announce("Effort saved");
      } catch (failure) {
        setError(
          `Couldn't save the effort: ${failure instanceof Error ? failure.message : String(failure)}`,
        );
      }
    };
    const row = rowFor(accounts, provider, model);
    return (
      <div ref={rootRef} className="b-tab" data-testid="bot-settings">
        {instructionsRow}
        <JobRow
          bot={bot}
          connection={connection}
          info={info}
          visible={onScreen}
          announce={announce}
        />
        <h3 className="b-tabgroup">Model</h3>
        {/* What it runs on and what is left there; pressing it moves the bot. A request for the
            model menu (`settlement`) waits for this group to be drawn. */}
        <dl className="facts" data-bs="account">
          <SubscriptionRow
            account={account}
            bindings={accounts.bindings}
            siblings={accounts.accounts}
            onOpen={() => setMoving(true)}
          />
        </dl>
        {moving && (
          <RunsOnSheet
            botId={bot.id}
            botName={name}
            binding={binding}
            accounts={accounts}
            connection={connection}
            admin={admin}
            announce={announce}
            onClose={() => setMoving(false)}
          />
        )}
        {provider && model && (
          <>
            <div style={{ marginTop: 8 }}>
              <ModelPair
                accounts={accounts}
                provider={provider}
                announce={announce}
                model={model}
                list={mainModels}
                effort={effortFor(row, binding.effort)}
                disabled={!admin}
                onModel={(next, row) => {
                  const levels = row?.levels ?? [];
                  const was = binding.effort;
                  const effort = effortFor(row, was);
                  if (was && levels.length > 0 && !levels.includes(was) && effort) {
                    // A model goes by its name (rule 18).
                    const named = row?.name || next;
                    setEffortNote(
                      `Effort is now ${levelWord(effort)}: ${named} doesn't offer ${levelWord(was)}.`,
                    );
                    setTimeout(() => setEffortNote(null), 4000);
                  }
                  void saveModel(next, effort);
                }}
                onEffort={(effort) => void saveEffort({ provider, model }, effort)}
              />
            </div>
            {(error ?? effortNote) && (
              <p className="b-hint" id="b-model-line">
                {error ?? effortNote}
              </p>
            )}
          </>
        )}
        {/* Only a model whose list says it can run fast shows the switch. */}
        {row?.supportsFast === true && (
          <BotFastMode
            binding={binding}
            gatewayDefault={null}
            admin={admin}
            model={row.name || model || ""}
            save={async (on) => {
              await bridge.invoke({
                type: "setBotFastMode",
                botId: bot.id,
                on,
                stamp: await screenStamp(bridge, shownOn),
              });
              announce(on ? "Fast mode on" : "Fast mode off");
            }}
          />
        )}
        <BotAskFirst
          name={name}
          permissions={bot.permissions}
          admin={admin}
          save={async (permissions) => {
            await bridge.invoke({
              type: "setBotPermissions",
              botId: bot.id,
              permissions,
              stamp: await screenStamp(bridge, shownOn),
            });
            announce(permissions === "ask" ? "Ask before changes on" : "Ask before changes off");
          }}
        />
        {/* The model and the list that limits it (#799): what was added, or why tasks can't start. */}
        <ModelAllowedLine botId={bot.id} botName={name} />
        <MemoryRow onOpen={() => go("memory")} />
        <NotificationsRow botId={bot.id} name={name} announce={announce} />
        <StartTasksRow botId={bot.id} transcripts={transcripts} />
        {extraGroups}
        {runsOnRow}
        <NameChanges key={nameChangesKey} bot={bot} announce={announce} />
        {manage}
      </div>
    );
  }

  // --- Change account ----------------------------------------------------------------------
  if (view === "change") {
    const list = accounts.accounts;
    const current = binding.account;
    const chosen = pick ?? current;
    const target = accounts.accounts.find((a) => a.id === chosen) ?? null;
    const targetProvider = target?.provider ?? null;
    const changed = chosen !== current && chosen !== null;
    // Another account of the same provider keeps the model, one chosen through its menu included.
    // Another provider's never keeps or infers one: the person chooses one of its models.
    const sameProvider = targetProvider !== null && targetProvider === binding.provider;
    const needModel = changed && targetProvider !== null && !sameProvider;
    const model = needModel
      ? pickModel
      : (binding.model ?? (targetProvider ? firstModel(accounts, targetProvider) : null));
    const effort =
      targetProvider && model
        ? effortFor(rowFor(accounts, targetProvider, model), pickEffort ?? binding.effort)
        : null;
    const running = tasks.some((task) =>
      transcripts[task.key]?.runs.some((run) => run.state === "running" || run.state === "waiting"),
    );
    // Only a choice in the list as it stands now: an account the last read lost cannot be saved.
    const listedNow = accounts.status === "ready" && list.some((each) => each.id === chosen);
    const ready = changed && listedNow && targetProvider !== null && model !== null;
    const save = async () => {
      if (!ready || !targetProvider || !model) return;
      const attempt = {};
      saveAttempt.current = attempt;
      setSaving(true);
      setError(null);
      try {
        await bridge.invoke({
          type: "changeBotAccount",
          botId: bot.id,
          account: chosen,
          provider: targetProvider,
          model,
          effort,
          stamp: await screenStamp(bridge, choicesRead),
        });
        announce(`${name} now runs on ${target ? accountInSentence(target, accounts) : chosen}`);
        if (saveAttempt.current === attempt) go("account");
      } catch (failure) {
        if (saveAttempt.current === attempt)
          setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        if (saveAttempt.current === attempt) setSaving(false);
      }
    };
    const was = account;
    return (
      <div ref={rootRef} className="b-tab" data-testid="bot-settings">
        <div className="b-subhead">
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-label="Back to account"
            onClick={() => go("account", "[data-bs='change']")}
          >
            <BackIcon />
          </button>
          <h3 tabIndex={-1} data-bs-focus="">
            Change account
          </h3>
        </div>
        <p className="b-lead" style={{ textAlign: "left" }}>
          Choose the account {name} runs on.
        </p>
        <AccountChoices
          label={`Accounts for ${name}`}
          list={list}
          accounts={accounts}
          bots={bots}
          chosen={chosen}
          onChoose={(value) => {
            setPick(value);
            setPickModel(null);
            setPickEffort(null);
          }}
          disabled={!admin}
          gatewayLine=""
          now={now}
          keptToo
          engine={{ computer }}
        />
        {needModel && targetProvider && (
          <>
            <h4 className="b-group">Model</h4>
            <ModelPair
              accounts={accounts}
              provider={targetProvider}
              announce={announce}
              model={pickModel}
              list={changeModels}
              effort={effort}
              disabled={!admin}
              placeholder="Choose"
              onModel={(next, row) => {
                setPickModel(next);
                setPickEffort(effortFor(row, binding.effort));
              }}
              onEffort={setPickEffort}
            />
            <p className="b-hint">
              Choose one of {providerName(targetProvider)}'s models for {name}.
            </p>
          </>
        )}
        {changed && running && (
          <Note icon={<ClockIcon />}>
            <p>
              {`A run in progress finishes on ${was ? accountInSentence(was, accounts) : "its account"}. The next run uses ${target ? accountInSentence(target, accounts) : chosen}.`}
            </p>
          </Note>
        )}
        {error && (
          <p className="b-field-error" role="alert">
            {error}
          </p>
        )}
        <div className="b-actions" style={{ marginTop: 16 }}>
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-size="sm"
            disabled={!ready || saving || !admin}
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            className="button"
            data-variant="quiet"
            data-size="sm"
            onClick={() => go("account", "[data-bs='change']")}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  // --- The Account page --------------------------------------------------------------------
  const changeButton = (label: string, primary: boolean) =>
    admin && (
      <div className="b-actions" style={{ marginTop: 14 }} key="change">
        <button
          type="button"
          className="button"
          data-variant={primary ? "primary" : undefined}
          data-size="sm"
          data-bs="change"
          onClick={() => go("change")}
        >
          {label}
        </button>
      </div>
    );
  let page: ReactNode = null;
  if (word === "no-account")
    page = (
      <>
        <Note tone="warn">
          <p>
            <b>No account.</b> {name}'s account was disconnected. Clawtrate won't start {name} until
            you choose one.
          </p>
        </Note>
        {changeButton("Choose an account", true)}
      </>
    );
  else if (account) {
    const { tone, word: state } = stateWord(account, now, computer);
    page = (
      <>
        <dl className="facts">
          <div>
            <dt>Account</dt>
            <dd className="b-wrap-value">{accountName(account, accounts)}</dd>
          </div>
          <div>
            <dt>Kind</dt>
            <dd>{kindWord(account)}</dd>
          </div>
          <div>
            <dt>State</dt>
            <dd>
              <StateDot tone={tone ?? "ok"} word={state} />
            </dd>
          </div>
        </dl>
        {account.detail && <p className="b-hint">{account.detail}</p>}
        {changeButton("Change account", false)}
      </>
    );
  }

  return (
    <div ref={rootRef} className="b-tab" data-testid="bot-settings" data-word={word ?? undefined}>
      {sub("Account", "[data-bs='subscription']")}
      {page}
      {error && (
        <p className="b-field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
