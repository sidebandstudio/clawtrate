// Whether this build pins its connection to reading (the client's `readOnly`): it never asks the
// gateway for more, so nothing that writes is offered and a chat's foot is the read-only line
// alone. The access half of #54 turns it off; then the composer shows wherever the connection
// writes (`canWrite` in packages/ui/src/access.ts).

export const READ_ONLY = true;
