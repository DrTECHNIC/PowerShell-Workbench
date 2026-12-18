import type { ScriptItem } from "./types";

export type SidebarBlock =
  | { kind: "script"; script: ScriptItem }
  | { kind: "group"; groupId: string; name: string; items: ScriptItem[] };

export type DropTarget =
  | { kind: "on-script"; targetScriptId: string }
  | { kind: "before-script"; targetScriptId: string; intoGroupId?: string }
  | { kind: "after-script"; targetScriptId: string; intoGroupId?: string }
  | { kind: "on-group"; targetGroupId: string }
  | { kind: "before-group"; targetGroupId: string }
  | { kind: "after-group"; targetGroupId: string }
  | { kind: "end" };

export function isLegacyDefaultScript(script: ScriptItem): boolean {
  return (
    /^script[1-4]$/i.test(script.id) ||
    /^bundled-(renamebyalphabet|renamebydate|renamebyname|fileinfo|hello)$/i.test(script.id)
  );
}

// Enforces group invariants:
// 1. Migrate legacy string-only group names into stable groupIds.
// 2. Permanently dissolve any group that has fewer than 2 visible scripts (clearing BOTH visible and hidden members).
// 3. Keep members of the same groupId contiguous in the array.
export function normalizeGroups(scripts: ScriptItem[]): ScriptItem[] {
  // 1. Assign groupId for legacy entries that only had a non-empty `group` name
  const legacyNameToId = new Map<string, string>();
  let normalized = scripts.map((s) => {
    if (s.groupId) return s;
    const trimmedName = s.group?.trim();
    if (!trimmedName) {
      return { ...s, groupId: undefined, group: "" };
    }
    let gid = legacyNameToId.get(trimmedName);
    if (!gid) {
      gid = `group-legacy-${trimmedName.toLowerCase().replace(/\s+/g, "-")}`;
      legacyNameToId.set(trimmedName, gid);
    }
    return { ...s, groupId: gid, group: trimmedName };
  });

  // 2. Count visible members per groupId
  const visibleCounts = new Map<string, number>();
  for (const s of normalized) {
    if (s.groupId && !s.hidden) {
      visibleCounts.set(s.groupId, (visibleCounts.get(s.groupId) ?? 0) + 1);
    }
  }

  // Permanently dissolve any group with < 2 visible scripts
  normalized = normalized.map((s) => {
    if (!s.groupId) return s;
    if ((visibleCounts.get(s.groupId) ?? 0) < 2) {
      return { ...s, groupId: undefined, group: "" };
    }
    return s;
  });

  // 3. Keep members of each surviving groupId contiguous at first occurrence
  const result: ScriptItem[] = [];
  const emittedGroups = new Set<string>();
  for (const s of normalized) {
    if (!s.groupId) {
      result.push(s);
    } else if (!emittedGroups.has(s.groupId)) {
      emittedGroups.add(s.groupId);
      for (const member of normalized) {
        if (member.groupId === s.groupId) {
          result.push(member);
        }
      }
    }
  }

  return result;
}

export function applySidebarDrop(
  scripts: ScriptItem[],
  draggedId: string,
  drop: DropTarget,
): { nextScripts: ScriptItem[]; createdGroupId?: string } {
  const dragged = scripts.find((s) => s.id === draggedId);
  if (!dragged) return { nextScripts: scripts };

  // Remove dragged from current position
  const rest = scripts.filter((s) => s.id !== draggedId);

  if (drop.kind === "on-script") {
    const targetIdx = rest.findIndex((s) => s.id === drop.targetScriptId);
    if (targetIdx === -1) return { nextScripts: scripts };
    const target = rest[targetIdx];

    if (target.groupId) {
      // Join target's existing group right after target
      const updatedDragged: ScriptItem = {
        ...dragged,
        groupId: target.groupId,
        group: target.group ?? "",
      };
      const next = [...rest];
      next.splice(targetIdx + 1, 0, updatedDragged);
      return { nextScripts: normalizeGroups(next) };
    } else {
      // Create a brand-new unnamed group containing [target, dragged]
      const newGroupId = `group-${Date.now()}`;
      const updatedTarget: ScriptItem = { ...target, groupId: newGroupId, group: "" };
      const updatedDragged: ScriptItem = { ...dragged, groupId: newGroupId, group: "" };
      const next = [...rest];
      next[targetIdx] = updatedTarget;
      next.splice(targetIdx + 1, 0, updatedDragged);
      return { nextScripts: normalizeGroups(next), createdGroupId: newGroupId };
    }
  }

  if (drop.kind === "on-group") {
    const groupMembers = rest.filter((s) => s.groupId === drop.targetGroupId);
    if (groupMembers.length === 0) return { nextScripts: scripts };
    const groupName = groupMembers[0].group ?? "";
    let lastIdx = -1;
    rest.forEach((s, i) => {
      if (s.groupId === drop.targetGroupId) lastIdx = i;
    });
    const updatedDragged: ScriptItem = {
      ...dragged,
      groupId: drop.targetGroupId,
      group: groupName,
    };
    const next = [...rest];
    next.splice(lastIdx + 1, 0, updatedDragged);
    return { nextScripts: normalizeGroups(next) };
  }

  if (drop.kind === "before-group") {
    const firstIdx = rest.findIndex((s) => s.groupId === drop.targetGroupId);
    if (firstIdx === -1) return { nextScripts: scripts };
    const updatedDragged: ScriptItem = { ...dragged, groupId: undefined, group: "" };
    const next = [...rest];
    next.splice(firstIdx, 0, updatedDragged);
    return { nextScripts: normalizeGroups(next) };
  }

  if (drop.kind === "after-group") {
    let lastIdx = -1;
    rest.forEach((s, i) => {
      if (s.groupId === drop.targetGroupId) lastIdx = i;
    });
    if (lastIdx === -1) return { nextScripts: scripts };
    const updatedDragged: ScriptItem = { ...dragged, groupId: undefined, group: "" };
    const next = [...rest];
    next.splice(lastIdx + 1, 0, updatedDragged);
    return { nextScripts: normalizeGroups(next) };
  }

  if (drop.kind === "before-script" || drop.kind === "after-script") {
    const targetIdx = rest.findIndex((s) => s.id === drop.targetScriptId);
    if (targetIdx === -1) return { nextScripts: scripts };

    let nextGroupId: string | undefined = undefined;
    let nextGroupName = "";
    if (drop.intoGroupId) {
      const sample = rest.find((s) => s.groupId === drop.intoGroupId);
      if (sample) {
        nextGroupId = drop.intoGroupId;
        nextGroupName = sample.group ?? "";
      }
    }

    const updatedDragged: ScriptItem = {
      ...dragged,
      groupId: nextGroupId,
      group: nextGroupName,
    };
    const next = [...rest];
    const insertAt = drop.kind === "before-script" ? targetIdx : targetIdx + 1;
    next.splice(insertAt, 0, updatedDragged);
    return { nextScripts: normalizeGroups(next) };
  }

  // drop.kind === "end"
  const updatedDragged: ScriptItem = { ...dragged, groupId: undefined, group: "" };
  return { nextScripts: normalizeGroups([...rest, updatedDragged]) };
}

export function applySidebarGroupDrop(
  scripts: ScriptItem[],
  draggedGroupId: string,
  drop: DropTarget,
): ScriptItem[] {
  const groupMembers = scripts.filter((s) => s.groupId === draggedGroupId);
  if (groupMembers.length === 0) return scripts;

  const rest = scripts.filter((s) => s.groupId !== draggedGroupId);

  if (drop.kind === "before-script") {
    const idx = rest.findIndex((s) => s.id === drop.targetScriptId);
    if (idx === -1) return scripts;
    const next = [...rest];
    next.splice(idx, 0, ...groupMembers);
    return normalizeGroups(next);
  }

  if (drop.kind === "after-script") {
    const idx = rest.findIndex((s) => s.id === drop.targetScriptId);
    if (idx === -1) return scripts;
    const next = [...rest];
    next.splice(idx + 1, 0, ...groupMembers);
    return normalizeGroups(next);
  }

  if (drop.kind === "before-group") {
    const idx = rest.findIndex((s) => s.groupId === drop.targetGroupId);
    if (idx === -1) return scripts;
    const next = [...rest];
    next.splice(idx, 0, ...groupMembers);
    return normalizeGroups(next);
  }

  if (drop.kind === "after-group") {
    let lastIdx = -1;
    rest.forEach((s, i) => {
      if (s.groupId === drop.targetGroupId) lastIdx = i;
    });
    if (lastIdx === -1) return scripts;
    const next = [...rest];
    next.splice(lastIdx + 1, 0, ...groupMembers);
    return normalizeGroups(next);
  }

  if (drop.kind === "end") {
    return normalizeGroups([...rest, ...groupMembers]);
  }

  return scripts;
}
