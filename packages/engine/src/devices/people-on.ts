/**
 * Whether this build lets anyone manage the people of a shared engine. Off until the app has all it
 * needs for them: the shell says nothing of it, and every request that would add, change, remove or
 * list one is refused. Someone added before stays as they are.
 */
export const PEOPLE: boolean = false;

/** What such a request is answered while it is off. */
export const PEOPLE_OFF = "Sharing with other people is off in this version of Clawtrate.";

/** The requests it turns off. */
export const PEOPLE_REQUESTS: ReadonlySet<string> = new Set([
  "people.list",
  "person.invite",
  "person.invite.cancel",
  "person.device.code",
  "person.role.set",
  "person.remove",
  "checkin.claim",
]);
