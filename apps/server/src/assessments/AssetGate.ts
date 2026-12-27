import type { AssessmentGateDecision, AssessmentTarget } from "@t3tools/contracts/assessment";
import type { TargetAsset } from "@t3tools/contracts/targetAsset";

const identityOf = (asset: TargetAsset): ReadonlyArray<string> =>
  [asset.domain, asset.ip, asset.url, asset.appName, asset.bundleId].filter(
    (value): value is string => value !== null && value.length > 0,
  );

/**
 * Groundwork for the tool gate: destructive work is allowed only for assets the assessment
 * explicitly covers. Deny rules and approval policy land in M6.
 */
export function evaluateAssetGate(
  targets: ReadonlyArray<AssessmentTarget>,
  asset: TargetAsset,
): AssessmentGateDecision {
  const identities = new Set(identityOf(asset));
  const target = targets.find(
    (entry) =>
      entry.assetId === asset.id || (entry.kind === "asset" && identities.has(entry.value)),
  );
  return target === undefined
    ? {
        allowed: false,
        reason: "The asset is not covered by an assessment target.",
        matchedTargetId: null,
      }
    : {
        allowed: true,
        reason: "The asset is covered by an assessment target.",
        matchedTargetId: target.id,
      };
}
