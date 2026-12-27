import type { EngagementScope } from "@t3tools/contracts/engagementScope";

export function parseScopeTargets(text: string): ReadonlyArray<string> {
  return text
    .split("\n")
    .map((target) => target.trim())
    .filter(Boolean);
}

export function scopeTargetDiff(before: EngagementScope | null, after: EngagementScope | null) {
  const previous = new Set(before?.allowedTargets);
  const next = new Set(after?.allowedTargets);
  return {
    added: [...next].filter((target) => !previous.has(target)),
    removed: [...previous].filter((target) => !next.has(target)),
  };
}

export function reapplyScopeEdits(
  base: EngagementScope | null,
  draft: { readonly targets: string; readonly notes: string },
  latest: EngagementScope | null,
) {
  const { added, removed } = scopeTargetDiff(base, {
    allowedTargets: parseScopeTargets(draft.targets),
  });
  const removedTargets = new Set(removed);
  const mergedTargets = new Set([
    ...(latest?.allowedTargets ?? []).filter((target) => !removedTargets.has(target)),
    ...added,
  ]);
  return {
    targets:
      (base?.allowedTargets.join("\n") ?? "") === (latest?.allowedTargets.join("\n") ?? "")
        ? draft.targets
        : [...mergedTargets].join("\n"),
    notes: draft.notes === (base?.notes ?? "") ? (latest?.notes ?? "") : draft.notes,
  };
}
