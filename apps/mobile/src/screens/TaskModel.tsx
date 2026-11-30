import {
  activeRun,
  parseModelRef,
  type Bot,
  type ConnectionState,
  type GatewayStamp,
  type Task,
  type TaskModelPatch,
  type TaskModels,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Pressable, TextInput, View } from "react-native";
import { levelWord, providerName } from "../../../../packages/ui/src/bots/words.ts";
import { Button, Txt } from "../components/ui.tsx";
import { refusalWords } from "../presentation/composer.ts";
import {
  chosenModelPatch,
  modelGroups,
  OWN_MODEL,
  rememberModelChange,
  taskModelHere,
} from "../presentation/task-model.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";

const TOO_OLD = "This gateway is too old to change a chat's model.";
const FILTER_AT = 12;

function Choice({
  label,
  selected,
  disabled,
  unavailable = false,
  onPress,
  testID,
}: {
  label: string;
  selected: boolean;
  disabled: boolean;
  unavailable?: boolean;
  onPress: () => void;
  testID: string;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      accessibilityLabel={unavailable ? `${label}, Not available` : label}
      disabled={disabled}
      onPress={() => onPress()}
      testID={testID}
      style={({ pressed }) => ({
        backgroundColor: pressed || selected ? c["bg-selected"] : c["bg-bubble"],
        paddingHorizontal: S["space-3"],
        paddingVertical: S["space-2"],
        minHeight: TOUCH.taskRow,
        borderRadius: S["radius-md"],
        justifyContent: "center",
      })}
    >
      <Txt color={unavailable ? "text-muted" : "text"}>
        {selected ? "✓ " : ""}
        {label}
      </Txt>
      {unavailable && (
        <Txt size={S["text-sm"]} color="text-muted">
          Not available
        </Txt>
      )}
    </Pressable>
  );
}

type CatalogRead = TaskModels | { status: "error"; reason: string };

export function TaskModel({
  task,
  bot,
  opened,
  connection,
  waiting,
  onSaved,
}: {
  task: Task;
  bot: Bot;
  opened: GatewayStamp;
  connection: ConnectionState;
  waiting: boolean;
  onSaved: () => void;
}) {
  const { c } = useTheme();
  const runtime = useRuntime();
  const { client, send, redact, redactExcerpt = redact } = runtime;
  const { key, botId, sessionId } = task;
  const { connectedAt } = connection;
  const [query, setQuery] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [catalog, setCatalog] = useState<CatalogRead | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ patch: TaskModelPatch; reason: string } | null>(null);
  const pressing = useRef(false);
  const shown = useRef(false);

  const here = () =>
    taskModelHere(client.store.get(), { key, botId, sessionId }, opened, connectedAt);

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

  const choose = (patch: TaskModelPatch) => {
    if (pressing.current || !here()) return;
    if (
      (patch.model === undefined || patch.model === (task.modelOverride ?? null)) &&
      (patch.thinkingLevel === undefined || patch.thinkingLevel === (task.effort ?? null))
    ) {
      onSaved();
      return;
    }
    const target = { key, botId, sessionId };
    const transcript = client.store.get().transcripts[key];
    const waits = waiting || !!(transcript && activeRun(transcript));
    const status = waits ? "From the next turn" : "Saving…";
    pressing.current = true;
    setFailure(null);
    setSaving(status);
    AccessibilityInfo.announceForAccessibilityWithOptions(status, { queue: true });
    void send({ type: "setTaskModel", task: target, stamp: opened, patch })
      .then(
        (receipt) => {
          rememberModelChange(runtime, target, opened, receipt);
          if (!shown.current || !here()) return;
          if (patch.model !== undefined)
            AccessibilityInfo.announceForAccessibilityWithOptions("Model saved", { queue: true });
          else
            AccessibilityInfo.announceForAccessibilityWithOptions("Effort saved", { queue: true });
          onSaved();
        },
        (error: unknown) => {
          if (!shown.current || !here()) return;
          const reason = refusalWords(error, redactExcerpt);
          setFailure({ patch, reason });
          AccessibilityInfo.announceForAccessibilityWithOptions(reason, { queue: true });
        },
      )
      .finally(() => {
        pressing.current = false;
        if (shown.current) setSaving(null);
      });
  };

  if (catalog === null) return <Txt color="text-muted">Loading models…</Txt>;
  if (catalog.status === "unsupported" || failure?.reason === TOO_OLD)
    return <Txt color="text-muted">{TOO_OLD}</Txt>;
  if (catalog.status === "error")
    return (
      <>
        <Txt accessibilityRole="alert">Couldn't load models. {catalog.reason}</Txt>
        <Button
          style={{ minHeight: TOUCH.taskRow }}
          label="Try again"
          onPress={() => {
            setCatalog(null);
            setAttempt(attempt + 1);
          }}
        />
      </>
    );

  const selected = parseModelRef(task.modelOverride ?? task.inheritedModel ?? bot.model);
  const current = catalog.models.find(
    (model) => selected?.provider === model.provider && selected.model === model.id,
  );
  const groups = modelGroups(catalog.models, query, redact);
  const disabled = saving !== null;
  return (
    <>
      {saving && (
        <Txt testID="task-model-saving" color="text-muted">
          {saving}
        </Txt>
      )}
      {failure && (
        <>
          <Txt accessibilityRole="alert">{failure.reason}</Txt>
          <Button
            style={{ minHeight: TOUCH.taskRow }}
            label="Try again"
            onPress={() => choose(failure.patch)}
          />
        </>
      )}
      {catalog.models.length >= FILTER_AT && (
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
      )}
      <View accessibilityRole="radiogroup" accessibilityLabel="Model" style={{ gap: S["space-2"] }}>
        {selected && !current && (
          <Choice
            label={redactExcerpt(selected.model)}
            selected
            disabled
            onPress={() => {}}
            testID="task-model-current"
          />
        )}
        {groups.size === 0 && (
          <Txt color="text-muted">{query.trim() ? "No matching models" : "No models listed"}</Txt>
        )}
        {[...groups].map(([provider, models]) => (
          <View key={provider} style={{ gap: S["space-2"] }}>
            <Txt accessibilityRole="header" weight="medium">
              {providerName(redact(provider))}
            </Txt>
            {models.map((model) => (
              <Choice
                key={model.id}
                label={redact(model.id)}
                selected={model === current}
                disabled={disabled || !model.available}
                unavailable={!model.available}
                testID="task-model-choice"
                onPress={() => choose(chosenModelPatch(model, task.effort))}
              />
            ))}
          </View>
        ))}
      </View>
      <Txt accessibilityRole="header" size={S["text-lg"]} weight="strong">
        Effort
      </Txt>
      {current?.available && current.levels.length > 0 ? (
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel="Effort"
          style={{ gap: S["space-2"] }}
        >
          {[...new Set(current.levels)].map((level) => (
            <Choice
              key={level}
              label={levelWord(redact(level))}
              selected={task.effort === level}
              disabled={disabled}
              testID="task-effort-choice"
              onPress={() => choose({ thinkingLevel: level })}
            />
          ))}
        </View>
      ) : (
        <Txt color="text-muted">{levelWord(null)}</Txt>
      )}
      <Button
        testID="task-model-inherit"
        label={OWN_MODEL}
        style={{ minHeight: TOUCH.taskRow }}
        disabled={disabled || (!task.modelOverride && !task.effort)}
        onPress={() => choose({ model: null, thinkingLevel: null })}
      />
    </>
  );
}
