// A bot's rules on iPhone, in a system grouped form: what the engine stops the bot from doing,
// whether each holds, what it asks about first, what it does without asking, what can be added, and
// the only files it may change. The words are the Mac's (`packages/ui/src/bots/rule-words.ts`).
import type {
  AllowedAction,
  Bot,
  BotRulesChange,
  ClawtrateState,
  WorkspaceEntry,
} from "@clawtrate/core";
import {
  Button as UIButton,
  Form,
  HStack,
  Host,
  Image as UIImage,
  Menu,
  Section,
  Spacer,
  SwipeActions,
  Text as UIText,
  VStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  accessibilityHint,
  accessibilityLabel,
  background,
  buttonStyle,
  contentShape,
  disabled,
  font,
  foregroundStyle,
  frame,
  listRowBackground,
  multilineTextAlignment,
  scrollContentBackground,
  shapes,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";
import {
  ALLOWED_LABEL,
  allowedAskedLine,
  allowedFileNote,
  allowedLead,
  hasAskRule,
  mayNotAskAgain,
  allowedOnlyOn,
  allowedRemoved,
  allowedRow,
  ASK_FIRST_GROUP,
  askFirstAround,
  askFirstLead,
  askHolds,
  type AskOffer,
  askRows,
  cantAskNote,
  ONLY_FILES_LABEL,
  ONLY_FILES_LINE,
  RULE_KINDS,
  type RuleChoiceKind,
  RULES_AGENTS,
  RULES_APART,
  ruleChoices,
  ruleRows,
  rulesLead,
  takenIn,
  toolChoices,
  toolsLater,
  withOnlyFiles,
  withRule,
  type RuleTone,
} from "../../../../packages/ui/src/bots/rule-words.ts";
import { editStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { refusalWords } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { useTheme } from "../theme/index.ts";
import { dotColor } from "./ui.tsx";

const DOTS = { ok: "connected", warn: "connecting", bad: "error" } as const;

type Tone = "text" | "text-muted" | "danger" | "warn";

function Words({
  children,
  color = "text",
  sub = false,
  testID,
}: {
  children: string;
  color?: Tone;
  sub?: boolean;
  testID?: string;
}) {
  const { c } = useTheme();
  return (
    <UIText
      {...(testID ? { testID } : {})}
      modifiers={[font({ textStyle: sub ? "subheadline" : "body" }), foregroundStyle(c[color])]}
    >
      {children}
    </UIText>
  );
}

/** How well a rule holds: its word after a dot, a faint one while that isn't known. */
function Status({ word, tone }: { word: string; tone: RuleTone | null }) {
  const { c } = useTheme();
  return (
    <>
      <UIImage
        systemName="circle.fill"
        size={8}
        color={dotColor(c, tone === null ? "off" : DOTS[tone])}
        modifiers={[accessibilityHidden()]}
      />
      <Words color="text-muted" sub>
        {word}
      </Words>
    </>
  );
}

const hintColor = (tone: RuleTone): Tone => (tone === "bad" ? "danger" : "warn");

const fileKey = (bot: Bot, paths = bot.rules?.writeOnly) => JSON.stringify([bot.id, paths]);

export function ProfileRules({
  bot,
  agent,
  decides,
  name,
  shown,
  offer,
  state,
}: {
  bot: Bot;
  /** The bot's agent program (`claude`, `codex`), for its statuses' words. */
  agent: string | null;
  /** That one, where it decides by itself when it asks. */
  decides: string | undefined;
  name: string;
  shown: ShownStamp | null;
  /** What the bot can be made to ask about first; undefined on an engine that can't, for the page without it. */
  offer: AskOffer | undefined;
  state: Pick<ClawtrateState, "connection" | "workMachines" | "t3Code">;
}) {
  const { client, send, redactExcerpt } = useRuntime();
  const { c, scheme } = useTheme();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [whyShown, setWhyShown] = useState<string | null>(null);
  // shortcut: the folder's first page at its top level only; a deeper path waits for a tree picker.
  const [entries, setEntries] = useState<readonly WorkspaceEntry[]>([]);
  const [picked, setPicked] = useState<{ from: string; paths: string[] } | null>(null);
  const savedFiles = fileKey(bot);
  const home =
    state.connection.computer === "this computer" ? undefined : state.connection.computer;
  const showComputer =
    bot.worksOn !== undefined || bot.allowed?.some((action) => action.on !== undefined);
  if (picked && picked.from !== savedFiles) setPicked(null);
  useEffect(() => {
    let live = true;
    send({ type: "listWorkspace", botId: bot.id, path: "", offset: 0 }).then(
      (page) => live && setEntries(page.entries),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [send, bot.id]);

  const change = (
    command:
      | { type: "setBotRules"; rules: BotRulesChange | null; unask?: string[] }
      | { type: "setBotAskFirst"; add: string[]; remove: string[] }
      | { type: "removeAllowedAction"; action: AllowedAction },
    said: string,
  ) => {
    const now = client.store.get();
    if (!shown || !now.connection.canManage) return;
    setBusy(true);
    setFailure(undefined);
    send({ ...command, botId: bot.id, stamp: editStamp(now, shown) })
      .then(() => AccessibilityInfo.announceForAccessibility(said))
      .catch((error: unknown) => setFailure(refusalWords(error, redactExcerpt)))
      .finally(() => setBusy(false));
  };
  // A press can arrive after the engine updated the list but before the buttons redraw.
  const write = (edit: (current: Bot) => BotRulesChange | null | undefined, said: string) => {
    const current = client.store.get().bots.find((each) => each.id === bot.id);
    if (!current) return;
    const rules = edit(current);
    if (rules !== undefined) change({ type: "setBotRules", rules }, said);
  };
  const remove = (key: string, said: string) =>
    write(
      (current) => ruleRows(current.rules, agent, name).find((row) => row.key === key)?.without,
      said,
    );
  // On an engine that can't ask first, a tool can only be turned off, as each rule says it.
  const linesOf = (current: Bot) =>
    offer
      ? toolChoices(current, agent, offer, state.t3Code === true)
      : ruleChoices(current).map(({ pattern, title, detail }) => ({
          key: pattern,
          title,
          detail,
          patterns: [pattern],
          asks: false,
        }));
  // Either list takes the tool off the other, so none is on both.
  const add = (key: string, kind: RuleChoiceKind) => {
    const current = client.store.get().bots.find((each) => each.id === bot.id);
    const line = current && linesOf(current).find((each) => each.key === key);
    if (!line || (kind === "ask" && !line.asks)) return;
    const taken = takenIn(line, current.askFirst ?? []);
    change(
      kind === "ask"
        ? { type: "setBotAskFirst", add: line.patterns, remove: taken }
        : {
            type: "setBotRules",
            rules: withRule(current.rules, ...line.patterns),
            ...(taken.length > 0 && { unask: taken }),
          },
      "Rule added",
    );
  };

  const rows = ruleRows(bot.rules, agent, name);
  const asked = offer ? askRows(bot.askFirst ?? [], bot.rules?.deny, offer.held) : [];
  const around = askFirstAround(bot, agent, name);
  const askLead = around === null ? askFirstLead(name) : `${askFirstLead(name)} ${around}`;
  // Neither shows for a program that can't be held to it, but files already set, to take off.
  const ruled = agent !== null && RULES_AGENTS.includes(agent);
  const asks = bot.permissions !== "full";
  const files = picked?.paths ?? bot.rules?.writeOnly ?? [];
  const limited = bot.rules?.writeOnly !== undefined;
  const off = disabled(!shown || busy);
  const surface = listRowBackground(c["bg-bubble"]);
  return (
    <Host style={{ flex: 1 }} colorScheme={scheme}>
      <Form
        testID="profile-rules"
        modifiers={[scrollContentBackground("hidden"), background(c.bg), tint(c.accent)]}
      >
        <Section
          footer={<Words color="text-muted" sub>{`${rulesLead(name)} ${RULES_APART}`}</Words>}
          modifiers={[surface]}
        >
          {rows.length === 0 && asked.length === 0 ? (
            <Words color="text-muted" testID="profile-rules-none">
              {`No rules. ${name} works as it always has.`}
            </Words>
          ) : (
            rows.map((row) => {
              const spoken = [row.title, row.detail, row.statusWord].join(", ");
              const why = whyShown === row.key ? row.hint : null;
              const lines = (
                <HStack
                  spacing={12}
                  {...(row.hint === null ? { testID: `profile-rule-${row.key}` } : {})}
                  modifiers={[
                    frame({ maxWidth: Infinity, alignment: "leading" }),
                    contentShape(shapes.rectangle()),
                  ]}
                >
                  <VStack alignment="leading" spacing={2}>
                    <Words>{row.title}</Words>
                    <Words color="text-muted" sub>
                      {row.detail}
                    </Words>
                    {why !== null && (
                      <Words color={hintColor(row.tone)} sub>
                        {why}
                      </Words>
                    )}
                  </VStack>
                  <Spacer />
                  <Status word={row.statusWord} tone={row.tone} />
                  {row.hint !== null && <UIImage systemName="info.circle" color={c.accent} />}
                </HStack>
              );
              return (
                <SwipeActions key={row.key} modifiers={[surface]}>
                  {/* A swipe row splits its content's label up; a button's stays whole. */}
                  {row.hint === null ? (
                    lines
                  ) : (
                    <UIButton
                      testID={`profile-rule-${row.key}`}
                      onPress={() => setWhyShown(why !== null ? null : row.key)}
                      modifiers={[
                        buttonStyle("plain"),
                        accessibilityLabel(why !== null ? `${spoken}, ${why}` : spoken),
                        accessibilityHint(why !== null ? "Hides why" : "Shows why"),
                      ]}
                    >
                      {lines}
                    </UIButton>
                  )}
                  <SwipeActions.Actions edge="trailing" allowsFullSwipe={false}>
                    <UIButton
                      label="Remove"
                      systemImage="trash"
                      role="destructive"
                      onPress={() => remove(row.key, "Rule removed")}
                    />
                  </SwipeActions.Actions>
                </SwipeActions>
              );
            })
          )}
        </Section>
        {offer && asked.length > 0 ? (
          <Section
            title={ASK_FIRST_GROUP}
            footer={
              <Words color="text-muted" sub>
                {askLead}
              </Words>
            }
            modifiers={[surface]}
          >
            {asked.map((row) => {
              const { word, tone, line } = askHolds(row, agent, bot, offer, name);
              return (
                <SwipeActions key={row.key} modifiers={[surface]}>
                  <HStack
                    testID={`profile-ask-first-${row.patterns[0]}`}
                    spacing={12}
                    modifiers={[frame({ maxWidth: Infinity, alignment: "leading" })]}
                  >
                    <VStack alignment="leading" spacing={2}>
                      <Words>{row.title}</Words>
                      {row.detail !== null && (
                        <Words color="text-muted" sub>
                          {row.detail}
                        </Words>
                      )}
                      {line !== null && (
                        <Words color={hintColor(tone ?? "warn")} sub>
                          {line}
                        </Words>
                      )}
                    </VStack>
                    <Spacer />
                    {word !== null && <Status word={word} tone={tone} />}
                  </HStack>
                  <SwipeActions.Actions edge="trailing" allowsFullSwipe={false}>
                    <UIButton
                      label="Remove"
                      systemImage="trash"
                      role="destructive"
                      onPress={() =>
                        change(
                          { type: "setBotAskFirst", add: [], remove: row.patterns },
                          "Rule removed",
                        )
                      }
                    />
                  </SwipeActions.Actions>
                </SwipeActions>
              );
            })}
          </Section>
        ) : null}
        {bot.allowed !== undefined ? (
          <Section
            title={ALLOWED_LABEL}
            footer={
              <Words color="text-muted" sub>
                {[
                  allowedLead(
                    name,
                    asks,
                    decides,
                    hasAskRule(bot),
                    bot.allowed.some((action) => mayNotAskAgain(action, bot.rules)),
                  ),
                  allowedAskedLine(bot, name),
                ]
                  .filter(Boolean)
                  .join(" ")}
              </Words>
            }
            modifiers={[surface]}
          >
            {bot.allowed.map((action, index) => {
              const row = allowedRow(action);
              const note = allowedFileNote(bot.rules, action);
              const computer =
                action.on === undefined
                  ? home
                  : state.workMachines?.find((machine) => machine.id === action.on)?.name;
              return (
                <SwipeActions key={JSON.stringify(action)} modifiers={[surface]}>
                  <VStack
                    testID={`profile-allowed-${index}`}
                    alignment="leading"
                    spacing={2}
                    modifiers={[frame({ maxWidth: Infinity, alignment: "leading" })]}
                  >
                    <Words>{row.title}</Words>
                    <UIText
                      modifiers={[
                        font({ textStyle: "subheadline", design: "monospaced" }),
                        foregroundStyle(c["text-muted"]),
                      ]}
                    >
                      {redactExcerpt(row.detail)}
                    </UIText>
                    {showComputer && (
                      <Words color="text-muted" sub>
                        {redactExcerpt(allowedOnlyOn(computer))}
                      </Words>
                    )}
                    {note && (
                      <Words color="text-muted" sub>
                        {note}
                      </Words>
                    )}
                  </VStack>
                  <SwipeActions.Actions edge="trailing" allowsFullSwipe={false}>
                    <UIButton
                      label="Remove"
                      systemImage="trash"
                      role="destructive"
                      onPress={() =>
                        change(
                          { type: "removeAllowedAction", action },
                          allowedRemoved(name, asks, decides, hasAskRule(bot), action, bot.rules),
                        )
                      }
                    />
                  </SwipeActions.Actions>
                </SwipeActions>
              );
            })}
          </Section>
        ) : null}
        <Section
          title="Add a rule"
          {...(ruled && bot.tools === undefined
            ? {
                footer: (
                  <Words color="text-muted" sub>
                    {toolsLater(name)}
                  </Words>
                ),
              }
            : {})}
          modifiers={[surface]}
        >
          {linesOf(bot).map((line) => {
            const cantAsk = offer ? cantAskNote(line, agent, bot, offer, name) : null;
            const lines = (
              <HStack spacing={12}>
                <UIImage systemName="plus.circle.fill" color={c.accent} />
                {/* A menu's label centres the lines of a text that wraps. */}
                <VStack
                  alignment="leading"
                  spacing={2}
                  modifiers={[multilineTextAlignment("leading")]}
                >
                  <Words>{line.title}</Words>
                  {line.detail !== null && (
                    <Words color="text-muted" sub>
                      {line.detail}
                    </Words>
                  )}
                  {cantAsk !== null && (
                    <Words color="text-muted" sub>
                      {cantAsk}
                    </Words>
                  )}
                </VStack>
                <Spacer />
              </HStack>
            );
            const spoken = [line.title, line.detail, cantAsk].filter(Boolean).join(", ");
            const testID = `profile-rule-add-${line.patterns[0]}`;
            if (!offer)
              return (
                <UIButton
                  key={line.key}
                  testID={testID}
                  onPress={() => add(line.key, "deny")}
                  modifiers={[off, accessibilityLabel(`Add ${spoken}`)]}
                >
                  {lines}
                </UIButton>
              );
            // As on the Mac: a tool, then what it is to be, "Can't use" or "Ask first" where it can.
            const kinds: RuleChoiceKind[] = line.asks ? ["deny", "ask"] : ["deny"];
            return (
              <Menu
                key={line.key}
                testID={testID}
                label={lines}
                modifiers={[off, accessibilityLabel(`Add a rule: ${spoken}`)]}
              >
                {kinds.map((kind) => (
                  // A menu's button with two texts shows the second under the first.
                  <UIButton
                    key={kind}
                    testID={`${testID}-${kind}`}
                    onPress={() => add(line.key, kind)}
                  >
                    <UIText>{RULE_KINDS[kind].label}</UIText>
                    <UIText>{RULE_KINDS[kind].note}</UIText>
                  </UIButton>
                ))}
              </Menu>
            );
          })}
        </Section>
        {ruled || limited ? (
          <Section
            title={ONLY_FILES_LABEL}
            footer={
              <Words color="text-muted" sub>
                {ONLY_FILES_LINE}
              </Words>
            }
            modifiers={[surface]}
          >
            {entries.map((entry) => {
              const chosen = files.includes(entry.path);
              const label = entry.kind === "directory" ? `${entry.name}/` : entry.name;
              return (
                <UIButton
                  key={entry.path}
                  testID={`profile-rule-file-${entry.path}`}
                  onPress={() => {
                    const paths = chosen
                      ? files.filter((each) => each !== entry.path)
                      : [...files, entry.path];
                    setPicked(
                      fileKey(bot, paths) === savedFiles ? null : { from: savedFiles, paths },
                    );
                  }}
                  modifiers={[off, accessibilityLabel(chosen ? `${label}, chosen` : label)]}
                >
                  <HStack>
                    <Words>{label}</Words>
                    <Spacer />
                    {chosen ? <UIImage systemName="checkmark" color={c.accent} /> : null}
                  </HStack>
                </UIButton>
              );
            })}
            <UIButton
              testID="profile-rules-files-save"
              label={limited ? "Save files" : `Use ${ONLY_FILES_LABEL}`}
              onPress={() =>
                write(
                  (current) =>
                    fileKey(current) === savedFiles
                      ? withOnlyFiles(current.rules, files)
                      : undefined,
                  "Files saved",
                )
              }
              modifiers={[disabled(!shown || busy || (limited && picked === null))]}
            />
            {limited ? (
              <UIButton
                testID="profile-rules-files-any"
                label="Allow any file"
                role="destructive"
                onPress={() => remove("write-only", "Any file allowed")}
                modifiers={[off]}
              />
            ) : null}
          </Section>
        ) : null}
        {failure ? (
          <Section modifiers={[listRowBackground(c["danger-soft"])]}>
            <Words color="danger" testID="profile-rules-failure">
              {failure}
            </Words>
          </Section>
        ) : null}
      </Form>
    </Host>
  );
}
