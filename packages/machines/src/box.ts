// The only way a name reaches the transport. `boxNamed` checks the name first and gives nothing
// for one that fails; every transport call that takes a name goes through the box it gives. The
// lint rules refuse a call to `run`, `resolve`, `known` or `forward` anywhere else in the package.
import { isName } from "./checks.ts";
import type {
  Answer,
  CallOptions,
  Forward,
  ForwardFailed,
  RunOptions,
  ShownText,
  Transport,
} from "./transport.ts";

/** The transport's calls for one checked name. */
export interface Box {
  readonly name: string;
  /** This account's home, where the transport gives it. */
  readonly home: string | undefined;
  run(command: string, options: RunOptions): Promise<Answer>;
  /** Null where the transport has none. */
  triedKeys(command: string, options: RunOptions): Promise<Answer> | null;
  resolve(options: CallOptions): Promise<Answer>;
  known(
    hostName: string,
    port: number,
    files: readonly string[],
    options: CallOptions,
  ): Promise<Answer>;
  newKey(host: string, options: CallOptions): Promise<ShownText | null>;
  forward(remotePort: number, options: CallOptions): Promise<Forward | ForwardFailed>;
}

/** The box for `name`, or null when `name` is not a name (`isName`): then nothing is called. */
export function boxNamed(transport: Transport, name: string): Box | null {
  if (!isName(name)) return null;
  return {
    name,
    home: transport.localHome,
    run: (command, options) => transport.run(name, command, options),
    triedKeys: (command, options) => transport.triedKeys?.(name, command, options) ?? null,
    resolve: (options) => transport.resolve(name, options),
    known: (hostName, port, files, options) => transport.known(hostName, port, files, options),
    newKey: (host, options) => transport.newKey(name, host, options),
    forward: (remotePort, options) => transport.forward(name, remotePort, options),
  };
}
