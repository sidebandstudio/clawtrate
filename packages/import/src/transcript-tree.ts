// Which events of a transcript OpenClaw shows: the path back from the active leaf, through
// leaf controls and branch rewrites, with the compaction or reset that comes just before it.
// Ported from OpenClaw's src/config/sessions/transcript-tree.ts (MIT, commit 82cdef4):
// scanSessionTranscriptNavigation, selectSessionTranscriptTreePathNodes and
// selectSessionTranscriptActiveEntryIndexes, the rule its bounded archive reader uses too.
// Records hold only the fields navigation reads, never a message's body.

/** The navigation fields of one event, kept for every row of a transcript. */
export type TreeRecord = Record<string, unknown>;

const NAVIGATION_FIELDS = [
  "type",
  "id",
  "parentId",
  "targetId",
  "appendParentId",
  "appendMode",
  "firstKeptEntryId",
];

export function treeRecordOf(event: Record<string, unknown>): TreeRecord {
  const record: TreeRecord = {};
  for (const field of NAVIGATION_FIELDS)
    if (Object.hasOwn(event, field)) record[field] = event[field];
  return record;
}

type TreeEntry = {
  id: string;
  parentId: string | null;
  leafId: string | null | undefined;
  appendParentId: string | null;
  appendMode?: "side";
};

type TreeNode = TreeEntry & { entry: TreeRecord; index: number };

const nonBlank = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

const CANONICAL = new Set([
  "message",
  "thinking_level_change",
  "model_change",
  "compaction",
  "reset",
  "branch_summary",
  "custom",
  "custom_message",
  "label",
  "session_info",
]);

const isCanonical = (record: TreeRecord) =>
  typeof record.type === "string" && CANONICAL.has(record.type);

const isLeafControl = (record: TreeRecord) =>
  record.type === "leaf" && parseTreeEntry(record) !== undefined;

function parseTreeEntry(record: TreeRecord): TreeEntry | undefined {
  if (record.type === "session" || !Object.hasOwn(record, "parentId")) return undefined;
  const id = nonBlank(record.id);
  const parentId = record.parentId === null ? null : (nonBlank(record.parentId) ?? undefined);
  if (!id || parentId === undefined) return undefined;
  if (record.type === "leaf") {
    const targetId = record.targetId === null ? null : (nonBlank(record.targetId) ?? undefined);
    const appendParentId =
      record.appendParentId === undefined
        ? targetId
        : record.appendParentId === null
          ? null
          : (nonBlank(record.appendParentId) ?? undefined);
    const appendMode =
      record.appendMode === undefined ? undefined : record.appendMode === "side" ? "side" : null;
    return targetId === undefined || appendParentId === undefined || appendMode === null
      ? undefined
      : {
          id,
          parentId: targetId,
          leafId: targetId,
          appendParentId,
          ...(appendMode ? { appendMode } : {}),
        };
  }
  return {
    id,
    parentId,
    leafId: isCanonical(record) && record.appendMode !== "side" ? id : undefined,
    appendParentId: id,
    ...(record.appendMode === "side" ? { appendMode: "side" as const } : {}),
  };
}

function parseParentless(record: TreeRecord, parentId: string | null): TreeEntry | undefined {
  if (!isCanonical(record) || Object.hasOwn(record, "parentId")) return undefined;
  const id = nonBlank(record.id);
  return id
    ? {
        id,
        parentId,
        leafId: record.appendMode === "side" ? undefined : id,
        appendParentId: id,
        ...(record.appendMode === "side" ? { appendMode: "side" as const } : {}),
      }
    : undefined;
}

export type TranscriptTree = {
  records: TreeRecord[];
  byId: Map<string, TreeNode>;
  leafId: string | null;
  hasExplicitLeafUpdate: boolean;
};

/** Scans the records in file order, as OpenClaw resolves navigation. */
export function scanTree(records: TreeRecord[]): TranscriptTree {
  const byId = new Map<string, TreeNode>();
  const resetDescendants = new Set<string>();
  const invalidControls = new Set<string>();
  const controlParent = (id: string) => {
    const node = byId.get(id);
    return node && isLeafControl(node.entry) ? node.parentId : undefined;
  };
  const canonicalParent = (parentId: string | null): string | null => {
    let seen: Set<string> | undefined;
    let current = parentId;
    while (current !== null) {
      if (seen?.has(current)) return current;
      const parent = controlParent(current);
      if (parent === undefined) return current;
      (seen ??= new Set()).add(current);
      current = parent;
    }
    return null;
  };
  let leafId: string | null = null;
  let appendParentId: string | null = null;
  let hasExplicitLeafUpdate = false;
  let latestResetId: string | undefined;
  records.forEach((entry, index) => {
    let explicit = parseTreeEntry(entry);
    const leafControl = explicit !== undefined && entry.type === "leaf";
    if (
      latestResetId &&
      leafId !== null &&
      explicit?.leafId !== undefined &&
      leafControl &&
      (explicit.leafId === null || !resetDescendants.has(explicit.leafId))
    ) {
      explicit = { ...explicit, parentId: leafId, leafId, appendParentId: leafId };
    }
    const known = (id: string | null) => id === null || (byId.has(id) && !invalidControls.has(id));
    if (
      explicit?.leafId !== undefined &&
      leafControl &&
      (!known(explicit.leafId) || !known(explicit.appendParentId))
    ) {
      invalidControls.add(explicit.id);
      const raw = entry.parentId as string | null;
      byId.set(explicit.id, {
        ...explicit,
        parentId: raw,
        leafId: undefined,
        appendParentId,
        entry,
        index,
      });
      return;
    }
    let tree = explicit ?? parseParentless(entry, leafId);
    if (tree && isCanonical(entry)) {
      const staleParent =
        explicit && tree.parentId !== null && !byId.has(tree.parentId) && leafId !== null;
      const crossesReset =
        latestResetId !== undefined &&
        tree.appendMode !== "side" &&
        (tree.parentId === null || !resetDescendants.has(tree.parentId));
      const logical = crossesReset
        ? leafId
        : tree.appendMode !== "side" && staleParent
          ? leafId
          : explicit &&
              tree.appendMode !== "side" &&
              tree.parentId === appendParentId &&
              leafId !== appendParentId
            ? leafId
            : tree.parentId;
      const normalized = canonicalParent(logical);
      if (normalized !== tree.parentId) tree = { ...tree, parentId: normalized };
    }
    if (!tree) return;
    const node: TreeNode = { ...tree, entry, index };
    byId.set(node.id, node);
    if (entry.type === "reset") {
      latestResetId = node.id;
      resetDescendants.clear();
      resetDescendants.add(node.id);
    } else if (
      latestResetId !== undefined &&
      node.parentId !== null &&
      resetDescendants.has(node.parentId)
    ) {
      resetDescendants.add(node.id);
    }
    appendParentId = node.appendParentId;
    if (node.leafId !== undefined) {
      leafId = node.leafId;
      if (explicit) hasExplicitLeafUpdate = true;
    }
  });
  return { records, byId, leafId, hasExplicitLeafUpdate };
}

/** The path from the root to `leafId`, without leaf controls; empty on a cycle. */
function pathTo(tree: TranscriptTree, leafId: string | null): TreeNode[] {
  const path: TreeNode[] = [];
  const seen = new Set<string>();
  let current = leafId;
  while (current) {
    if (seen.has(current)) return [];
    seen.add(current);
    const node = tree.byId.get(current);
    if (!node) break;
    if (!isLeafControl(node.entry)) path.push(node);
    current = node.parentId;
  }
  return path.toReversed();
}

/** The indexes of the records OpenClaw shows, in order. */
export function* activeIndexes(tree: TranscriptTree): Generator<number> {
  if (!tree.hasExplicitLeafUpdate) {
    for (let index = 0; index < tree.records.length; index += 1) yield index;
    return;
  }
  const active = pathTo(tree, tree.leafId);
  for (let index = (active[0]?.index ?? 0) - 1; index >= 0; index -= 1) {
    const record = tree.records[index];
    if (!record || (record.type !== "compaction" && record.type !== "reset")) continue;
    if (record.type === "reset") {
      const resetId = nonBlank(record.id);
      const firstKept = nonBlank(record.firstKeptEntryId);
      if (resetId && firstKept) {
        let kept = false;
        for (const node of pathTo(tree, resetId)) {
          kept ||= node.id === firstKept;
          if (kept) yield node.index;
        }
        if (kept) break;
      }
    }
    yield index;
    break;
  }
  for (const node of active) yield node.index;
}
