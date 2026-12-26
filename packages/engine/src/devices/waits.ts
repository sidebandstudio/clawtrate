// Whom an open request waits for: whoever can answer it. Everywhere that marks, counts or lists what
// waits for a person goes by this: the list of chats, a notification, a routine's runs, a bot team's
// chat and a brief.
import { takenInWork } from "../turns/speaker.ts";
import type { StateView } from "../types.ts";
import type { AgentRequest } from "../wire/frames.ts";
import type { Viewer } from "./people.ts";
import { mayAllow } from "./roles.ts";
import { chatPerson, writesIn } from "./writes.ts";

type Whom = Pick<Viewer, "standing" | "owner" | "person">;

/**
 * Whether a person is told of the open request, as one that waits for them. With a team, a question
 * only the person whose chat it is, also one its run can't take from them now, as it is nobody
 * else's; an approval everyone who may allow it; and one of real work only the person who sent it.
 * The owner's own other device is told also of what only their app allows. With no team every device
 * is told of everything: each is the one person's, who answers on their other computer what this
 * one can't.
 */
export function tells(
  state: StateView,
  request: AgentRequest,
  { standing, owner, person }: Whom,
): boolean {
  if (!state.team()) return true;
  const theirs =
    request.kind === "question"
      ? writesIn(state, { owner, person }, request.taskId)
      : mayAllow(state, standing, request);
  return theirs && takenInWork(state, request.turnId, owner ? state.ownerPerson() : person);
}

/** Requests by their turn and id. */
type Ids = [turnId: string, requestId: string][];

/**
 * With a team, what waits for the person whose the chat is: the questions, and the approvals of the
 * chats that wait on one for them first, as the list of chats marks them. Undefined with no team.
 */
export function waitingFor(
  state: StateView,
  taskId: string,
): { questions: Ids; approvals: Ids } | undefined {
  if (!state.team()) return undefined;
  const person = chatPerson(state, taskId);
  const whom: Whom =
    person === null
      ? { standing: "original", owner: true, person }
      : { standing: state.person(person)!.role, owner: false, person };
  const theirs = state.everyOpenRequest().filter((request) => tells(state, request, whom));
  const ids = (requests: readonly AgentRequest[]): Ids =>
    requests.map(({ turnId, id }) => [turnId, id]);
  const first = new Map<string, AgentRequest>();
  for (const request of theirs) if (!first.has(request.taskId)) first.set(request.taskId, request);
  return {
    questions: ids(theirs.filter(({ kind }) => kind === "question")),
    approvals: ids([...first.values()].filter(({ kind }) => kind === "approval")),
  };
}
