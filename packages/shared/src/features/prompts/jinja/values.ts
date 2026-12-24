import type { JinjaBudget } from "./budget";
import { fail } from "./errors";

// Template values are plain JSON values with Python semantics: `undefined` is
// Jinja's Undefined and `null` is None.

type Dict = Record<string, unknown>;

/** An integral float. Python prints 2.0 and 2 differently, JavaScript cannot. */
class PyFloat {
  constructor(readonly value: number) {}
}

const tuples = new WeakSet<object>();

export function toTuple<T extends unknown[]>(items: T): T {
  tuples.add(items);
  return items;
}

export function isTuple(items: unknown[]): boolean {
  return tuples.has(items);
}

export function toFloat(value: number): number | PyFloat {
  return Number.isInteger(value) ? new PyFloat(value) : value;
}

export function toInteger(value: number): number {
  if (!Number.isSafeInteger(value)) fail("Integer out of range");
  return value + 0; // -0 becomes 0
}

export function isNumeric(value: unknown): value is number | boolean | PyFloat {
  return (
    typeof value === "number" ||
    typeof value === "boolean" ||
    value instanceof PyFloat
  );
}

export function isFloat(value: unknown): boolean {
  return (
    value instanceof PyFloat ||
    (typeof value === "number" && !Number.isInteger(value))
  );
}

export function isDict(value: unknown): value is Dict {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof PyFloat)
  );
}

export function typeName(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "None";
  if (Array.isArray(value)) return isTuple(value) ? "tuple" : "list";
  if (isNumeric(value)) return "number";
  return typeof value === "string" ? "string" : "dict";
}

export function toNumber(value: unknown): number {
  if (value instanceof PyFloat) return value.value;
  if (isNumeric(value)) return Number(value);
  return fail(`Expected a number, got ${typeName(value)}`);
}

/** For arguments where Python accepts an int but no float. */
export function expectInteger(value: unknown): number {
  if (isFloat(value)) fail("Expected an integer, got a float");
  return toInteger(toNumber(value));
}

export function expectString(value: unknown, label: string): string {
  if (typeof value === "string") return value;
  return fail(`${label} must be a string, got ${typeName(value)}`);
}

const keyCounts = new WeakMap<object, number>();

/** Cached because counting enumerates all keys. Values are never mutated. */
function countKeys(dict: Dict): number {
  const cached = keyCounts.get(dict);
  if (cached !== undefined) return cached;
  const count = Object.keys(dict).length;
  keyCounts.set(dict, count);
  return count;
}

export function isTruthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (isNumeric(value)) return toNumber(value) !== 0;
  if (isDict(value)) return countKeys(value) > 0;
  return Boolean(value);
}

/** Own keys only, so prototype members stay unreachable from a template. */
export function getKey(value: unknown, key: string): unknown {
  return isDict(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}

/** `value[key]`. Python indexes with booleans too, but not with floats. */
export function getItem(
  budget: JinjaBudget,
  value: unknown,
  key: unknown,
): unknown {
  if (typeof key === "string") {
    budget.chargeRead(key);
    return getKey(value, key);
  }
  const index = typeof key === "boolean" ? Number(key) : key;
  if (typeof index !== "number" || !Number.isInteger(index)) return undefined;
  if (Array.isArray(value)) return value.at(index);
  if (typeof value !== "string") return undefined;
  budget.chargeRead(value);
  return Array.from(value).at(index);
}

/** Items a `for` loop yields. Strings yield code points, as in Python. */
export function toList(value: unknown): unknown[] {
  if (value === undefined) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === "string") return Array.from(value);
  if (isDict(value)) return Object.keys(value);
  return fail(`${typeName(value)} is not iterable`);
}

export function isEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (isNumeric(left) && isNumeric(right))
    return toNumber(left) === toNumber(right);
  if (Array.isArray(left) && Array.isArray(right))
    return (
      left.length === right.length &&
      isTuple(left) === isTuple(right) &&
      left.every((item, index) => isEqual(item, right[index]))
    );
  if (isDict(left) && isDict(right))
    return (
      countKeys(left) === countKeys(right) &&
      Object.keys(left).every(
        (key) => Object.hasOwn(right, key) && isEqual(left[key], right[key]),
      )
    );
  return false;
}

export function compare(left: unknown, right: unknown): number {
  if (isNumeric(left) && isNumeric(right))
    return order(toNumber(left), toNumber(right));
  if (typeof left === "string" && typeof right === "string")
    return order(left, right);
  return fail(`Cannot compare ${typeName(left)} with ${typeName(right)}`);
}

function order<T extends number | string>(left: T, right: T): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

export function contains(
  budget: JinjaBudget,
  container: unknown,
  item: unknown,
): boolean {
  if (container === undefined) return false;
  if (typeof container === "string") {
    const search = expectString(item, "left operand of `in`");
    budget.chargeSearch(container, search);
    return container.includes(search);
  }
  if (isDict(container))
    return typeof item === "string" && Object.hasOwn(container, item);
  return toList(container).some((candidate) => isEqual(candidate, item));
}

/** Python str(), which is what `{{ value }}` prints. */
export function toPythonString(budget: JinjaBudget, value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  budget.reserve(budget.size(value));
  const parts: string[] = [];
  writePythonRepr(budget, value, parts);
  return parts.join("");
}

// Appends to one list of parts, because joining at every level would copy the
// innermost text once per level of nesting.
function writePythonRepr(
  budget: JinjaBudget,
  value: unknown,
  parts: string[],
): void {
  if (Array.isArray(value)) {
    const [open, close] = isTuple(value) ? ["(", ")"] : ["[", "]"];
    parts.push(open);
    value.forEach((item, index) => {
      if (index > 0) parts.push(", ");
      writePythonRepr(budget, item, parts);
    });
    if (isTuple(value) && value.length === 1) parts.push(",");
    parts.push(close);
    return;
  }
  if (isDict(value)) {
    parts.push("{");
    Object.keys(value).forEach((key, index) => {
      parts.push(index > 0 ? ", " : "", quoteString(budget, key), ": ");
      writePythonRepr(budget, value[key], parts);
    });
    parts.push("}");
    return;
  }
  parts.push(toScalarRepr(budget, value));
}

function toScalarRepr(budget: JinjaBudget, value: unknown): string {
  if (value === undefined) return "Undefined";
  if (value === null) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "string") return quoteString(budget, value);
  if (typeof value === "number" || value instanceof PyFloat)
    return formatNumber(value).replace("Infinity", "inf");
  return fail(`Cannot print a ${typeof value}`);
}

function formatNumber(value: number | PyFloat): string {
  if (value instanceof PyFloat) {
    if (Math.abs(value.value) >= 1e16) return value.value.toExponential();
    return Object.is(value.value, -0) ? "-0.0" : `${value.value}.0`;
  }
  if (Number.isInteger(value)) return BigInt(value).toString();
  return Math.abs(value) < 1e-4
    ? value.toExponential().replace(/e-(\d)$/, "e-0$1")
    : String(value);
}

const NAMED_ESCAPES = new Map([
  ["\\", "\\\\"],
  ["\n", "\\n"],
  ["\r", "\\r"],
  ["\t", "\\t"],
]);

/** Pays for the escaped text before it is written. */
function escapeCharacters(
  budget: JinjaBudget,
  text: string,
  pattern: RegExp,
  toEscape: (character: string) => string,
): string {
  const escapedLength = text.length - text.replace(pattern, "").length;
  if (escapedLength === 0) return text;
  // An escape is up to 6 characters long, such as \u2003.
  budget.reserve(text.length + 5 * escapedLength);
  return text.replace(pattern, toEscape);
}

function quoteString(budget: JinjaBudget, value: string): string {
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  // Python escapes every character it does not consider printable.
  const escaped = escapeCharacters(
    budget,
    value,
    /(?! )[\\\p{C}\p{Z}]/gu,
    (character) =>
      NAMED_ESCAPES.get(character) ??
      escapeCodePoint(character.codePointAt(0) ?? 0),
  ).replaceAll(quote, `\\${quote}`);
  return `${quote}${escaped}${quote}`;
}

function escapeCodePoint(codePoint: number): string {
  const hex = codePoint.toString(16);
  if (codePoint <= 0xff) return `\\x${hex.padStart(2, "0")}`;
  if (codePoint <= 0xffff) return `\\u${hex.padStart(4, "0")}`;
  return `\\U${hex.padStart(8, "0")}`;
}

const childrenOf = (value: unknown): unknown[] => {
  if (Array.isArray(value)) return value;
  return isDict(value) ? Object.values(value) : [];
};

/** Characters that `toJinjaJson` adds for line breaks and indentation. */
function jsonWhitespaceLength(
  value: unknown,
  indent: number,
  lineBreakLength = 1,
): number {
  const children = childrenOf(value);
  if (children.length === 0) return 0;
  const innerLength = lineBreakLength + indent;
  return children.reduce<number>(
    (total, child) =>
      total + innerLength + jsonWhitespaceLength(child, indent, innerLength),
    lineBreakLength,
  );
}

/**
 * Jinja2's `tojson`: sorted keys, ASCII only and safe to embed in HTML. Prints
 * one item per line if there is an indent, even if it is 0.
 */
export function toJinjaJson(
  budget: JinjaBudget,
  value: unknown,
  indent?: number,
): string {
  budget.reserve(budget.size(value));
  if (indent !== undefined) budget.reserve(jsonWhitespaceLength(value, indent));
  const parts: string[] = [];
  writeJson(budget, value, indent, "\n", parts);
  return parts.join("");
}

function writeJson(
  budget: JinjaBudget,
  value: unknown,
  indent: number | undefined,
  lineBreak: string,
  parts: string[],
): void {
  if (!Array.isArray(value) && !isDict(value)) {
    parts.push(toScalarJson(budget, value));
    return;
  }
  const [open, close] = Array.isArray(value) ? ["[", "]"] : ["{", "}"];
  const entries: [label: string, child: unknown][] = Array.isArray(value)
    ? value.map((child) => ["", child])
    : Object.keys(value)
        .sort()
        .map((key) => [`${toScalarJson(budget, key)}: `, value[key]]);
  if (entries.length === 0) {
    parts.push(open + close);
    return;
  }
  const innerLineBreak = lineBreak + " ".repeat(indent ?? 0);
  parts.push(open);
  entries.forEach(([label, child], index) => {
    if (index > 0) parts.push(indent === undefined ? ", " : ",");
    if (indent !== undefined) parts.push(innerLineBreak);
    parts.push(label);
    writeJson(budget, child, indent, innerLineBreak, parts);
  });
  parts.push(indent === undefined ? close : lineBreak + close);
}

function toScalarJson(budget: JinjaBudget, value: unknown): string {
  if (value === undefined)
    return fail("Cannot serialize an undefined value to JSON");
  if (value === null || typeof value === "boolean") return String(value);
  if (typeof value === "number" || value instanceof PyFloat)
    return formatNumber(value);
  if (typeof value === "string")
    return escapeCharacters(
      budget,
      JSON.stringify(value),
      /[\x7f-\uffff<>&']/g,
      (character) =>
        `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
  return fail(`Cannot serialize a ${typeof value} to JSON`);
}
