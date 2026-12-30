// Native RegExp has no portable synchronous timeout. Fail closed on the
// unsupported constructs instead of relying on a backtracking heuristic.
const MAX_PATTERN_LENGTH = 500;
const MAX_PATTERN_REPETITION = 100_000;
const MAX_ALTERNATIONS = 8;
const MAX_BACKTRACK_FIXED_WORK = 512;

export function compileSafeFormPattern(pattern: string): RegExp | null {
  if (pattern.length > MAX_PATTERN_LENGTH) return null;

  let inClass = false;
  const groups: Array<{ quantified: boolean; hasAlternation: boolean; start: number }> = [];
  let previousAtomQuantified = false;
  let previousAtomWidth = 1;
  let lastAtomHasAlternation = false;
  let variableRepetitions = 0;
  let fixedRepetitions = 0;
  let alternations = 0;
  let topLevelAlternation = false;

  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "\\") {
      const escaped = pattern[index + 1];
      if (escaped === undefined || (!inClass && /^[0-9k]$/.test(escaped))) return null;
      index += 1;
      if (!inClass) {
        previousAtomWidth = 1;
        previousAtomQuantified = false;
        lastAtomHasAlternation = false;
      }
      continue;
    }
    if (inClass) {
      if (character === "]") inClass = false;
      continue;
    }
    if (character === "[") {
      inClass = true;
      previousAtomWidth = 1;
      previousAtomQuantified = false;
      lastAtomHasAlternation = false;
      continue;
    }
    if (character === "(") {
      // No lookarounds, named captures, inline flags or other group extensions.
      if (pattern[index + 1] === "?") return null;
      groups.push({ quantified: false, hasAlternation: false, start: index });
      previousAtomWidth = 1;
      previousAtomQuantified = false;
      lastAtomHasAlternation = false;
      continue;
    }
    if (character === ")") {
      const group = groups.pop();
      if (!group) return null;
      const parent = groups.at(-1);
      if (parent) {
        if (group.quantified) parent.quantified = true;
        if (group.hasAlternation) parent.hasAlternation = true;
      }
      // Source span is a conservative upper bound for an unquantified group.
      previousAtomWidth = Math.max(1, index - group.start - 1);
      previousAtomQuantified = group.quantified;
      lastAtomHasAlternation = group.hasAlternation;
      continue;
    }
    if (character === "*" || character === "+" || character === "?" || character === "{") {
      if (previousAtomQuantified || lastAtomHasAlternation) return null;
      let variable = character !== "{";
      if (character === "{") {
        const end = pattern.indexOf("}", index + 1);
        const bounds = end === -1 ? null : /^(\d+)(?:,(\d*))?$/.exec(pattern.slice(index + 1, end));
        if (!bounds) return null;
        const min = Number(bounds[1]);
        const max = bounds[2] === undefined ? min : bounds[2] === "" ? Infinity : Number(bounds[2]);
        if (min > MAX_PATTERN_REPETITION || (bounds[2] !== "" && max > MAX_PATTERN_REPETITION) || min > max) return null;
        variable = min !== max;
        if (!variable) fixedRepetitions += min * previousAtomWidth;
        index = end;
      }
      if (variable && ++variableRepetitions > 1) return null;
      previousAtomQuantified = true;
      const group = groups.at(-1);
      if (group) group.quantified = true;
      lastAtomHasAlternation = false;
      continue;
    }
    if (character === "|") {
      if (++alternations > MAX_ALTERNATIONS) return null;
      const group = groups.at(-1);
      if (group) group.hasAlternation = true;
      else topLevelAlternation = true;
      previousAtomQuantified = false;
      lastAtomHasAlternation = false;
      continue;
    }
    previousAtomWidth = 1;
    previousAtomQuantified = false;
    lastAtomHasAlternation = false;
  }
  if (inClass || groups.length !== 0) return null;
  // Anchoring does not prevent a variable repetition from retrying an expensive
  // fixed suffix at every split point. Bound combined fixed expansion as well.
  if (variableRepetitions > 0 && fixedRepetitions > MAX_BACKTRACK_FIXED_WORK) return null;
  // Avoid retrying variable or expensive fixed repetitions at every text offset.
  if ((variableRepetitions > 0 || fixedRepetitions > MAX_BACKTRACK_FIXED_WORK) &&
      (!pattern.startsWith("^") || topLevelAlternation)) return null;
  try {
    return new RegExp(pattern);
  } catch {
    return null;
  }
}

// The schema supports text fields of up to 100,000 characters. Enforce this
// ceiling for pattern checks even when a legacy field omits maxLength.
export function matchesSafeFormPattern(pattern: string, value: string): boolean {
  if (value.length > MAX_PATTERN_REPETITION) return false;
  return compileSafeFormPattern(pattern)?.test(value) ?? false;
}
