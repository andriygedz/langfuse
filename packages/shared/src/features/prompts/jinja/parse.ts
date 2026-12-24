import { parse, tokenize } from "@huggingface/jinja";

import { bindArguments, checkArguments, literalValue } from "./arguments";
import {
  type CallArgument,
  type CallExpression,
  childNodes,
  filterArguments,
  filterName,
  isLoopCycle,
  type JinjaExpression,
  type JinjaNode,
  type JinjaProgram,
  targetNames,
} from "./ast";
import { fail, JinjaTemplateError } from "./errors";
import {
  getFilter,
  getMethod,
  getTest,
  type JinjaFunction,
  RANGE,
} from "./filters";
import { checkTokens, type JinjaToken } from "./tokens";
import { expectString } from "./values";

const MAX_AST_DEPTH = 100;

const COMPARISONS = new Set(["==", "!=", "<", ">", "<=", ">=", "in", "not in"]);

/**
 * Parses a template and rejects everything the evaluator does not support, so
 * that unsupported syntax surfaces on save and not while rendering.
 */
export function parseJinja(source: string): JinjaProgram {
  const normalized = rewriteRawBlocks(source.replace(/\r\n?/g, "\n"));
  // The parser silently drops this transformers-specific tag, Python rejects it.
  if (/{%-?\s*(?:end)?generation\s*-?%}/.test(normalized))
    fail("Unsupported Jinja syntax: generation");

  const program = parseSource(normalized);
  validate(program, 0);
  return program;
}

function parseSource(source: string): JinjaProgram {
  try {
    // Empty options match Python's defaults: trim_blocks and lstrip_blocks off.
    const tokens: JinjaToken[] = tokenize(source, {});
    checkTokens(tokens);
    return parse(tokens) as JinjaProgram;
  } catch (error) {
    return fail(describeParserError(error));
  }
}

function describeParserError(error: unknown): string {
  if (error instanceof RangeError) return "Template is nested too deeply";
  if (error instanceof JinjaTemplateError) return error.message;
  if (error instanceof SyntaxError)
    return error.message.replace(/(?<=^Unexpected token: )\w+$/, (type) =>
      describeTokenType(type),
    );
  const mismatch =
    error instanceof Error && /(\w+) !== (\w+)\.$/.exec(error.message);
  // Running out of tokens surfaces as a TypeError inside the parser.
  if (!mismatch) return "Unexpected end of template";
  const [found, expected] = mismatch.slice(1).map(describeTokenType);
  return `Expected ${expected}, but found ${found}`;
}

/** `OpenParen` becomes "open paren". */
function describeTokenType(type: string): string {
  if (type === "CloseStatement" || type === "CloseExpression")
    return "end of tag";
  return type.replace(/(?!^)(?=[A-Z])/g, " ").toLowerCase();
}

/** Turns raw blocks, which the parser does not know, into string expressions. */
function rewriteRawBlocks(source: string): string {
  const openTag = /{%([-+]?)\s*raw\s*(-?)%}/y;
  const closeTag = /{%([-+]?)\s*endraw\s*(-?)%}/g;
  let output = "";
  let copiedUntil = 0;
  let position = source.indexOf("{");

  while (position !== -1) {
    if (source.startsWith("{#", position)) {
      const commentEnd = source.indexOf("#}", position + 2);
      if (commentEnd === -1) break;
      position = source.indexOf("{", commentEnd + 2);
      continue;
    }

    openTag.lastIndex = position;
    const open = openTag.exec(source);
    if (!open) {
      position = source.indexOf("{", position + 1);
      continue;
    }

    const bodyStart = openTag.lastIndex;
    closeTag.lastIndex = bodyStart;
    const close = closeTag.exec(source);
    if (!close) return fail("Missing {% endraw %}");

    let body = source.slice(bodyStart, close.index);
    if (open[2]) body = body.trimStart();
    if (close[1] === "-") body = body.trimEnd();
    // The tokenizer removes generation tags even from text literals.
    const escaped = body.replace(/[\\"]/g, "\\$&").replaceAll("{%", "{\\x25");
    const literal = `"${escaped}"`;
    const trimBefore = open[1] === "-" ? "-" : "";
    output += `${source.slice(copiedUntil, position)}{{${trimBefore} ${literal} ${close[2]}}}`;

    copiedUntil = closeTag.lastIndex;
    position = source.indexOf("{", copiedUntil);
  }
  return output + source.slice(copiedUntil);
}

function validate(node: JinjaNode, depth: number): void {
  if (depth > MAX_AST_DEPTH) fail("Template is nested too deeply");

  switch (node.type) {
    case "FilterExpression":
      validateArguments(getFilter(filterName(node)), filterArguments(node));
      break;
    case "TestExpression":
      getTest(node.test.value, 0);
      break;
    case "CallExpression":
      validateCall(node);
      break;
    case "For":
      targetNames(node.loopvar);
      break;
    case "Set":
      targetNames(node.assignee);
      break;
    case "SliceExpression":
      if (node.step && isUnsupportedStep(node.step))
        fail("Slice steps are not supported");
      break;
    case "ObjectLiteral":
      for (const key of node.value.keys()) validateDictKey(key);
      break;
    case "BinaryExpression":
      // The parser drops parentheses, so `a < b < c`, which Python chains,
      // cannot be told apart from `(a < b) < c`.
      if (isComparison(node) && isComparison(node.left))
        fail("Chained comparisons are not supported; combine them with `and`");
      if (node.operator.value === "%" && node.left.type === "StringLiteral")
        fail("Text formatting with % is not supported; use `~`");
      break;
  }

  for (const child of childNodes(node)) validate(child, depth + 1);
}

/** Steps that are only known while rendering are checked by the evaluator. */
function isUnsupportedStep(step: JinjaExpression): boolean {
  return (
    step.type === "UnaryExpression" ||
    (step.type === "IntegerLiteral" && step.value !== 1)
  );
}

function isComparison(node: JinjaExpression): boolean {
  return (
    node.type === "BinaryExpression" && COMPARISONS.has(node.operator.value)
  );
}

/** Keys that are only known while rendering are checked by the evaluator. */
function validateDictKey(key: JinjaExpression): void {
  const literal = literalValue(key);
  if (literal !== undefined) expectString(literal, "dict key");
}

function validateArguments(target: JinjaFunction, args: CallArgument[]): void {
  checkArguments(target, bindArguments(target, args).map(literalValue));
}

function validateCall(node: CallExpression): void {
  const { callee, args } = node;
  if (callee.type === "Identifier") {
    if (callee.value !== "range")
      fail(`Unsupported function call: ${callee.value}()`);
    validateArguments(RANGE, args);
    return;
  }
  if (isLoopCycle(node)) {
    validateCycleArguments(args);
    return;
  }
  if (
    callee.type !== "MemberExpression" ||
    callee.computed ||
    callee.property.type !== "Identifier"
  )
    return fail("Unsupported function call");
  validateArguments(getMethod(callee.property.value), args);
}

function validateCycleArguments(args: CallArgument[]): void {
  if (args.length === 0) fail("loop.cycle() needs arguments");
  for (const arg of args)
    if (arg.type === "KeywordArgumentExpression")
      fail(`Unexpected keyword argument: ${arg.key.value}`);
}
