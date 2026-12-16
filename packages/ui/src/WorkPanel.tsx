import {
  LabelChangedError,
  browserUse,
  computerWorking,
  gatewayStamp,
  type AccountsState,
  type Bot,
  type ComputerState,
  type ConnectionState,
  type HostInfo,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { TaskModel, taskModelRef } from "./TaskModel.tsx";
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useMachineChange } from "./machine-change.ts";
import { Avatar } from "./Avatar.tsx";
import { EditPicture } from "./bots/EditPicture.tsx";
import { HeroText } from "./bots/InPlace.tsx";
import { TaskNotificationsRow } from "./bots/NotificationsRow.tsx";
import { useBridge, useClawtrateSelector } from "./bridge.tsx";
import { botListStamp, editStamp, type ShownStamp } from "./stamp.ts";
import { engineMachine, stampTime } from "./format.ts";
import { BackIcon, CloseIcon, GearIcon } from "./icons.tsx";
import { taskIdentity, taskNotifyTarget } from "./notify.ts";
import { BotSettingsWithUsage } from "./usage/BotUsage.tsx";
import { ComputerTab } from "./work/ComputerTab.tsx";
import type { ArtifactRequest } from "./work/artifact-request.ts";
import { FilesTab } from "./work/FilesTab.tsx";
import { InstructionsTab } from "./work/InstructionsTab.tsx";
import { useHasUnsaved } from "./bots/Instructions.tsx";
import type { FileRequest } from "./work/links.tsx";
import { TabBar } from "./work/TabBar.tsx";
import "./work/files.css";
import "./work/instructions.css";

const MacComputer = lazy(() =>
  import("./work/MacComputer.tsx").then((module) => ({ default: module.MacComputer })),
);

/** One opening of Edit picture, and what it is bound to. */
type PictureSession = {
  token: number;
  botId: string;
  gateway: string | null;
  connectedAt: number | null;
};

/**
 * The pane's tabs, in order. The bot's settings are no tab: they open from the gear beside Close,
 * and stand in the tabs' place until a tab is chosen again.
 */
export const WORK_TABS = [
  { id: "files", label: "Library" },
  { id: "instructions", label: "Instructions" },
  { id: "details", label: "Details" },
  { id: "computer", label: "Computer" },
] as const;

export type WorkTab = (typeof WORK_TABS)[number]["id"] | "settings";

/**
 * The hero's name or label as a field (bots.md section 25): for one bot, on the connection it was
 * opened on, held to the value it showed then (`seen`), which a refusal that says it was changed
 * elsewhere moves on to the value now listed.
 */
type HeroEdit = {
  field: "name" | "label";
  botId: string;
  shown: ShownStamp;
  gateway: string | null;
  connectedAt: number | null;
  seen: string | null;
};

export function isWorkTab(value: string | null): value is WorkTab {
  return value === "settings" || WORK_TABS.some((tab) => tab.id === value);
}

/**
 * The bot's work beside the conversation: who, then four tabs. A drawer and
 * modal below the docking width, an ordinary part of the page above it.
 */
export const WorkPanel = memo(function WorkPanel({
  bot,
  task,
  transcript,
  drawer,
  onClose,
  closeRef,
  panelRef,
  tab,
  onTab,
  settingsBack = "files",
  online,
  connectedAt,
  fileRequest,
  artifactRequest = null,
  onShowInChat,
  onShowArtifact,
  onFilePath,
  wide = false,
  onWide,
  computer,
  connection,
  interactive,
  onShowStep,
  onShowQuestion,
  onRequestAccess,
  onDeleteBot,
  onDuplicateBot,
  onExportBot,
  onMessageBot,
  accounts,
  bots,
  tasks,
  transcripts,
  info,
  edge = null,
  machine = null,
}: {
  /** The pane's inner edge, to drag its width (`PanelEdge`); null where it has no width of its own. */
  edge?: ReactNode;
  /** The engine or gateway last verified, by its id (the shell's): another is another machine. */
  machine?: string | null;
  bot: Bot | undefined;
  task: Task | null;
  transcript: Transcript | undefined;
  /** True while it is a drawer: a modal dialog over the rest. */
  drawer: boolean;
  onClose: () => void;
  closeRef: RefObject<HTMLButtonElement | null>;
  panelRef: RefObject<HTMLElement | null>;
  /** The chosen tab belongs to the pane: the shell keeps it across tasks and bots. */
  tab: WorkTab;
  onTab: (tab: WorkTab) => void;
  /** Where Back on the Settings page goes, kept by the shell with the pane. */
  settingsBack?: Exclude<WorkTab, "settings">;
  online: boolean;
  connectedAt: number | null;
  fileRequest: FileRequest | null;
  /** A file a bot handed over, to open in Files (work-pane.md, section 13). */
  artifactRequest?: ArtifactRequest | null;
  onShowInChat: (stepId: string, from: { path: string }) => void;
  /** "Show in chat" on a handed-over file: its row in the conversation. */
  onShowArtifact?: (rowId: string) => void;
  onFilePath: (path: string | null) => void;
  /**
   * The pane has the whole window, and the way to give it back; `asked` when a question about
   * the file was just sent from it.
   */
  wide?: boolean;
  onWide?: (wide: boolean, asked?: boolean) => void;
  computer: ComputerState | undefined;
  connection: ConnectionState;
  interactive: boolean;
  onShowStep: (stepId: string) => void;
  onShowQuestion: (questionId?: string) => void;
  onRequestAccess: (() => void) | null;
  /** Delete bot…, from the bot's settings. */
  onDeleteBot?: ((bot: Bot) => void) | undefined;
  /** Duplicate…, from the bot's settings. */
  onDuplicateBot?: ((bot: Bot) => void) | undefined;
  /** Export…, from the bot's settings. */
  onExportBot?: ((bot: Bot) => void) | undefined;
  /** Puts the cursor in the conversation's message field, from the bot's settings. */
  onMessageBot?: (() => void) | undefined;
  accounts: AccountsState;
  bots: readonly Bot[];
  /** The bot's tasks, for a run in progress when its account changes. */
  tasks: readonly Task[];
  transcripts: Record<string, Transcript>;
  info: HostInfo;
}) {
  const bridge = useBridge();
  // Row times are relative to when the pane opened.
  const [now] = useState(() => Date.now());
  const name = bot?.name ?? "This bot";
  // The pane's announcements, polite, as the conversation's live region speaks.
  const [announcement, setAnnouncement] = useState<{ text: string; task: string | null } | null>(
    null,
  );
  // Each opening of Edit picture is a session with its own token, bound to the bot, the gateway
  // and the connection it was opened on. It ends when any of them, or admin access, changes.
  const [pictureSession, setPictureSession] = useState<PictureSession | null>(null);
  const tokens = useRef(0);
  const current = useRef<number | null>(null);
  const canEditPicture = connection.canAdmin && online;
  const gatewayKey = connection.gatewayUrl;
  // The name and the label (F-038, F-039): edited in place on a live admin connection of a host
  // that writes, and only on the bot list's own read of that connection (`botListStamp`). Below
  // admin, they are text with the reason behind an "i"; with no such read, text alone.
  const discovery = useClawtrateSelector((s) => s.discovery);
  // Mount each tab lazily on first visit and keep it mounted once opened so state and DOM persist.
  const [visitedTabs, setVisitedTabs] = useState<Set<WorkTab>>(() => new Set([tab]));
  const hasVisited = (name: WorkTab) => name === tab || visitedTabs.has(name);
  if (!visitedTabs.has(tab)) {
    const next = new Set(visitedTabs);
    next.add(tab);
    setVisitedTabs(next);
  }
  const notifyTarget = task ? taskNotifyTarget(task, discovery.tasksRead, connection) : null;
  const notifyScope = notifyTarget && taskIdentity(notifyTarget);
  if (announcement?.task && announcement.task !== notifyScope) setAnnouncement(null);
  // Nothing the pane said on another machine is left to be read, or said late (#2652).
  const stillOn = useMachineChange(machine, () => setAnnouncement(null));
  const botsShown = botListStamp(connection, discovery);
  const mayEditHero = connection.canAdmin && online && !info.readOnly;
  const canEditHero = mayEditHero && botsShown !== null;
  const [heroEdit, setHeroEdit] = useState<HeroEdit | null>(null);
  // A field already open stays when that read goes stale; its press then sends nothing.
  const heroEditing =
    heroEdit !== null &&
    mayEditHero &&
    heroEdit.botId === bot?.id &&
    heroEdit.gateway === gatewayKey &&
    heroEdit.connectedAt === connectedAt;
  if (heroEdit !== null && !heroEditing) setHeroEdit(null);
  const heroRef = useRef<HTMLDivElement>(null);
  const openHeroEdit = (field: HeroEdit["field"]) => {
    if (!bot || !botsShown) return;
    setHeroEdit({
      field,
      botId: bot.id,
      shown: botsShown,
      gateway: gatewayKey,
      connectedAt,
      seen: field === "name" ? bot.name : bot.theme,
    });
  };
  /** A save from the hero: what the gateway holds now is what a second Enter sends over. */
  const saveHero = async (open: HeroEdit, text: string) => {
    try {
      if (open.field === "name") {
        await bridge.invoke({
          type: "renameBot",
          botId: open.botId,
          name: text,
          seen: open.seen ?? "",
          stamp: editStamp(bridge.getState(), open.shown),
        });
        announce(`Renamed to ${text}`);
      } else {
        const { label } = await bridge.invoke({
          type: "setBotLabel",
          botId: open.botId,
          label: text,
          seen: open.seen,
          stamp: editStamp(bridge.getState(), open.shown),
        });
        announce(label === null ? "Label removed" : "Label saved");
      }
    } catch (failure) {
      const now = bridge.getState().bots.find((each) => each.id === open.botId);
      // Only the edit that failed moves on: an earlier one's refusal landing late leaves a newer
      // edit as it is.
      if (now)
        setHeroEdit((current) =>
          current === open
            ? { ...current, seen: open.field === "name" ? now.name : now.theme }
            : current,
        );
      if (open.field === "name") announce("Couldn't rename");
      // A label the list, read again, shows changed since the field opened was changed elsewhere:
      // the field says so in its own colour, not as a refusal. Known by the record, not the words.
      if (open.field === "label" && now && (now.theme ?? null) !== (open.seen ?? null))
        throw new LabelChangedError(now.theme ?? null);
      throw failure;
    }
  };
  const endHeroEdit = (ended: HeroEdit) => {
    setHeroEdit(null);
    requestAnimationFrame(() => {
      // Focus taken since, by a newer field or any other control, stays where it is.
      const at = document.activeElement;
      if (at !== null && at !== document.body) return;
      heroRef.current?.querySelector<HTMLElement>(`[data-hero="${ended.field}"]`)?.focus();
    });
  };
  const editing =
    pictureSession !== null &&
    canEditPicture &&
    pictureSession.botId === bot?.id &&
    pictureSession.gateway === gatewayKey &&
    pictureSession.connectedAt === connectedAt;
  // Settled while rendering, so an ended session is gone before anything can reopen it.
  if (pictureSession !== null && !editing) setPictureSession(null);
  const liveToken = editing ? pictureSession.token : null;
  useEffect(() => {
    current.current = liveToken;
  }, [liveToken]);
  const announce = useCallback(
    (text: string, taskScope: string | null = null) => {
      if (!stillOn()) return;
      setAnnouncement(null);
      requestAnimationFrame(() => {
        if (stillOn()) setAnnouncement({ text, task: taskScope });
      });
    },
    [stillOn],
  );
  // The Computer tab's mark: a browser call is running in the task (F-139).
  const active = browserUse(transcript).active;
  const engine = connection.engine === true;
  const mac = engine && bot?.canUseMac !== undefined && connection.scopes.includes("owner");
  const unsavedInstructions = useHasUnsaved(connection.gatewayId, bot?.id);
  // The instructions editor, widened: only while its tab shows.
  const [editorWide, setEditorWide] = useState(false);
  const widened = editorWide && tab === "instructions";
  // "View personality" in the bot's Settings: the Instructions tab, on Personality's preview. Each
  // press is one more; Back from there is the tab's own, to its list.
  const [personality, setPersonality] = useState(0);
  const viewPersonality = () => {
    setPersonality((presses) => presses + 1);
    onTab("instructions");
  };
  // The bot's settings: a page with Back, which returns to the tab its gear was pressed on
  // (`settingsBack`). Focus goes to its title on the way in and to the gear on the way back, when
  // the gear or Back was the way.
  const onSettings = Boolean(bot) && tab === "settings";
  const focusAfter = useRef<"title" | "gear" | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const gearRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const target = focusAfter.current;
    focusAfter.current = null;
    if (target === "title") titleRef.current?.focus({ preventScroll: true });
    else if (target === "gear") gearRef.current?.focus({ preventScroll: true });
  }, [onSettings]);
  const close = (
    <button
      type="button"
      className="icon-button work-close"
      data-variant="quiet"
      ref={closeRef}
      onClick={onClose}
      aria-label="Close work panel"
      title="Close (Esc)"
    >
      <CloseIcon />
    </button>
  );

  return (
    <aside
      id="work-panel"
      className="work-panel"
      aria-label="Work"
      data-testid="work-panel"
      data-wide={wide || undefined}
      data-editor-wide={widened || undefined}
      ref={panelRef}
      role={drawer ? "dialog" : undefined}
      aria-modal={drawer ? true : undefined}
    >
      {edge}
      {/* The reading view is the file alone: the pane's own chrome is put away while it shows. */}
      <div
        className="work-chrome"
        hidden={wide}
        data-testid="work-chrome"
        data-page={onSettings ? "settings" : undefined}
      >
        {/* The bot's settings are a page of their own: Back to the tab it was opened from. */}
        {onSettings ? (
          <div className="work-top">
            <button
              type="button"
              className="icon-button work-back"
              data-variant="quiet"
              aria-label="Back"
              title="Back"
              onClick={() => {
                focusAfter.current = "gear";
                onTab(settingsBack);
              }}
            >
              <BackIcon />
            </button>
            <h2 ref={titleRef} tabIndex={-1}>
              Settings
            </h2>
            {close}
          </div>
        ) : (
          <>
            {bot && (
              <button
                ref={gearRef}
                type="button"
                className="icon-button work-gear"
                data-variant="quiet"
                aria-label="Bot settings"
                aria-controls="work-tabpanel-settings"
                title="Bot settings"
                onClick={() => {
                  focusAfter.current = "title";
                  onTab("settings");
                }}
              >
                <GearIcon />
              </button>
            )}
            {close}
          </>
        )}
        {bot && (
          <div className="work-hero" ref={heroRef}>
            {canEditPicture ? (
              <button
                type="button"
                className="work-picture"
                aria-label={`Change ${bot.name}'s picture`}
                title="Change picture"
                onClick={() =>
                  setPictureSession({
                    token: ++tokens.current,
                    botId: bot.id,
                    gateway: gatewayKey,
                    connectedAt,
                  })
                }
              >
                <Avatar bot={bot} />
              </button>
            ) : (
              <Avatar bot={bot} />
            )}
            {editing && (
              <EditPicture
                key={pictureSession.token}
                bot={bot}
                stamp={gatewayStamp(connection)}
                canSave={canEditPicture}
                on={engineMachine(connection)}
                onClose={() => {
                  const token = pictureSession.token;
                  setPictureSession((open) => (open?.token === token ? null : open));
                }}
                onSaved={() => {
                  if (current.current === pictureSession.token) announce("Picture saved");
                }}
              />
            )}
            <HeroText
              bot={bot}
              canEdit={canEditHero}
              explain={online && botsShown !== null && !canEditHero}
              editing={heroEditing ? heroEdit.field : null}
              seen={heroEditing ? heroEdit.seen : null}
              onOpen={openHeroEdit}
              onSave={(text) => (heroEditing ? saveHero(heroEdit, text) : Promise.resolve())}
              onDone={() => heroEditing && endHeroEdit(heroEdit)}
            />
          </div>
        )}
        {!onSettings && (
          <TabBar
            tabs={WORK_TABS.filter((each) => !engine || mac || each.id !== "computer").map((each) =>
              each.id === "computer" && active
                ? { ...each, mark: "Computer, in use" }
                : each.id === "instructions" && unsavedInstructions
                  ? { ...each, mark: "Instructions, unsaved changes" }
                  : each,
            )}
            selected={tab}
            onSelect={onTab}
            idPrefix="work-tab"
            label="Work"
          />
        )}
      </div>
      <div className="work-sections">
        <div
          role="tabpanel"
          id="work-tabpanel-details"
          aria-labelledby="work-tab-details"
          tabIndex={0}
          hidden={tab !== "details"}
        >
          {task ? (
            <div className="work-details">
              <p className="work-task">{task.title}</p>
              {bot && taskModelRef(task) && (
                <div className="work-details-group">
                  <TaskModel
                    bot={bot}
                    task={task}
                    transcript={transcript}
                    connection={connection}
                    interactive={interactive}
                    visible={tab === "details"}
                    announce={announce}
                  />
                </div>
              )}
              <dl className="facts">
                {bot?.model && !taskModelRef(task) && (
                  <div>
                    <dt>Model</dt>
                    <dd>{bot.model}</dd>
                  </div>
                )}
                <div>
                  <dt>Last activity</dt>
                  <dd>{task.updatedAt === null ? "Unknown" : stampTime(task.updatedAt)}</dd>
                </div>
              </dl>
              {bot && <TaskNotificationsRow bot={bot} target={notifyTarget} announce={announce} />}
            </div>
          ) : (
            <p className="work-note">
              No task is open. Pick one of {name}'s tasks to see its details.
            </p>
          )}
        </div>
        <div
          role="tabpanel"
          id="work-tabpanel-files"
          aria-labelledby="work-tab-files"
          tabIndex={-1}
          hidden={tab !== "files"}
        >
          {hasVisited("files") &&
            (task && bot ? (
              <FilesTab
                key={task.key}
                bridge={bridge}
                botId={bot.id}
                bot={name}
                taskKey={task.key}
                transcript={transcript}
                visible={tab === "files"}
                online={online}
                connectedAt={connectedAt}
                request={fileRequest}
                artifactRequest={artifactRequest}
                drawer={drawer}
                now={now}
                announce={announce}
                onShowInChat={onShowInChat}
                onShowArtifact={onShowArtifact}
                onPathChange={onFilePath}
                wide={wide}
                onWide={onWide}
                creature={<Avatar bot={bot} />}
              />
            ) : (
              <p className="work-note">Pick one of {name}'s tasks to see its files.</p>
            ))}
        </div>
        <div
          role="tabpanel"
          id="work-tabpanel-instructions"
          aria-labelledby="work-tab-instructions"
          tabIndex={-1}
          hidden={tab !== "instructions"}
        >
          {hasVisited("instructions") &&
            (bot ? (
              <InstructionsTab
                // Another bot or connection: another editor, and no answer of this one's lands on it.
                key={`${bot.id}\n${connection.gatewayId ?? ""}\n${connection.target}`}
                botId={bot.id}
                name={name}
                connection={connection}
                info={info}
                visible={tab === "instructions"}
                announce={announce}
                wide={widened}
                onWide={setEditorWide}
                personality={personality}
              />
            ) : (
              <p className="work-note">Pick a bot to see its instructions.</p>
            ))}
        </div>
        {(!engine || mac) && (
          <div
            role="tabpanel"
            id="work-tabpanel-computer"
            aria-labelledby="work-tab-computer"
            tabIndex={0}
            hidden={tab !== "computer"}
          >
            {hasVisited("computer") &&
              (mac && task && online && connection.gatewayId ? (
                tab === "computer" && (
                  <Suspense fallback={null}>
                    <MacComputer
                      key={`${connection.gatewayId}:${connection.hello}:${task.key}`}
                      taskKey={task.key}
                      stamp={{
                        gatewayId: connection.gatewayId,
                        target: connection.target,
                        hello: connection.hello,
                      }}
                    />
                  </Suspense>
                )
              ) : mac && task ? (
                <p className="work-note">
                  {/* Connected with no hello yet is still on its way back. */}
                  {connection.status === "idle" ||
                  connection.status === "disconnected" ||
                  connection.status === "error"
                    ? "Not connected. This Mac shows here once Clawtrate connects again."
                    : "Reconnecting… This Mac shows here once Clawtrate is back."}
                </p>
              ) : task && bot && !mac ? (
                <ComputerTab
                  key={task.key}
                  bridge={bridge}
                  bot={bot}
                  bots={bots}
                  taskKey={task.key}
                  transcript={transcript}
                  computer={computer}
                  connection={connection}
                  working={computerWorking(transcripts)}
                  interactive={interactive}
                  visible={tab === "computer"}
                  announce={announce}
                  onShowInChat={onShowStep}
                  onShowQuestion={onShowQuestion}
                  onRequestAccess={onRequestAccess}
                />
              ) : (
                <p className="work-note">Pick one of {name}'s tasks to see its computer.</p>
              ))}
          </div>
        )}
        <div
          role="region"
          id="work-tabpanel-settings"
          aria-label="Bot settings"
          tabIndex={0}
          hidden={tab !== "settings"}
        >
          {hasVisited("settings") &&
            (bot ? (
              <BotSettingsWithUsage
                bot={bot}
                task={task}
                accounts={accounts}
                bots={bots}
                tasks={tasks}
                transcripts={transcripts}
                connection={connection}
                info={info}
                visible={tab === "settings"}
                announce={announce}
                onDeleteBot={onDeleteBot ? () => onDeleteBot(bot) : null}
                onDuplicateBot={onDuplicateBot ? () => onDuplicateBot(bot) : null}
                onExportBot={onExportBot ? () => onExportBot(bot) : null}
                onMessage={onMessageBot ?? null}
                onPersonality={viewPersonality}
              />
            ) : (
              <p className="work-note">Pick a bot to see its settings.</p>
            ))}
        </div>
      </div>
      <p className="visually-hidden" role="status" aria-live="polite" data-testid="work-announcer">
        {announcement?.text}
      </p>
    </aside>
  );
});
