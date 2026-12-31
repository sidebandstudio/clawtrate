// What is said where a chat's files are at `MAX_TASK_FILE_BYTES` (#7025).

/**
 * Why a chat at `MAX_TASK_FILE_BYTES` takes no more, for a person and for a bot alike: room in it
 * never comes back, and a bot can start a new task too.
 */
export const NO_ROOM = "This chat can't take more files. Send it in a new task.";

/** The line of a chat that didn't take the files its bot's reply links (`files.unhanded`). */
export const notHandedLine = (names: readonly string[]): string => {
  const one = names.length === 1;
  return (
    `${new Intl.ListFormat("en").format(names)} ${one ? "wasn't" : "weren't"} added. This chat ` +
    `can't take more files. Ask for ${one ? "it" : "them"} in a new task.`
  );
};
