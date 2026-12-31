// Settings › Providers on the engine: the list (`settings/ProvidersPage.tsx`), and one
// subscription's page, where new bots are started on it and a named one is renamed and removed, its
// bots moved in the same write. One whose folder moved or changed says so, amber, in its row and on
// top of its page, and the owner confirms it there. An agent's own that is signed out has Sign in,
// which is first run's, on that agent's row. With none, first run's page is a press away. At the
// page's title, Add account opens a page that adds a named one of Claude Code or Codex, in a new
// folder the engine makes, offered only where the engine can start that agent's sign-in.

import { helloStamp } from "@clawtrate/core";
import type {
  AccountsState,
  Bot,
  ConnectionState,
  EngineAgent,
  EngineAgentKind,
  FolderRemoval,
  GatewayAccount,
} from "@clawtrate/core";
import { sameStamp } from "@clawtrate/core";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { composing } from "../held-keys.ts";
import { runsComputer } from "../access.ts";
import { AgentLogo } from "../AgentLogo.tsx";
import { engineAgentLogo } from "../agent-logos.ts";
import { BACKGROUND_WORDS, notYetOf } from "../background-engine.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CheckIcon, ChevronIcon, PlusIcon, TrendIcon } from "../icons.tsx";
import { requestAgentsPage } from "../setup/agents-page.ts";
import { SubscriptionSignIn } from "../setup/FirstRun.tsx";
import { FIRST_RUN_WORDS, toSetUp } from "../setup/first-run-words.ts";
import { keepSheet, keptSheet, sheetKey } from "../kept-sheets.ts";
import { screenStamp, shownStamp, type ShownStamp } from "../stamp.ts";
import type { SectionView } from "./AccountsSection.tsx";
import { Confirm } from "./Dialog.tsx";
import { PROVIDERS_NAME, USAGE_NAME } from "../settings-meta.ts";
import { cantStart, ENGINE_AGENT_NAMES } from "./words.ts";
import { useUsedUpClock } from "./used-up-clock.ts";
import { FreeModelChoice, PROVIDERS_WORDS, ProvidersList } from "../settings/ProvidersPage.tsx";
import {
  BackTo,
  PAGE_TITLE,
  SettingsCard,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
} from "../settings/parts.tsx";
import {
  addRefusedWords,
  botNames,
  botsOn,
  endsTriesLine,
  isAgentsOwn,
  jobsThere,
  movesTo,
  nameProblem,
  planWord,
  RUNS_ON_WORDS as W,
  servicePlan,
  signedOut,
  subscriptionGroups,
  providerName,
  usedUpLine,
} from "./runs-on-words.ts";
import { readWhen } from "../usage/words.ts";

export function useProvidersSection({
  accounts,
  bots,
  connection,
  announce,
  toNav,
  shown: open,
  initialShown = null,
  asked = null,
  onAskedBack,
  onClose,
  onUsage,
}: {
  accounts: AccountsState;
  bots: readonly Bot[];
  connection: ConnectionState;
  announce: (text: string) => void;
  toNav: ReactNode;
  /** The section is on screen: once it isn't, its page and its edit box close. */
  shown: boolean;
  /** The subscription whose page it opens on, when opened from elsewhere. */
  initialShown?: string | null;
  /** Another section opened a subscription's page: that page, whose way back is `onAskedBack`. */
  asked?: { account: string } | null;
  onAskedBack?: () => void;
  /** Closes Settings, for first run's page. */
  onClose: () => void;
  /** Opens Usage: all of it from the list, one subscription's from its page. */
  onUsage?: (account?: string) => void;
}): SectionView {
  const bridge = useBridge();
  const now = useUsedUpClock(accounts.accounts);
  // Each time Providers is shown on the engine, each added subscription is looked at on its own
  // folder, so its row says its own sign-in. Only New bot asks for those looks too. Once for each
  // opening: asked when the connection is there, and only then counted, so an opening that began
  // while it was away asks once it is back; whatever the connection does after, nothing more.
  const looked = useRef(false);
  useEffect(() => {
    if (!open) {
      looked.current = false;
      return;
    }
    if (looked.current || connection.engine !== true || connection.status !== "connected") return;
    looked.current = true;
    void bridge.send({ type: "refreshAccounts", named: true }).catch(() => {});
  }, [open, connection.engine, connection.status, bridge]);
  // The engine's agent rows: first run's page opens only at an agent the record has a row for.
  const { engineAgents, usage, botHomes, tasksByBot } = useClawtrateState();
  const [shown, setShown] = useState<string | null>(initialShown);
  // The ask this page was last opened for, once; its way back holds until the page is left.
  const [answered, setAnswered] = useState<typeof asked>(null);
  const [returns, setReturns] = useState(false);
  if (open && asked !== answered) {
    setAnswered(asked);
    setReturns(asked !== null);
    if (asked !== null) setShown(asked.account);
  }
  // A name belongs to the computer it was typed for, even if the list changes under it.
  const readOn = accounts.readOn ?? shownStamp(connection);
  const here = sameStamp(readOn, connection);
  const [form, setForm] = useState<NameForm | null>(null);
  const adding = form && "agent" in form ? form : null;
  const editing = form && "account" in form ? form : null;
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<NameForm | null>(null);
  const [saving, setBusy] = useState(false);
  const busy = saving || pending !== null;
  if (form && (!samePlace(form.on, connection) || (editing && editing.account !== shown))) {
    setForm(null);
    setError(null);
  }
  function change(next: NameForm) {
    const original = "agent" in next ? "" : next.was;
    keepSheet(next.key, next.name === original ? null : next);
    setForm(next);
  }
  function openName(blank: NameDraft) {
    if (!here || readOn.gatewayId === null) return;
    const key = sheetKey(
      readOn.gatewayId,
      null,
      "subscription-name",
      "agent" in blank ? "" : blank.account,
    );
    change({ ...(keptSheet<NameDraft>(key) ?? blank), key, on: readOn });
  }
  function discard(draft: NameForm) {
    if (keptSheet(draft.key) === draft) keepSheet(draft.key, null);
  }
  const [asking, setAsking] = useState(false);
  // What became of a removed subscription's folder, said on the list whatever it was, with the
  // engine it was removed from and that machine's name then: shown only while that engine is.
  const [removal, setRemoval] = useState<Removal | null>(null);
  // Each removal pressed, counted: an answer acts only while its removal is the newest one.
  const removals = useRef(0);
  // The subscriptions whose folder is being confirmed: each Confirm is off until its own answer.
  const [confirming, setConfirming] = useState<ReadonlySet<string>>(new Set());
  // Each Confirm's refusal, by subscription: shown only on its own page, while its folder still
  // needs confirming.
  const [refused, setRefused] = useState<Readonly<Record<string, string>>>({});
  const stale = Object.keys(refused).filter(
    (id) => !accounts.accounts.some((each) => each.id === id && each.homeChanged),
  );
  if (stale.length > 0)
    setRefused((was) =>
      Object.fromEntries(Object.entries(was).filter(([id]) => !stale.includes(id))),
    );
  // The page shown now, for an answer that comes after the person moved on.
  const shownNow = useRef(shown);
  const formNow = useRef(form);
  // Whether Providers is the section on screen now, and Settings still open: false once it isn't.
  const openNow = useRef(open);
  const stillEditing = (draft: NameForm) =>
    openNow.current &&
    formNow.current === draft &&
    sameStamp(draft.on, bridge.getState().connection);
  useLayoutEffect(() => {
    shownNow.current = shown;
    formNow.current = form;
    openNow.current = open;
  });
  useLayoutEffect(
    () => () => {
      openNow.current = false;
    },
    [],
  );
  // Another engine connected: a removal sent to the one before, said or still waiting for its
  // answer, ends here, and holds nothing on this one.
  const placeSeen = useRef<Place>(connection);
  useEffect(() => {
    if (samePlace(placeSeen.current, connection)) return;
    placeSeen.current = connection;
    removals.current += 1;
    setPending(null);
    setBusy(false);
    setRemoval(null);
  }, [connection]);
  // The subscriptions are the engine's computer's: a person kept from it has none of the controls.
  const runs = runsComputer(connection);
  const admin = connection.canManage && runs;
  // Only the owner's own app says a folder is still theirs.
  const owner = connection.scopes.includes("owner");
  // Another section shown: back to the list, with nothing being edited or asked.
  if (!open && (shown !== null || adding !== null || editing || asking || removal !== null)) {
    setShown(null);
    setForm(null);
    setAsking(false);
    setError(null);
    setRemoval(null);
  }

  // No longer for this person: what was open for it closes, as its Cancel does, and the keyboard,
  // left nowhere, goes to the page's heading.
  const [closed, setClosed] = useState(0);
  if (!runs && (adding !== null || editing || asking)) {
    setForm(null);
    setAsking(false);
    setClosed(closed + 1);
  }
  useEffect(() => {
    if (closed > 0) requestAnimationFrame(focusLost);
  }, [closed]);

  // Opening a page puts focus on its heading; back to the list, on the row that opened it.
  const go = (next: string | null) => {
    const opener =
      next === null && shown !== null
        ? `[data-account="${CSS.escape(shown)}"]`
        : next === null && adding !== null
          ? '[data-page="add-subscription"]'
          : null;
    flushSync(() => {
      setShown(next);
      setReturns(false);
      if (form) discard(form);
      setForm(null);
      setAsking(false);
      setError(null);
    });
    (
      (opener ? document.querySelector<HTMLElement>(opener) : null) ??
      document.querySelector<HTMLElement>("#b-section-title")
    )?.focus();
  };

  // A removal's answer, while the removed subscription's page is still the one chosen: back to the
  // list. Focus moves only when it was left nowhere, as when the confirmation went with the page;
  // wherever the person has put it since, it stays.
  const leaveRemoved = () => {
    setShown(null);
    setReturns(false);
    setForm(null);
    setAsking(false);
    setError(null);
    requestAnimationFrame(focusLost);
  };

  const failed = (failure: unknown) => {
    const message = failure instanceof Error ? failure.message : String(failure);
    setError(message);
    announce(message);
  };
  // One press, one write; refused, that subscription's page says why in its grey line, opened on
  // it when the list is still what's shown.
  const confirmHome = async (account: GatewayAccount) => {
    const { id } = account;
    setConfirming((was) => new Set(was).add(id));
    setRefused(({ [id]: _, ...rest }) => rest);
    try {
      await bridge.invoke({
        type: "confirmAccountHome",
        profileId: id,
        stamp: helloStamp(connection),
      });
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      setRefused((was) => ({ ...was, [id]: message }));
      announce(message);
      if (shownNow.current === null) go(id);
    } finally {
      setConfirming((was) => {
        const next = new Set(was);
        next.delete(id);
        return next;
      });
    }
  };
  const confirmButton = (account: GatewayAccount, describedBy?: string) =>
    owner && (
      <button
        type="button"
        className="button"
        data-bs="confirm-home"
        aria-describedby={describedBy}
        disabled={confirming.has(account.id)}
        onClick={() => void confirmHome(account)}
      >
        {W.confirm}
      </button>
    );

  // Signed back in as first run signs it in. The agent's own: its page, at that agent's row, over
  // the shell, where that page can open: on the engine, to a connection that may, with the agent's
  // row there. A named one: on its own page, where the engine can start its agent's sign-in.
  const agentRow = (account: GatewayAccount) =>
    (engineAgents ?? []).find((each) => each.agent === account.provider);
  const namedSignIn = (account: GatewayAccount) =>
    !isAgentsOwn(account) &&
    (account.ownSignIn === "not-signed-in" ||
      account.ownSignIn === "unchecked" ||
      account.ownSignIn === "unknown") &&
    agentRow(account)?.canSignIn === true;
  const canSignIn = (account: GatewayAccount) =>
    admin &&
    connection.engine === true &&
    !account.homeChanged &&
    (isAgentsOwn(account)
      ? signedOut(account) && agentRow(account) !== undefined
      : account.ownSignIn === "not-signed-in" && namedSignIn(account));
  const signInButton = (account: GatewayAccount, filled: boolean) =>
    canSignIn(account) && (
      <button
        type="button"
        className="button"
        data-variant={filled ? "primary" : undefined}
        data-bs="sign-in"
        onClick={() => {
          if (!isAgentsOwn(account)) return go(account.id);
          if (requestAgentsPage(account.provider as EngineAgentKind, "providers")) onClose();
        }}
      >
        {FIRST_RUN_WORDS.signIn}
      </button>
    );

  // The agents a named subscription can be added for: Claude Code and Codex, where the engine can
  // start that agent's sign-in on its computer, so a new one never ends at signed out with no way on.
  const addable = (engineAgents ?? []).filter(
    (each): each is EngineAgent & { agent: AddAgent } =>
      (each.agent === "claude" || each.agent === "codex") &&
      each.canSignIn &&
      each.state !== "not-found",
  );
  const canAdd = admin && connection.engine === true && addable.length > 0;
  if (adding !== null && admin && connection.engine === true) return addPage(adding);

  const computer = connection.computer ?? "this computer";
  const stuck = (agent: AddAgent) => cantStart(accounts.accounts, agent);
  const missing = (agent: AddAgent) =>
    stuck(agent) || engineAgents?.find((each) => each.agent === agent)?.state === "not-found";
  // An agent with its Set up, which opens first run's page at that agent.
  const setUpButton = (agent: EngineAgentKind) => (
    <button
      type="button"
      className="button"
      data-page="agents"
      data-agent={agent}
      aria-label={`${FIRST_RUN_WORDS.setUp} ${ENGINE_AGENT_NAMES[agent]}`}
      onClick={() => {
        if (requestAgentsPage(agent, "providers")) onClose();
      }}
    >
      {FIRST_RUN_WORDS.setUp}
    </button>
  );
  const setUpRow = (agent: AddAgent, line: string) => (
    <SettingsRow key={agent} agent={agent} title={ENGINE_AGENT_NAMES[agent]} line={line}>
      {setUpButton(agent)}
    </SettingsRow>
  );

  const account = shown === null ? undefined : accounts.accounts.find((each) => each.id === shown);
  if (account) return subscriptionPage(account);

  const rows = subscriptionGroups(accounts.accounts).flatMap((group) => group.accounts);
  // One filled button on the card: the first Sign in; any other is a grey pill.
  const firstSignIn = rows.find(canSignIn)?.id;
  const loading =
    rows.length === 0 && (accounts.status === "loading" || accounts.status === "idle");
  const body = (
    <div className="settings-cards settings-accounts">
      {removal && samePlace(removal.place, connection) && (
        <p className="b-hint" role="status" data-testid="removed-folder">
          {W.folderAfter[removal.folder.outcome](removal.machine)}
          {removal.folder.home !== undefined &&
            (removal.folder.outcome === "kept" || removal.folder.outcome === "given") && (
              <>
                {" "}
                <code>{removal.folder.home}</code>
              </>
            )}
        </p>
      )}
      {loading ? (
        <div aria-busy="true" aria-label="Loading" style={{ marginTop: 16 }}>
          <div className="skeleton" style={{ height: 58, width: "100%" }} />
          <div className="skeleton" style={{ height: 58, width: "100%" }} />
        </div>
      ) : rows.length > 0 ? (
        <ProvidersList
          rows={rows}
          accounts={accounts}
          bots={bots}
          connection={connection}
          now={now}
          announce={announce}
          onOpen={go}
          beside={(each) =>
            each.homeChanged
              ? confirmButton(each)
              : admin && isAgentsOwn(each) && each.status === "unchecked" && each.doesntStart
                ? // That page has the command that installs it again, and Get help.
                  setUpButton(each.provider as EngineAgentKind)
                : signInButton(each, each.id === firstSignIn)
          }
          onUsage={onUsage && (() => onUsage())}
          missing={
            // The agent's own row, which the list leaves out where its program isn't there.
            admin &&
            SET_UP_AGENTS.filter((agent) =>
              accounts.accounts.some(
                (each) =>
                  each.provider === agent && isAgentsOwn(each) && each.status === "not-found",
              ),
            ).map((agent) => setUpRow(agent, toSetUp(agent, computer, stuck(agent))))
          }
        />
      ) : // None at all: each agent with its Set up.
      admin ? (
        <SettingsPage>
          <SettingsGroup heading={PROVIDERS_WORDS.subscriptions}>
            <SettingsCard testId="no-subscriptions">
              {SET_UP_AGENTS.map((agent) =>
                setUpRow(
                  agent,
                  toSetUp(agent, missing(agent) ? computer : undefined, stuck(agent)),
                ),
              )}
            </SettingsCard>
          </SettingsGroup>
          <FreeModelChoice key={connection.target} announce={announce} />
        </SettingsPage>
      ) : (
        <p className="b-hint" data-testid="no-subscriptions">
          {W.noSubscriptions}
        </p>
      )}
    </div>
  );
  // Add account stands at the page's title, offered where the engine can start the sign-in.
  const add = canAdd && rows.length > 0 && (
    <button
      type="button"
      className="button providers-add"
      data-page="add-subscription"
      data-testid="add-subscription-button"
      disabled={!here}
      onClick={openAdd}
    >
      <PlusIcon />
      {PROVIDERS_WORDS.add}
    </button>
  );
  return { title: PROVIDERS_NAME, back: toNav, body, foot: null, actions: add || null };

  function openAdd() {
    setShown(null);
    setAsking(false);
    setError(null);
    // The page's Name box takes focus as it opens (autoFocus), as a page with a box to type in
    // does; its group carries the page's title, so a screen reader still says where it is.
    openName({ agent: addable[0]!.agent, name: "" });
  }

  /**
   * The page that adds a named subscription: the chosen program and its name. One
   * press, one write; the engine makes its folder. Added, its own page opens, where it is signed in.
   */
  function addPage(draft: NameForm & { agent: AddAgent }): SectionView {
    const { agent, name } = draft;
    // As its rename checks it: a name typed and then cleared says why Add is off.
    const max = accounts.accounts.find((each) => each.nameMax !== undefined)?.nameMax;
    const problem = name === "" ? null : nameProblem(name, max);
    // Losing a program while typing must never give the name to a different one.
    const available = addable.some((each) => each.agent === agent);
    const choices = available ? addable : [...addable, { agent }];
    const off =
      !available ||
      !sameStamp(draft.on, connection) ||
      busy ||
      name.trim() === "" ||
      problem !== null;
    const add = async () => {
      if (off) return;
      setPending(draft);
      setError(null);
      try {
        const stamp = await screenStamp(bridge, draft.on);
        const { profileId } = await bridge.invoke({
          type: "addSubscription",
          agent,
          name: name.trim(),
          stamp,
        });
        // Its page, while the person is still on this one; wherever they went since, they stay.
        discard(draft);
        if (stillEditing(draft)) go(profileId);
      } catch (failure) {
        if (!stillEditing(draft)) return;
        const said = failure instanceof Error ? failure.message : String(failure);
        const listed = accounts.accounts.flatMap((each) =>
          each.provider === agent && each.label ? [each.label] : [],
        );
        failed(addRefusedWords(said, ENGINE_AGENT_NAMES[agent]!, name, listed));
      } finally {
        setPending((current) => (current === draft ? null : current));
      }
    };
    const body = (
      <div
        className="settings-cards"
        data-testid="add-subscription"
        role="group"
        aria-labelledby="b-section-title"
      >
        <ul className="b-choices settings-card" role="radiogroup" aria-label="Agent">
          {choices.map((each) => {
            const logo = engineAgentLogo(each.agent);
            return (
              <li key={each.agent}>
                <button
                  type="button"
                  className="b-choice"
                  role="radio"
                  aria-checked={each.agent === agent}
                  data-agent={each.agent}
                  disabled={busy || (!available && each.agent === agent)}
                  onClick={() => {
                    change({ ...draft, agent: each.agent });
                    setError(null);
                  }}
                >
                  {logo && <AgentLogo logo={logo} className="b-agent-logo" />}
                  <span className="b-choice-text">
                    <span className="b-choice-title">
                      <span className="b-choice-name">{ENGINE_AGENT_NAMES[each.agent]}</span>
                    </span>
                    <span className="b-choice-sub">{servicePlan(each.agent)}</span>
                  </span>
                  <CheckIcon className="b-tick" />
                </button>
              </li>
            );
          })}
        </ul>
        <dl className="facts settings-card">
          <div className="b-row b-edit-row">
            <dt>{W.name}</dt>
            <dd className="b-edit">
              <input
                className="input"
                value={name}
                readOnly={pending === draft}
                maxLength={max}
                placeholder={W.namePlaceholder}
                aria-label={W.name}
                aria-invalid={problem || error ? true : undefined}
                data-refused={error ? "" : undefined}
                aria-describedby={problem ? "b-add-name-line b-add-line" : "b-add-line"}
                autoFocus
                onChange={(event) => {
                  change({ ...draft, name: event.target.value });
                  setError(null);
                }}
                onKeyDown={(event) => {
                  if (composing(event)) return;
                  if (event.key === "Enter") void add();
                }}
              />
            </dd>
            {problem && (
              <small className="b-edit-line" id="b-add-name-line">
                {problem}
              </small>
            )}
          </div>
        </dl>
        {!available ? (
          <p className="b-hint" data-tone="warn" id="b-add-line" role="status">
            {ENGINE_AGENT_NAMES[agent]} isn’t available right now.
          </p>
        ) : error ? (
          // Refused, in the grey line's place, until the name or the agent changes.
          <p className="b-hint" data-tone="danger" id="b-add-line" role="alert">
            {error}
          </p>
        ) : (
          <p className="b-hint" id="b-add-line">
            {W.addLine}
          </p>
        )}
        <div className="b-actions">
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-bs="add-subscription"
            disabled={off}
            onClick={() => void add()}
          >
            {W.addButton}
          </button>
        </div>
      </div>
    );
    return {
      title: W.add,
      back: <BackTo name={PROVIDERS_NAME} onClick={() => go(null)} />,
      body,
      foot: null,
    };
  }

  function subscriptionPage(account: GatewayAccount): SectionView {
    const named = !isAgentsOwn(account);
    const removable = named && admin;
    // The machine its folder is on: the one the bots run on.
    const where = connection.computer ?? "this computer";
    const plan = account.namesNoPaidPlan ? W.needsPaidPlan : planWord(account);
    // The list's own used-up line, judged on its clock: a run's View in Providers lands here.
    const usedUp = usedUpLine(account, now);
    const on = botsOn(account, accounts.bindings).map(
      (id) => bots.find((bot) => bot.id === id)?.name ?? id,
    );
    // When its limits were last read: Usage shows them, and says when only once that is a while ago.
    const windows = usage?.limits.providers.find((each) => each.account === account.id)?.windows;
    const read = (windows ?? []).flatMap((each) => each.readAt ?? []);
    // Why the name typed can't be kept, in our own words; Done is off while it shows.
    const problem = editing ? nameProblem(editing.name, account.nameMax) : null;
    const rename = async () => {
      if (!editing || busy || problem !== null || !sameStamp(editing.on, connection)) return;
      setPending(editing);
      setError(null);
      try {
        const stamp = await screenStamp(bridge, editing.on);
        const label = editing.name.trim();
        await bridge.invoke({
          type: "setAccountLabel",
          profileId: account.id,
          label,
          stamp,
          was: editing.was,
        });
        discard(editing);
        if (stillEditing(editing)) setForm(null);
      } catch (failure) {
        if (!stillEditing(editing)) return;
        // The field stays open with what was typed; Done again renames over the name it has now.
        const now = bridge.getState().accounts.accounts.find((each) => each.id === account.id);
        if (now) change({ ...editing, was: now.label ?? editing.was });
        failed(failure);
      } finally {
        setPending((current) => (current === editing ? null : current));
      }
    };
    // Its bots move where new bots start, named before the press, in the same write as the removal.
    const to = on.length === 0 ? undefined : movesTo(account, accounts.accounts);
    // The jobs that began on it finish there, also of a bot that has moved off it since.
    const running = bots.flatMap((bot) => {
      const there = bot.jobsOn?.find((each) => each.id === account.subscription);
      const tasks = jobsThere(tasksByBot[bot.id] ?? [], there);
      return tasks.length === 0
        ? []
        : W.keepsRunning(bot.name, tasks, providerName(account, accounts.accounts));
    });
    const moves =
      to && (running.length > 0 ? W.newWorkTo : W.movesTo)(on, providerName(to, accounts.accounts));
    const isOut =
      to !== undefined &&
      (signedOut(to) ||
        (to.ownSignIn === "not-signed-in" && to.ownSignedOutBecause !== "unreachable"));
    const waits =
      isOut &&
      W.waitsForSignIn(providerName(to, accounts.accounts), running.length > 0 || on.length === 1);
    // With nowhere to move they stay as they are, their messages waiting.
    const ends = to && endsTriesLine(tasksByBot, botsOn(account, accounts.bindings));
    const becomes = [
      ...running,
      ...(moves ? [moves] : []),
      ...(waits ? [waits] : []),
      ...(ends ? [ends] : []),
    ];
    const remove = async () => {
      const shownOn = accounts.readOn ?? shownStamp(connection);
      const mine = (removals.current += 1);
      const machine = connection.computer ?? "this computer";
      let place: Place = shownOn;
      // Its answer acts only while no removal was pressed since and its engine is still the one
      // connected: never on another machine's screen, its page or its focus.
      const ours = () =>
        removals.current === mine && samePlace(place, bridge.getState().connection);
      // The removed subscription's page is still the one chosen, in Providers, on screen.
      const stillOnIt = () => openNow.current && shownNow.current === account.id;
      setBusy(true);
      setRemoval(null);
      try {
        const stamp = await screenStamp(bridge, shownOn);
        place = stamp;
        const removed = await bridge.invoke({
          type: "disconnectAccount",
          profileId: account.id,
          stamp,
          ...(to === undefined ? {} : { moveBotsTo: to.id }),
        });
        if (!ours()) return;
        const folder = removed ? removed.folder : undefined;
        if (folder !== undefined) setRemoval({ folder, machine, place });
        if (stillOnIt()) leaveRemoved();
      } catch (failure) {
        if (!ours()) return;
        // Said on its own page; once the person has moved on, only announced.
        if (!stillOnIt()) return announce(errorText(failure));
        setAsking(false);
        failed(failure);
      } finally {
        if (removals.current === mine) setBusy(false);
      }
    };
    const startHere = async () => {
      setBusy(true);
      setError(null);
      try {
        await bridge.invoke({
          type: "setNewBotsStart",
          profileId: account.id,
          stamp: helloStamp(connection),
        });
      } catch (failure) {
        failed(failure);
      } finally {
        setBusy(false);
      }
    };
    // Another write can still be waiting for its reply. Only the name being saved is read-only.
    const nameRow =
      named &&
      (editing ? (
        <div className="b-row b-edit-row">
          <dt>{W.name}</dt>
          <dd className="b-edit">
            <input
              className="input"
              value={editing.name}
              readOnly={pending === editing}
              maxLength={account.nameMax}
              aria-label={W.name}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? "b-subscription-name-line" : undefined}
              autoFocus
              onChange={(event) => change({ ...editing, name: event.target.value })}
              onKeyDown={(event) => {
                if (composing(event)) return;
                if (event.key === "Enter") void rename();
                if (event.key === "Escape") {
                  event.preventDefault();
                  discard(editing);
                  setForm(null);
                }
              }}
            />
            <button
              type="button"
              className="button"
              data-variant="primary"
              data-size="sm"
              disabled={busy || problem !== null || !sameStamp(editing.on, connection)}
              onClick={() => void rename()}
            >
              {W.done}
            </button>
          </dd>
          {problem && (
            <small className="b-edit-line" id="b-subscription-name-line">
              {problem}
            </small>
          )}
        </div>
      ) : !runs ? (
        <div>
          <dt>{W.name}</dt>
          <dd>{account.label}</dd>
        </div>
      ) : (
        <div>
          <button
            type="button"
            className="b-open"
            data-bs="rename"
            disabled={!admin || !here}
            onClick={() => {
              setError(null);
              openName({
                account: account.id,
                name: account.label ?? "",
                was: account.label ?? "",
              });
            }}
          >
            <span>{W.name}</span>
            <span className="b-open-value">
              <span>{account.label}</span>
            </span>
            <ChevronIcon />
          </button>
        </div>
      ));
    // Not signed in: its sign-in, at the top, as first run has it (#4119).
    const row = agentRow(account);
    const signInCard = admin &&
      connection.engine === true &&
      !account.homeChanged &&
      namedSignIn(account) &&
      row !== undefined && (
        <SubscriptionSignIn
          row={row}
          account={account}
          computer={connection.computer ?? "this computer"}
          away={!owner}
          hello={connection.hello}
        />
      );
    const body = (
      <div className="settings-cards" data-testid="subscription" data-account={account.id}>
        {signInCard}
        {account.homeChanged && (
          <div className="facts settings-card" data-testid="home-changed">
            <div className="settings-card-row">
              <span className="settings-card-text">
                <small id="b-home-changed" data-tone="warn">
                  {notYetOf(connection, botHomes).folder
                    ? BACKGROUND_WORDS.folderNotYet
                    : W.homeChanged}
                </small>
              </span>
              {confirmButton(account, "b-home-changed")}
            </div>
          </div>
        )}
        {usedUp !== null && (
          <div className="facts settings-card" data-testid="used-up-line">
            <div className="settings-card-row">
              <span className="settings-card-text">
                <small data-tone="warn">{usedUp}</small>
              </span>
            </div>
          </div>
        )}
        {(nameRow || plan || read.length > 0) && (
          <dl className="facts settings-card">
            {nameRow}
            {plan && (
              <div>
                <dt>{W.plan}</dt>
                <dd>{plan}</dd>
              </div>
            )}
            {read.length > 0 && (
              <div data-testid="limits-read">
                <dt>{W.limitsRead}</dt>
                <dd>{readWhen(Math.min(...read), now)}</dd>
              </div>
            )}
          </dl>
        )}
        {(error ?? refused[account.id]) && (
          // Only a race or a refused name reaches here: the engine's sentence, grey.
          <p className="b-hint" id="b-subscription-error" role="alert">
            {error ?? refused[account.id]}
          </p>
        )}
        <dl className="facts settings-card">
          {/* On, it stays on: new bots start elsewhere once another is chosen. Its agent's only
              subscription is where they start anyway. */}
          {runs &&
            accounts.accounts.some(
              (each) => each.provider === account.provider && each.id !== account.id,
            ) && (
              <div className="b-row">
                <dt className="b-row-main">
                  <span id="b-starts-here-label">{W.startsHere}</span>
                  {account.startsHere && <small id="b-starts-here-line">{W.startsElsewhere}</small>}
                </dt>
                <dd>
                  <button
                    type="button"
                    className="b-switch"
                    role="switch"
                    aria-checked={account.startsHere === true}
                    aria-labelledby="b-starts-here-label"
                    aria-describedby={account.startsHere ? "b-starts-here-line" : undefined}
                    data-bs="starts-here"
                    disabled={!admin || busy || account.startsHere === true}
                    onClick={() => void startHere()}
                  />
                </dd>
              </div>
            )}
          <div>
            <dt>{W.botsOn}</dt>
            <dd className="b-wrap-value">{botNames(on)}</dd>
          </div>
        </dl>
        {/* Remove is never an agent's own. With bots on it, its row names where they move. */}
        {(onUsage || (removable && to === undefined)) && (
          <div className="b-actions providers-actions">
            {onUsage && (
              <button
                type="button"
                className="button"
                data-bs="see-usage"
                onClick={() => onUsage(account.id)}
              >
                <TrendIcon />
                {W.seeUsage}
              </button>
            )}
            {removable && to === undefined && removeButton()}
          </div>
        )}
        {removable && to !== undefined && (
          <div className="facts settings-card">
            <div className="settings-card-row">
              <span className="settings-card-text">
                <small id="b-subscription-moves" className="b-subscription-moves">
                  {becomes.join(" ")}
                </small>
              </span>
              {removeButton("b-subscription-moves")}
            </div>
          </div>
        )}
        {asking && (
          <Confirm
            title={W.removeTitle(providerName(account, accounts.accounts))}
            text={[
              ...becomes,
              ...(connection.waitsAsSent === true ? [W.waitingAsks] : []),
              W.keepsFolders(where),
            ].join(" ")}
            action={W.remove}
            busy={busy}
            fallbackFocus={PAGE_TITLE}
            onAction={() => void remove()}
            onCancel={() => setAsking(false)}
          />
        )}
      </div>
    );
    // Removing it is asked once, then one write; its own folder goes only when nothing is in it.
    function removeButton(describedBy?: string) {
      return (
        <button
          type="button"
          className="button"
          data-tone="danger"
          data-bs="remove-subscription"
          aria-describedby={describedBy}
          disabled={busy}
          onClick={() => {
            setError(null);
            setAsking(true);
          }}
        >
          {W.removeAsk}
        </button>
      );
    }
    return {
      title: providerName(account, accounts.accounts),
      back: (
        <BackTo
          name={returns ? USAGE_NAME : PROVIDERS_NAME}
          onClick={() => (returns ? onAskedBack?.() : go(null))}
        />
      ),
      body,
      foot: null,
    };
  }
}

/** The agents a named subscription can be added for: those whose program takes a folder of its own. */
type AddAgent = "claude" | "codex";
type NameDraft = { name: string } & ({ agent: AddAgent } | { account: string; was: string });
type NameForm = NameDraft & { key: string; on: ShownStamp };
/** The agents Providers offers to set up: both with no subscription at all, else the missing one. */
const SET_UP_AGENTS: readonly AddAgent[] = ["claude", "codex"];

/** The page's heading takes the keyboard when it was left nowhere. */
const focusLost = () => {
  const at = document.activeElement;
  if (at !== null && at !== document.body && at.isConnected) return;
  PAGE_TITLE.current?.focus();
};

const errorText = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

/** The engine a screen's write went to: the host's target, and the engine's own id once known. */
type Place = Pick<ConnectionState, "target" | "gatewayId">;

/** The same engine: one target, and no two different ids (one not named yet is no other). */
const samePlace = (a: Place, b: Place) =>
  a.target === b.target && (a.gatewayId === b.gatewayId || !a.gatewayId || !b.gatewayId);

/** A removal's answer: its folder, the machine's name when it was pressed, and its engine. */
type Removal = { folder: FolderRemoval; machine: string; place: Place };
