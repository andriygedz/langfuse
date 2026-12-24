import { fail } from "./errors";

// The published types of @huggingface/jinja resolve to `any` under NodeNext, so
// the supported part of its AST is described here.

type Identifier = { type: "Identifier"; value: string };
type NumberLiteral = { type: "IntegerLiteral" | "FloatLiteral"; value: number };
// Template text outside of tags is a StringLiteral too.
type StringLiteral = { type: "StringLiteral"; value: string };
type ArrayLiteral = { type: "ArrayLiteral"; value: JinjaExpression[] };
type TupleLiteral = { type: "TupleLiteral"; value: JinjaExpression[] };
type ObjectLiteral = {
  type: "ObjectLiteral";
  value: Map<JinjaExpression, JinjaExpression>;
};
export type SliceExpression = {
  type: "SliceExpression";
  start?: JinjaExpression;
  stop?: JinjaExpression;
  step?: JinjaExpression;
};
export type MemberExpression = {
  type: "MemberExpression";
  object: JinjaExpression;
  property: JinjaExpression | SliceExpression;
  computed: boolean;
};
type KeywordArgument = {
  type: "KeywordArgumentExpression";
  key: Identifier;
  value: JinjaExpression;
};
export type CallArgument = JinjaExpression | KeywordArgument;
export type CallExpression = {
  type: "CallExpression";
  callee: JinjaExpression;
  args: CallArgument[];
};
export type FilterExpression = {
  type: "FilterExpression";
  operand: JinjaExpression;
  filter: JinjaExpression;
};
type TestExpression = {
  type: "TestExpression";
  operand: JinjaExpression;
  negate: boolean;
  test: Identifier;
};
export type BinaryExpression = {
  type: "BinaryExpression";
  operator: { value: string };
  left: JinjaExpression;
  right: JinjaExpression;
};
export type UnaryExpression = {
  type: "UnaryExpression";
  operator: { value: string };
  argument: JinjaExpression;
};
type Ternary = {
  type: "Ternary";
  condition: JinjaExpression;
  trueExpr: JinjaExpression;
  falseExpr: JinjaExpression;
};
// `value if test` without an else branch, and the filter of a for loop.
type SelectExpression = {
  type: "SelectExpression";
  lhs: JinjaExpression;
  test: JinjaExpression;
};

export type JinjaExpression =
  | Identifier
  | NumberLiteral
  | StringLiteral
  | ArrayLiteral
  | TupleLiteral
  | ObjectLiteral
  | MemberExpression
  | CallExpression
  | FilterExpression
  | TestExpression
  | BinaryExpression
  | UnaryExpression
  | Ternary
  | SelectExpression;

type IfStatement = {
  type: "If";
  test: JinjaExpression;
  body: JinjaStatement[];
  alternate: JinjaStatement[];
};
export type ForStatement = {
  type: "For";
  loopvar: JinjaExpression;
  iterable: JinjaExpression;
  body: JinjaStatement[];
  defaultBlock: JinjaStatement[];
};
type SetStatement = {
  type: "Set";
  assignee: JinjaExpression;
  value: JinjaExpression | null;
  body: JinjaStatement[];
};
type Comment = { type: "Comment"; value: string };

export type JinjaStatement =
  | IfStatement
  | ForStatement
  | SetStatement
  | Comment
  | JinjaExpression;

export type JinjaProgram = { type: "Program"; body: JinjaStatement[] };

export type JinjaNode =
  | JinjaProgram
  | JinjaStatement
  | SliceExpression
  | KeywordArgument;

export const CONSTANTS = new Map<string, boolean | null>([
  ["true", true],
  ["True", true],
  ["false", false],
  ["False", false],
  ["none", null],
  ["None", null],
]);

export function filterName({ filter }: FilterExpression): string {
  const name = filter.type === "CallExpression" ? filter.callee : filter;
  return name.type === "Identifier"
    ? name.value
    : fail("Put parentheses around a filter before using its result");
}

export function filterArguments({ filter }: FilterExpression): CallArgument[] {
  return filter.type === "CallExpression" ? filter.args : [];
}

/** `loop.cycle()`, the only method that is not looked up on a value. */
export function isLoopCycle({ callee }: CallExpression): boolean {
  return (
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    callee.object.value === "loop" &&
    callee.property.type === "Identifier" &&
    callee.property.value === "cycle"
  );
}

const UNSUPPORTED_TARGETS = new Map<string, string>([
  ["FilterExpression", "Filters on a set block are not supported"],
  ["MemberExpression", "Assigning to an attribute is not supported"],
  ["TupleLiteral", "Unpacking nested values is not supported"],
]);

/** Names bound by a `for` or `set` target. */
export function targetNames(target: JinjaExpression): string[] {
  const targets = target.type === "TupleLiteral" ? target.value : [target];
  return targets.map((item) => {
    if (item.type !== "Identifier")
      return fail(
        UNSUPPORTED_TARGETS.get(item.type) ??
          "Only plain names can be assigned",
      );
    if (CONSTANTS.has(item.value) || item.value === "loop")
      return fail(`Cannot assign to "${item.value}"`);
    return item.value;
  });
}

/** Splits `for x in xs if test` into the iterated expression and its filter. */
export function loopSource({ iterable }: ForStatement): {
  source: JinjaExpression;
  condition?: JinjaExpression;
} {
  return iterable.type === "SelectExpression"
    ? { source: iterable.lhs, condition: iterable.test }
    : { source: iterable };
}

/** Direct children of a node. Throws for syntax that is not supported. */
export function childNodes(node: JinjaNode): JinjaNode[] {
  switch (node.type) {
    case "Program":
      return node.body;
    case "If":
      return [node.test, ...node.body, ...node.alternate];
    case "For":
      return [node.loopvar, node.iterable, ...node.body, ...node.defaultBlock];
    case "Set":
      return [node.assignee, ...(node.value ? [node.value] : []), ...node.body];
    case "Comment":
    case "Identifier":
    case "IntegerLiteral":
    case "FloatLiteral":
    case "StringLiteral":
      return [];
    case "ArrayLiteral":
    case "TupleLiteral":
      return node.value;
    case "ObjectLiteral":
      return [...node.value].flat();
    case "MemberExpression":
      return [node.object, node.property];
    case "SliceExpression":
      return [node.start, node.stop, node.step].filter(
        (part) => part !== undefined,
      );
    case "CallExpression":
      return [node.callee, ...node.args];
    case "KeywordArgumentExpression":
      return [node.value];
    case "FilterExpression":
      return [node.operand, ...filterArguments(node)];
    case "TestExpression":
      return [node.operand];
    case "BinaryExpression":
      return [node.left, node.right];
    case "UnaryExpression":
      return [node.argument];
    case "Ternary":
      return [node.condition, node.trueExpr, node.falseExpr];
    case "SelectExpression":
      return [node.lhs, node.test];
    default:
      return failUnsupported(node);
  }
}

export function failUnsupported(node: never): never {
  return fail(`Unsupported Jinja syntax: ${(node as JinjaNode).type}`);
}
