// The sheets of Settings › People: which routines are the owner's, Invite someone, someone's code
// and who joined with it, what someone can do, and Remove. Each keeps what the person chose when it
// fails and says why; the page (`PeoplePage.tsx`) holds what the engine answered.
import {
  CHANGED_WHILE_CHOOSING,
  MAX_PERSON_NAME_CHARS,
  type Person,
  type PersonChange,
  type PersonCode,
  type PersonRole,
  type UnclaimedRoutine,
} from "@clawtrate/core";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { CopyFace, useCopied } from "../copied.tsx";
import { askedAgain, KEY_WORDS, keyLine, MakeNewKey, makesKeyHere } from "../EngineKey.tsx";
import { atStart } from "../format.ts";
import { CheckIcon } from "../icons.tsx";
import { isTailscaleHost, MakeNewKeyThere, OtherWays } from "../OtherComputer.tsx";
import { PhoneQr, PhoneSheetHead, useExpired } from "../PhoneCodeSheet.tsx";
import { scheduleWords } from "../routines/schedule.ts";
import { keyByHand, MACHINES_WORDS } from "../setup/machine-words.ts";
import { problemLine } from "../ThisMacPhone.tsx";
import type { OpenCode } from "./people-codes.ts";
import {
  nameOf,
  PEOPLE_WORDS as W,
  ROLE_LINES,
  ROLE_NAMES,
  type Accounts,
} from "./people-words.ts";

/** Why a code wasn't made. */
export type Problem = Exclude<PersonCode, { kind: "made" }>;
/** A routine that is nobody's, with its bot's name while that is known. */
export type Routine = UnclaimedRoutine & { bot: string | undefined };
type Someone = Person & { id: string; name: string };

function Sheet({
  title,
  testId,
  fine = false,
  backTo,
  onClose,
  children,
}: {
  title: string;
  testId: string;
  /** Laid out as a phone's code sheet: centred, around the code. */
  fine?: boolean;
  /** What gets the keyboard back when what opened it is gone, as a sheet before it is. */
  backTo?: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return createPortal(
    <Dialog kind="confirm" labelledBy={id} fallbackFocus={backTo} onClose={onClose} testId={testId}>
      <div className={`b-confirm other-sheet pp-sheet${fine ? " phone-sheet" : ""}`}>
        <PhoneSheetHead id={id} title={title} onClose={onClose} />
        {children}
      </div>
    </Dialog>,
    document.body,
  );
}

/** What stopped something, said as it comes. */
const Stop = ({ children }: { children: ReactNode }) => (
  <p className="phone-stop" role="alert">
    {children}
  </p>
);

/** Why a change wasn't made: the engine's words for a refusal, else `failed`. */
const whyNot = (answer: Exclude<PersonChange, { kind: "done" }>, failed: string): string =>
  answer.kind === "refused" ? answer.reason : failed;

/** Why there is no code, with Make a new key where that is what it takes. */
function CodeStop({
  problem,
  here,
  main,
  onKey,
}: {
  problem: Problem;
  here: string;
  /** The button that asks again: it has the keyboard once Make a new key goes. */
  main: RefObject<HTMLElement | null>;
  onKey: () => void;
}) {
  const { info } = useBridge();
  const { connection, botHomes } = useClawtrateState();
  const [asking, setAsking] = useState(false);
  if (problem.kind === "refused") return <Stop>{problem.reason}</Stop>;
  if (problem.kind === "failed") return <Stop>{W.codeFailed}</Stop>;
  if (problem.kind === "no-way-in") return <Stop>{MACHINES_WORDS.noPhone(here)}</Stop>;
  if (problem.kind !== "no-key") return <Stop>{problemLine(problem, here)}</Stop>;
  const named = problem.why === "gone" ? atStart(here) : here;
  const ownKey = makesKeyHere(info, connection, botHomes);
  // Where no key is made from here: on a computer added with a setup code.
  if (!ownKey && connection.machine?.kept?.current !== true)
    return (
      <>
        <Stop>{KEY_WORDS.there[problem.why](named)}</Stop>
        <OtherWays others={keyByHand(here)} />
      </>
    );
  const asks = { after: main, onMade: onKey, onClose: () => setAsking(false) };
  return (
    <>
      <Stop>{ownKey ? keyLine(problem) : KEY_WORDS.overSsh[problem.why](named)}</Stop>
      <button type="button" className="button pp-key" onClick={() => setAsking(true)}>
        {KEY_WORDS.make}
      </button>
      {asking &&
        createPortal(
          ownKey ? <MakeNewKey here={here} {...asks} /> : <MakeNewKeyThere name={here} {...asks} />,
          document.body,
        )}
    </>
  );
}

/** Before the first invite: which of the routines that are nobody's are the owner's. */
export function RoutinesSheet({
  read,
  readAgain,
  onDone,
  onClose,
}: {
  read: readonly Routine[];
  /** The list as it is now, once one was refused; null when it couldn't be read. */
  readAgain: () => Promise<readonly Routine[] | null>;
  onDone: () => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const [routines, setRoutines] = useState(read);
  const [mine, setMine] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  /** One changed since the list was read: it stands as it is now, to be chosen again. */
  const [changed, setChanged] = useState(false);
  const all = mine.size === routines.length;
  const toggle = (id: string) =>
    setMine((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const go = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    setChanged(false);
    for (const { id: routineId, mark } of routines.filter(({ id }) => mine.has(id))) {
      const answer = await bridge
        .invoke({ type: "claimRoutine", routineId, mark })
        .catch(() => ({ kind: "failed" }) as const);
      if (answer.kind === "done") continue;
      const now = answer.kind === "refused" ? await readAgain() : null;
      if (now?.length === 0) return onDone();
      setBusy(false);
      if (answer.kind === "failed" || now === null) return setFailed(W.claimFailed);
      const same = (each: Routine) =>
        routines.some(({ id, mark: was }) => id === each.id && was === each.mark);
      if (now.some((each) => each.id === routineId && same(each))) return setFailed(answer.reason);
      setRoutines(now);
      setMine(new Set(now.filter((each) => mine.has(each.id) && same(each)).map(({ id }) => id)));
      return setChanged(true);
    }
    onDone();
  };
  return (
    <Sheet title={W.whichYours} testId="people-routines" onClose={onClose}>
      <div className="pick-head">
        <h3>{W.routines}</h3>
        <button
          type="button"
          className="pick-all"
          onClick={() => setMine(new Set(all ? [] : routines.map(({ id }) => id)))}
        >
          {all ? W.clearAll : W.selectAll}
        </button>
      </div>
      <p className="pick-line">{W.routinesLine}</p>
      <div className="facts settings-card pick-list">
        {routines.map(({ id, name, bot, schedule }) => (
          <label className="settings-card-row pick" key={id}>
            <input type="checkbox" checked={mine.has(id)} onChange={() => toggle(id)} />
            <span className="settings-card-text">
              <span className="settings-card-title other-wrap">{name}</span>
              <small>{[bot, scheduleWords(schedule).text].filter(Boolean).join(" · ")}</small>
            </span>
          </label>
        ))}
      </div>
      {(changed || failed !== null) && <Stop>{failed ?? CHANGED_WHILE_CHOOSING}</Stop>}
      <div className="b-actions pp-foot">
        <span className="pp-wait">{W.claimLater}</span>
        <button
          type="button"
          className="button"
          data-variant="primary"
          aria-disabled={busy || undefined}
          onClick={() => void go()}
        >
          {busy
            ? W.claiming
            : failed !== null
              ? W.tryAgain
              : mine.size > 0
                ? W.continue
                : W.noneMine}
        </button>
      </div>
    </Sheet>
  );
}

/** What someone may do: one of the roles the person who asks may give. */
function RolePick({
  roles,
  role,
  onRole,
}: {
  roles: readonly PersonRole[];
  role: PersonRole;
  onRole: (role: PersonRole) => void;
}) {
  const group = useId();
  return (
    <div className="facts settings-card" role="radiogroup" aria-label={W.whatTheyDo}>
      {ROLE_LINES.filter(([each]) => roles.includes(each)).map(([each, line]) => (
        <label className="settings-card-row pick" key={each}>
          <input
            type="radio"
            name={group}
            checked={each === role}
            aria-describedby={`${group}-${each}`}
            aria-label={ROLE_NAMES[each]}
            onChange={() => onRole(each)}
          />
          <span className="settings-card-text">
            <span className="settings-card-title">{ROLE_NAMES[each]}</span>
            <small id={`${group}-${each}`}>{line}</small>
          </span>
        </label>
      ))}
    </div>
  );
}

/** Asked once more before anyone becomes an Owner: what one can do, and whose the accounts stay. */
function OwnerAsk({
  name,
  accounts,
  onYes,
  onCancel,
}: {
  name: string;
  accounts: Accounts;
  onYes: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  return createPortal(
    <Dialog
      kind="confirm"
      labelledBy={id}
      describedBy={`${id}-line`}
      onClose={onCancel}
      testId="people-owner"
      role="alertdialog"
    >
      <div className="b-confirm pp-ask">
        <h2 id={id} tabIndex={-1}>
          {W.makeOwner(name)}
        </h2>
        <p id={`${id}-line`}>{W.makeOwnerLine(name, accounts)}</p>
        <div className="b-actions">
          <button type="button" className="button" data-b-focus onClick={onCancel}>
            {W.cancel}
          </button>
          <button type="button" className="button" data-variant="primary" onClick={onYes}>
            {W.makeOwnerYes}
          </button>
        </div>
      </div>
    </Dialog>,
    document.body,
  );
}

function NameField({
  label,
  value,
  error,
  first = false,
  onChange,
}: {
  label: string;
  value: string;
  error: string | null;
  first?: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="pp-field">
      <label htmlFor={id}>{label}</label>
      <div>
        <input
          id={id}
          className="input"
          value={value}
          maxLength={MAX_PERSON_NAME_CHARS}
          autoComplete="off"
          spellCheck={false}
          data-b-focus={first ? "" : undefined}
          data-refused={error === null ? undefined : ""}
          aria-invalid={error !== null || undefined}
          aria-describedby={error === null ? undefined : `${id}-error`}
          onChange={(event) => onChange(event.target.value)}
        />
        {error !== null && (
          <p className="form-error" id={`${id}-error`} role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

/** The refusals about a name, which stand under its field. */
const ofName = (reason: string) => reason === W.nameTaken || reason.startsWith("That name ");
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function InviteSheet({
  roles,
  accounts,
  asksOwnName,
  taken,
  unmarked,
  here,
  onMake,
  onComputers,
  backTo,
  onClose,
}: {
  roles: readonly PersonRole[];
  accounts: Accounts;
  /** The owner has given no name yet for others to see. */
  asksOwnName: boolean;
  taken: readonly string[];
  /** How many of the owner's devices aren't marked theirs yet; 0 says nothing. */
  unmarked: number;
  here: string;
  /** Makes the code and opens its sheet, or says why there is none. */
  onMake: (name: string, role: PersonRole) => Promise<Problem | null>;
  onComputers: () => void;
  backTo: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const bridge = useBridge();
  // As it was when the sheet opened: the field stays once the name is saved.
  const [ownField] = useState(asksOwnName);
  const [name, setName] = useState("");
  const [own, setOwn] = useState("");
  const saved = useRef<string | null>(null);
  const [role, setRole] = useState<PersonRole>("member");
  const [wrong, setWrong] = useState<{ name?: string; own?: string }>({});
  const [problem, setProblem] = useState<Problem | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  /** Under its field, with the keyboard there. */
  const refuse = (why: { name?: string; own?: string }) => {
    setWrong(why);
    const at = why.name === undefined && ownField ? 1 : 0;
    form.current?.querySelectorAll<HTMLInputElement>(".pp-field input")[at]?.focus();
  };
  const make = async () => {
    setAsking(false);
    setBusy(true);
    setProblem(null);
    const mine = own.trim();
    if (ownField && saved.current !== mine) {
      const answer = await bridge
        .invoke({ type: "setOwnerName", name: mine })
        .catch(() => ({ kind: "failed" }) as const);
      if (answer.kind !== "done") {
        setBusy(false);
        if (answer.kind === "refused") return refuse({ own: answer.reason });
        return setProblem(answer);
      }
      saved.current = mine;
    }
    const why = await onMake(name.trim(), role);
    if (why === null) return;
    setBusy(false);
    if (why.kind === "refused" && ofName(why.reason)) return refuse({ name: why.reason });
    setProblem(askedAgain(problem, why));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (name.trim() === "") return refuse({ name: W.addTheirName });
    if (ownField && own.trim() === "") return refuse({ own: W.addYourName });
    if ([...taken, ...(ownField ? [own] : [])].some((each) => sameName(each, name)))
      return refuse({ name: W.nameTaken });
    setWrong({});
    if (role === "owner") setAsking(true);
    else void make();
  };
  const shown = name.trim();
  return (
    <Sheet title={W.invite} testId="people-invite" backTo={backTo} onClose={onClose}>
      <form ref={form} noValidate onSubmit={submit}>
        <NameField
          first
          label={W.theirName}
          value={name}
          error={wrong.name ?? null}
          onChange={(next) => {
            setName(next);
            setWrong(({ name: _gone, ...rest }) => rest);
          }}
        />
        {ownField && (
          <NameField
            label={W.yourName}
            value={own}
            error={wrong.own ?? null}
            onChange={(next) => {
              setOwn(next);
              setWrong(({ own: _gone, ...rest }) => rest);
            }}
          />
        )}
        <RolePick roles={roles} role={role} onRole={setRole} />
        <div className="pp-says">
          <p>{W.canRead(shown, role)}</p>
          <p>
            <small>{W.accountsOff(shown, accounts)}</small>
          </p>
          {unmarked > 0 && (
            <p>
              <small>
                {W.unmarked(unmarked)}{" "}
                <button type="button" className="pick-all" onClick={onComputers}>
                  {W.mark(unmarked)}
                </button>
              </small>
            </p>
          )}
        </div>
        {problem && (
          <CodeStop problem={problem} here={here} main={main} onKey={() => void make()} />
        )}
        <div className="b-actions pp-foot">
          <button
            type="submit"
            className="button"
            data-variant="primary"
            ref={main}
            aria-disabled={busy || undefined}
          >
            {busy ? W.making : problem ? W.tryAgain : W.makeCode}
          </button>
        </div>
      </form>
      {asking && (
        <OwnerAsk
          name={shown}
          accounts={accounts}
          onYes={() => void make()}
          onCancel={() => setAsking(false)}
        />
      )}
    </Sheet>
  );
}

function CopyCode({ link }: { link: string }) {
  const { copied, copy } = useCopied();
  return (
    <>
      <button
        type="button"
        className="button"
        data-variant="primary"
        data-b-focus
        onClick={() => void copy(link)}
      >
        <CopyFace copied={copied}>{W.copy}</CopyFace>
      </button>
      <span className="visually-hidden" role="status" aria-live="polite">
        {copied ? W.copied : ""}
      </span>
    </>
  );
}

/** Someone's code, once it is over, and who joined with it by itself. */
export function CodeSheet({
  target,
  held,
  ended,
  problem,
  joined,
  here,
  onWifi,
  making,
  mayRemove,
  onMake,
  onCancel,
  onRemoved,
  backTo,
  onClose,
}: {
  target: { name: string; role: PersonRole; person?: Someone };
  held: OpenCode | null;
  /** The engine's list is without the code: used, taken back or gone with a restart. */
  ended: boolean;
  problem?: Problem | undefined;
  joined: { person: Person; device: string | undefined } | null;
  here: string;
  /** The same by its name on the network, for a phone on its Wi-Fi. */
  onWifi: string;
  making: boolean;
  mayRemove: boolean;
  /** Makes one, in place of the one there was. */
  onMake: () => void;
  /** Takes the code back and closes the sheet, or answers false when it couldn't. */
  onCancel: (held: OpenCode) => Promise<boolean>;
  onRemoved: (person: Someone) => void;
  backTo: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const { name, role, person } = target;
  const own = person?.you === true;
  const [removing, setRemoving] = useState(false);
  const [canceling, setCanceling] = useState<"asked" | "failed" | null>(null);
  const cancel = async (code: OpenCode) => {
    if (canceling === "asked") return;
    setCanceling("asked");
    setCanceling((await onCancel(code)) ? null : "failed");
  };
  const until = held?.expiresAt ?? 0;
  const over = useExpired(until);
  // One being taken back closes the sheet by itself.
  const expired = held !== null && (over || (ended && canceling !== "asked"));
  const screen = joined
    ? "joined"
    : expired
      ? "expired"
      : held?.made
        ? "code"
        : held && !making
          ? "elsewhere"
          : "making";
  // A sheet that changes its content moves the keyboard to its title, but as it opens: the dialog's.
  const content = useRef<HTMLDivElement>(null);
  const was = useRef(screen);
  useEffect(() => {
    if (was.current === screen) return;
    was.current = screen;
    const dialog = content.current?.closest("dialog");
    const button = screen === "code" ? dialog?.querySelector<HTMLElement>("[data-b-focus]") : null;
    (button ?? dialog?.querySelector<HTMLElement>("h2"))?.focus();
  }, [screen]);
  const title =
    joined && person === undefined
      ? W.joined(nameOf(joined.person), joined.person.role)
      : person === undefined
        ? W.codeOf(name)
        : own
          ? W.ownDevice
          : W.deviceFor(name);
  const main = useRef<HTMLButtonElement>(null);
  const newCode = (
    <button
      type="button"
      className="button"
      data-variant="primary"
      ref={main}
      aria-disabled={making || undefined}
      onClick={() => {
        if (!making) onMake();
      }}
    >
      {making ? W.making : problem ? W.tryAgain : W.newCode}
    </button>
  );
  const done = (
    <button type="button" className="button" data-variant="primary" onClick={onClose}>
      {W.done}
    </button>
  );
  return (
    <Sheet title={title} testId="people-code" fine backTo={backTo} onClose={onClose}>
      <div ref={content} data-screen={screen}>
        {screen === "code" && held?.made && (
          <>
            <PhoneQr text={held.made.link} label={W.qr} />
            <p className="phone-sheet-scan">
              {own
                ? W.scanOwn
                : person === undefined
                  ? W.give(name)
                  : `${W.give(name)} ${W.stays(name, role)}`}
            </p>
            <p className="phone-sheet-line" data-testid="people-code-line">
              {W.where(
                until,
                held.made.host === undefined
                  ? { wifi: onWifi }
                  : { host: held.made.host, tailscale: isTailscaleHost(held.made.host) },
              )}
            </p>
            {canceling === "failed" && <Stop>{W.cancelFailed}</Stop>}
            <div className="b-actions pp-foot">
              <span className="pp-wait" data-live="">
                {own ? W.waitingOwn : W.waiting(name)}
              </span>
              <button
                type="button"
                className="button"
                data-variant="quiet"
                aria-disabled={canceling === "asked" || undefined}
                onClick={() => void cancel(held)}
              >
                {W.cancelCode}
              </button>
              <CopyCode link={held.made.link} />
            </div>
          </>
        )}
        {screen === "making" && (
          <>
            {problem && !making && (
              <CodeStop problem={problem} here={here} main={main} onKey={onMake} />
            )}
            {/* Asked again, the button stays and says so: the keyboard keeps its place. */}
            {problem ? (
              <div className="b-actions phone-sheet-foot">{newCode}</div>
            ) : (
              <p className="phone-sheet-line" role="status">
                {W.making}
              </p>
            )}
          </>
        )}
        {(screen === "expired" || screen === "elsewhere") && (
          <>
            <p className="phone-sheet-line" role="status">
              {screen === "expired" ? W.expired : `${W.notHere} ${W.until(until)}`}
            </p>
            {problem && !making && (
              <CodeStop problem={problem} here={here} main={main} onKey={onMake} />
            )}
            <div className="b-actions phone-sheet-foot">{newCode}</div>
          </>
        )}
        {screen === "joined" && joined && (
          <>
            <div className="phone-sheet-joined" role="status">
              <span className="phone-sheet-mark" aria-hidden="true">
                <CheckIcon />
              </span>
              {person !== undefined && joined.device !== undefined && (
                <p className="phone-sheet-scan">{W.connected(joined.device)}</p>
              )}
              <p className="phone-sheet-line">
                {person === undefined
                  ? `${W.on(joined.device)}${mayRemove ? W.notThem(name) : W.notThemTell(name)}`
                  : own
                    ? W.notYours
                    : W.notTheirs(name)}
              </p>
            </div>
            <div className="b-actions phone-sheet-foot">
              {person === undefined && mayRemove && (
                <button
                  type="button"
                  className="button"
                  data-tone="danger"
                  onClick={() => setRemoving(true)}
                >
                  {W.remove}
                </button>
              )}
              {done}
            </div>
            {removing && (
              <RemoveSheet
                person={joined.person as Someone}
                onRemoved={() => onRemoved(joined.person as Someone)}
                onClose={() => setRemoving(false)}
              />
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}

export function RoleSheet({
  person,
  roles,
  accounts,
  onChanged,
  onClose,
}: {
  /** As the engine says they are now. */
  person: Someone;
  roles: readonly PersonRole[];
  accounts: Accounts;
  onChanged: (role: PersonRole) => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  // Until one is picked, the one they have now, also when it was changed elsewhere meanwhile.
  const [picked, setPicked] = useState<PersonRole | null>(null);
  const role = picked ?? person.role;
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const change = async () => {
    setAsking(false);
    setBusy(true);
    setFailed(null);
    const answer = await bridge
      .invoke({ type: "setPersonRole", personId: person.id, role })
      .catch(() => ({ kind: "failed" }) as const);
    if (answer.kind === "done") return onChanged(role);
    setBusy(false);
    setFailed(whyNot(answer, W.changeFailed));
  };
  return (
    <Sheet title={W.roleOf(person.name)} testId="people-role" onClose={onClose}>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          if (role === person.role) return onClose();
          if (role === "owner") setAsking(true);
          else void change();
        }}
      >
        <RolePick roles={roles} role={role} onRole={setPicked} />
        {(role !== "member" || person.role !== "member") && (
          <div className="pp-says">
            <p>
              {role === "member" ? (
                <small>{W.smaller(person.name)}</small>
              ) : (
                W.canRead(person.name, role)
              )}
            </p>
          </div>
        )}
        {failed !== null && <Stop>{failed}</Stop>}
        <div className="b-actions pp-foot">
          <button
            type="submit"
            className="button"
            data-variant="primary"
            aria-disabled={busy || undefined}
          >
            {busy ? W.changing : failed === null ? W.changeRole : W.tryAgain}
          </button>
        </div>
      </form>
      {asking && (
        <OwnerAsk
          name={person.name}
          accounts={accounts}
          onYes={() => void change()}
          onCancel={() => setAsking(false)}
        />
      )}
    </Sheet>
  );
}

/** Remove asks first, as it can't be undone. */
export function RemoveSheet({
  person,
  onRemoved,
  onClose,
}: {
  person: Someone;
  onRemoved: () => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const remove = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    const answer = await bridge
      .invoke({ type: "removePerson", personId: person.id })
      .catch(() => ({ kind: "failed" }) as const);
    if (answer.kind === "done") return onRemoved();
    setBusy(false);
    setFailed(whyNot(answer, W.removeFailed(person.name)));
  };
  return createPortal(
    <Dialog
      kind="confirm"
      labelledBy={id}
      describedBy={`${id}-line`}
      onClose={onClose}
      testId="people-remove"
      role="alertdialog"
    >
      <div className="b-confirm pp-ask">
        <h2 id={id} tabIndex={-1}>
          {W.removeTitle(person.name)}
        </h2>
        <p id={`${id}-line`}>{W.removeLine}</p>
        {failed !== null && <Stop>{failed}</Stop>}
        <div className="b-actions">
          <button type="button" className="button" data-b-focus onClick={onClose}>
            {W.cancel}
          </button>
          <button
            type="button"
            className="button"
            data-tone="danger"
            aria-disabled={busy || undefined}
            onClick={() => void remove()}
          >
            {busy ? W.removing : failed === null ? W.remove : W.tryAgain}
          </button>
        </div>
      </div>
    </Dialog>,
    document.body,
  );
}
