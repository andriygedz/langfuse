import { fail } from "./errors";

export type JinjaToken = { type: string; value: string };

const OPERATOR_NAMES = new Set(["and", "else", "if", "in", "is", "not", "or"]);
const OPERANDS = new Set([
  "Identifier",
  "NumericLiteral",
  "StringLiteral",
  "OpenCurlyBracket",
]);
const OPEN_BRACKETS = new Set([
  "OpenParen",
  "OpenSquareBracket",
  "OpenCurlyBracket",
]);
const CLOSE_BRACKETS = new Set([
  "CloseParen",
  "CloseSquareBracket",
  "CloseCurlyBracket",
]);
const TAG_BOUNDARIES = new Set([
  "OpenStatement",
  "CloseStatement",
  "OpenExpression",
  "CloseExpression",
]);
const SEPARATORS = new Set([
  "Comma",
  "Colon",
  "Equals",
  "ComparisonBinaryOperator",
]);
// What the tokenizer leaves of `1_000`, `1e3` and `0x1f` after the first digits.
const NUMBER_SUFFIX = /^(_\d|e\d*$|[box][\da-f])/i;

type Group = {
  /** Whether it is a pair of parentheses that does not hold call arguments. */
  isParenthesized: boolean;
  /** Whether the operands of the next `~` follow a `+` or `-`. */
  hasSum: boolean;
  /** Whether the last inline `if` has no `else`. */
  hasOpenIf: boolean;
};

const createGroup = (isParenthesized = false): Group => ({
  isParenthesized,
  hasSum: false,
  hasOpenIf: false,
});

/**
 * Rejects what the parser reads differently than Python: it treats commas as
 * optional, gives `~` the precedence of `+` although it binds tighter, and
 * drops the parentheses that tell an inline `if` from the filter of a loop.
 */
export function checkTokens(tokens: JinjaToken[]): void {
  // The current tag, followed by its open brackets.
  let groups = [createGroup()];
  let tag = "";
  let position: "operator" | "operand" | "is" | "test" = "operator";

  tokens.forEach(({ type, value }, index) => {
    const previous = tokens[index - 1];
    if (previous?.type === "OpenStatement") {
      tag = value;
      return;
    }
    if (position === "is") {
      if (value !== "not") position = "test";
      return;
    }

    const group = groups[groups.length - 1];
    const isOperatorName =
      type === "Identifier" &&
      previous?.type !== "Dot" &&
      OPERATOR_NAMES.has(value);
    const startsOperand = isOperatorName
      ? value === "not" && tokens[index + 1]?.value !== "in"
      : OPERANDS.has(type) || type === "UnaryOperator";

    if (position === "test") {
      if (isOperatorName && !["and", "or", "else"].includes(value))
        fail(`Put parentheses around the test before "${value}"`);
      if (startsOperand || OPEN_BRACKETS.has(type))
        fail(
          "Tests take no argument after `is`; use `==`, `in`, `%` or select()",
        );
    }
    if (position === "operand" && startsOperand) {
      if (previous?.type === "NumericLiteral" && NUMBER_SUFFIX.test(value))
        fail(`Number format is not supported: ${previous.value}${value}`);
      const isJoinedText =
        type === "StringLiteral" && previous?.type === "StringLiteral";
      if (groups.length > 1 && !isJoinedText)
        fail(`Expected a comma, colon or operator before "${value}"`);
    }
    if (isOperatorName && groups.length === 1) {
      if (
        tag === "for"
          ? value === "else"
          : /^(el)?if$/.test(tag) && value === "if"
      )
        fail("Put parentheses around the inline if in this tag");
    }
    if (
      value === "else" &&
      isOperatorName &&
      groups.length > 1 &&
      !group.hasOpenIf
    )
      fail('Expected a comma, colon or operator before "else"');
    if (tag === "for" && type === "CloseParen" && group.hasOpenIf)
      fail("Add an else to the inline if in the parentheses of a for tag");
    if (
      type === "CloseParen" &&
      group.isParenthesized &&
      previous?.type === "Comma"
    )
      fail("Trailing commas in tuples are not supported");

    if (type === "AdditiveBinaryOperator" && position !== "operator") {
      if (value === "~" && group.hasSum)
        fail("Put parentheses around + or - when combining it with ~");
      if (value !== "~") group.hasSum = true;
    }

    if (TAG_BOUNDARIES.has(type)) {
      groups = [createGroup()];
      tag = "";
    } else if (OPEN_BRACKETS.has(type))
      groups.push(createGroup(type === "OpenParen" && position !== "operand"));
    else if (CLOSE_BRACKETS.has(type)) {
      if (groups.length > 1) groups.pop();
    } else if (isOperatorName ? value !== "is" : SEPARATORS.has(type))
      group.hasSum = false;
    if (type === "Comma" || type === "Colon") group.hasOpenIf = false;

    if (isOperatorName) {
      position = value === "is" ? "is" : "operator";
      if (value === "if" || value === "else") group.hasOpenIf = value === "if";
    } else if (OPERANDS.has(type) || CLOSE_BRACKETS.has(type))
      position = type === "OpenCurlyBracket" ? "operator" : "operand";
    else position = "operator";
  });
}
