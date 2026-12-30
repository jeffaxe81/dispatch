// Form patterns are evaluated with a bounded, deterministic matcher.
// Do not hand user-configured patterns to the native backtracking RegExp engine.
const MAX_PATTERN_LENGTH = 500;
const MAX_PATTERN_REPETITION = 100_000;
const MAX_ALTERNATIONS = 8;
const MAX_BACKTRACK_FIXED_WORK = 512;
const MAX_MATCH_WORK = 5_000_000;

type Range = readonly [number, number];

type AtomNode =
  | { kind: "literal"; value: string }
  | { kind: "any" }
  | { kind: "class"; ranges: Range[]; negate: boolean }
  | { kind: "group"; expression: Expression };

type AtomInfo = {
  node: AtomNode;
  sourceWidth: number;
  hasAlternation: boolean;
  hasQuantifier: boolean;
  canBeEmpty: boolean;
};

type Term = {
  node: AtomNode;
  min: number;
  max: number;
  hasQuantifier: boolean;
  canBeEmpty: boolean;
};

type Expression = {
  alternatives: Term[][];
  hasAlternation: boolean;
  hasQuantifier: boolean;
  canBeEmpty: boolean;
};

type ClassToken =
  | { kind: "char"; code: number }
  | { kind: "ranges"; ranges: Range[] };

function literal(value: string, sourceWidth = 1): AtomInfo {
  return { node: { kind: "literal", value }, sourceWidth, hasAlternation: false, hasQuantifier: false, canBeEmpty: value.length === 0 };
}

function characterClass(ranges: Range[], negate = false, sourceWidth = 1): AtomInfo {
  return { node: { kind: "class", ranges, negate }, sourceWidth, hasAlternation: false, hasQuantifier: false, canBeEmpty: false };
}

function anyCharacter(sourceWidth = 1): AtomInfo {
  return { node: { kind: "any" }, sourceWidth, hasAlternation: false, hasQuantifier: false, canBeEmpty: false };
}

function isDigit(character: string) {
  return character >= "0" && character <= "9";
}

function isHex(character: string) {
  return (character >= "0" && character <= "9") ||
    (character >= "a" && character <= "f") ||
    (character >= "A" && character <= "F");
}

function hexValue(character: string) {
  if (character >= "0" && character <= "9") return character.charCodeAt(0) - 48;
  if (character >= "a" && character <= "f") return character.charCodeAt(0) - 87;
  return character.charCodeAt(0) - 55;
}

function isEscapedAt(value: string, index: number) {
  let slashes = 0;
  for (let cursor = index - 1; cursor >= 0 && value[cursor] === "\\"; cursor -= 1) slashes += 1;
  return slashes % 2 === 1;
}

function containsUnescaped(value: string, target: string) {
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === "\\" && index + 1 < value.length) {
      index += 1;
      continue;
    }
    if (value[index] === target) return true;
  }
  return false;
}

class PatternParser {
  private index = 0;
  public variableRepetitions = 0;
  public fixedRepetitions = 0;
  public alternations = 0;

  constructor(private readonly pattern: string) {}

  parse(): Expression {
    const expression = this.parseExpression();
    if (this.index !== this.pattern.length) throw new Error("Unexpected form pattern token.");
    return expression;
  }

  private parseExpression(): Expression {
    const alternatives: Term[][] = [];
    while (true) {
      const sequence: Term[] = [];
      while (
        this.index < this.pattern.length &&
        this.pattern[this.index] !== "|" &&
        this.pattern[this.index] !== ")"
      ) {
        sequence.push(this.parseTerm());
      }
      alternatives.push(sequence);
      if (this.pattern[this.index] !== "|") break;
      this.index += 1;
      if (++this.alternations > MAX_ALTERNATIONS) throw new Error("Too many form pattern alternatives.");
    }

    return {
      alternatives,
      hasAlternation: alternatives.length > 1,
      hasQuantifier: alternatives.some(sequence => sequence.some(term => term.hasQuantifier)),
      canBeEmpty: alternatives.some(sequence => sequence.every(term => term.canBeEmpty)),
    };
  }

  private parseTerm(): Term {
    const atom = this.parseAtom();
    let min = 1;
    let max = 1;
    let hasQuantifier = false;

    const quantifier = this.pattern[this.index];
    if (quantifier === "*" || quantifier === "+" || quantifier === "?" || quantifier === "{") {
      if (atom.hasAlternation || atom.hasQuantifier || atom.canBeEmpty) {
        throw new Error("Nested or ambiguous form pattern quantifier.");
      }
      const bounds = this.parseQuantifier(quantifier);
      min = bounds.min;
      max = bounds.max;
      hasQuantifier = true;
      if (bounds.variable) {
        if (++this.variableRepetitions > 1) throw new Error("Multiple variable form pattern repetitions.");
      } else {
        const work = min > MAX_BACKTRACK_FIXED_WORK
          ? MAX_BACKTRACK_FIXED_WORK + 1
          : min * Math.max(1, atom.sourceWidth);
        this.fixedRepetitions = Math.min(MAX_BACKTRACK_FIXED_WORK + 1, this.fixedRepetitions + work);
      }
    }

    return {
      node: atom.node,
      min,
      max,
      hasQuantifier: hasQuantifier || atom.hasQuantifier,
      canBeEmpty: min === 0 || atom.canBeEmpty,
    };
  }

  private parseQuantifier(character: string): { min: number; max: number; variable: boolean } {
    if (character === "*") {
      this.index += 1;
      return { min: 0, max: Number.POSITIVE_INFINITY, variable: true };
    }
    if (character === "+") {
      this.index += 1;
      return { min: 1, max: Number.POSITIVE_INFINITY, variable: true };
    }
    if (character === "?") {
      this.index += 1;
      return { min: 0, max: 1, variable: true };
    }

    this.index += 1;
    const min = this.readBound();
    if (min === null || min > MAX_PATTERN_REPETITION) throw new Error("Invalid form pattern bound.");
    if (this.pattern[this.index] === "}") {
      this.index += 1;
      return { min, max: min, variable: false };
    }
    if (this.pattern[this.index] !== ",") throw new Error("Invalid form pattern range.");
    this.index += 1;
    if (this.pattern[this.index] === "}") {
      this.index += 1;
      return { min, max: Number.POSITIVE_INFINITY, variable: true };
    }
    const max = this.readBound();
    if (max === null || max > MAX_PATTERN_REPETITION || this.pattern[this.index] !== "}") throw new Error("Invalid form pattern range.");
    this.index += 1;
    if (min > max) throw new Error("Reversed form pattern range.");
    return { min, max, variable: min !== max };
  }

  private readBound(): number | null {
    const start = this.index;
    let value = 0;
    while (this.index < this.pattern.length && isDigit(this.pattern[this.index])) {
      value = Math.min(MAX_PATTERN_REPETITION + 1, value * 10 + Number(this.pattern[this.index]));
      this.index += 1;
    }
    return this.index === start ? null : value;
  }

  private parseAtom(): AtomInfo {
    if (this.index >= this.pattern.length) throw new Error("Missing form pattern atom.");
    const character = this.pattern[this.index];

    if (character === ".") {
      this.index += 1;
      return anyCharacter();
    }
    if (character === "[") return this.parseClass();
    if (character === "(") return this.parseGroup();
    if (character === "\\") return this.parseEscape(false);
    if (character === "^" || character === "$" || character === "|" || character === ")" ||
        character === "*" || character === "+" || character === "?" || character === "{" ||
        character === "]") {
      throw new Error("Unsupported form pattern token.");
    }

    this.index += 1;
    return literal(character);
  }

  private parseGroup(): AtomInfo {
    const start = this.index;
    this.index += 1;
    if (this.pattern[this.index] === "?") throw new Error("Unsupported form pattern group extension.");
    const expression = this.parseExpression();
    if (this.pattern[this.index] !== ")") throw new Error("Unclosed form pattern group.");
    this.index += 1;
    return {
      node: { kind: "group", expression },
      sourceWidth: Math.max(1, this.index - start),
      hasAlternation: expression.hasAlternation,
      hasQuantifier: expression.hasQuantifier,
      canBeEmpty: expression.canBeEmpty,
    };
  }

  private parseEscape(inClass: boolean): AtomInfo {
    this.index += 1;
    const escaped = this.pattern[this.index];
    if (escaped === undefined) throw new Error("Dangling form pattern escape.");
    this.index += 1;

    if (!inClass && (isDigit(escaped) || escaped === "k")) {
      throw new Error("Backreferences are not supported in form patterns.");
    }

    switch (escaped) {
      case "d":
        return characterClass([[48, 57]]);
      case "D":
        return characterClass([[48, 57]], true);
      case "w":
        return characterClass([[48, 57], [65, 90], [95, 95], [97, 122]]);
      case "W":
        return characterClass([[48, 57], [65, 90], [95, 95], [97, 122]], true);
      case "s":
        return characterClass([[9, 13], [32, 32], [160, 160], [5760, 5760], [8192, 8202], [8232, 8233], [8239, 8239], [8287, 8287], [12288, 12288], [65279, 65279]]);
      case "S":
        return characterClass([[9, 13], [32, 32], [160, 160], [5760, 5760], [8192, 8202], [8232, 8233], [8239, 8239], [8287, 8287], [12288, 12288], [65279, 65279]], true);
      case "n":
        return literal("\n");
      case "r":
        return literal("\r");
      case "t":
        return literal("\t");
      case "f":
        return literal("\f");
      case "v":
        return literal("\v");
      case "b":
        if (inClass) return literal("\b");
        throw new Error("Word-boundary assertions are not supported in form patterns.");
      case "B":
        throw new Error("Word-boundary assertions are not supported in form patterns.");
      case "x":
        return literal(String.fromCharCode(this.readHex(2)));
      case "u":
        return literal(String.fromCharCode(this.readHex(4)));
      default:
        return literal(escaped);
    }
  }

  private readHex(length: number) {
    if (this.index + length > this.pattern.length) throw new Error("Invalid form pattern escape.");
    let value = 0;
    for (let offset = 0; offset < length; offset += 1) {
      const character = this.pattern[this.index + offset];
      if (!isHex(character)) throw new Error("Invalid form pattern escape.");
      value = value * 16 + hexValue(character);
    }
    this.index += length;
    return value;
  }

  private parseClass(): AtomInfo {
    const start = this.index;
    this.index += 1;
    const negate = this.pattern[this.index] === "^";
    if (negate) this.index += 1;

    const tokens: ClassToken[] = [];
    let closed = false;
    while (this.index < this.pattern.length) {
      if (this.pattern[this.index] === "]" && tokens.length > 0) {
        this.index += 1;
        closed = true;
        break;
      }
      tokens.push(this.parseClassItem());
    }
    if (!closed) throw new Error("Unclosed form pattern class.");

    const ranges: Range[] = [];
    for (let index = 0; index < tokens.length; index += 1) {
      const current = tokens[index];
      const middle = tokens[index + 1];
      const next = tokens[index + 2];
      if (
        current?.kind === "char" &&
        middle?.kind === "char" &&
        middle.code === 45 &&
        next?.kind === "char"
      ) {
        if (current.code > next.code) throw new Error("Reversed form pattern class range.");
        ranges.push([current.code, next.code]);
        index += 2;
        continue;
      }
      if (current.kind === "char") ranges.push([current.code, current.code]);
      else ranges.push(...current.ranges);
    }

    return characterClass(ranges, negate, Math.max(1, this.index - start));
  }

  private parseClassItem(): ClassToken {
    const info = this.pattern[this.index] === "\\"
      ? this.parseEscape(true)
      : literal(this.pattern[this.index++]);
    if (info.node.kind === "literal" && info.node.value.length === 1) {
      return { kind: "char", code: info.node.value.charCodeAt(0) };
    }
    if (info.node.kind === "class" && !info.node.negate) {
      return { kind: "ranges", ranges: info.node.ranges };
    }
    throw new Error("Unsupported form pattern class item.");
  }
}

function matchesClass(node: Extract<AtomNode, { kind: "class" }>, character: string) {
  const code = character.charCodeAt(0);
  const inside = node.ranges.some(([start, end]) => code >= start && code <= end);
  return node.negate ? !inside : inside;
}

function matchesAny(character: string) {
  return character !== "\n" && character !== "\r" && character !== "\u2028" && character !== "\u2029";
}

function matchAtom(node: AtomNode, input: string, position: number): Set<number> {
  if (node.kind === "group") return matchExpression(node.expression, input, new Set([position]));
  if (position >= input.length) return new Set();
  const character = input[position];
  if (node.kind === "literal") return character === node.value ? new Set([position + 1]) : new Set();
  if (node.kind === "any") return matchesAny(character) ? new Set([position + 1]) : new Set();
  return matchesClass(node, character) ? new Set([position + 1]) : new Set();
}

function matchTerm(term: Term, input: string, starts: Set<number>) {
  let current = new Set(starts);
  const matched = new Set<number>();
  let count = 0;
  while (true) {
    if (count >= term.min) for (const position of current) matched.add(position);
    if (count === term.max || current.size === 0) break;

    const next = new Set<number>();
    for (const position of current) {
      for (const end of matchAtom(term.node, input, position)) next.add(end);
    }
    current = next;
    count += 1;
  }
  return matched;
}

function matchExpression(expression: Expression, input: string, starts: Set<number>): Set<number> {
  const result = new Set<number>();
  for (const alternative of expression.alternatives) {
    let current = new Set(starts);
    for (const term of alternative) {
      current = matchTerm(term, input, current);
      if (current.size === 0) break;
    }
    for (const position of current) result.add(position);
  }
  return result;
}

class SafeFormPatternMatcher {
  constructor(
    private readonly expression: Expression,
    private readonly startAnchored: boolean,
    private readonly endAnchored: boolean,
    private readonly sourceLength: number,
  ) {}

  test(value: string) {
    if (value.length > MAX_PATTERN_REPETITION) return false;
    if (!this.startAnchored && value.length * this.sourceLength > MAX_MATCH_WORK) return false;

    const starts = this.startAnchored
      ? new Set([0])
      : new Set(Array.from({ length: value.length + 1 }, (_, index) => index));
    const ends = matchExpression(this.expression, value, starts);
    for (const end of ends) {
      if (!this.endAnchored || end === value.length) return true;
    }
    return false;
  }
}

export type SafeFormPattern = Pick<SafeFormPatternMatcher, "test">;

export function compileSafeFormPattern(pattern: string): SafeFormPattern | null {
  if (typeof pattern !== "string" || pattern.length > MAX_PATTERN_LENGTH) return null;

  let source = pattern;
  const startAnchored = source.startsWith("^");
  if (startAnchored) source = source.slice(1);

  const endAnchored = source.endsWith("$") && !isEscapedAt(source, source.length - 1);
  if (endAnchored) source = source.slice(0, -1);

  if (containsUnescaped(source, "^") || containsUnescaped(source, "$")) return null;

  try {
    const parser = new PatternParser(source);
    const expression = parser.parse();
    if (parser.variableRepetitions > 0 && parser.fixedRepetitions > MAX_BACKTRACK_FIXED_WORK) return null;
    if (parser.variableRepetitions > 0 && (!startAnchored || expression.alternatives.length > 1)) return null;
    return new SafeFormPatternMatcher(expression, startAnchored, endAnchored, pattern.length);
  } catch {
    return null;
  }
}

export function matchesSafeFormPattern(pattern: string, value: string): boolean {
  if (value.length > MAX_PATTERN_REPETITION) return false;
  return compileSafeFormPattern(pattern)?.test(value) ?? false;
}
