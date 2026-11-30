// The connection screens (visual-language.md, section 10, at phone size): the
// welcome screen with the mark and its one action (and, for a gateway an earlier
// install saved, the choice to reconnect to it), the gateway's address with the
// notice for an unencrypted one, the step list while it connects and loads, the
// pending approval with the scopes this device signed and its command to copy,
// and the notice for a gateway on another protocol. The row of creatures stands
// at the foot. Every word comes from `@clawtrate/ui/connect-words`, as on the
// desktop, and nothing the gateway sent back shows a credential.

import { GATEWAY_SWITCH_WAITING, validateGatewayUrl } from "@clawtrate/core";
import type { ConnectionError, ConnectionState, DiscoveryState } from "@clawtrate/core";
import { ENSEMBLE, showEnsemble } from "../presentation/ensemble.ts";
import {
  CLEARTEXT_WORDS,
  CONNECT_WORDS as W,
  countdownWords,
  failureTitle,
  footWords,
  isCleartext,
  pairingLede,
  pairingScopes,
  PRODUCT_NAME,
  protocolLede,
  scopesDifferWords,
  scopeWords,
  setupSteps,
  SLOGAN,
} from "../presentation/connect-words.ts";
import { gatewayLabel } from "../../../../packages/ui/src/format.ts";
import { addressWords } from "../presentation/gateway-state.ts";
import * as Clipboard from "expo-clipboard";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Image,
  KeyboardAvoidingView,
  ScrollView,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import MARK from "../../assets/logo-mark.png";
import { addressAttemptInProgress, addressSubmission } from "../address.ts";
import { Creature } from "../components/Creature.tsx";
import { EyeIcon } from "../components/icons.tsx";
import { Button, Dot, Txt } from "../components/ui.tsx";
import { savedConnectAddress } from "../host/gateways.ts";
import { checkPairing } from "../gateway-actions.ts";
import { APP_VERSION } from "../host/index.ts";
import { localNetworkHint } from "../local-network.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";

const HOST = `iPhone ${APP_VERSION}`;

function Column({
  children,
  testID,
  onAccessibilityEscape,
}: {
  children: ReactNode;
  testID: string;
  onAccessibilityEscape?: () => void;
}) {
  const { c } = useTheme();
  const { height } = useWindowDimensions();
  const ensemble = showEnsemble(height);
  const { bottom } = useSafeAreaInsets();
  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={{ flex: 1, backgroundColor: c.bg }}
      onAccessibilityEscape={onAccessibilityEscape}
    >
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView
          testID={testID}
          keyboardShouldPersistTaps="handled"
          // The form is centred in the space above the creatures, which stand on the bottom edge.
          contentContainerStyle={{ flexGrow: 1, paddingBottom: ensemble ? 0 : bottom }}
        >
          <View
            style={{
              flexGrow: 1,
              justifyContent: "center",
              paddingHorizontal: S["space-4"],
              paddingVertical: S["space-8"],
            }}
          >
            <View
              style={{
                width: "100%",
                maxWidth: TOUCH.column,
                alignSelf: "center",
                gap: S["space-4"],
              }}
            >
              {children}
            </View>
          </View>
          {ensemble && <Ensemble />}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/**
 * The creatures along the foot (section 10), scaled to 60% on the phone, on
 * the screen's bottom edge. Decoration only; below 640 points of height they
 * are not shown, so the form fits by itself.
 */
function Ensemble() {
  return (
    <View
      testID="ensemble"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={{
        flexDirection: "row",
        justifyContent: "center",
        alignItems: "flex-end",
        overflow: "hidden",
        height: 90,
      }}
    >
      {ENSEMBLE.map(({ size, sink, lean, choice, variation }, index) => {
        const side = Math.round(size * 0.6);
        return (
          <View
            key={index}
            style={{
              marginBottom: Math.round(side * sink),
              marginHorizontal: -6,
              transform: [{ rotate: `${lean}deg` }],
            }}
          >
            <Creature choice={choice} variation={variation} size={side} animate={false} />
          </View>
        );
      })}
    </View>
  );
}

/** The product's mark, at 56 points with a 16 point radius. Named when no name is beside it. */
function Mark({ named }: { named: boolean }) {
  return (
    <Image
      source={MARK}
      style={{ width: 56, height: 56, borderRadius: 16, alignSelf: "center" }}
      accessible={named}
      accessibilityRole={named ? "image" : "none"}
      accessibilityLabel={named ? PRODUCT_NAME : undefined}
      testID="mark"
    />
  );
}

function Brand() {
  return (
    <View style={{ alignItems: "center", gap: S["space-2"] }}>
      <Mark named={false} />
      <Txt
        size={S["text-title"]}
        weight="strong"
        accessibilityRole="header"
        style={{ letterSpacing: -0.28 }}
      >
        {PRODUCT_NAME}
      </Txt>
      <Txt size={S["text-base"]} color="text-muted">
        {SLOGAN}
      </Txt>
    </View>
  );
}

function Foot({ children }: { children: string }) {
  return (
    <Txt
      testID="connect-foot"
      size={S["text-xs"]}
      color="text-faint"
      style={{ textAlign: "center" }}
    >
      {children}
    </Txt>
  );
}

/** A failure with an optional Try again button. */
function Failure({
  testID = "connect-error",
  title,
  message,
  code,
  onTryAgain,
}: {
  testID?: string;
  title: string;
  message: string;
  code?: string | null;
  onTryAgain?: () => void;
}) {
  const { c } = useTheme();
  return (
    <View
      testID={testID}
      accessibilityRole="alert"
      style={{
        backgroundColor: c["danger-soft"],
        borderRadius: S["radius-md"],
        padding: S["space-4"],
        gap: S["space-2"],
      }}
    >
      <Txt testID={`${testID}-title`} weight="medium">
        {title}
      </Txt>
      <Txt testID={`${testID}-message`} size={S["text-md"]}>
        {message}
      </Txt>
      {code && (
        <Txt
          testID={`${testID}-code`}
          size={S["text-xs"]}
          color="text-faint"
          style={{ fontFamily: FONTS.mono }}
        >
          {code}
        </Txt>
      )}
      {onTryAgain && <Button label={W.tryAgain} onPress={onTryAgain} testID="try-again" />}
    </View>
  );
}

export function UseAnotherGateway({
  gatewayUrl,
  onForgotten,
  label = W.useAnother,
  testID = "use-another",
}: {
  gatewayUrl: string | null;
  onForgotten: () => void;
  label?: string;
  testID?: string;
}) {
  const { gateways } = useRuntime();
  const [status, setStatus] = useState<"idle" | "forgetting" | "failed" | "waiting">("idle");
  const pending = useRef(false);
  const forget = async () => {
    if (pending.current) return;
    pending.current = true;
    setStatus("forgetting");
    const forgotten = gatewayUrl === null || (await gateways.remove(gatewayUrl, false));
    if (forgotten) onForgotten();
    pending.current = false;
    setStatus(forgotten ? "idle" : gateways.status().problem === "waiting" ? "waiting" : "failed");
  };
  const forgetting = status === "forgetting";
  return (
    <View style={{ gap: S["space-2"] }}>
      {status === "waiting" && (
        <Failure
          testID="forget-error"
          title="Couldn't switch gateways"
          message={GATEWAY_SWITCH_WAITING}
        />
      )}
      {status === "failed" && (
        <Failure testID="forget-error" title={W.forgetFailed} message={W.forgetAgain(label)} />
      )}
      <Button
        label={forgetting ? W.forgetting : label}
        variant="quiet"
        large
        disabled={forgetting}
        busy={forgetting}
        testID={testID}
        onPress={() => void forget()}
      />
    </View>
  );
}

/**
 * A connection error as the screen shows it: the gateway's words with any
 * credential this host holds scrubbed out, and, for a local gateway nobody
 * answered at, that iOS's Local Network permission may be the cause.
 */
function errorFor(error: ConnectionError, url: string | null, redact: (text: string) => string) {
  const local = localNetworkHint(error.code, url);
  return {
    title: failureTitle(error.code),
    message: redact([error.message, error.hint, local].filter(Boolean).join(" ")),
    code: redact(error.code),
  };
}

export function Welcome({
  onConnect,
  connection,
  gatewayLink,
}: {
  onConnect: () => void;
  gatewayLink?: ReactNode;
  connection: ConnectionState;
}) {
  const { send, redact } = useRuntime();
  // A gateway kept from an earlier install, or after Disconnect, is a choice, never a default.
  const saved = connection.status === "disconnected" ? connection.gatewayUrl : null;
  return (
    <Column testID="welcome">
      <Brand />
      <Button
        label={W.connect}
        variant="primary"
        large
        onPress={onConnect}
        testID="connect-a-gateway"
      />
      {saved && (
        <Button
          label={redact(W.reconnectTo(gatewayLabel(saved)))}
          large
          onPress={() => void send({ type: "retry" })}
          testID="reconnect-saved"
        />
      )}
      <Txt size={S["text-sm"]} color="text-faint" style={{ textAlign: "center" }}>
        {W.hint}
      </Txt>
      {gatewayLink}
      <Foot>{footWords("connect", connection, HOST)}</Foot>
    </Column>
  );
}

function Field({
  value,
  onChange,
  placeholder,
  label,
  secret = false,
  testID,
  onSubmit,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
  secret?: boolean;
  testID: string;
  onSubmit: () => void;
}) {
  const { c, scheme } = useTheme();
  return (
    <TextInput
      testID={testID}
      accessibilityLabel={label}
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={c["text-faint"]}
      keyboardAppearance={scheme}
      secureTextEntry={secret}
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      keyboardType={secret ? "default" : "url"}
      // Neither is a password or a user name to save.
      textContentType="none"
      autoComplete="off"
      returnKeyType="go"
      onSubmitEditing={onSubmit}
      style={{
        minHeight: TOUCH.large,
        borderRadius: 999,
        paddingHorizontal: S["space-5"],
        backgroundColor: c["bg-inset"],
        color: c.text,
        fontFamily: FONTS.regular,
        fontSize: TOUCH.bodyText,
      }}
    />
  );
}

export function Address({
  connection,
  onBack,
  gatewayLink,
  adding = false,
  onSubmitted,
}: {
  connection: ConnectionState;
  onBack: () => void;
  gatewayLink?: ReactNode;
  adding?: boolean;
  onSubmitted?: () => void;
}) {
  const { client, send, redact, gateways } = useRuntime();
  const [editedUrl, setEditedUrl] = useState<string | null>(null);
  const savedUrl = adding ? null : connection.gatewayUrl;
  const url = editedUrl ?? (savedUrl ? addressWords(savedUrl) : "");
  const [token, setToken] = useState("");
  const [submitError, setSubmitError] = useState<{ title: string; message: string } | null>(null);
  const submitting = useRef(false);
  const busy = !adding && addressAttemptInProgress(connection);
  const submit = async () => {
    if (submitting.current || (!adding && addressAttemptInProgress(client.state.connection)))
      return;
    const command = addressSubmission(savedUrl, editedUrl, token);
    if (!command) {
      setSubmitError(W.missingAddress);
      return;
    }
    submitting.current = true;
    setSubmitError(null);
    // The field is emptied before the screen changes: iOS offers to save what a
    // secure field holds when it goes, and this token is not one to keep there.
    setToken("");
    try {
      if (
        adding &&
        command.type === "connect" &&
        gateways.store.settings(validateGatewayUrl(command.url))
      )
        throw new Error("This gateway is already saved. Choose it in Gateways.");
      await send(
        command.type === "connect" && command.url === savedUrl
          ? { ...command, url: savedConnectAddress(savedUrl) }
          : command,
      );
      onSubmitted?.();
    } catch (error) {
      setSubmitError({
        title: failureTitle(null),
        message: redact(error instanceof Error ? error.message : String(error)),
      });
    } finally {
      submitting.current = false;
    }
  };
  const error = submitError
    ? { ...submitError, code: null }
    : !adding && connection.error
      ? errorFor(connection.error, connection.gatewayUrl, redact)
      : null;
  return (
    <Column testID="address" onAccessibilityEscape={onBack}>
      <Brand />
      <Txt accessibilityRole="header" weight="medium" style={{ textAlign: "center" }}>
        {W.connectTitle}
      </Txt>
      <Field
        testID="address-field"
        value={url}
        onChange={setEditedUrl}
        placeholder={W.address}
        label={W.address}
        onSubmit={submit}
      />
      {isCleartext(url) && <Cleartext />}
      <Field
        testID="token-field"
        value={token}
        onChange={setToken}
        placeholder={W.token}
        label={W.tokenLabel}
        secret
        onSubmit={submit}
      />
      {error && (
        <Failure
          title={error.title}
          message={error.message}
          code={error.code}
          onTryAgain={submit}
        />
      )}
      <Button
        label={busy ? W.connecting : W.connect}
        variant="primary"
        large
        disabled={busy}
        onPress={submit}
        testID="connect-button"
      />
      {(adding || !connection.gatewayUrl) && (
        <Button label="Back" variant="quiet" large onPress={onBack} testID="address-back" />
      )}
      {gatewayLink}
      <Txt size={S["text-sm"]} color="text-faint" style={{ textAlign: "center" }}>
        {W.hint}
      </Txt>
    </Column>
  );
}

/** That a ws: address off this device is not encrypted: said before connecting, never refused. */
export function Cleartext() {
  const { c } = useTheme();
  return (
    <View
      testID="cleartext"
      accessible
      accessibilityLabel={`${CLEARTEXT_WORDS.title}. ${CLEARTEXT_WORDS.body}`}
      style={{
        backgroundColor: c["warn-soft"],
        borderRadius: S["radius-md"],
        padding: S["space-3"],
        gap: S["space-1"],
      }}
    >
      <Txt weight="medium" size={S["text-md"]}>
        {CLEARTEXT_WORDS.title}
      </Txt>
      <Txt size={S["text-sm"]}>{CLEARTEXT_WORDS.body}</Txt>
    </View>
  );
}

/** Ticks twice a second for a countdown. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function StepGlyph({ state }: { state: "done" | "current" | "pending" }) {
  const { c } = useTheme();
  return (
    <View
      style={{
        width: 12,
        height: 12,
        borderRadius: 6,
        borderWidth: state === "pending" ? 1.6 : 0,
        borderColor: c["text-faint"],
        backgroundColor:
          state === "done" ? c["accent-line"] : state === "current" ? c.warn : "transparent",
      }}
    />
  );
}

function Steps({
  connection,
  loadingBots,
  pairingText,
}: {
  connection: ConnectionState;
  loadingBots: boolean;
  pairingText?: string;
}) {
  const { redact } = useRuntime();
  return (
    <View accessibilityLabel={W.setupLabel} testID="setup-steps" style={{ gap: S["space-3"] }}>
      {setupSteps(connection, loadingBots).map((step, index) => (
        <View
          key={index}
          testID={`setup-step-${index}`}
          accessible
          accessibilityLabel={redact(step.label ?? pairingText ?? W.waitingStep)}
          accessibilityState={{ selected: step.state === "current" }}
          style={{ flexDirection: "row", alignItems: "center", gap: S["space-3"] }}
        >
          {step.waiting ? <Dot tone="connecting" size={10} /> : <StepGlyph state={step.state} />}
          <Txt size={S["text-md"]} color={step.state === "pending" ? "text-faint" : "text"}>
            {redact(step.label ?? pairingText ?? W.waitingStep)}
          </Txt>
        </View>
      ))}
    </View>
  );
}

export function Setup({
  connection,
  discovery,
  onAnother,
  gatewayLink,
}: {
  connection: ConnectionState;
  discovery: DiscoveryState;
  onAnother: () => void;
  gatewayLink?: ReactNode;
}) {
  const { send, redact } = useRuntime();
  const loadingBots = connection.status === "connected" && discovery.status === "loading";
  const error = connection.error;
  return (
    <Column testID="setup">
      <Brand />
      <Steps connection={connection} loadingBots={loadingBots} />
      {error && !loadingBots && (
        <Failure
          {...errorFor(error, connection.gatewayUrl, redact)}
          onTryAgain={() => void send({ type: "retry" })}
        />
      )}
      <UseAnotherGateway gatewayUrl={connection.gatewayUrl} onForgotten={onAnother} />
      {gatewayLink}
      <Foot>{footWords("connect", connection, HOST)}</Foot>
    </Column>
  );
}

export function Pairing({
  connection,
  onAnother,
  gatewayLink,
}: {
  connection: ConnectionState;
  onAnother: () => void;
  gatewayLink?: ReactNode;
}) {
  const { send, redact } = useRuntime();
  const { c } = useTheme();
  const pairing = connection.pairing!;
  // A command that carries a known token is neither shown nor offered to copy.
  const command =
    pairing.approveCommand && redact(pairing.approveCommand) === pairing.approveCommand
      ? pairing.approveCommand
      : null;
  const scopes = pairingScopes(connection);
  const now = useNow();
  const [copiedCommand, setCopiedCommand] = useState<string | null>(null);
  const copied = command !== null && copiedCommand === command;
  const copy = async (command: string) => {
    await Clipboard.setStringAsync(command);
    setCopiedCommand(command);
  };
  const [checkStatus, setCheckStatus] = useState<"idle" | "checking" | "checked" | "failed">(
    "idle",
  );
  const pending = useRef(false);
  const check = async () => {
    if (pending.current) return;
    pending.current = true;
    setCheckStatus("checking");
    const result = await checkPairing(send);
    pending.current = false;
    setCheckStatus(result);
  };
  const checking = checkStatus === "checking";
  const checkFailed = checkStatus === "failed";
  const pairingText =
    checking || checkFailed
      ? W.waitingStep
      : `${checkStatus === "checked" ? W.notYet : W.waiting}${countdownWords(connection.retryAt, now)}`;
  return (
    <Column testID="pairing">
      <Mark named />
      <Txt size={22} weight="strong" accessibilityRole="header" style={{ textAlign: "center" }}>
        {W.approveTitle}
      </Txt>
      <Txt size={S["text-base"]} color="text-muted" style={{ textAlign: "center" }}>
        {redact(pairingLede(connection.gatewayUrl, !checking && !checkFailed))}
      </Txt>
      {pairing.approveNote && (
        <Txt size={S["text-sm"]} color="text-muted" testID="approve-note">
          {redact(pairing.approveNote)}
        </Txt>
      )}
      {command && (
        <View style={{ gap: S["space-2"] }}>
          <View
            style={{
              backgroundColor: c["bg-inset"],
              borderRadius: S["radius-sm"],
              padding: S["space-3"],
            }}
          >
            <Txt
              testID="approve-command"
              selectable
              size={S["text-sm"]}
              style={{ fontFamily: FONTS.mono }}
            >
              {command}
            </Txt>
          </View>
          <Button label={W.copyApprove} onPress={() => void copy(command)} testID="copy-command" />
          <Txt
            testID="copy-status"
            accessibilityLiveRegion="polite"
            size={S["text-sm"]}
            color="text-muted"
          >
            {copied ? W.copied : ""}
          </Txt>
        </View>
      )}
      <Steps connection={connection} loadingBots={false} pairingText={pairingText} />
      <View
        accessibilityLabel={W.scopesLabel}
        testID="scopes"
        style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}
      >
        {scopes.asked.map((scope) => (
          <View
            key={scope}
            testID={`scope-${scope}`}
            accessible
            accessibilityLabel={scopeWords(scope)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: S["space-2"],
              backgroundColor: c["bg-bubble"],
              borderRadius: 999,
              paddingHorizontal: S["space-3"],
              paddingVertical: 6,
            }}
          >
            <EyeIcon color={c["text-muted"]} />
            <Txt size={S["text-md"]}>{scopeWords(scope)}</Txt>
          </View>
        ))}
      </View>
      {scopes.echoed && (
        <Txt testID="scopes-differ" size={S["text-sm"]} color="warn">
          {redact(scopesDifferWords(scopes.echoed))}
        </Txt>
      )}
      {checkFailed && (
        <Failure testID="pairing-check-error" title={W.checkFailed} message={W.checkAgain} />
      )}
      <Button
        label={checking ? W.checking : W.checkNow}
        large
        disabled={checking}
        busy={checking}
        onPress={() => void check()}
        testID="check-now"
      />
      <UseAnotherGateway gatewayUrl={connection.gatewayUrl} onForgotten={onAnother} />
      {gatewayLink}
      <Foot>{redact(footWords("pairing", connection, HOST))}</Foot>
    </Column>
  );
}

export function Protocol({
  connection,
  error,
  onAnother,
  gatewayLink,
}: {
  connection: ConnectionState;
  error: ConnectionError;
  onAnother: () => void;
  gatewayLink?: ReactNode;
}) {
  const { send, redact } = useRuntime();
  const retrying = connection.status === "connecting" || connection.status === "reconnecting";
  return (
    <Column testID="protocol-notice">
      <Mark named />
      <Txt size={22} weight="strong" accessibilityRole="header" style={{ textAlign: "center" }}>
        {W.protocolTitle}
      </Txt>
      <Txt
        testID="protocol-lede"
        size={S["text-base"]}
        color="text-muted"
        style={{ textAlign: "center" }}
      >
        {redact(protocolLede(connection.gatewayUrl, error.protocol))}
      </Txt>
      <Button
        label={retrying ? W.retrying : W.retry}
        large
        busy={retrying}
        onPress={() => {
          if (!retrying) void send({ type: "retry" });
        }}
        testID="protocol-retry"
      />
      <UseAnotherGateway
        gatewayUrl={connection.gatewayUrl}
        label={W.chooseAnother}
        onForgotten={onAnother}
        testID="choose-another"
      />
      {gatewayLink}
      <Foot>{redact(footWords("protocol", connection, HOST))}</Foot>
    </Column>
  );
}
