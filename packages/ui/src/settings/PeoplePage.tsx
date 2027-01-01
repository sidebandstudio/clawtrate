// Settings › People: who uses the bots of the engine in use, with the devices of each, and Invite
// someone; and, for whoever may, another device for someone, what they can do, and Remove. The bots
// others deleted stand at its foot. All of it is what the engine answered (`listPeople`), read
// again whenever it says the list may read otherwise (`ClawtrateState.people`).
import type { CodeFor, PeopleRead, Person, PersonRole } from "@clawtrate/core";
import { useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { DeletedBots } from "../bots/DeletedBots.tsx";
import { inside } from "../computer-title.ts";
import { askedAgain } from "../EngineKey.tsx";
import { hereOf } from "../format.ts";
import { MoreIcon } from "../icons.tsx";
import { Menu } from "../Menu.tsx";
import { useExpired } from "../PhoneCodeSheet.tsx";
import { computerName } from "../ThisMacPhone.tsx";
import { SettingsCard, SettingsOpenRow, SettingsPage, SettingsRow } from "./parts.tsx";
import {
  dropCode,
  heldCodes,
  holdCode,
  isOver,
  joinedWith,
  ownInvites,
  step,
  type HeldCode,
  type ListRead,
  type MadeCode,
  type OpenCode,
} from "./people-codes.ts";
import {
  CodeSheet,
  InviteSheet,
  RemoveSheet,
  RoleSheet,
  RoutinesSheet,
  type Problem,
  type Routine,
} from "./PeopleSheets.tsx";
import {
  INVITE_ROW,
  nameOf,
  PEOPLE_WORDS as W,
  ROLE_NAMES,
  type Accounts,
} from "./people-words.ts";
import "./people.css";

/** Someone here other than the original owner: only they have an id, and a name always. */
type Someone = Person & { id: string; name: string };
const isSomeone = (person: Person): person is Someone => person.id !== undefined;

/** Whom an open code sheet is for, with the code once there is one. */
type CodeSheetFor = {
  kind: "code";
  target: { name: string; role: PersonRole; person?: Someone };
  held: OpenCode | null;
  problem?: Problem;
};
/** Whom a code is for, whichever sheet asks for it. */
const keyOf = ({ person, name }: CodeSheetFor["target"]) =>
  person === undefined ? `name ${name}` : `id ${person.id}`;
type Sheet =
  | { kind: "routines"; routines: Routine[] }
  | { kind: "invite" }
  | CodeSheetFor
  | { kind: "role"; person: Someone }
  | { kind: "remove"; person: Someone };

/** The engines whose owner has said, since this window opened, which routines are theirs. */
const askedOf = new Set<string>();

/** The engine's list, the latest read of it kept while the next is on its way. */
function usePeople(): { list: ListRead | null; again: () => void } {
  const bridge = useBridge();
  const { people, connection } = useClawtrateState();
  const { hello, status } = connection;
  const [list, setList] = useState<ListRead | null>(null);
  const [asks, again] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (status !== "connected" || people === undefined) return;
    let current = true;
    const asked = step();
    const take = (read: PeopleRead) => {
      // A list that couldn't be read again leaves the one there was.
      if (current) setList((was) => (read.kind === "failed" && was ? was : { read, asked }));
    };
    bridge.invoke({ type: "listPeople" }).then(take, () => take({ kind: "failed" }));
    return () => {
      current = false;
    };
  }, [bridge, people, hello, status, asks]);
  return { list, again };
}

/** Whom an answered code is for, kept until it is used or over. */
const heldOf = (made: MadeCode, { name, role, person }: CodeSheetFor["target"]): HeldCode => ({
  codeId: made.codeId,
  personId: made.personId,
  expiresAt: made.expiresAtMs,
  made,
  since: step(),
  name,
  ...(person === undefined && { joins: role }),
  had: person?.devices.map(({ id }) => id) ?? [],
});

export function PeoplePage({
  announce,
  onComputers,
  focusTitle,
  atInvite = false,
}: {
  announce: (text: string) => void;
  /** Opens Settings › Computers, where the owner's own devices are marked. */
  onComputers: () => void;
  /** Puts the keyboard on the page's heading, once what it was on has gone. */
  focusTitle: () => void;
  /** Opened by a bot's link to Invite: its sheet comes up once who is here is read. */
  atInvite?: boolean;
}) {
  const bridge = useBridge();
  const { bots, connection } = useClawtrateState();
  const engine = connection.gatewayId ?? "";
  const here = inside(connection.computer ?? hereOf(connection, bridge.info.setup?.platform));
  const away = connection.status !== "connected";
  const { list, again } = usePeople();
  const read = list?.read;
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [told, setTold] = useState<{ id: string; text: string }[]>([]);
  /** Whom a code is being made for. */
  const [making, setMaking] = useState<readonly string[]>([]);
  const [menu, setMenu] = useState<{ person: Someone; trigger: HTMLButtonElement } | null>(null);
  const listed = read?.kind === "listed" ? read : null;

  // Someone joined with a code whose sheet isn't open: the page says so until OK.
  const shownCode = sheet?.kind === "code" ? sheet.held?.codeId : undefined;
  useEffect(() => {
    for (const each of heldCodes(engine)) {
      if (each.codeId === shownCode) continue;
      const joined = joinedWith(read, each);
      if (joined === null && each.expiresAt > Date.now() && !isOver(list, each)) continue;
      dropCode(engine, each);
      if (joined === null || each.joins === undefined) continue;
      const { person, device } = joined;
      setTold((was) => [
        ...was,
        { id: each.personId, text: W.told(nameOf(person), person.role, device) },
      ]);
    }
  }, [engine, list, read, shownCode]);

  // An open code's row goes back to what it was as the code ends.
  const invited = ownInvites(engine, read).findLast(({ name }) => name !== undefined);
  const over = useExpired(invited?.expiresAt ?? 0);
  const offer = over ? undefined : invited;

  const close = () => {
    // Its sheet said who joined.
    if (sheet?.kind === "code" && sheet.held !== null && joinedWith(read, sheet.held) !== null)
      dropCode(engine, sheet.held);
    setSheet(null);
  };

  /**
   * Makes a code for whom the sheet is, or says why there is none. The sheet that asked (`from`, or
   * the person's own) shows it; closed meanwhile, it opens nothing, and its row has the code.
   */
  const make = async (
    target: CodeSheetFor["target"],
    instead?: string,
    from?: Sheet,
  ): Promise<Problem | null> => {
    const key = keyOf(target);
    const person: CodeFor = target.person
      ? { personId: target.person.id }
      : { name: target.name, role: target.role };
    setMaking((was) => [...was, key]);
    const answer = await bridge
      .invoke({ type: "personCode", person, ...(instead !== undefined && { instead }) })
      .catch(() => ({ kind: "failed" }) as const);
    setMaking((was) => was.filter((each) => each !== key));
    if (answer.kind !== "made") return answer;
    const held = heldOf(answer, target);
    holdCode(engine, held);
    setSheet((was) =>
      was !== null && (was === from || (was.kind === "code" && keyOf(was.target) === key))
        ? { kind: "code", target, held }
        : was,
    );
    return null;
  };

  /** The open code's sheet for someone, made first where there is none. */
  const openCode = (target: CodeSheetFor["target"]) => {
    const { name, role, person } = target;
    const isTheirs = (each: { personId: string; name?: string }, invited: boolean) =>
      person ? each.personId === person.id : invited && each.name === name;
    const there = ownInvites(engine, read).findLast(
      (each) => each.expiresAt > Date.now() && isTheirs(each, each.name !== undefined),
    );
    const held: OpenCode | undefined =
      heldCodes(engine).find(
        (each) => each.expiresAt > Date.now() && isTheirs(each, each.joins !== undefined),
      ) ??
      // One made in another window, or before this one was loaded again, can't be shown.
      (there && {
        codeId: there.codeId,
        personId: there.personId,
        expiresAt: there.expiresAt,
        name,
        ...(person === undefined && { joins: role }),
        had: person?.devices.map(({ id }) => id) ?? [],
        since: list!.asked,
      });
    setSheet({ kind: "code", target, held: held ?? null });
    if (held === undefined) makeAgain(target);
  };
  const makeAgain = (target: CodeSheetFor["target"], instead?: string) => {
    const key = keyOf(target);
    if (making.includes(key)) return;
    void make(target, instead).then((problem) => {
      if (problem === null) return;
      setSheet((was) =>
        was?.kind === "code" && keyOf(was.target) === key
          ? { ...was, problem: askedAgain(was.problem, problem) }
          : was,
      );
    });
  };

  /** Takes a code back: its sheet closes and its row reads as before. False when it couldn't. */
  const cancelCode = async (held: OpenCode): Promise<boolean> => {
    const { codeId } = held;
    const answer = await bridge
      .invoke({ type: "cancelPersonCode", codeId })
      .catch(() => ({ kind: "failed" }) as const);
    if (answer.kind === "failed") return false;
    // One that wasn't open any more ran out or was used: the list says which.
    if (answer.kind === "refused") {
      const now = await bridge
        .invoke({ type: "listPeople" })
        .catch(() => ({ kind: "failed" }) as const);
      if (now.kind === "failed") return false;
      if (joinedWith(now, held) !== null) {
        again();
        return true;
      }
    }
    dropCode(engine, held);
    setSheet((was) => (was?.kind === "code" && was.held?.codeId === codeId ? null : was));
    again();
    return true;
  };

  const people = listed?.people ?? [];
  const original = people.find(({ owner }) => owner);
  const accounts: Accounts =
    original?.you === true ? { mine: true } : { mine: false, owner: original?.name };
  const alone = people.length === 1;
  const asking = useRef(false);
  /** The routines that are nobody's, each with its bot's name; null when they couldn't be read. */
  const unclaimed = async () => {
    const answer = await bridge
      .invoke({ type: "listUnclaimedRoutines" })
      .catch(() => ({ kind: "failed" }) as const);
    if (answer.kind !== "listed") return null;
    const named = new Map(bots.map(({ id, name }) => [id, name]));
    return answer.routines.map((each) => ({ ...each, bot: named.get(each.botId) }));
  };
  // One sheet gives way to the next here: the last gives the keyboard back to where the first began.
  const opener = useRef<HTMLElement | null>(null);
  const invite = async () => {
    if (listed === null || asking.current) return;
    opener.current = document.activeElement as HTMLElement | null;
    setTold([]);
    if (offer?.name !== undefined && offer.role !== undefined) {
      return openCode({ name: offer.name, role: offer.role });
    }
    // Before anyone joins, the owner says which of the routines here are theirs.
    if (alone && original?.you === true && !askedOf.has(engine)) {
      asking.current = true;
      const routines = await unclaimed();
      asking.current = false;
      if (routines !== null && routines.length > 0)
        return setSheet((was) => was ?? { kind: "routines", routines });
    }
    setSheet((was) => was ?? { kind: "invite" });
  };

  const opens = useRef(atInvite);
  useEffect(() => {
    if (!opens.current || listed === null) return;
    opens.current = false;
    void invite();
  });

  // The row the keyboard was on goes with whoever was removed, once the list is without them.
  const leaving = useRef<string | null>(null);
  useEffect(() => {
    if (leaving.current === null || people.some(({ id }) => id === leaving.current)) return;
    leaving.current = null;
    focusTitle();
  });
  const removed = (person: Someone) => {
    // The list still has them until it is read again: their code says nothing more of them.
    for (const each of heldCodes(engine)) if (each.personId === person.id) dropCode(engine, each);
    setTold((was) => was.filter(({ id }) => id !== person.id));
    setSheet(null);
    leaving.current = person.id;
    again();
    announce(W.removed(person.name));
  };

  const row = (person: Person): ReactNode => {
    const devices = person.devices.map(({ name }) => name).join(", ") || W.noDevices;
    const title = person.you ? W.you : (person.name ?? W.owner);
    const someone = isSomeone(person) ? person : null;
    const adds = someone !== null && person.addsDevice === true;
    const changes = someone !== null && listed!.may.change && !person.you;
    return (
      <SettingsRow
        key={person.id ?? "owner"}
        testId="person"
        title={
          <>
            {title} <span className="mh-tag">{ROLE_NAMES[person.role]}</span>
          </>
        }
        line={devices}
      >
        {(adds || changes) && someone && (
          <span className="pp-acts">
            {adds && (
              <button
                type="button"
                className="button"
                aria-label={person.you ? W.addOwnDevice : W.addDeviceFor(someone.name)}
                aria-disabled={away || undefined}
                onClick={() =>
                  away || openCode({ name: someone.name, role: someone.role, person: someone })
                }
              >
                {W.addDevice}
              </button>
            )}
            {changes && (
              <button
                type="button"
                className="icon-button"
                aria-label={W.more(someone.name)}
                aria-haspopup="menu"
                aria-expanded={menu?.person.id === someone.id}
                aria-disabled={away || undefined}
                onClick={({ currentTarget }) =>
                  away ||
                  setMenu((was) =>
                    was?.person.id === someone.id
                      ? null
                      : { person: someone, trigger: currentTarget },
                  )
                }
              >
                <MoreIcon />
              </button>
            )}
          </span>
        )}
      </SettingsRow>
    );
  };

  return (
    <>
      <SettingsPage>
        {told.map(({ id, text }) => (
          <div className="pp-told" role="status" key={id}>
            <span>{text}</span>
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => {
                setTold((was) => was.filter((each) => each.id !== id));
                focusTitle();
              }}
            >
              {W.ok}
            </button>
          </div>
        ))}
        {read === undefined && away && (
          <p className="b-hint" role="status">
            {W.cantReach(here)}
          </p>
        )}
        {read?.kind === "failed" && (
          <SettingsCard>
            <SettingsRow title={W.readFailed}>
              <button
                type="button"
                className="button"
                aria-disabled={away || undefined}
                onClick={() => away || again()}
              >
                {W.tryAgain}
              </button>
            </SettingsRow>
          </SettingsCard>
        )}
        {listed && (
          <SettingsCard testId="people">
            {!alone && people.map(row)}
            <SettingsOpenRow
              testId={INVITE_ROW}
              title={W.invite}
              line={offer?.name === undefined ? W.inviteLine : W.offer(offer.name, offer.expiresAt)}
              off={away}
              onOpen={() => void invite()}
            />
          </SettingsCard>
        )}
      </SettingsPage>
      <DeletedBots />
      {menu && (
        <PersonMenu
          name={menu.person.name}
          trigger={menu.trigger}
          onClose={() => setMenu(null)}
          onRole={() => setSheet({ kind: "role", person: menu.person })}
          onRemove={() => setSheet({ kind: "remove", person: menu.person })}
        />
      )}
      {sheet?.kind === "routines" && (
        <RoutinesSheet
          read={sheet.routines}
          readAgain={unclaimed}
          onDone={() => {
            askedOf.add(engine);
            setSheet({ kind: "invite" });
          }}
          onClose={close}
        />
      )}
      {sheet?.kind === "invite" && listed && (
        <InviteSheet
          roles={listed.may.invites}
          accounts={accounts}
          asksOwnName={original?.you === true && original.name === undefined}
          taken={people.flatMap(({ name }) => name ?? [])}
          unmarked={alone ? (listed.unmarked ?? 0) : 0}
          here={here}
          onMake={(name, role) => make({ name, role }, undefined, sheet)}
          onComputers={onComputers}
          backTo={opener}
          onClose={close}
        />
      )}
      {sheet?.kind === "code" && listed && (
        <CodeSheet
          key={sheet.target.person?.id ?? sheet.target.name}
          target={sheet.target}
          held={sheet.held}
          ended={sheet.held !== null && isOver(list, sheet.held)}
          problem={sheet.problem}
          joined={sheet.held && joinedWith(read, sheet.held)}
          here={here}
          onWifi={computerName(connection)}
          making={making.includes(keyOf(sheet.target))}
          mayRemove={listed.may.change}
          onMake={() => makeAgain(sheet.target, sheet.held?.codeId)}
          onCancel={cancelCode}
          onRemoved={removed}
          backTo={opener}
          onClose={close}
        />
      )}
      {sheet?.kind === "role" && listed && (
        <RoleSheet
          person={people.filter(isSomeone).find(({ id }) => id === sheet.person.id) ?? sheet.person}
          roles={listed.may.invites}
          accounts={accounts}
          onChanged={(role) => {
            setSheet(null);
            again();
            announce(W.changed(sheet.person.name, role));
          }}
          onClose={close}
        />
      )}
      {sheet?.kind === "remove" && (
        <RemoveSheet
          person={sheet.person}
          onRemoved={() => removed(sheet.person)}
          onClose={close}
        />
      )}
    </>
  );
}

const MENU_WIDTH = 200;

/** What else there is for someone: beside the page, as a card would cut it off. */
function PersonMenu({
  name,
  trigger,
  onClose,
  onRole,
  onRemove,
}: {
  name: string;
  trigger: HTMLButtonElement;
  onClose: () => void;
  onRole: () => void;
  onRemove: () => void;
}) {
  const { right, bottom } = trigger.getBoundingClientRect();
  // The sheet takes the keyboard from the button and gives it back there.
  const choose = (then: () => void) => () => {
    trigger.focus();
    onClose();
    then();
  };
  return createPortal(
    <Menu
      label={W.more(name)}
      className="b-menu"
      trigger={trigger}
      fitWindow
      style={{
        left: Math.max(8, Math.min(right - MENU_WIDTH, innerWidth - MENU_WIDTH - 8)),
        top: bottom + 6,
      }}
      entries={[
        { kind: "item", label: W.changeRole, onSelect: choose(onRole) },
        { kind: "item", label: W.remove, tone: "danger", onSelect: choose(onRemove) },
      ]}
      onClose={(refocus) => {
        if (refocus) trigger.focus();
        onClose();
      }}
    />,
    document.body,
  );
}
