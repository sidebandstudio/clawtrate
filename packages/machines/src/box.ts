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
  Transport,
} from "./transport.ts";

/** The transport's calls for one checked name. */
export interface Box<S = unknown> {
  readonly name: string;
  run(command: string, options: RunOptions): Promise<Answer>;
  resolve(options: CallOptions): Promise<Answer>;
  known(
    hostName: string,
    port: number,
    files: readonly string[],
    options: CallOptions,
  ): Promise<Answer>;
  forward(remotePort: number, options: CallOptions): Promise<Forward<S> | ForwardFailed>;
}

/** The box for `name`, or null when `name` is not a name (`isName`): then nothing is called. */
export function boxNamed<S>(transport: Transport<S>, name: string): Box<S> | null {
  if (!isName(name)) return null;
  return {
    name,
    run: (command, options) => transport.run(name, command, options),
    resolve: (options) => transport.resolve(name, options),
    known: (hostName, port, files, options) => transport.known(hostName, port, files, options),
    forward: (remotePort, options) => transport.forward(name, remotePort, options),
  };
}
