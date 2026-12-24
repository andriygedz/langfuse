import { bindArguments } from "./arguments";
import {
  type BinaryExpression,
  type CallArgument,
  type CallExpression,
  CONSTANTS,
  failUnsupported,
  type FilterExpression,
  filterArguments,
  filterName,
  type ForStatement,
  isLoopCycle,
  type JinjaExpression,
  type JinjaProgram,
  type JinjaStatement,
  loopSource,
  type MemberExpression,
  type SliceExpression,
  targetNames,
  type UnaryExpression,
} from "./ast";
import type { JinjaBudget } from "./budget";
import { fail, JinjaTemplateError } from "./errors";
import {
  applyFunction,
  getFilter,
  getMethod,
  getTest,
  type JinjaFunction,
  RANGE,
} from "./filters";
import {
  compare,
  contains,
  expectInteger,
  expectString,
  getItem,
  getKey,
  isEqual,
  isFloat,
  isNumeric,
  isTruthy,
  isTuple,
  toFloat,
  toInteger,
  toList,
  toNumber,
  toPythonString,
  toTuple,
  typeName,
} from "./values";

/**
 * Renders a parsed template like a default Python jinja2.Environment. Pass the
 * same budget for all templates of one prompt so that they share its limits.
 */
export function renderJinja(
  program: JinjaProgram,
  variables: Record<string, unknown>,
  budget: JinjaBudget,
): string {
  // Copying the variables would cost messages x variables for a chat prompt.
  const scope = new Scope(new Map(), {
    get: (name) => getKey(variables, name),
  });
  budget.charge();
  try {
    return new Evaluator(budget).renderBlock(program.body, scope);
  } catch (error) {
    if (error instanceof JinjaTemplateError) throw error;
    // Deeply nested variables can still exhaust the call stack.
    return fail("Template is too complex to render");
  }
}

class Scope {
  constructor(
    private readonly variables: Map<string, unknown>,
    private readonly parent: { get: (name: string) => unknown },
  ) {}

  child(variables: Map<string, unknown> = new Map()): Scope {
    return new Scope(variables, this);
  }

  get(name: string): unknown {
    return this.variables.has(name)
      ? this.variables.get(name)
      : this.parent.get(name);
  }

  set(name: string, value: unknown): void {
    this.variables.set(name, value);
  }
}

class Evaluator {
  constructor(private readonly budget: JinjaBudget) {}

  renderBlock(body: JinjaStatement[], scope: Scope): string {
    let output = "";
    for (const statement of body) {
      this.budget.charge();
      output += this.renderStatement(statement, scope);
    }
    return output;
  }

  private renderStatement(statement: JinjaStatement, scope: Scope): string {
    switch (statement.type) {
      case "Comment":
        return "";
      case "StringLiteral":
        return this.budget.emit(statement.value);
      case "If": {
        const isMatch = isTruthy(this.evaluate(statement.test, scope));
        return this.renderBlock(
          isMatch ? statement.body : statement.alternate,
          scope,
        );
      }
      case "For":
        return this.renderLoop(statement, scope);
      case "Set": {
        const value = statement.value
          ? this.evaluate(statement.value, scope)
          : this.renderBlock(statement.body, scope.child());
        this.assign(statement.assignee, value, scope);
        return "";
      }
      default: {
        const value = this.evaluate(statement, scope);
        return this.budget.emit(toPythonString(this.budget, value));
      }
    }
  }

  private assign(target: JinjaExpression, value: unknown, scope: Scope): void {
    if (target.type !== "TupleLiteral") {
      scope.set(targetNames(target)[0], value);
      return;
    }
    this.budget.charge(target.value.length);
    const names = targetNames(target);
    const items = toList(value);
    if (items.length !== names.length)
      fail(`Cannot unpack ${items.length} values into ${names.length} names`);
    names.forEach((name, index) => scope.set(name, items[index]));
  }

  private renderLoop(statement: ForStatement, scope: Scope): string {
    const items = this.evaluateLoopItems(statement, scope);
    if (items.length === 0)
      return this.renderBlock(statement.defaultBlock, scope.child());

    let output = "";
    items.forEach((item, index) => {
      this.budget.charge();
      const loop = {
        index: index + 1,
        index0: index,
        revindex: items.length - index,
        revindex0: items.length - index - 1,
        first: index === 0,
        last: index === items.length - 1,
        length: items.length,
        // Recursive loops, the only ones with another depth, are unsupported.
        depth: 1,
        depth0: 0,
        previtem: items[index - 1],
        nextitem: items[index + 1],
      };
      // As in Python, a `set` in one iteration is not visible in the next.
      const iterationScope = scope.child(new Map([["loop", loop]]));
      this.assign(statement.loopvar, item, iterationScope);
      output += this.renderBlock(statement.body, iterationScope);
    });
    return output;
  }

  private evaluateLoopItems(statement: ForStatement, scope: Scope): unknown[] {
    const { source, condition } = loopSource(statement);
    const value = this.evaluate(source, scope);
    this.budget.chargeRead(value);
    const items = toList(value);
    this.budget.chargeItems(items);
    if (!condition) return items;
    return items.filter((item) => {
      const itemScope = scope.child();
      this.assign(statement.loopvar, item, itemScope);
      return isTruthy(this.evaluate(condition, itemScope));
    });
  }

  private evaluate(node: JinjaExpression, scope: Scope): unknown {
    this.budget.charge();
    switch (node.type) {
      case "Identifier":
        return CONSTANTS.has(node.value)
          ? CONSTANTS.get(node.value)
          : scope.get(node.value);
      case "StringLiteral":
        return node.value;
      case "IntegerLiteral":
        return toInteger(node.value);
      case "FloatLiteral":
        return toFloat(node.value);
      case "ArrayLiteral":
        return this.budget.checkSize(this.evaluateAll(node.value, scope));
      case "TupleLiteral":
        return this.budget.checkSize(
          toTuple(this.evaluateAll(node.value, scope)),
        );
      case "ObjectLiteral":
        return this.budget.checkSize(this.evaluateDict(node.value, scope));
      case "MemberExpression":
        return this.evaluateMember(node, scope);
      case "CallExpression":
        return this.evaluateCall(node, scope);
      case "FilterExpression":
        return this.evaluateFilter(node, scope);
      case "TestExpression": {
        const value = this.evaluate(node.operand, scope);
        this.budget.chargeRead(value);
        const { matches } = getTest(node.test.value, 0);
        return matches(value, undefined, this.budget) !== node.negate;
      }
      case "UnaryExpression":
        return this.evaluateUnary(node, scope);
      case "BinaryExpression":
        return this.evaluateBinary(node, scope);
      case "Ternary":
        return isTruthy(this.evaluate(node.condition, scope))
          ? this.evaluate(node.trueExpr, scope)
          : this.evaluate(node.falseExpr, scope);
      case "SelectExpression":
        return isTruthy(this.evaluate(node.test, scope))
          ? this.evaluate(node.lhs, scope)
          : undefined;
      default:
        return failUnsupported(node);
    }
  }

  private evaluateAll(nodes: JinjaExpression[], scope: Scope): unknown[] {
    return nodes.map((node) => this.evaluate(node, scope));
  }

  private evaluateDict(
    entries: Map<JinjaExpression, JinjaExpression>,
    scope: Scope,
  ): Record<string, unknown> {
    // Without a prototype, a `__proto__` key is an ordinary entry.
    const dict: Record<string, unknown> = Object.create(null);
    for (const [key, value] of entries)
      dict[expectString(this.evaluate(key, scope), "dict key")] = this.evaluate(
        value,
        scope,
      );
    return dict;
  }

  private evaluateMember(node: MemberExpression, scope: Scope): unknown {
    const object = this.evaluate(node.object, scope);
    const { property } = node;
    if (object === undefined) {
      const name =
        !node.computed && property.type === "Identifier"
          ? `"${property.value}"`
          : "an item";
      return fail(`Cannot read ${name} of an undefined value`);
    }
    if (property.type === "SliceExpression")
      return this.evaluateSlice(object, property, scope);

    const key =
      !node.computed && property.type === "Identifier"
        ? property.value
        : this.evaluate(property, scope);
    return getItem(this.budget, object, key);
  }

  private evaluateSlice(
    object: unknown,
    slice: SliceExpression,
    scope: Scope,
  ): unknown {
    const [start, stop, step] = [slice.start, slice.stop, slice.step].map(
      (bound) => {
        const value = bound ? this.evaluate(bound, scope) : null;
        return value === null ? undefined : expectInteger(value);
      },
    );
    if (step !== undefined && step !== 1) fail("Slice steps are not supported");
    this.budget.chargeRead(object);
    if (typeof object === "string")
      return Array.from(object).slice(start, stop).join("");
    if (!Array.isArray(object)) return fail(`Cannot slice ${typeName(object)}`);
    const items = object.slice(start, stop);
    return isTuple(object) ? toTuple(items) : items;
  }

  private evaluateFilter(node: FilterExpression, scope: Scope): unknown {
    return this.applyFunction(
      getFilter(filterName(node)),
      this.evaluate(node.operand, scope),
      filterArguments(node),
      scope,
    );
  }

  private applyFunction(
    target: JinjaFunction,
    value: unknown,
    nodes: CallArgument[],
    scope: Scope,
  ): unknown {
    // map() keeps the holes of omitted arguments.
    const args = bindArguments(target, nodes).map((node) =>
      this.evaluate(node, scope),
    );
    return applyFunction(this.budget, target, value, args);
  }

  private evaluateCall(node: CallExpression, scope: Scope): unknown {
    const { callee, args } = node;
    if (isLoopCycle(node)) return this.evaluateCycle(args, scope);
    if (callee.type !== "MemberExpression")
      return this.applyFunction(RANGE, undefined, args, scope);
    if (callee.property.type !== "Identifier")
      return fail("Unsupported function call");

    const name = callee.property.value;
    const object = this.evaluate(callee.object, scope);
    if (object === undefined)
      fail(`Cannot call "${name}" on an undefined value`);
    return this.applyFunction(getMethod(name), object, args, scope);
  }

  private evaluateCycle(args: CallArgument[], scope: Scope): unknown {
    const index = getKey(scope.get("loop"), "index0");
    if (typeof index !== "number")
      return fail("loop.cycle() is only available in a loop");
    const arg = args[index % args.length];
    return arg.type === "KeywordArgumentExpression"
      ? fail(`Unexpected keyword argument: ${arg.key.value}`)
      : this.evaluate(arg, scope);
  }

  private evaluateUnary(node: UnaryExpression, scope: Scope): unknown {
    const value = this.evaluate(node.argument, scope);
    if (node.operator.value === "not") return !isTruthy(value);
    const sign = node.operator.value === "-" ? -1 : 1;
    const result = sign * toNumber(value);
    return isFloat(value) ? toFloat(result) : toInteger(result);
  }

  private evaluateBinary(node: BinaryExpression, scope: Scope): unknown {
    const operator = node.operator.value;
    const left = this.evaluate(node.left, scope);
    if (operator === "and")
      return isTruthy(left) ? this.evaluate(node.right, scope) : left;
    if (operator === "or")
      return isTruthy(left) ? left : this.evaluate(node.right, scope);

    const right = this.evaluate(node.right, scope);
    this.budget.chargeRead(left);
    this.budget.chargeRead(right);
    switch (operator) {
      case "==":
        return isEqual(left, right);
      case "!=":
        return !isEqual(left, right);
      case "<":
        return compare(left, right) < 0;
      case ">":
        return compare(left, right) > 0;
      case "<=":
        return compare(left, right) <= 0;
      case ">=":
        return compare(left, right) >= 0;
      case "in":
        return contains(this.budget, right, left);
      case "not in":
        return !contains(this.budget, right, left);
      case "~":
        return this.add(
          toPythonString(this.budget, left),
          toPythonString(this.budget, right),
        );
      case "+":
        return this.add(left, right);
      case "*":
        return this.multiply(left, right);
      default:
        return calculate(operator, left, right);
    }
  }

  private add(left: unknown, right: unknown): unknown {
    if (typeof left === "string" && typeof right === "string") {
      this.budget.reserve(left.length + right.length);
      return left + right;
    }
    if (
      Array.isArray(left) &&
      Array.isArray(right) &&
      isTuple(left) === isTuple(right)
    ) {
      const items = this.budget.checkSize([...left, ...right]);
      return isTuple(left) ? toTuple(items) : items;
    }
    return calculate("+", left, right);
  }

  private multiply(left: unknown, right: unknown): unknown {
    if (typeof left === "string") return this.repeat(left, right);
    if (typeof right === "string") return this.repeat(right, left);
    return calculate("*", left, right);
  }

  private repeat(text: string, count: unknown): string {
    const times = Math.max(0, expectInteger(count));
    this.budget.reserve((text.length + 1) * times);
    return text.repeat(times);
  }
}

function calculate(operator: string, left: unknown, right: unknown): unknown {
  if (!isNumeric(left) || !isNumeric(right))
    return fail(
      `Unsupported operand types for ${operator}: ${typeName(left)} and ${typeName(right)}`,
    );
  const a = toNumber(left);
  const b = toNumber(right);
  if (b === 0 && ["/", "//", "%"].includes(operator)) fail("Division by zero");

  // In Python `/` and an integer to a negative power always give a float.
  const isFloatResult =
    isFloat(left) ||
    isFloat(right) ||
    operator === "/" ||
    (operator === "**" && b < 0);
  const result = calculateNumber(operator, a, b);
  if (!Number.isFinite(result)) fail("Number out of range");
  return isFloatResult ? toFloat(result) : toInteger(result);
}

/** Subtracting the remainder first is exact where `a / b` rounds up. */
function floorDivide(a: number, b: number): number {
  const quotient = Math.round((a - floorModulo(a, b)) / b);
  // Python keeps the sign of a zero result.
  return quotient === 0 ? 0 * (a / b) : quotient;
}

function calculateNumber(operator: string, a: number, b: number): number {
  switch (operator) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return a / b;
    case "//":
      return floorDivide(a, b);
    case "%":
      return floorModulo(a, b);
    case "**":
      return a ** b;
    default:
      return fail(`Unsupported operator: ${operator}`);
  }
}

/** The remainder has the sign of the divisor, as in Python. */
function floorModulo(a: number, b: number): number {
  const remainder = a % b;
  if (remainder === 0) return b < 0 ? -0 : 0;
  return remainder < 0 === b < 0 ? remainder : remainder + b;
}
