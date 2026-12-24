import {
  childNodes,
  CONSTANTS,
  type ForStatement,
  type JinjaNode,
  type JinjaProgram,
  loopSource,
  targetNames,
} from "./ast";

/**
 * Counts how many enclosing scopes define a name, so that a lookup costs the
 * same at any nesting depth.
 */
class Scopes {
  private readonly definitions = new Map<string, number>();
  private current = new Set<string>();

  has(name: string): boolean {
    return (this.definitions.get(name) ?? 0) > 0;
  }

  add(names: string[]): void {
    for (const name of names) {
      if (this.current.has(name)) continue;
      this.current.add(name);
      this.definitions.set(name, (this.definitions.get(name) ?? 0) + 1);
    }
  }

  /** Runs `visit` in a nested scope and returns the names it defined there. */
  nest(names: string[], visit: () => void): Set<string> {
    const outer = this.current;
    const inner = new Set<string>();
    this.current = inner;
    this.add(names);
    visit();
    for (const name of inner)
      this.definitions.set(name, (this.definitions.get(name) ?? 0) - 1);
    this.current = outer;
    return inner;
  }
}

/**
 * Root names the template reads from its input, in order of first use. Follows
 * jinja2.meta.find_undeclared_variables.
 */
export function extractJinjaVariables(program: JinjaProgram): string[] {
  const found = new Set<string>();
  const scopes = new Scopes();

  const visitAll = (nodes: JinjaNode[]) => nodes.forEach(visit);

  function visitLoop(node: ForStatement): void {
    const { source, condition } = loopSource(node);
    visit(source);
    scopes.nest(targetNames(node.loopvar), () => {
      if (condition) visit(condition);
      scopes.nest(["loop"], () => visitAll(node.body));
    });
    scopes.nest([], () => visitAll(node.defaultBlock));
  }

  function visit(node: JinjaNode): void {
    switch (node.type) {
      case "Identifier":
        if (!scopes.has(node.value) && !CONSTANTS.has(node.value))
          found.add(node.value);
        return;
      case "For":
        visitLoop(node);
        return;
      case "If": {
        visit(node.test);
        const bodyNames = scopes.nest([], () => visitAll(node.body));
        const elseNames = scopes.nest([], () => visitAll(node.alternate));
        // Only names assigned on every path are certain to be defined afterwards.
        scopes.add([...bodyNames].filter((name) => elseNames.has(name)));
        return;
      }
      case "Set":
        if (node.value) visit(node.value);
        scopes.nest([], () => visitAll(node.body));
        scopes.add(targetNames(node.assignee));
        return;
      case "MemberExpression":
        visit(node.object);
        if (node.computed) visit(node.property);
        return;
      case "CallExpression":
        // A bare callee is the built-in range(), not a variable.
        if (node.callee.type !== "Identifier") visit(node.callee);
        visitAll(node.args);
        return;
      default:
        visitAll(childNodes(node));
    }
  }

  visit(program);
  return [...found];
}
