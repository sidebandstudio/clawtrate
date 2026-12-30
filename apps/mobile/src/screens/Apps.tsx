// The apps a person kept, as a system list: the pinned first, each with its bot and when it last
// changed. Alone on the iPhone and the folded Duo; on the open Duo the list pane, the app beside it.

import { type AppSummary, type ClawtrateState } from "@clawtrate/core";
import {
  Button as UIButton,
  ContentUnavailableView,
  ContextMenu,
  HStack,
  Host,
  Image,
  List,
  Section,
  SwipeActions,
  Text as UIText,
  VStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityAddTraits,
  accessibilityLabel,
  background,
  buttonStyle,
  contentShape,
  font,
  foregroundStyle,
  frame,
  ignoreSafeArea,
  listRowBackground,
  listRowInsets,
  listStyle,
  padding,
  scrollContentBackground,
  shapes,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { View } from "react-native";
import type { AppActions } from "../app-actions.ts";
import { PlusIcon } from "../components/icons.tsx";
import { NavBar, useNavBar } from "../components/NavBar.tsx";
import { ClockRow, ScreenFrame } from "../components/ScreenFrame.tsx";
import { BackButton } from "../components/Top.tsx";
import { mainButton, PageTitle, RoundButton } from "../components/ui.tsx";
import { useFoldedVerticalBar, useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import {
  APP_SYMBOLS,
  APPS_WORDS as W,
  appLine,
  appRights,
  appTile,
  keptApps,
} from "../presentation/apps.ts";
import { barAction, barBack } from "../presentation/vertical-bar.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";

export function Apps({
  state,
  now,
  pane,
  openId = null,
  actions,
  covered = false,
  onBack,
  onOpen,
  onDeleted,
  onNew,
}: {
  state: ClawtrateState;
  now: number;
  pane?: "list" | undefined;
  /** The app beside the list. */
  openId?: string | null;
  actions: AppActions;
  covered?: boolean;
  onBack: () => void;
  onOpen: (id: string) => void;
  onDeleted: () => void;
  /** Absent where no bot here can be asked for one. */
  onNew?: (() => void) | undefined;
}) {
  const { c, scheme } = useTheme();
  const { redact } = useRuntime();
  const navBar = useNavBar();
  // On the folded Duo iOS draws the system bar's items in the vertical bar: the rail is there
  // either way, and the page keeps clear of it.
  const folded = useFoldedVerticalBar();
  const vertical = useVerticalBar();
  const foldedBar = useFoldedVerticalBar(!covered && !navBar);
  const apps = keptApps(state);
  const pinned = apps.filter((app) => app.pinnedAt !== null);
  const rights = appRights(state);
  const row = (app: AppSummary) => (
    <AppRow
      key={app.id}
      app={app}
      line={appLine(app, state.bots, now, redact)}
      selected={app.id === openId}
      rights={rights}
      actions={actions}
      onOpen={() => onOpen(app.id)}
    />
  );
  const deleted = rights.manage && actions.deleted;
  return (
    <ScreenFrame
      top={!navBar}
      rail={folded || !!pane}
      pane={pane}
      style={{ flex: 1, backgroundColor: c.bg }}
      testID="apps-screen"
    >
      {navBar && (
        <NavBar
          title={W.title}
          large
          items={onNew ? [{ id: "new-app", label: W.newApp, symbol: "plus", onPress: onNew }] : []}
        />
      )}
      {foldedBar && (
        <VerticalBar
          actions={[
            barBack("Back to Home", onBack),
            ...(onNew ? [barAction("new-app", "plus", W.newApp, "pinned", onNew)] : []),
          ]}
        />
      )}
      {!navBar && (
        <ClockRow
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: S["space-3"],
            padding: S["space-4"],
          }}
        >
          {!vertical && <BackButton label="Back to Home" onPress={onBack} />}
          <View style={{ flex: 1 }}>
            <PageTitle size={TOUCH.bodyText} weight="medium" testID="apps-title">
              {W.title}
            </PageTitle>
          </View>
          {!foldedBar && onNew && (
            <RoundButton label={W.newApp} testID="new-app" onPress={onNew}>
              <PlusIcon color={c.text} />
            </RoundButton>
          )}
        </ClockRow>
      )}
      <Host style={{ flex: 1 }} colorScheme={scheme}>
        <List
          modifiers={[
            listStyle("insetGrouped"),
            scrollContentBackground("hidden"),
            background(c.bg),
            // A page on the rail already sits clear of the vertical bar.
            ...(foldedBar || pane
              ? [ignoreSafeArea({ regions: "container", edges: "horizontal" })]
              : []),
          ]}
        >
          {deleted && (
            <Section modifiers={[listRowBackground(c["bg-bubble"])]}>
              <HStack spacing={12} testID="app-deleted">
                <UIText
                  modifiers={[
                    font({ textStyle: "body" }),
                    foregroundStyle(c["text-muted"]),
                    frame({ maxWidth: Infinity, alignment: "leading" }),
                  ]}
                >
                  {W.deleted(redact(deleted.name))}
                </UIText>
                <UIButton
                  testID="app-undo"
                  label={W.undo}
                  onPress={actions.undo}
                  modifiers={[buttonStyle("bordered"), tint(c.accent)]}
                />
              </HStack>
            </Section>
          )}
          {apps.length === 0 && !deleted && (
            <Section>
              <ContentUnavailableView
                testID="apps-empty"
                title={W.emptyTitle}
                description={W.empty}
                actions={
                  onNew && (
                    <UIButton
                      testID="new-app-empty"
                      label={W.newApp}
                      onPress={onNew}
                      modifiers={mainButton(c)}
                    />
                  )
                }
                modifiers={[listRowBackground("transparent")]}
              />
            </Section>
          )}
          {pinned.length > 0 && <Section title="Pinned">{pinned.map(row)}</Section>}
          {apps.length > pinned.length && (
            <Section {...(pinned.length > 0 && { title: "Others" })}>
              {apps.slice(pinned.length).map(row)}
            </Section>
          )}
          <Section modifiers={[listRowBackground(c["bg-bubble"])]}>
            <UIButton
              testID="apps-recently-deleted"
              onPress={onDeleted}
              modifiers={[buttonStyle("plain"), accessibilityLabel(W.recentlyDeleted)]}
            >
              <HStack modifiers={[frame({ minHeight: 44 }), contentShape(shapes.rectangle())]}>
                <UIText
                  modifiers={[
                    font({ textStyle: "body" }),
                    foregroundStyle(c.text),
                    frame({ maxWidth: Infinity, alignment: "leading" }),
                  ]}
                >
                  {W.recentlyDeleted}
                </UIText>
                <Image systemName="chevron.right" color={c["text-muted"]} />
              </HStack>
            </UIButton>
          </Section>
        </List>
      </Host>
    </ScreenFrame>
  );
}

function AppRow({
  app,
  line,
  selected,
  rights,
  actions,
  onOpen,
}: {
  app: AppSummary;
  line: string;
  selected: boolean;
  rights: ReturnType<typeof appRights>;
  actions: AppActions;
  onOpen: () => void;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const name = redact(app.name);
  const tile = appTile(app.tint);
  const isPinned = app.pinnedAt !== null;
  const pin = rights.use && (
    <UIButton
      label={isPinned ? W.unpin : W.pin}
      systemImage={isPinned ? "pin.slash" : "pin"}
      onPress={() => actions.pin(app)}
      modifiers={[tint(c.accent)]}
    />
  );
  const rename = rights.manage && (
    <UIButton label={W.rename} systemImage="pencil" onPress={() => actions.rename(app)} />
  );
  const remove = rights.manage && (
    <UIButton
      label={W.delete}
      systemImage="trash"
      role="destructive"
      onPress={() => actions.remove(app)}
    />
  );
  return (
    <SwipeActions
      modifiers={[
        listRowBackground(c["bg-bubble"]),
        // The translucent selection goes over the row fill and covers its insets too.
        ...(selected ? [listRowInsets({ top: 0, leading: 0, bottom: 0, trailing: 0 })] : []),
      ]}
    >
      <ContextMenu>
        <ContextMenu.Items>
          {pin}
          {rename}
          {remove}
        </ContextMenu.Items>
        <ContextMenu.Trigger>
          <UIButton
            testID={`app-${app.id}`}
            onPress={onOpen}
            modifiers={[
              buttonStyle("plain"),
              accessibilityLabel([name, line].filter(Boolean).join(", ")),
              ...(selected ? [accessibilityAddTraits(["isSelected"])] : []),
            ]}
          >
            <HStack
              spacing={12}
              modifiers={[
                frame({ maxWidth: Infinity, alignment: "leading" }),
                ...(selected
                  ? [padding({ horizontal: 20, vertical: 15 }), background(c["bg-selected"])]
                  : []),
                contentShape(shapes.rectangle()),
              ]}
            >
              <Image
                systemName={APP_SYMBOLS[app.icon]}
                color={tile.symbol}
                modifiers={[
                  font({ size: 17 }),
                  frame({ width: 36, height: 36 }),
                  background(tile.fill, shapes.roundedRectangle({ cornerRadius: 9 })),
                ]}
              />
              <VStack alignment="leading" spacing={2}>
                <UIText
                  modifiers={[
                    font({ textStyle: "body", weight: "semibold" }),
                    foregroundStyle(c.text),
                  ]}
                >
                  {name}
                </UIText>
                <UIText
                  modifiers={[font({ textStyle: "subheadline" }), foregroundStyle(c["text-muted"])]}
                >
                  {line}
                </UIText>
              </VStack>
            </HStack>
          </UIButton>
        </ContextMenu.Trigger>
      </ContextMenu>
      {pin && <SwipeActions.Actions edge="leading">{pin}</SwipeActions.Actions>}
      {remove && (
        <SwipeActions.Actions edge="trailing" allowsFullSwipe={false}>
          {remove}
          {rename}
        </SwipeActions.Actions>
      )}
    </SwipeActions>
  );
}
