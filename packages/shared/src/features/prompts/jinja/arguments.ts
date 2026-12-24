import { type CallArgument, CONSTANTS, type JinjaExpression } from "./ast";
import { fail } from "./errors";
import { toFloat } from "./values";

export type Signature = {
  /** Python parameter names, in positional order. */
  params: string[];
  /** When set, these first parameters take no keyword and the others need one. */
  positionalOnly?: number;
  /** How many of the first parameters have no default. */
  required?: number;
  /**
   * Rejects invalid argument values. Runs on save too, where arguments that are
   * not literals are still unknown and passed as undefined.
   */
  check?: (args: unknown[]) => void;
};

// For these parameters Python cannot use an undefined variable. All others treat
// it as empty text, false or a plain value.
const PARAMS_REJECTING_UNDEFINED = new Set([
  "attribute",
  "by",
  "chars",
  "count",
  "filter",
  "indent",
  "maxsplit",
  "method",
  "precision",
  "separator",
  "start",
  "test",
  "width",
]);

/** Orders arguments by parameter. Omitted parameters are holes in the array. */
export function bindArguments(
  { params, positionalOnly }: Signature,
  args: CallArgument[],
): JinjaExpression[] {
  const bound: JinjaExpression[] = [];
  args.forEach((arg, position) => {
    if (arg.type !== "KeywordArgumentExpression") {
      if (position >= (positionalOnly ?? params.length))
        fail("Too many arguments");
      if (args[position - 1]?.type === "KeywordArgumentExpression")
        fail("Positional arguments must come before keyword arguments");
      bound[position] = arg;
      return;
    }
    const name = arg.key.value;
    const index = params.indexOf(name);
    if (index === -1 || index < (positionalOnly ?? 0))
      fail(`Unexpected keyword argument: ${name}`);
    if (index in bound) fail(`Repeated argument: ${name}`);
    bound[index] = arg.value;
  });
  return bound;
}

export function checkArguments(
  { params, required = 0, check }: Signature,
  args: unknown[],
): void {
  if (args.length > params.length) fail("Too many arguments");
  for (let index = 0; index < required; index++)
    if (!(index in args)) fail(`Missing argument: ${params[index]}`);
  check?.(args);
}

export function rejectUndefinedArguments(
  { params }: Signature,
  args: unknown[],
): void {
  args.forEach((arg, index) => {
    if (arg === undefined && PARAMS_REJECTING_UNDEFINED.has(params[index]))
      fail(`Argument is undefined: ${params[index]}`);
  });
}

/** The value of a literal, or undefined for all other expressions. */
export function literalValue(node: JinjaExpression): unknown {
  switch (node.type) {
    case "StringLiteral":
    case "IntegerLiteral":
      return node.value;
    case "FloatLiteral":
      return toFloat(node.value);
    case "Identifier":
      return CONSTANTS.get(node.value);
    case "ArrayLiteral":
      return node.value.map(literalValue);
    case "UnaryExpression":
      return node.operator.value === "-" &&
        node.argument.type === "IntegerLiteral"
        ? -node.argument.value
        : undefined;
    default:
      return undefined;
  }
}
