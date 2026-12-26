/** `value` as one word a shell reads back as it is. */
export const shellWord = (value: string): string =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * `path`, a full path on Windows, as one word of a command pasted into cmd.exe or PowerShell: in
 * double quotes, which both take off and no Windows name can hold. Between them cmd.exe still reads
 * `%`, and PowerShell `$`, the backtick and the curly double quotes, and no other quoting suits
 * both. For a path with one of those the command says what goes there instead, so pasting it can
 * neither name another folder nor run anything.
 */
export const windowsWord = (path: string): string =>
  /[%$`\u201c-\u201e]/.test(path) ? "<the engine's folder>" : `"${path}"`;
