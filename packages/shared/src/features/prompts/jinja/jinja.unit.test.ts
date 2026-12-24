import { describe, expect, it, vi } from "vitest";

import { JinjaBudget } from "./budget";
import { JinjaTemplateError } from "./errors";
import { renderJinja } from "./evaluate";
import conformance from "./fixtures/conformance.json";
import { parseJinja } from "./parse";
import { extractJinjaVariables } from "./variables";

const render = (template: string, variables: Record<string, unknown> = {}) =>
  renderJinja(parseJinja(template), variables, new JinjaBudget());

const variablesOf = (template: string) =>
  extractJinjaVariables(parseJinja(template));

describe("conformance with Python Jinja2", () => {
  it.each(conformance.cases)("$name", (testCase) => {
    const run = () => render(testCase.template, testCase.variables);
    if (testCase.error) expect(run).toThrow(JinjaTemplateError);
    else expect(run()).toBe(testCase.expected);
  });

  it.each(conformance.divergences)(
    "known divergence: $name",
    ({ template, variables, langfuse }) => {
      const run = () => render(template, variables);
      if (langfuse.error) expect(run).toThrow(JinjaTemplateError);
      else expect(run()).toBe(langfuse.expected);
    },
  );
});

describe("parseJinja", () => {
  it.each([
    ["{{ name|unknown }}", "Unknown or unsupported filter: unknown"],
    ["{{ name is unknown }}", "Unknown or unsupported test: unknown"],
    ["{{ name.format() }}", "Unsupported function call: format()"],
    ["{{ lipsum() }}", "Unsupported function call: lipsum()"],
    ["{% macro m() %}{% endmacro %}", "Unsupported Jinja syntax: Macro"],
    ["{{ letters[::-1] }}", "Slice steps are not supported"],
    ["{% set loop = 1 %}", 'Cannot assign to "loop"'],
    ["{% if a %}", "Unexpected end of template"],
    ["{{ {1: 'a'} }}", "dict key must be a string, got number"],
    ["{{ '%s' % a }}", "Text formatting with % is not supported; use `~`"],
    ["{{ a|upper(1) }}", "Too many arguments"],
    ["{{ a|trim(foo=1) }}", "Unexpected keyword argument: foo"],
    ["{{ a|replace('b') }}", "Missing argument: new"],
    ["{{ a|trim('b', chars='c') }}", "Repeated argument: chars"],
    ["{{ a|select(test='odd') }}", "Unexpected keyword argument: test"],
    ["{{ a|select('od') }}", "Unknown or unsupported test: od"],
    ["{{ a|select('eq') }}", "Wrong number of arguments for test: eq"],
    [
      "{{ a|rejectattr('b', 'odd', 1) }}",
      "Wrong number of arguments for test: odd",
    ],
    ["{{ a|map('shout') }}", "Unknown or unsupported filter: shout"],
    ["{{ a|map('upper', 1) }}", "Too many arguments"],
    ["{{ a|map('round', 20) }}", "round() precision must be between 0 and 15"],
    [
      "{{ a|map('upper', attribute='b') }}",
      "map() takes either a filter or an attribute",
    ],
    [
      "{{ a|sort(attribute='b,c') }}",
      "Sorting by more than one attribute is not supported",
    ],
    ["{{ a|dictsort(by='name') }}", "dictsort() sorts by key or value"],
    ["{{ a|tojson(17) }}", "tojson indent must be between 0 and 16"],
    ["{{ a.upper(1) }}", "Too many arguments"],
    ["{{ a.split(',', maxsplit=1) }}", "Unexpected keyword argument: maxsplit"],
    ["{{ range() }}", "Missing argument: start"],
    ["{{ range(1, 2, 0) }}", "range() step must not be zero"],
    [
      "{% for x in a %}{{ loop.cycle() }}{% endfor %}",
      "loop.cycle() needs arguments",
    ],
    ["{{ a.cycle(1) }}", "Unsupported function call: cycle()"],
    ["{{ a|sum(start=[]) }}", "sum() can only add numbers"],
    ["{{ 1_000 }}", "Number format is not supported: 1_000"],
    ["{{ [1.5e3, 2] }}", "Number format is not supported: 1.5e3"],
    ["{{ 0x1f }}", "Number format is not supported: 0x1f"],
    ["{{ [a b] }}", 'Expected a comma, colon or operator before "b"'],
    ["{{ f(1 not a) }}", 'Expected a comma, colon or operator before "not"'],
    [
      "{{ [x for x in a] }}",
      'Expected a comma, colon or operator before "for"',
    ],
    [
      "{{ a - b|length ~ c }}",
      "Put parentheses around + or - when combining it with ~",
    ],
    ...["a is divisibleby(3)", "[a is not divisibleby 3]", "a is in ['b']"].map(
      (expression) => [
        `{{ ${expression} }}`,
        "Tests take no argument after `is`; use `==`, `in`, `%` or select()",
      ],
    ),
    ["{{ [{} -a] }}", 'Expected a comma, colon or operator before "-"'],
    ...["if b else c", "in b", "not in b", "is odd"].map((rest) => [
      `{{ a is defined ${rest} }}`,
      `Put parentheses around the test before "${rest.split(" ")[0]}"`,
    ]),
    ...[
      "{% for x in a if b else c %}{% endfor %}",
      "{% if a if b else c %}{% endif %}",
      "{% if a %}{% elif b if c %}{% endif %}",
    ].map((template) => [
      template,
      "Put parentheses around the inline if in this tag",
    ]),
    ...["[a else b]", "[a if b, c else d]", "[a if b else c else d]"].map(
      (expression) => [
        `{{ ${expression} }}`,
        'Expected a comma, colon or operator before "else"',
      ],
    ),
    [
      "{% for x in (a if b) %}{% endfor %}",
      "Add an else to the inline if in the parentheses of a for tag",
    ],
    ["{{ (a,) }}", "Trailing commas in tuples are not supported"],
    ["{{ () }}", "Unexpected token: close paren"],
    [
      "{{ a|default(b).c }}",
      "Put parentheses around a filter before using its result",
    ],
    ["{% if a = 1 %}{% endif %}", "Expected end of tag, but found equals"],
    ["{{ (a }}", "Expected close paren, but found end of tag"],
    [
      "{% set a | upper %}b{% endset %}",
      "Filters on a set block are not supported",
    ],
    [
      "{% for a, (b, c) in d %}{% endfor %}",
      "Unpacking nested values is not supported",
    ],
    ["{% set a.b = 1 %}", "Assigning to an attribute is not supported"],
  ])("rejects %s without rendering it", (template, message) => {
    expect(() => parseJinja(template)).toThrow(new JinjaTemplateError(message));
  });

  it.each([
    "{{ [a.if, a.not, a.in ~ 1 if a.is is defined else 2] }}",
    "{{ [1 if a, 1 is not odd, 1 not in a, 1 and not a, 2 -1] }}",
    "{{ {'a': 1 + 1, 'b': 1 ~ 1}[a:b] }}",
    "{% for x in (a if b else c) if x %}{{ x.join((1, 2), ) }}{% else %}{% endfor %}{{ (a if b) }}",
    "{% if (a if b else c) %}{% elif [a if b else c if d == 1 else 2, 3] %}{% endif %}",
    "{{ a ~ (b - 1) ~ -1 ~ -b }}{{ a + 1 in a ~ b }}{{ a + 1 if a ~ b }}",
  ])("accepts %s", (template) => {
    expect(() => parseJinja(template)).not.toThrow();
  });

  it("shortens names it quotes", () => {
    const message = `Unknown or unsupported filter: ${"f".repeat(269)}`;
    expect(() => parseJinja(`{{ a|${"f".repeat(9000)} }}`)).toThrow(
      new JinjaTemplateError(message),
    );
  });

  it("leaves arguments that are not literals to the evaluator", () => {
    const template = "{{ items|select(test)|join }}";
    expect(render(template, { items: [1, 2], test: "odd" })).toBe("1");
    expect(() => render(template, { items: [1, 2], test: "od" })).toThrow(
      new JinjaTemplateError("Unknown or unsupported test: od"),
    );
  });
});

describe("sandboxing", () => {
  it("does not expose JavaScript prototypes", () => {
    expect(
      render(
        "{{ d.__proto__ }}{{ d['constructor'] }}{{ constructor }}{{ s.constructor }}{{ list.length }}{{ list|map(attribute='constructor')|first }}",
        { d: { a: 1 }, s: "text", list: [1] },
      ),
    ).toBe("");
  });

  it.each([
    "{{ ''.constructor.constructor('return process')() }}",
    "{{ d.toString() }}",
    "{{ d['toString']() }}",
    "{{ list|map('constructor') }}",
    "{{ list|select('hasOwnProperty') }}",
    "{{ list|toString }}",
    "{{ 1 is constructor }}",
  ])("rejects %s", (template) => {
    expect(() => render(template, { d: {}, list: [1] })).toThrow(
      JinjaTemplateError,
    );
  });
});

describe("limits", () => {
  const items = Array.from({ length: 3000 }, (_, index) => index);
  const text = "a".repeat(30_000);
  const longText = "a".repeat(2_000_001);
  const dict = Object.fromEntries(items.map((item) => [`key${item}`, item]));
  const evaluationLimit = "Template exceeded the evaluation limit";

  it.each([
    [
      "nested loops",
      "{% for a in items %}{% for b in items %}x{% endfor %}{% endfor %}",
      "Template exceeded the evaluation limit",
    ],
    [
      "a huge range",
      "{{ range(1000000000)|length }}",
      "Template exceeded the evaluation limit",
    ],
    [
      "a list that doubles by sharing its children",
      `{% set a = ['x'] %}${"{% set a = [a, a] %}".repeat(28)}{{ a|tojson }}`,
      "Template value is too large",
    ],
    [
      "text repetition",
      "{{ 'a' * 1000000000 }}",
      "Template value is too large",
    ],
    [
      "indentation",
      "{{ 'a\nb'|indent(500000000) }}",
      "Template value is too large",
    ],
    [
      "replacements",
      "{{ text|replace('a', text) }}",
      "Template value is too large",
    ],
    [
      "deduplicating large values",
      "{% set a = [text ~ 1, text ~ 2] %}{% for i in range(300) %}{{ (a + a + a)|unique|length }}{% endfor %}",
      "Template exceeded the evaluation limit",
    ],
    [
      "nested syntax",
      `{{ ${"(".repeat(20_000)}1${")".repeat(20_000)} }}`,
      "Template is nested too deeply",
    ],
    [
      "work after a negative indent",
      "{{ 'a'|indent(-9000000000000) }}{% for a in items %}{% for b in items %}{% endfor %}{% endfor %}",
      evaluationLimit,
    ],
    [
      "long attribute paths",
      "{{ items|map(attribute='a.' * 40000, default=0)|length }}",
      evaluationLimit,
    ],
    [
      "long default values of an attribute",
      "{{ items|map(attribute='a.0', default=text)|length }}",
      evaluationLimit,
    ],
    [
      "large arguments of a mapped filter",
      "{{ items|map('default', text)|length }}",
      evaluationLimit,
    ],
    [
      "a slow substring search",
      "{{ (text ~ 'b' ~ text) in (text * 30) }}",
      evaluationLimit,
    ],
    [
      "a slow substring search in a test",
      "{{ [text ~ 'b' ~ text]|select('in', text * 30)|length }}",
      evaluationLimit,
    ],
    [
      "a slow split",
      "{{ (text * 30).split(text ~ 'b' ~ text)|length }}",
      evaluationLimit,
    ],
    [
      "a slow replacement",
      "{{ (text * 30)|replace(text ~ 'b' ~ text, '') }}",
      evaluationLimit,
    ],
    [
      "unpacking many names repeatedly",
      `{% for i in items %}{% set ${items.map((item) => `v${item}`).join()} = items %}{% endfor %}`,
      evaluationLimit,
    ],
    [
      "printing characters that need an escape",
      "{{ ['\u2003' * 990000] is lower }}",
      "Template value is too large",
    ],
    [
      "serializing characters that need an escape",
      "{{ ('é' * 990000)|tojson }}",
      "Template value is too large",
    ],
    [
      "printing escaped characters repeatedly",
      "{% set a = ['\u2003' * 300000] %}{% for i in range(34) %}{% if a|title %}{% endif %}{% endfor %}",
      evaluationLimit,
    ],
    [
      "a slow search for a text of medium length",
      "{% set a = text * 60 %}{% for i in range(11) %}{{ 'b' ~ 'a' * 255 in a }}{% endfor %}",
      evaluationLimit,
    ],
    [
      "reading a very long text",
      "{{ longText|capitalize }}",
      "Template value is too large",
    ],
    [
      "splitting text into many lists",
      `{% set a = 'é' * 390000 %}${items
        .slice(0, 30)
        .map((item) => `{% set v${item} = a|list %}`)
        .join("")}`,
      evaluationLimit,
    ],
  ])("stops %s", (_name, template, message) => {
    expect(() => render(template, { items, text, longText })).toThrow(
      new JinjaTemplateError(message),
    );
  });

  it.each([-1, NaN])("rejects a cost of %d", (steps) => {
    expect(() => new JinjaBudget().charge(steps)).toThrow(
      new JinjaTemplateError(evaluationLimit),
    );
  });

  it("measures numbers by the digits they print", () => {
    const number = 1.7e308;
    expect(new JinjaBudget().size(number)).toBeGreaterThanOrEqual(
      render("{{ number }}", { number }).length,
    );
  });

  it("counts the keys of a large dict once", () => {
    const enumerations = vi.spyOn(Object, "keys");
    try {
      render("{% for i in range(100) %}{% if dict %}{% endif %}{% endfor %}", {
        dict,
      });
      const counted = enumerations.mock.calls.filter(([key]) => key === dict);
      expect(counted).toHaveLength(1);
    } finally {
      enumerations.mockRestore();
    }
  });

  it("converts long digit strings in linear time", () => {
    const digits = `${"1".repeat(1_000_000)}x`;
    expect(render("{{ digits|int }}", { digits })).toBe("0");
  });
});

describe("extractJinjaVariables", () => {
  it.each([
    ["{{ user.name }} {{ d[key].x }}", ["user", "d", "key"]],
    ["{{ a|default(b) }}{{ x|map(attribute=c) }}", ["a", "b", "x", "c"]],
    [
      "{% for x in x if x > min %}{{ x }}{{ loop.index }}{% else %}{{ y }}{% endfor %}",
      ["x", "min", "y"],
    ],
    [
      "{% for i in range(n) %}{{ loop.cycle(a, b) }}{% endfor %}",
      ["n", "a", "b"],
    ],
    ["{% for i in xs %}{% set z = i %}{% endfor %}{{ z }}", ["xs", "z"]],
    ["{{ a }}{% set a = 1 %}{{ a }}", ["a"]],
    ["{% set a = 1 %}{{ a }}", []],
    ["{% if c %}{% set v = 1 %}{% endif %}{{ v }}", ["c", "v"]],
    [
      "{% if c %}{% set v = 1 %}{% else %}{% set v = 2 %}{% endif %}{{ v }}",
      ["c"],
    ],
    ["{# {{ a }} #}{% raw %}{{ b }}{% endraw %}{{ true }}", []],
    [
      "{% set v = 1 %}{% if c %}{% for x in v %}{{ x }}{{ v }}{% endfor %}{% endif %}{{ x }}",
      ["c", "x"],
    ],
    [
      "{% if a %}{% if b %}{% set v = 1 %}{% else %}{% set v = 2 %}{% endif %}{% else %}{% set v = 3 %}{% endif %}{{ v }}",
      ["a", "b"],
    ],
  ])("%s", (template, expected) => {
    expect(variablesOf(template)).toEqual(expected);
  });

  it("handles many assignments and conditions", () => {
    const assignments = Array.from(
      { length: 20_000 },
      (_, index) => `{% set v${index} = 1 %}`,
    ).join("");
    const conditions = "{% if v0 or a %}{% endif %}".repeat(20_000);
    expect(variablesOf(assignments + conditions)).toEqual(["a"]);
  });
});
