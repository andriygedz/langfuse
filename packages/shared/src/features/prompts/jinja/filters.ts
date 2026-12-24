import {
  checkArguments,
  rejectUndefinedArguments,
  type Signature,
} from "./arguments";
import type { JinjaBudget } from "./budget";
import { fail } from "./errors";
import {
  compare,
  contains,
  expectInteger,
  expectString,
  getItem,
  getKey,
  isDict,
  isEqual,
  isFloat,
  isNumeric,
  isTruthy,
  isTuple,
  toFloat,
  toInteger,
  toJinjaJson,
  toList,
  toNumber,
  toPythonString,
  toTuple,
  typeName,
} from "./values";

export type JinjaFunction = Signature & {
  /** Omitted arguments are holes, so `index in args` tells them from undefined. */
  apply: (budget: JinjaBudget, value: unknown, args: unknown[]) => unknown;
};

type JinjaTest = {
  takesArgument?: boolean;
  matches: (value: unknown, arg: unknown, budget: JinjaBudget) => boolean;
};

const isMissing = (value: unknown): value is undefined | null =>
  value === undefined || value === null;

const argumentOr = (args: unknown[], index: number, fallback: unknown) =>
  index in args ? args[index] : fallback;

function expectDict(value: unknown): Record<string, unknown> {
  return isDict(value) ? value : fail(`${typeName(value)} is not a dict`);
}

const toEntries = (dict: Record<string, unknown>): [string, unknown][] =>
  Object.entries(dict).map((entry) => toTuple(entry));

/** Resolves Jinja's `attribute` arguments: an index, or a path like `a.0.b`. */
function getAttribute(
  budget: JinjaBudget,
  value: unknown,
  path: unknown,
  fallback?: unknown,
): unknown {
  budget.chargeRead(path);
  const keys =
    typeof path === "number"
      ? [path]
      : expectString(path, "attribute")
          .split(".")
          .map((key) => (/^\d+$/.test(key) ? Number(key) : key));
  return keys.reduce<unknown>((current, key) => {
    if (current === undefined)
      fail(`Cannot read "${key}" of an undefined value`);
    const item = getItem(budget, current, key);
    return item === undefined && fallback !== null ? fallback : item;
  }, value);
}

const getOptionalAttribute = (
  budget: JinjaBudget,
  value: unknown,
  path: unknown,
) => (isMissing(path) ? value : getAttribute(budget, value, path));

function length(value: unknown): number {
  if (value === null || isNumeric(value))
    return fail(`${typeName(value)} has no length`);
  return toList(value).length;
}

const foldCase = (value: unknown, caseSensitive: unknown) =>
  typeof value === "string" && !isTruthy(caseSensitive)
    ? value.toLowerCase()
    : value;

function sortBy(
  budget: JinjaBudget,
  items: unknown[],
  toKey: (item: unknown) => unknown,
  options: { reverse: unknown; caseSensitive: unknown },
): unknown[] {
  const count = items.length;
  const costPerComparison = 1 + budget.readCost(items) / (count || 1);
  budget.charge(Math.ceil(count * Math.log2(count + 1) * costPerComparison));

  const direction = isTruthy(options.reverse) ? -1 : 1;
  return items
    .map((item) => ({
      item,
      key: foldCase(toKey(item), options.caseSensitive),
    }))
    .sort((a, b) => direction * compare(a.key, b.key))
    .map(({ item }) => item);
}

function unique(
  budget: JinjaBudget,
  items: unknown[],
  toKey: (item: unknown) => unknown,
): unknown[] {
  const seen: unknown[] = [];
  return items.filter((item) => {
    const key = toKey(item);
    budget.charge(1 + seen.length * Math.ceil(budget.readCost(key)));
    if (seen.some((other) => isEqual(other, key))) return false;
    seen.push(key);
    return true;
  });
}

/** The item with the smallest key for direction 1, the largest for -1. */
function findExtreme(
  budget: JinjaBudget,
  value: unknown,
  [caseSensitive, attribute]: unknown[],
  direction: 1 | -1,
): unknown {
  const [first, ...others] = toList(value);
  const toKey = (item: unknown) =>
    foldCase(getOptionalAttribute(budget, item, attribute), caseSensitive);
  let best = first;
  let bestKey = first === undefined ? undefined : toKey(first);
  for (const item of others) {
    const key = toKey(item);
    if (direction * compare(key, bestKey) >= 0) continue;
    best = item;
    bestKey = key;
  }
  return best;
}

/** Python 3.12+ compensates for the rounding errors of adding floats. */
function sum(items: unknown[], start: unknown): unknown {
  let total = toNumber(start);
  let hasFloat = isFloat(start);
  let compensation = 0;
  for (const item of items) {
    const number = toNumber(item);
    const result = total + number;
    if (hasFloat && isFloat(item))
      compensation +=
        Math.abs(total) >= Math.abs(number)
          ? total - result + number
          : number - result + total;
    hasFloat = hasFloat || isFloat(item);
    total = hasFloat ? result : toInteger(result);
  }
  if (!hasFloat) return total;
  return toFloat(Number.isFinite(compensation) ? total + compensation : total);
}

/** Shared by select, reject, selectattr and rejectattr. */
function filterByTest(
  budget: JinjaBudget,
  items: unknown[],
  toSubject: (item: unknown) => unknown,
  testArgs: unknown[],
  expected: boolean,
): unknown[] {
  const [testName, testArg] = testArgs;
  const { matches } =
    testArgs.length === 0
      ? { matches: isTruthy }
      : getTest(expectString(testName, "test"), testArgs.length - 1);
  return items.filter((item) => {
    budget.charge();
    budget.chargeRead(testArg);
    return matches(toSubject(item), testArg, budget) === expected;
  });
}

function checkTestArguments([testName, ...args]: unknown[]): void {
  if (testName !== undefined)
    getTest(expectString(testName, "test"), args.length);
}

// Positions of map()'s keyword-only parameters.
const MAP_ATTRIBUTE = 3;
const MAP_DEFAULT = 4;

/** map() applies either a filter with arguments or an attribute lookup. */
function map(budget: JinjaBudget, items: unknown[], args: unknown[]) {
  const [filterName, , , attribute, fallback] = args;
  if (MAP_ATTRIBUTE in args)
    return items.map((item) => getAttribute(budget, item, attribute, fallback));
  const filter = getFilter(expectString(filterName, "filter"));
  const filterArgs = args.slice(1);
  return items.map((item) => applyFunction(budget, filter, item, filterArgs));
}

function checkMapArguments(args: unknown[]): void {
  const hasFilter = 0 in args;
  if (hasFilter === MAP_ATTRIBUTE in args)
    fail("map() takes either a filter or an attribute");
  if (hasFilter && MAP_DEFAULT in args)
    fail("Unexpected keyword argument: default");

  const [filterName, ...filterArgs] = args;
  if (!hasFilter || filterName === undefined) return;
  const name = expectString(filterName, "filter");
  if (name === "map") fail("map() cannot be nested");
  checkArguments(getFilter(name), filterArgs);
}

function capitalize(text: string): string {
  const [first = "", ...rest] = Array.from(text);
  return first.toUpperCase() + rest.join("").toLowerCase();
}

// Unlike JavaScript, Python counts some control characters as whitespace and
// does not count the byte order mark.
const WHITESPACE = String.raw`\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000`;
const WORDS = new RegExp(`[^${WHITESPACE}]+`, "g");
const LINE_BREAKS = String.raw`\n-\r\x1c-\x1e\x85\u2028\u2029`;
const LINE_BREAK = new RegExp(`\\r\\n|[${LINE_BREAKS}]`);
const TITLE_SEPARATORS = new RegExp(`([-${WHITESPACE}({[<]+)`);

type CharacterSet = { has: (character: string) => boolean };

const whitespacePattern = new RegExp(`[${WHITESPACE}]`);
const WHITESPACE_CHARACTERS: CharacterSet = {
  has: (character) => whitespacePattern.test(character),
};

/** The characters that trim() and strip() remove. */
function toCharacterSet(budget: JinjaBudget, value: unknown): CharacterSet {
  if (isMissing(value)) return WHITESPACE_CHARACTERS;
  const characters = expectString(value, "chars");
  // Building a set costs far more per character than reading text.
  budget.charge(characters.length);
  return new Set(characters);
}

function strip(
  text: string,
  stripped: CharacterSet,
  side: "both" | "start" | "end" = "both",
): string {
  const fromStart = side !== "end";
  const fromEnd = side !== "start";
  const letters = Array.from(text);
  let start = 0;
  let end = letters.length;
  while (fromStart && start < end && stripped.has(letters[start])) start++;
  while (fromEnd && end > start && stripped.has(letters[end - 1])) end--;
  return letters.slice(start, end).join("");
}

/** Python's `count` and `maxsplit`: a negative number means no limit. */
function toLimit(count: unknown): number {
  const limit = isMissing(count) ? -1 : expectInteger(count);
  return limit < 0 ? Infinity : limit;
}

/** Python's str.split(). The last part keeps what is left after the limit. */
function split(
  budget: JinjaBudget,
  text: string,
  separator: unknown,
  limit: number,
): string[] {
  if (isMissing(separator)) return splitWords(text, limit);
  const search =
    expectString(separator, "separator") || fail("Empty separator");
  budget.chargeSearch(text, search);
  const parts = text.split(search);
  if (parts.length - 1 <= limit) return parts;
  return [...parts.slice(0, limit), parts.slice(limit).join(search)];
}

function splitWords(text: string, limit: number): string[] {
  const words: string[] = [];
  for (const word of text.matchAll(WORDS)) {
    if (words.length === limit) return [...words, text.slice(word.index)];
    words.push(word[0]);
  }
  return words;
}

function replace(
  budget: JinjaBudget,
  text: string,
  search: string,
  replacement: string,
  count: unknown,
): string {
  budget.chargeSearch(text, search);
  // Python matches an empty search string around every character.
  const parts =
    search === "" ? ["", ...Array.from(text), ""] : text.split(search);
  const limit = toLimit(count);
  const replaced = Math.min(parts.length - 1, limit);
  budget.reserve(text.length + replaced * replacement.length);
  return [
    parts.slice(0, replaced + 1).join(replacement),
    ...parts.slice(replaced + 1),
  ].join(search);
}

function join(
  budget: JinjaBudget,
  items: unknown[],
  separator: string,
): string {
  const texts = items.map((item) => toPythonString(budget, item));
  budget.reserve(
    texts.reduce((total, text) => total + text.length + separator.length, 0),
  );
  return texts.join(separator);
}

function spaces(budget: JinjaBudget, count: unknown): string {
  const length = Math.max(0, expectInteger(count));
  budget.reserve(length);
  return " ".repeat(length);
}

function indent(
  budget: JinjaBudget,
  text: string,
  [width = 4, indentFirst, indentBlank]: unknown[],
): string {
  const padding = typeof width === "string" ? width : spaces(budget, width);
  // Python's str.splitlines(), after adding a line break as Jinja2 does.
  const lines = `${text}\n`.split(LINE_BREAK).slice(0, -1);
  budget.reserve(text.length + lines.length * padding.length);
  return lines
    .map((line, index) => {
      const isIndented =
        index === 0
          ? isTruthy(indentFirst)
          : line !== "" || isTruthy(indentBlank);
      return isIndented ? padding + line : line;
    })
    .join("\n");
}

const ROUND_METHODS = new Set<unknown>(["common", "ceil", "floor"]);

function checkRoundArguments([precision, method]: unknown[]): void {
  if (precision !== undefined) {
    const digits = expectInteger(precision);
    if (digits < 0 || digits > 15)
      fail("round() precision must be between 0 and 15");
  }
  if (method !== undefined && !ROUND_METHODS.has(method))
    fail("round() method must be common, ceil or floor");
}

function round(
  value: unknown,
  [precision = 0, method = "common"]: unknown[],
): unknown {
  const number = toNumber(value);
  const digits = toNumber(precision);
  if (method !== "common") {
    const scale = 10 ** digits;
    const roundScaled = method === "ceil" ? Math.ceil : Math.floor;
    // Adding 0 turns -0 into 0, as Python rounds to an integer here.
    return toFloat((roundScaled(number * scale) + 0) / scale);
  }
  if (!isFloat(value)) return number;
  return toFloat(
    digits === 0 ? roundHalfToEven(number) : roundToDigits(number, digits),
  );
}

/** toFixed() is exact except for ties, which Python rounds to an even digit. */
function roundToDigits(value: number, digits: number): number {
  if (Number.isInteger(value)) return value;
  const exact = value.toFixed(100);
  const end = exact.length - 100 + digits;
  const isTie = /^50*$/.test(exact.slice(end));
  const isEven = Number(exact[end - 1]) % 2 === 0;
  return Number(isTie && isEven ? exact.slice(0, end) : value.toFixed(digits));
}

function roundHalfToEven(value: number): number {
  const floor = Math.floor(value);
  const fraction = value - floor;
  const isUp = fraction === 0.5 ? floor % 2 !== 0 : fraction > 0.5;
  const rounded = isUp ? floor + 1 : floor;
  return rounded === 0 && value < 0 ? -0 : rounded;
}

/**
 * Python's float() for text. Number() would also accept "" and "0x10". Gives
 * NaN for other text, and Infinity for all values that are not finite.
 */
function parseNumber(value: unknown): number {
  if (isNumeric(value)) return toNumber(value);
  if (typeof value !== "string") return NaN;
  const text = strip(value, WHITESPACE_CHARACTERS);
  if (/^[-+]?(inf|infinity|nan)$/i.test(text)) return Infinity;
  const digits = text.replace(/(?<=\d)_(?=\d)/g, "");
  return /^[-+]?(\d+(\.\d*)?|\.\d+)(e[-+]?\d+)?$/i.test(digits)
    ? Number(digits)
    : NaN;
}

const filterItems = (expected: boolean): JinjaFunction => ({
  params: ["test", "arg"],
  positionalOnly: 2,
  check: checkTestArguments,
  apply: (budget, value, test) =>
    filterByTest(budget, toList(value), (item) => item, test, expected),
});

const filterByAttribute = (expected: boolean): JinjaFunction => ({
  params: ["attribute", "test", "arg"],
  positionalOnly: 3,
  required: 1,
  check: ([, ...test]) => checkTestArguments(test),
  apply: (budget, value, [attribute, ...test]) =>
    filterByTest(
      budget,
      toList(value),
      (item) => getAttribute(budget, item, attribute),
      test,
      expected,
    ),
});

const defaultFilter: JinjaFunction = {
  params: ["default_value", "boolean"],
  apply: (_budget, value, args) =>
    value === undefined || (isTruthy(args[1]) && !isTruthy(value))
      ? argumentOr(args, 0, "")
      : value,
};

const lengthFilter: JinjaFunction = {
  params: [],
  apply: (_budget, value) => length(value),
};

const FILTERS = new Map<string, JinjaFunction>(
  Object.entries({
    default: defaultFilter,
    d: defaultFilter,
    length: lengthFilter,
    count: lengthFilter,
    upper: {
      params: [],
      apply: (budget, value) => toPythonString(budget, value).toUpperCase(),
    },
    lower: {
      params: [],
      apply: (budget, value) => toPythonString(budget, value).toLowerCase(),
    },
    capitalize: {
      params: [],
      apply: (budget, value) => capitalize(toPythonString(budget, value)),
    },
    title: {
      params: [],
      apply: (budget, value) =>
        toPythonString(budget, value)
          .split(TITLE_SEPARATORS)
          .map(capitalize)
          .join(""),
    },
    trim: {
      params: ["chars"],
      apply: (budget, value, [characters]) =>
        strip(
          toPythonString(budget, value),
          toCharacterSet(budget, characters),
        ),
    },
    replace: {
      params: ["old", "new", "count"],
      required: 2,
      apply: (budget, value, [search, replacement, count]) =>
        replace(
          budget,
          toPythonString(budget, value),
          toPythonString(budget, search),
          toPythonString(budget, replacement),
          count,
        ),
    },
    indent: {
      params: ["width", "first", "blank"],
      apply: (budget, value, args) =>
        indent(budget, toPythonString(budget, value), args),
    },
    string: { params: [], apply: toPythonString },
    tojson: {
      params: ["indent"],
      check: ([width]) => {
        const spaces = isMissing(width) ? 0 : expectInteger(width);
        if (spaces < 0 || spaces > 16)
          fail("tojson indent must be between 0 and 16");
      },
      apply: (budget, value, [width]) =>
        toJinjaJson(
          budget,
          value,
          isMissing(width) ? undefined : toNumber(width),
        ),
    },
    first: { params: [], apply: (_budget, value) => toList(value)[0] },
    last: { params: [], apply: (_budget, value) => toList(value).at(-1) },
    join: {
      params: ["d", "attribute"],
      apply: (budget, value, [separator = "", attribute]) =>
        join(
          budget,
          toList(value).map((item) =>
            getOptionalAttribute(budget, item, attribute),
          ),
          toPythonString(budget, separator),
        ),
    },
    list: { params: [], apply: (_budget, value) => [...toList(value)] },
    reverse: {
      params: [],
      apply: (_budget, value) => {
        const reversed = [...toList(value)].reverse();
        return typeof value === "string" ? reversed.join("") : reversed;
      },
    },
    sort: {
      params: ["reverse", "case_sensitive", "attribute"],
      check: ([, , attribute]) => {
        if (typeof attribute === "string" && attribute.includes(","))
          fail("Sorting by more than one attribute is not supported");
      },
      apply: (budget, value, [reverse, caseSensitive, attribute]) =>
        sortBy(
          budget,
          toList(value),
          (item) => getOptionalAttribute(budget, item, attribute),
          { reverse, caseSensitive },
        ),
    },
    dictsort: {
      params: ["case_sensitive", "by", "reverse"],
      check: ([, by = "key"]) => {
        if (by !== "key" && by !== "value")
          fail("dictsort() sorts by key or value");
      },
      apply: (budget, value, [caseSensitive, by = "key", reverse]) =>
        sortBy(
          budget,
          toEntries(expectDict(value)),
          (entry) => getItem(budget, entry, by === "value" ? 1 : 0),
          { reverse, caseSensitive },
        ),
    },
    unique: {
      params: ["case_sensitive", "attribute"],
      apply: (budget, value, [caseSensitive, attribute]) =>
        unique(budget, toList(value), (item) =>
          foldCase(
            getOptionalAttribute(budget, item, attribute),
            caseSensitive,
          ),
        ),
    },
    map: {
      params: ["filter", "arg1", "arg2", "attribute", "default"],
      positionalOnly: 3,
      check: checkMapArguments,
      apply: (budget, value, args) => map(budget, toList(value), args),
    },
    select: filterItems(true),
    reject: filterItems(false),
    selectattr: filterByAttribute(true),
    rejectattr: filterByAttribute(false),
    items: {
      params: [],
      apply: (_budget, value) =>
        value === undefined ? [] : toEntries(expectDict(value)),
    },
    sum: {
      params: ["attribute", "start"],
      check: ([, start]) => {
        if (start !== undefined && !isNumeric(start))
          fail("sum() can only add numbers");
      },
      apply: (budget, value, [attribute, start = 0]) =>
        sum(
          toList(value).map((item) =>
            getOptionalAttribute(budget, item, attribute),
          ),
          start,
        ),
    },
    min: {
      params: ["case_sensitive", "attribute"],
      apply: (budget, value, args) => findExtreme(budget, value, args, 1),
    },
    max: {
      params: ["case_sensitive", "attribute"],
      apply: (budget, value, args) => findExtreme(budget, value, args, -1),
    },
    abs: {
      params: [],
      apply: (_budget, value) => {
        const absolute = Math.abs(toNumber(value));
        return isFloat(value) ? toFloat(absolute) : absolute;
      },
    },
    round: {
      params: ["precision", "method"],
      check: checkRoundArguments,
      apply: (_budget, value, args) => round(value, args),
    },
    int: {
      params: ["default"],
      apply: (_budget, value, args) => {
        if (value === undefined) fail("int: value is undefined");
        const number = parseNumber(value);
        return Number.isFinite(number)
          ? toInteger(Math.trunc(number))
          : argumentOr(args, 0, 0);
      },
    },
    float: {
      params: ["default"],
      apply: (_budget, value, args) => {
        if (value === undefined) fail("float: value is undefined");
        const number = parseNumber(value);
        if (Math.abs(number) === Infinity)
          fail("float: infinity and nan are not supported");
        return Number.isNaN(number)
          ? argumentOr(args, 0, toFloat(0))
          : toFloat(number);
      },
    },
  } satisfies Record<string, JinjaFunction>),
);

const isIterable = (value: unknown) =>
  value === undefined ||
  typeof value === "string" ||
  Array.isArray(value) ||
  isDict(value);

/** Whether a text with cased letters stays the same when it is converted. */
const isConverted = (convert: (text: string) => string): JinjaTest => ({
  matches: (value, _arg, budget) => {
    const text = toPythonString(budget, value);
    return text === convert(text) && text.toLowerCase() !== text.toUpperCase();
  },
});

const unary = (matches: (value: unknown) => boolean): JinjaTest => ({
  matches,
});
const binary = (matches: JinjaTest["matches"]): JinjaTest => ({
  takesArgument: true,
  matches,
});

const equal = binary(isEqual);
const notEqual = binary((value, other) => !isEqual(value, other));
const less = binary((value, other) => compare(value, other) < 0);
const greater = binary((value, other) => compare(value, other) > 0);
const lessOrEqual = binary((value, other) => compare(value, other) <= 0);
const greaterOrEqual = binary((value, other) => compare(value, other) >= 0);

const TESTS = new Map<string, JinjaTest>(
  Object.entries({
    defined: unary((value) => value !== undefined),
    undefined: unary((value) => value === undefined),
    none: unary((value) => value === null),
    boolean: unary((value) => typeof value === "boolean"),
    true: unary((value) => value === true),
    false: unary((value) => value === false),
    string: unary((value) => typeof value === "string"),
    number: unary(isNumeric),
    integer: unary((value) => Number.isInteger(value)),
    float: unary(isFloat),
    mapping: unary(isDict),
    sequence: unary(isIterable),
    iterable: unary(isIterable),
    odd: unary((value) => Math.abs(toNumber(value)) % 2 === 1),
    even: unary((value) => toNumber(value) % 2 === 0),
    lower: isConverted((text) => text.toLowerCase()),
    upper: isConverted((text) => text.toUpperCase()),
    divisibleby: binary((value, divisor) => {
      if (toNumber(divisor) === 0) fail("Division by zero");
      return toNumber(value) % toNumber(divisor) === 0;
    }),
    in: binary((value, container, budget) =>
      contains(budget, container, value),
    ),
    "==": equal,
    eq: equal,
    equalto: equal,
    "!=": notEqual,
    ne: notEqual,
    "<": less,
    lt: less,
    lessthan: less,
    ">": greater,
    gt: greater,
    greaterthan: greater,
    "<=": lessOrEqual,
    le: lessOrEqual,
    ">=": greaterOrEqual,
    ge: greaterOrEqual,
  } satisfies Record<string, JinjaTest>),
);

function expectText(value: unknown): string {
  return typeof value === "string"
    ? value
    : fail(`${typeName(value)} has no such method`);
}

/** startswith and endswith accept one affix or a tuple of them. */
const toAffixes = (value: unknown): string[] =>
  (Array.isArray(value) && isTuple(value) ? value : [value]).map((affix) =>
    expectString(affix, "affix"),
  );

const method = (
  params: string[],
  apply: JinjaFunction["apply"],
  required = 0,
): JinjaFunction => ({
  params,
  positionalOnly: params.length,
  required,
  apply,
});

const METHODS = new Map<string, JinjaFunction>(
  Object.entries({
    items: method([], (_budget, value) => toEntries(expectDict(value))),
    keys: method([], (_budget, value) => Object.keys(expectDict(value))),
    values: method([], (_budget, value) => Object.values(expectDict(value))),
    get: method(
      ["key", "default"],
      (_budget, value, args) => {
        const found = getKey(expectDict(value), expectString(args[0], "key"));
        return found === undefined ? argumentOr(args, 1, null) : found;
      },
      1,
    ),
    upper: method([], (_budget, value) => expectText(value).toUpperCase()),
    lower: method([], (_budget, value) => expectText(value).toLowerCase()),
    capitalize: method([], (_budget, value) => capitalize(expectText(value))),
    // Unlike the filter, str.title() starts a new word after any character
    // without case.
    title: method([], (_budget, value) =>
      expectText(value).replace(/\p{Cased}+/gu, (word) => capitalize(word)),
    ),
    strip: method(["chars"], (budget, value, [characters]) =>
      strip(expectText(value), toCharacterSet(budget, characters)),
    ),
    lstrip: method(["chars"], (budget, value, [characters]) =>
      strip(expectText(value), toCharacterSet(budget, characters), "start"),
    ),
    rstrip: method(["chars"], (budget, value, [characters]) =>
      strip(expectText(value), toCharacterSet(budget, characters), "end"),
    ),
    startswith: method(
      ["prefix"],
      (_budget, value, [prefix]) =>
        toAffixes(prefix).some((affix) => expectText(value).startsWith(affix)),
      1,
    ),
    endswith: method(
      ["suffix"],
      (_budget, value, [suffix]) =>
        toAffixes(suffix).some((affix) => expectText(value).endsWith(affix)),
      1,
    ),
    replace: method(
      ["old", "new", "count"],
      (budget, value, [search, replacement, count]) =>
        replace(
          budget,
          expectText(value),
          expectString(search, "old"),
          expectString(replacement, "new"),
          count,
        ),
      2,
    ),
    split: method(
      ["separator", "maxsplit"],
      (budget, value, [separator, maxsplit]) =>
        split(budget, expectText(value), separator, toLimit(maxsplit)),
    ),
    join: method(
      ["items"],
      (budget, value, [items]) =>
        join(
          budget,
          toList(items).map((item) => expectString(item, "join() item")),
          expectText(value),
        ),
      1,
    ),
  } satisfies Record<string, JinjaFunction>),
);

/** The global range(). It has no operand. */
export const RANGE: JinjaFunction = {
  params: ["start", "stop", "step"],
  positionalOnly: 3,
  required: 1,
  check: ([, , step]) => {
    if (step === 0) fail("range() step must not be zero");
  },
  apply: (budget, _value, args) => {
    const bounds = args.map(expectInteger);
    const [start, stop, step = 1] =
      bounds.length === 1 ? [0, bounds[0]] : bounds;
    const count = Math.max(0, Math.ceil((stop - start) / step));
    budget.charge(count);
    return Array.from({ length: count }, (_, index) => start + index * step);
  },
};

export function getTest(name: string, argumentCount: number): JinjaTest {
  const test = TESTS.get(name);
  if (!test) return fail(`Unknown or unsupported test: ${name}`);
  if (argumentCount !== (test.takesArgument ? 1 : 0))
    fail(`Wrong number of arguments for test: ${name}`);
  return test;
}

export function getFilter(name: string): JinjaFunction {
  return FILTERS.get(name) ?? fail(`Unknown or unsupported filter: ${name}`);
}

export function getMethod(name: string): JinjaFunction {
  return METHODS.get(name) ?? fail(`Unsupported function call: ${name}()`);
}

/** Pays for reading all operands, then checks and calls the function. */
export function applyFunction(
  budget: JinjaBudget,
  target: JinjaFunction,
  value: unknown,
  args: unknown[],
): unknown {
  budget.charge();
  budget.chargeRead(value);
  args.forEach((arg) => budget.chargeRead(arg));
  checkArguments(target, args);
  rejectUndefinedArguments(target, args);
  const result = budget.checkSize(target.apply(budget, value, args));
  if (Array.isArray(result)) budget.chargeItems(result);
  return result;
}
