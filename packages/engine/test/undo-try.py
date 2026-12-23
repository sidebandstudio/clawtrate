# undo-handover.py <root> list | <name>
# Each entry takes back one part. Run packages/engine/test/administrator.test.ts after each: a test must fail.
import os, sys

A = 'packages/engine/src/administrator.ts'
C = 'packages/engine/src/control.ts'
S = 'packages/engine/src/serve.ts'
U = {
    # a folder another user owns, or anyone may write in, is refused
    'folder-writable': [(A, ' &&\n        (folder.mode & 0o022) === 0', '')],
    # a folder or socket on a disk the person mounted, reporting root's own, is refused
    'folder-dev': [(A, ' &&\n        folder.dev === onDisk', '')],
    'socket-dev': [(A, ' && socket.dev === onDisk', '')],
    'code-made-first': [(C, '    const terminal = await terminals.reach(challenge);\n',
                         '    await makeCode(signal, true);\n    const terminal = await terminals.reach(challenge);\n')],
    # a challenge is used once; a folder swapped in once connected is refused
    'no-second-look': [(A, '      after === undefined ||\n        !same(after.dir, before.dir) ||\n        !same(after.socket, before.socket)', '      !connected')],
    'used-again': [(A, '!live.delete(challenge)) return undefined;', '!live.has(challenge)) return undefined;')],
    'no-expiry': [(A, '      clock.after(CHALLENGE_MS, () => live.delete(challenge));\n', '')],
    # pair makes a folder for a challenge as the engine makes one, 0755 and its socket 0666, for 30 seconds
    'any-challenge': [(A, ' || !CHALLENGE.test(challenge)) return undefined;', ') return undefined;')],
    'by-umask': [(A, '    chmodSync(path, 0o666);\n', '')],
    'dir-mode': [(A, '    chmodSync(dir, 0o755);\n', '')],
    'no-30-seconds': [(A, '  cancel = clock.after(CHALLENGE_MS, close);\n', '')],
    # pair makes no folder where anything has the name, a link included
    'replaces': [(A, '    mkdirSync(dir, { mode: 0o755 });\n    made = true;', '    rmSync(dir, { recursive: true, force: true });\n    mkdirSync(dir, { mode: 0o755 });\n    made = true;')],
    # a stranger who connects to pair first and says nothing changes nothing
    'silence-counts': [(A, '[...sent.values()].filter((text) => text !== "")', '[...sent.values()]')],
    # whatever a stranger sends to pair, it prints no code
    'two-answers': [(A, ' || more.length > 0) return undefined;', ') return undefined;')],
    # pair takes only a line in its exact form
    'too-long': [(A, ' || line.length > LINE_CHARS', '')],
    'not-one-line': [(A, '  if (line.indexOf("\\n") !== line.length - 1) return undefined;\n', '')],
    'more-fields': [(A, '    Object.keys(more).length === 0 &&\n', '')],
    'any-code': [(A, '    CODE.test(code) &&\n', '')],
    'any-code-id': [(A, '    ID.test(codeId) &&\n', '')],
    'any-expiry': [(A, '    whole(expiresAt, LAST_MS) &&\n', '')],
    'any-port': [(A, '    whole(port, 65_535) &&\n', '')],
    'any-engine-id': [(A, '    ID.test(engineId) &&\n', '')],
    'any-pin': [(A, ' && PIN_PATTERN.test(pin)', '')],
    # an address comes to pair only as a name a device can dial
    'any-host': [(A, ' && hostName(host) === host\n      : host', '\n      : host')],
    # pair prints no code when the engine was asked for anything else
    'asked-unchecked': [(A, '    isDeepStrictEqual(heard, asked) &&\n', '')],
    # the control socket's answer says only yes or no, and pair prints no code for one with more in it
    'code-in-answer': [(C, 'asked)) return { ok: true };', 'asked)) return made;')],
    'more-than-yes': [(S, 'Object.keys(more).length === 0 ? socket.take(asked) : undefined', 'socket.take(asked)')],
    # root takes no address the home keeps or the control socket gives
    'kept-address': [(S, 'values.tailscale === true || root ? undefined', 'values.tailscale === true ? undefined')],
    'tunnel-answers-address': [(S, 'if (!root) host = on.host', 'host = on.host')],
    'root-asks-status': [(S, 'const status = root ? undefined : await', 'const status = await')],
    # root prints no text of the control socket's
    'any-reason': [(S, 'ROOT_REASONS.has(reason) ? refused(reason) : new Error("The engine said no. No code was made.")', 'refused(reason)')],
    'any-command': [(S, 'const again = root ? undefined : await', 'const again = await')],
    # no code is made once pair has gone, and one it doesn't read isn't in the answer
    'pair-gone': [(C, 'AbortSignal.any([signal, terminal.gone])', 'signal')],
    'unread': [(A, 'return written && socket.readableEnded;', 'return written;')],
    'waits-for-ever': [(A, 'clock.after(TAKE_MS, () => socket.destroy())', 'clock.after(TAKE_MS, () => {})')],
    # a code the administrator asked for joins with no wait, and others still wait
    'admin-still-waits': [('packages/engine/src/server.ts',
                           '          const door = byAdministrator ? {} : { door: true as const };',
                           '          const door = { door: true as const };')],
    'socket-left': [(S, '  } finally {\n    socket?.close();\n', '  } finally {\n')],
    'any-address': [(A, ': host === asked.host) &&', ': typeof host === "string" || host === asked.host) &&')],
    'closed-twice': [(A, '    if (!open) return;\n', '')],
    # pair stopped while it waits for its code leaves no socket
    'socket-left-on-stop': [(S, '    socket?.close();\n    for (const each of', '    for (const each of')],
    'one-signal-only': [(S, 'process.on(signal, ended)', 'process.once(signal, ended)')],
    # an engine of another version gives root no code, and one that asks this engine as another did is told so
    'no-other-version': [(S, 'if (reason === "unknown request") {', 'if (reason === "") {')],
    'an-old-name': [(C, 'if (kind === "administrator-challenge" &&',
                     'if ((kind === "administrator-challenge" || kind === "challenge") &&')],
}
root, what = sys.argv[1:3]
if what == 'list':
    print('\n'.join(U))
    sys.exit()
for f, a, b in U[what]:
    p = os.path.join(root, f)
    s = open(p).read()
    assert s.count(a) == 1, (what, s.count(a))
    open(p, 'w').write(s.replace(a, b))
