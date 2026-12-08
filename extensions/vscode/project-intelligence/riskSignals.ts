import { posix } from "node:path";
import type { DependencySnapshot } from "./codeMap";
import type { LocalGitReader } from "./gitReader";

const minimumFiles = 5;
const minimumComparableWeeks = 2;
const concentrationRise = 0.20;

function moduleShare(paths: string[], module: string): number | undefined {
  const changes = [...new Set(paths)];
  if (changes.length < minimumFiles) return;
  return changes.filter(path => posix.dirname(path) === module).length / changes.length;
}

export function concentrationSignal(paths: string[], weeks: string[][]) {
  const currentPaths = [...new Set(paths)];
  const modules = [...new Set(currentPaths.map(path => posix.dirname(path)))].sort();
  const candidate = modules
    .map(module => ({ module, share: moduleShare(currentPaths, module) }))
    .filter((item): item is { module: string; share: number } => item.share !== undefined)
    .sort((a, b) => b.share - a.share)[0];
  if (!candidate) return;
  const observed = weeks.flatMap(paths => {
    const share = moduleShare(paths, candidate.module);
    return share === undefined ? [] : [share];
  });
  if (observed.length < minimumComparableWeeks) return;
  const peak = Math.max(...observed);
  return { ...candidate, peak, weeks: observed.length, elevated: candidate.share - peak >= concentrationRise };
}

export function newUnresolvedImports(before: DependencySnapshot, after: DependencySnapshot): string[] | undefined {
  if (before.skipped || after.skipped) return;
  const previous = new Set<string>();
  for (const [path, edges] of before.files) {
    for (const edge of edges) {
      if (edge.reason === "missing" || edge.reason === "ambiguous") {
        previous.add(JSON.stringify([path, edge.specifier]));
      }
    }
  }
  return [...after.files].flatMap(([path, edges]) => {
    const introduced = edges.some(edge => (edge.reason === "missing" || edge.reason === "ambiguous") &&
      !previous.has(JSON.stringify([path, edge.specifier])));
    return introduced ? [path] : [];
  }).sort();
}

export async function baselineChangeWindows(
  reader: LocalGitReader,
  base: string,
  changePaths: (change: Awaited<ReturnType<LocalGitReader["compare"]>>["changes"][number]) => string[],
  signal: AbortSignal
): Promise<string[][]> {
  const endsAt = await reader.commitTime(base, signal);
  const week = 7 * 86_400;
  const tips = [base, ...await Promise.all(
    [1, 2, 3, 4].map(offset => reader.firstParentTipAt(base, endsAt - offset * week, signal))
  )];
  const windows: string[][] = [];
  for (let index = 0; index + 1 < tips.length; index++) {
    const newer = tips[index];
    const older = tips[index + 1];
    if (!newer || !older || newer === older) continue;
    const changes = await reader.compare(older, newer, signal);
    windows.push(changes.changes.flatMap(changePaths));
  }
  return windows;
}
