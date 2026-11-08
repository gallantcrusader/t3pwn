/**
 * Dependency-confusion name matching: decide whether a package name is one an
 * org claims as internal/private (by scope prefix or exact name). Pure and
 * network-free; the server pairs it with a public-registry probe. Ported from
 * 0's dependency-confusion oracle (0sec-labs/0, MIT OR Apache-2.0).
 */

/** True when `packageName` is claimed internal: a scope-prefix or exact-name match. */
export function isInternalPackageName(
  packageName: string,
  internalScopes: ReadonlyArray<string> = [],
  internalPackages: ReadonlyArray<string> = [],
): boolean {
  const name = packageName.toLowerCase();
  const scopeMatch = internalScopes.some((scope) => {
    const lower = scope.toLowerCase();
    const prefix = lower.endsWith("/") ? lower : `${lower}/`;
    return name.startsWith(prefix);
  });
  if (scopeMatch) return true;
  return internalPackages.some((candidate) => candidate.toLowerCase() === name);
}
