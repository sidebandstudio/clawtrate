import {
  activeRun,
  DEFAULT_MODEL,
  FAST_MODE_COST,
  FAST_MODE_LABEL,
  fastModeFailure,
  isFast,
  modelsThere,
  offersFastMode,
  parseModelRef,
  taskFastAnnouncement,
  taskFastLine,
  withModelsOf,
  type Bot,
  type CatalogModel,
  type ClawtrateState,
  type ConnectionState,
  type GatewayStamp,
  type ModelRef,
  type Task,
  type TaskModelPatch,
  type TaskModels,
} from "@clawtrate/core";
import {
  Button as UIButton,
  HStack,
  Host,
  Image,
  List,
  Section as ListSection,
  Spacer,
  Text as UIText,
  Toggle,
  VStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityAddTraits,
  accessibilityLabel,
  background,
  contentShape,
  disabled,
  font,
  foregroundStyle,
  listRowBackground,
  listStyle,
  scrollContentBackground,
  shapes,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import * as Haptics from "expo-haptics";
import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";
import { AccessibilityInfo, TextInput, View } from "react-native";
import {
  BOT_MODEL_NOTE,
  EFFORT_LABEL,
  EFFORT_SAVED,
  effortFor,
  levelWord,
  modelNote,
  modelsOf,
  providerName,
} from "../../../../packages/ui/src/bots/words.ts";
import { editStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import {
  afterLast,
  liveRead,
  modelChangeFailed,
  modelChangeWords,
  rowAfter,
  shows,
  unconfirmed,
} from "../../../../packages/ui/src/task-model.ts";
import { refusalWords } from "../presentation/composer.ts";
import {
  chosenModelPatch,
  modelGroups,
  modelName,
  modelRef,
  ownModelWords,
  rememberModelChange,
  taskModelHere,
} from "../presentation/task-model.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";

const TOO_OLD = "This gateway is too old to change a chat's model.";
const FILTER_AT = 12;

type CatalogRead = TaskModels | { status: "error"; reason: string };

/** Under every fast switch, the task's too: where its speed comes from, then what it costs. */
const withCost = (line: string | null): string =>
  line ? `${line}. ${FAST_MODE_COST}` : FAST_MODE_COST;

/** A change that didn't go through: `reason` stands by the choices, `words` where there are none. */
type Failure = { patch: TaskModelPatch; reason: string; words: string };

interface TaskModelProps {
  task: Task;
  bot: Bot;
  opened: GatewayStamp;
  connection: ConnectionState;
  waiting: boolean;
  onSaved: () => void;
}

/**
 * The task's Model page. Its choices are one connection's; while `open` is false there are none, and
 * a change that didn't go through is said in their place.
 */
export function TaskModel({ open, ...props }: TaskModelProps & { open: boolean }) {
  const [failure, setFailure] = useState<Failure | null>(null);
  const page = useRef(false);
  useEffect(() => {
    page.current = true;
    return () => {
      page.current = false;
    };
  }, []);
  // The engine can have taken a change whose answer was lost: nothing failed once the row has it.
  const { key, botId, sessionId } = props.task;
  if (failure && shows(props.task, failure.patch, { key, botId, sessionId })) setFailure(null);
  if (open) {
    const connection = String(props.connection.connectedAt);
    return <TaskChoices key={connection} {...props} {...{ failure, setFailure, page }} />;
  }
  return (
    failure && (
      <Page>
        <Section>
          <Words>{failure.words}</Words>
        </Section>
      </Page>
    )
  );
}

function TaskChoices({
  task,
  bot,
  opened,
  connection,
  waiting,
  onSaved,
  failure,
  setFailure,
  page,
}: TaskModelProps & {
  failure: Failure | null;
  setFailure: (failure: Failure | null) => void;
  /** Whether the page is still open, these choices or not. */
  page: RefObject<boolean>;
}) {
  const runtime = useRuntime();
  const { client, send, redact, redactExcerpt = redact } = runtime;
  const { key, botId, sessionId } = task;
  const { connectedAt } = connection;
  const engine = connection.engine === true;
  const [attempt, setAttempt] = useState(0);
  const [catalog, setCatalog] = useState<CatalogRead | null>(null);
  const [saving, setSaving] = useState<{ status: string; patch: TaskModelPatch } | null>(null);
  const pressing = useRef(false);
  const shown = useRef(false);

  const here = () =>
    taskModelHere(client.store.get(), { key, botId, sessionId }, opened, connectedAt);
  const bindingKey =
    task.fast?.from === "defaults" ? JSON.stringify([opened, connectedAt, botId]) : null;
  const [binding] = useKeyedRead(bindingKey, () => client.readProfileSettings(botId, opened));

  useEffect(() => {
    shown.current = true;
    let current = true;
    const target = { key, botId, sessionId };
    const belongs = () => current && taskModelHere(client.store.get(), target, opened, connectedAt);
    if (belongs()) {
      void send({ type: "listTaskModels", task: target, stamp: opened }).then(
        (answer) => {
          if (belongs()) setCatalog(answer);
        },
        (error: unknown) => {
          if (belongs())
            setCatalog({ status: "error", reason: refusalWords(error, redactExcerpt) });
        },
      );
    }
    return () => {
      current = false;
      shown.current = false;
    };
  }, [attempt, botId, client, connectedAt, key, opened, redactExcerpt, send, sessionId]);

  const choose = async (patch: TaskModelPatch) => {
    if (pressing.current || !here()) return;
    const state = client.store.get();
    const read = liveRead(state.discovery.tasksRead, state.connection);
    const fast = patch.fastMode !== undefined;
    if (fast && (!read || sessionId === null)) return;
    if (
      !fast &&
      (patch.model === undefined || patch.model === (task.modelOverride ?? null)) &&
      (patch.thinkingLevel === undefined || patch.thinkingLevel === (task.effort ?? null))
    ) {
      onSaved();
      return;
    }
    const target = { key, botId, sessionId };
    const transcript = state.transcripts[key];
    const waits = waiting || !!(transcript && activeRun(transcript));
    const before = new Set(transcript?.runs.map((run) => run.id));
    const status = waits ? "From the next turn" : "Saving…";
    pressing.current = true;
    setFailure(null);
    setSaving({ status, patch });
    AccessibilityInfo.announceForAccessibilityWithOptions(status, { queue: true });
    try {
      const receipt = await send({
        type: "setTaskModel",
        task: target,
        stamp: opened,
        patch,
        ...(fast && read ? { connectedAt: read.connectedAt } : {}),
      });
      if (fast && read) {
        const confirmed = await rowAfter(
          { getState: client.store.get, subscribe: client.store.subscribe },
          target,
          receipt.patch,
          read,
        );
        // The engine's answer is its yes: a reconnect or a newer change may keep the row from showing it.
        if (!confirmed && !engine) throw new Error(unconfirmed());
        const mode = confirmed ? (confirmed.fast?.mode ?? null) : (receipt.patch.fastMode ?? null);
        const after = client.store.get().transcripts[key]?.runs ?? [];
        const text = modelChangeWords(
          receipt.patch,
          bot.name,
          receipt.previousEffort,
          confirmed?.effort ?? null,
          waits && after.some((run) => !before.has(run.id)),
          mode,
        );
        rememberModelChange(runtime, target, opened, receipt, text);
        if (shown.current && here())
          AccessibilityInfo.announceForAccessibilityWithOptions(taskFastAnnouncement(mode), {
            queue: true,
          });
      } else {
        const effort = patch.thinkingLevel !== undefined ? patch.thinkingLevel : task.effort;
        const text = engine
          ? modelChangeWords(
              patch.model ? { ...patch, model: modelName(models, patch.model) } : patch,
              redact(bot.name),
              receipt.previousEffort,
              effort ?? null,
            )
          : undefined;
        rememberModelChange(runtime, target, opened, receipt, text);
        if (!shown.current || !here()) return;
        AccessibilityInfo.announceForAccessibilityWithOptions(
          patch.model !== undefined ? "Model saved" : EFFORT_SAVED,
          { queue: true },
        );
        onSaved();
      }
    } catch (error) {
      const reason = refusalWords(error, redactExcerpt);
      const words = modelChangeFailed(patch, error, reason);
      setFailure({ patch, reason, words });
      // Nobody sees these choices now: the chat, whose messages keep the old model, says it.
      if (!shown.current || !here()) {
        const at = afterLast(client.store.get(), target);
        rememberModelChange(runtime, target, opened, { at, patch, previousEffort: null }, words);
        if (page.current)
          AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
        return;
      }
      if (!fast) AccessibilityInfo.announceForAccessibilityWithOptions(reason, { queue: true });
    } finally {
      pressing.current = false;
      if (shown.current) setSaving(null);
    }
  };

  const notice = (text: string) => (
    <Section>
      <Words color="text-muted">{text}</Words>
    </Section>
  );
  if (catalog === null) return <Page>{notice("Loading models…")}</Page>;
  if (
    catalog.status === "unsupported" ||
    (failure?.patch.fastMode === undefined && failure?.reason === TOO_OLD)
  )
    return <Page>{notice(TOO_OLD)}</Page>;
  if (catalog.status === "error")
    return (
      <Page>
        <Section>
          <Words>{`Couldn't load models. ${catalog.reason}`}</Words>
          <UIButton
            label="Try again"
            onPress={() => {
              setCatalog(null);
              setAttempt(attempt + 1);
            }}
          />
        </Section>
      </Page>
    );

  // An agent that runs only on a model chosen for the bot's subscription (`modelChoice`) offers no
  // "… picks": a run on it is refused. While the bot's model doesn't count there, a chat on it shows
  // no model as chosen, so choosing that one again counts (#5230).
  const choice = client.store
    .get()
    .accounts.bindings.find((each) => each.botId === botId)?.modelChoice;
  const unchosen = task.modelOverride === undefined && choice === "needed";
  const models =
    choice === undefined
      ? catalog.models
      : catalog.models.filter((model) => model.id !== DEFAULT_MODEL);
  const selected = unchosen
    ? null
    : parseModelRef(task.modelOverride ?? task.inheritedModel ?? bot.model);
  const current = models.find(
    (model) => selected?.provider === model.provider && selected.model === model.id,
  );
  const busy = saving !== null;
  const liveFastRow = liveRead(client.store.get().discovery.tasksRead, connection);
  const fastFailure =
    failure?.patch.fastMode !== undefined ? fastModeFailure(failure.reason) : undefined;
  const levels = current?.available ? [...new Set(current.levels)] : [];
  return (
    <ModelChoices
      models={models}
      selected={selected}
      current={current}
      engine={engine}
      busy={busy}
      saving={saving && saving.patch.fastMode === undefined ? saving.status : null}
      failure={
        failure && !fastFailure
          ? { reason: failure.reason, retry: () => void choose(failure.patch) }
          : null
      }
      held={bot.google?.choice}
      onChoose={(model) =>
        void choose(
          // On the engine the model alone; its bot's is the bot's choice again.
          engine
            ? {
                model:
                  !unchosen && modelRef(model) === task.inheritedModel ? null : modelRef(model),
              }
            : chosenModelPatch(model, task.effort),
        )
      }
    >
      {/* On the engine a model that reports no effort shows none. */}
      {(!engine || levels.length > 0) && (
        <Section title={EFFORT_LABEL}>
          {levels.length > 0 ? (
            levels.map((level) => (
              <ChoiceRow
                key={level}
                label={levelWord(redact(level))}
                selected={task.effort === level}
                disabled={busy}
                testID="task-effort-choice"
                onPress={() => void choose({ thinkingLevel: level })}
              />
            ))
          ) : (
            <Words color="text-muted">{levelWord(null)}</Words>
          )}
        </Section>
      )}
      {task.fast && offersFastMode(current) && (
        <FastMode
          on={saving?.patch.fastMode ?? isFast(task.fast.mode)}
          line={
            fastFailure ??
            withCost(
              taskFastLine(
                task.fast,
                redact(bot.name),
                binding.status === "ready" ? binding.value : null,
              ),
            )
          }
          off={busy || sessionId === null || liveFastRow === null}
          onSwitch={(on) => void choose({ fastMode: on })}
        />
      )}
      {/* The bot's own is no way on while it needs a model itself, as on the Mac: only an effort
          of this chat's own is put back then. */}
      {(choice !== "needed" || (task.modelOverride === undefined && !!task.effort)) && (
        <Section>
          <UIButton
            testID="task-model-inherit"
            label={ownModelWords(redact(bot.name))}
            modifiers={[disabled(busy || (!task.modelOverride && !task.effort))]}
            onPress={() => void choose({ model: null, thinkingLevel: null })}
          />
        </Section>
      )}
    </ModelChoices>
  );
}

/**
 * A bot's own model on the engine, as the model menu of its settings on the Mac (`BotSettings`):
 * the models of the machine or the subscription it runs on, its effort kept where the model chosen
 * offers it. One that doesn't count where the bot runs is shown as none chosen, and the agent's own
 * pick is no choice there (#5230). `shown` null: the person may not change bots, and nothing can be pressed.
 */
export function BotModel({
  bot,
  state,
  shown,
  onSaved,
}: {
  bot: Bot;
  state: ClawtrateState;
  shown: ShownStamp | null;
  onSaved: () => void;
}) {
  const { client, send, redact, redactExcerpt = redact } = useRuntime();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ model: CatalogModel; reason: string } | null>(null);
  const pressing = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const binding = state.accounts.bindings.find((each) => each.botId === bot.id);
  // Its program's models on the machine it works on, once known; else its own subscription's.
  const there = modelsThere(state.workMachines, bot.worksOn, binding?.provider);
  const models = binding?.provider
    ? modelsOf(withModelsOf(state.accounts, binding.account, there), binding.provider).filter(
        (model) => binding.modelChoice === undefined || model.id !== DEFAULT_MODEL,
      )
    : [];
  const chosen = binding?.modelChoice === "needed" ? null : (binding?.model ?? null);
  const current = models.find((model) => model.id === chosen);
  const choose = async (model: CatalogModel) => {
    if (pressing.current || shown === null || !binding) return;
    if (model === current) return onSaved();
    pressing.current = true;
    setFailure(null);
    setSaving(true);
    try {
      await send({
        type: "setBotModel",
        botId: bot.id,
        model: model.id,
        effort: effortFor(model, binding.effort),
        shownEffort: binding.effort,
        stamp: editStamp(client.store.get(), shown),
      });
      AccessibilityInfo.announceForAccessibilityWithOptions("Model saved", { queue: true });
      // Back may have opened another page by now, and this would close it.
      if (mounted.current) onSaved();
    } catch (error) {
      const reason = refusalWords(error, redactExcerpt);
      setFailure({ model, reason });
      AccessibilityInfo.announceForAccessibilityWithOptions(reason, { queue: true });
    } finally {
      pressing.current = false;
      setSaving(false);
    }
  };
  return (
    <ModelChoices
      models={models}
      selected={binding?.provider && chosen ? { provider: binding.provider, model: chosen } : null}
      current={current}
      engine
      busy={saving || shown === null}
      saving={saving ? "Saving…" : null}
      failure={failure && { reason: failure.reason, retry: () => void choose(failure.model) }}
      held={bot.google?.choice}
      onChoose={(model) => void choose(model)}
      footer={BOT_MODEL_NOTE}
    />
  );
}

/**
 * A model list, a chat's or a bot's: a filter once it is long, what a choice is doing or why it
 * failed, the chosen model first where the list doesn't have it, then a row a model. `footer` is a
 * grey note under the rows, and `children` go under that. `held`: why the bot can't have a model
 * marked `noGoogle` (`Bot.google.choice`), which is held with that line, as on the Mac.
 */
function ModelChoices({
  models,
  selected,
  current,
  engine,
  busy,
  saving,
  failure,
  held,
  onChoose,
  footer,
  children,
}: {
  models: readonly CatalogModel[];
  selected: Pick<ModelRef, "provider" | "model"> | null;
  current: CatalogModel | undefined;
  engine: boolean;
  busy: boolean;
  saving: string | null;
  failure: { reason: string; retry: () => void } | null;
  held?: string | undefined;
  onChoose: (model: CatalogModel) => void;
  footer?: string;
  children?: ReactNode;
}) {
  const { c } = useTheme();
  const { client, redact, redactExcerpt = redact } = useRuntime();
  const [query, setQuery] = useState("");
  const groups = modelGroups(models, query, redact);
  return (
    <>
      {models.length >= FILTER_AT && (
        <View style={{ paddingHorizontal: S["space-4"], paddingBottom: S["space-2"] }}>
          <TextInput
            testID="task-model-filter"
            accessibilityLabel="Filter models"
            placeholder="Filter models"
            placeholderTextColor={c["text-muted"]}
            autoCorrect={false}
            autoCapitalize="none"
            value={query}
            onChangeText={setQuery}
            style={{
              backgroundColor: c["bg-bubble"],
              borderRadius: S["radius-md"],
              color: c.text,
              fontFamily: FONTS.regular,
              fontSize: S["text-md"],
              minHeight: TOUCH.taskRow,
              padding: S["space-3"],
            }}
          />
        </View>
      )}
      <Page>
        {(saving || failure) && (
          <Section>
            {saving && (
              <Words testID="task-model-saving" color="text-muted">
                {saving}
              </Words>
            )}
            {failure && (
              <>
                <Words>{failure.reason}</Words>
                <UIButton label="Try again" onPress={failure.retry} />
              </>
            )}
          </Section>
        )}
        {((selected && !current) || groups.size === 0) && (
          <Section>
            {selected && !current && (
              <ChoiceRow
                label={redactExcerpt(
                  engine
                    ? modelName(
                        client.store.get().accounts.models,
                        `${selected.provider}/${selected.model}`,
                      )
                    : selected.model,
                )}
                selected
                disabled
                onPress={() => {}}
                testID="task-model-current"
              />
            )}
            {groups.size === 0 && (
              <Words color="text-muted">
                {query.trim() ? "No matching models" : "No models listed"}
              </Words>
            )}
          </Section>
        )}
        {[...groups].map(([provider, models], index) => (
          // On the engine every model is the bot's agent's: its default row names it.
          <Section
            key={provider}
            {...(!engine && { title: providerName(redact(provider)) })}
            {...(footer &&
              index === groups.size - 1 && {
                footer: (
                  <Words testID="model-choices-note" color="text-muted">
                    {footer}
                  </Words>
                ),
              })}
          >
            {models.map((model) => {
              // What the agent's default runs today, and what to read before choosing it (#5406).
              const note = engine ? modelNote(model, held) : undefined;
              return (
                <ChoiceRow
                  key={model.id}
                  label={redact(engine ? (model.name ?? model.id) : model.id)}
                  detail={note && redact(note)}
                  selected={model === current}
                  disabled={busy || !model.available || (held !== undefined && !!model.noGoogle)}
                  unavailable={!model.available}
                  testID="task-model-choice"
                  onPress={() => onChoose(model)}
                />
              );
            })}
          </Section>
        ))}
        {children}
      </Page>
    </>
  );
}

/** The system's switch, its line under it as the section's footer. */
function FastMode({
  on,
  line,
  off,
  onSwitch,
}: {
  on: boolean;
  line: string;
  off: boolean;
  onSwitch: (on: boolean) => void;
}) {
  return (
    <Section
      footer={
        <Words testID="task-fast-mode-line" color="text-muted">
          {line}
        </Words>
      }
    >
      <Toggle
        testID="task-fast-mode"
        label={FAST_MODE_LABEL}
        isOn={on}
        onIsOnChange={(next) => {
          if (next !== on) void Haptics.selectionAsync().catch(() => {});
          onSwitch(next);
        }}
        modifiers={[disabled(off)]}
      />
    </Section>
  );
}

/** The page's grouped list, in the app's colours. */
function Page({ children }: { children: ReactNode }) {
  const { c, scheme } = useTheme();
  return (
    <Host style={{ flex: 1 }} colorScheme={scheme}>
      <List
        modifiers={[
          listStyle("insetGrouped"),
          scrollContentBackground("hidden"),
          background(c.bg),
          tint(c.accent),
        ]}
      >
        {children}
      </List>
    </Host>
  );
}

/**
 * A group of rows on the app's card colour, as on the profile: iOS's own row colour is the page's
 * white in light mode.
 */
function Section(props: ComponentProps<typeof ListSection>) {
  const { c } = useTheme();
  return <ListSection {...props} modifiers={[listRowBackground(c["bg-bubble"])]} />;
}

function Words({
  children,
  color = "text",
  testID,
}: {
  children: string;
  color?: "text" | "text-muted";
  testID?: string;
}) {
  const { c } = useTheme();
  return (
    <UIText {...(testID && { testID })} modifiers={[foregroundStyle(c[color])]}>
      {children}
    </UIText>
  );
}

/** One choice of a list, as iOS's own: the row is the button, the system checkmark marks the one set. */
function ChoiceRow({
  label,
  detail,
  selected,
  disabled: off = false,
  unavailable = false,
  onPress,
  testID,
}: {
  label: string;
  /** One grey line under the label, saying what the choice is. */
  detail?: string | undefined;
  selected: boolean;
  disabled?: boolean;
  unavailable?: boolean;
  onPress: () => void;
  testID: string;
}) {
  const { c } = useTheme();
  const note = unavailable ? "Not available" : detail;
  return (
    <UIButton
      testID={testID}
      onPress={() => {
        if (!selected) void Haptics.selectionAsync().catch(() => {});
        onPress();
      }}
      modifiers={[
        disabled(off),
        accessibilityLabel(note ? `${label}, ${note}` : label),
        ...(selected ? [accessibilityAddTraits(["isSelected"])] : []),
      ]}
    >
      <HStack modifiers={[contentShape(shapes.rectangle())]}>
        <VStack alignment="leading" spacing={2}>
          <Words color={unavailable ? "text-muted" : "text"}>{label}</Words>
          {note ? (
            <UIText
              modifiers={[font({ textStyle: "subheadline" }), foregroundStyle(c["text-muted"])]}
            >
              {note}
            </UIText>
          ) : null}
        </VStack>
        <Spacer />
        {selected ? <Image systemName="checkmark" color={c.accent} /> : null}
      </HStack>
    </UIButton>
  );
}
