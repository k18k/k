import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";
import { k } from "../src/k.ts";
import { issuesOf } from "./issues.ts";

const sparse: unknown[] = [];
sparse[1] = "a";

const cases = [
  {
    name: "string",
    schema: k.s.string(),
    valid: ["", "a", "😀"],
    invalid: [
      [1, ["type"]],
      [null, ["type"]],
      [undefined, ["type"]],
      [{}, ["type"]],
      [["a"], ["type"]],
    ],
  },
  {
    name: "string length counts code points, not UTF-16 units",
    schema: k.s.string({ minLength: 2, maxLength: 3 }),
    valid: ["ab", "abc", "😀😀", "😀😀😀"],
    invalid: [
      ["a", ["minLength"]],
      ["😀", ["minLength"]],
      ["abcd", ["maxLength"]],
      ["😀😀😀😀", ["maxLength"]],
    ],
  },
  {
    name: "string pattern is unanchored and Unicode aware",
    schema: k.s.string({ pattern: "\\p{Lu}" }),
    valid: ["A", "abcŻ", "xAx"],
    invalid: [
      ["abc", ["pattern"]],
      ["", ["pattern"]],
    ],
  },
  {
    name: "string reports every broken rule",
    schema: k.s.string({ minLength: 3, pattern: "^[a-z]+$", format: "email" }),
    valid: [],
    invalid: [["A", ["minLength", "pattern", "format"]]],
  },
  {
    name: "format email",
    schema: k.s.string({ format: "email" }),
    valid: ["a@b.co", "first.last+tag@sub.example.org", "o'neil@example.com"],
    invalid: [
      ["", ["format"]],
      ["a@b", ["format"]],
      ["a b@c.de", ["format"]],
      [".a@b.co", ["format"]],
      ["a..b@c.de", ["format"]],
      ["a@b.co ", ["format"]],
      ["@b.co", ["format"]],
    ],
  },
  {
    name: "format uri",
    schema: k.s.string({ format: "uri" }),
    valid: ["https://example.com", "http://localhost:3000/a?b=c#d", "mailto:a@b.co"],
    invalid: [
      ["", ["format"]],
      ["example.com", ["format"]],
      ["/relative/path", ["format"]],
      ["http://", ["format"]],
    ],
  },
  {
    name: "format uuid",
    schema: k.s.string({ format: "uuid" }),
    valid: ["123e4567-e89b-42d3-a456-426614174000", "123E4567-E89B-42D3-A456-426614174000"],
    invalid: [
      ["123e4567e89b42d3a456426614174000", ["format"]],
      ["123e4567-e89b-42d3-a456-42661417400", ["format"]],
      ["123e4567-e89b-42d3-a456-42661417400g", ["format"]],
      [" 123e4567-e89b-42d3-a456-426614174000", ["format"]],
    ],
  },
  {
    name: "format date knows the calendar",
    schema: k.s.string({ format: "date" }),
    valid: ["2024-02-29", "1999-12-31", "0001-01-01"],
    invalid: [
      ["2023-02-29", ["format"]],
      ["2024-02-30", ["format"]],
      ["2024-13-01", ["format"]],
      ["2024-00-10", ["format"]],
      ["2024-1-1", ["format"]],
      ["2024-01-01T00:00:00Z", ["format"]],
      ["01-01-2024", ["format"]],
    ],
  },
  {
    name: "format date-time",
    schema: k.s.string({ format: "date-time" }),
    valid: ["2024-05-01T10:00:00Z", "2024-05-01T10:00:00.123Z", "2024-05-01T10:00:00+02:00"],
    invalid: [
      ["2024-05-01", ["format"]],
      ["2024-05-01T10:00:00", ["format"]],
      ["2024-05-01 10:00:00Z", ["format"]],
      ["2024-05-01T25:00:00Z", ["format"]],
      ["2024-02-30T10:00:00Z", ["format"]],
      ["2024-05-01T10:00Z", ["format"]],
    ],
  },
  {
    name: "number is finite",
    schema: k.s.number(),
    valid: [0, -0, -1.5, 1e308, Number.MIN_VALUE],
    invalid: [
      [Number.NaN, ["type"]],
      [Infinity, ["type"]],
      [-Infinity, ["type"]],
      ["1", ["type"]],
      [1n, ["type"]],
      [null, ["type"]],
    ],
  },
  {
    name: "number bounds are inclusive",
    schema: k.s.number({ minimum: -1, maximum: 1 }),
    valid: [-1, 0, 0.5, 1],
    invalid: [
      [-1.0001, ["minimum"]],
      [1.0001, ["maximum"]],
    ],
  },
  {
    name: "integer",
    schema: k.s.integer({ minimum: 1, maximum: 65535 }),
    valid: [1, 400, 65535],
    invalid: [
      [1.5, ["type"]],
      [Number.NaN, ["type"]],
      ["400", ["type"]],
      [0, ["minimum"]],
      [65536, ["maximum"]],
    ],
  },
  {
    name: "boolean",
    schema: k.s.boolean(),
    valid: [true, false],
    invalid: [
      [0, ["type"]],
      ["true", ["type"]],
      [null, ["type"]],
    ],
  },
  {
    name: "enum compares strictly",
    schema: k.s.enum(["http", "tcp", 1, false, null]),
    valid: ["http", "tcp", 1, false, null],
    invalid: [
      ["udp", ["enum"]],
      ["1", ["enum"]],
      [0, ["enum"]],
      [true, ["enum"]],
      [undefined, ["enum"]],
    ],
  },
  {
    name: "unknown accepts everything",
    schema: k.s.unknown(),
    valid: [undefined, null, 0, "", [], {}, Number.NaN],
    invalid: [],
  },
  {
    name: "array",
    schema: k.s.array({ items: k.s.string(), minItems: 1, maxItems: 2 }),
    valid: [["a"], ["a", "b"]],
    invalid: [
      [[], ["minItems"]],
      [["a", "b", "c"], ["maxItems"]],
      [["a", 1], ["1.type"]],
      [
        [1, 2, 3],
        ["maxItems", "0.type", "1.type", "2.type"],
      ],
      ["a", ["type"]],
      [{ length: 1, 0: "a" }, ["type"]],
      [sparse, ["0.type"]],
    ],
  },
  {
    name: "record",
    schema: k.s.record(k.s.integer()),
    valid: [{}, { a: 1, b: 2 }, Object.create(null)],
    invalid: [
      [{ a: 1, b: "2" }, ["b.type"]],
      [[], ["type"]],
      [null, ["type"]],
    ],
  },
  {
    name: "object rejects non-objects",
    schema: k.s.object({ a: k.s.optional(k.s.string()) }),
    valid: [{}, { a: "x" }, { a: undefined }, Object.create(null)],
    invalid: [
      [null, ["type"]],
      [[], ["type"]],
      ["x", ["type"]],
      [1, ["type"]],
      [undefined, ["type"]],
    ],
  },
];

for (const { name, schema, valid, invalid } of cases) {
  test(name, () => {
    for (const input of valid)
      assert.deepEqual(issuesOf({ schema, input }), [], `valid: ${inspect(input)}`);
    for (const [input, issues] of invalid) {
      assert.deepEqual(issuesOf({ schema, input }), issues, `invalid: ${inspect(input)}`);
    }
  });
}

test("an invalid pattern fails when the schema is defined, not when it is used", () => {
  assert.throws(() => k.s.string({ pattern: "(" }), SyntaxError);
});

const server = k.s.object({
  port: k.s.integer({ minimum: 1 }),
  host: k.s.string(),
  tags: k.s.optional(k.s.array({ items: k.s.string() })),
  limits: k.s.optional(k.s.object({ perMinute: k.s.integer() })),
});

test("object collects every issue, unknown keys first, then the shape in order", () => {
  const input = { host: 1, extra: true, tags: ["a", 2], limits: { perMinute: 1.5, burst: 1 } };
  assert.deepEqual(issuesOf({ schema: server, input }), [
    "extra.additionalProperties",
    "port.required",
    "host.type",
    "tags.1.type",
    "limits.burst.additionalProperties",
    "limits.perMinute.type",
  ]);
});

test("a key set to undefined counts as absent", () => {
  assert.deepEqual(issuesOf({ schema: server, input: { port: undefined, host: "a" } }), [
    "port.required",
  ]);
  const parsed = server.parse({ port: 1, host: "a", tags: undefined });
  assert.deepEqual(parsed, { port: 1, host: "a" });
  assert.equal(Object.hasOwn(parsed, "tags"), false);
});

test("parse returns a copy, so later changes to the input do not reach it", () => {
  const input = { port: 1, host: "a", tags: ["x"] };
  const parsed = server.parse(input);
  assert.deepEqual(parsed, input);
  assert.notEqual(parsed, input);
  input.tags.push("y");
  input.port = 2;
  assert.deepEqual(parsed, { port: 1, host: "a", tags: ["x"] });
});

test("object reads own keys only, never inherited members", () => {
  const inherited = k.s.object({ toString: k.s.string(), constructor: k.s.optional(k.s.string()) });
  assert.deepEqual(issuesOf({ schema: inherited, input: {} }), ["toString.required"]);
  assert.deepEqual(inherited.parse({ toString: "a" }), { toString: "a" });

  class Settings {
    get port() {
      return 1;
    }
  }
  const input = new Settings();
  assert.deepEqual(issuesOf({ schema: k.s.object({ port: k.s.integer() }), input }), [
    "port.required",
  ]);
});

test("a __proto__ key is data, and never becomes a prototype", () => {
  const input: unknown = JSON.parse('{"a": 1, "__proto__": {"polluted": true}}');
  assert.deepEqual(issuesOf({ schema: k.s.object({ a: k.s.integer() }), input }), [
    "__proto__.additionalProperties",
  ]);

  const parsed = k.s.record(k.s.unknown()).parse(input);
  assert.equal(Object.getPrototypeOf(parsed), Object.prototype);
  assert.equal(Object.hasOwn(parsed, "__proto__"), true);
  assert.equal("polluted" in parsed, false);

  const loose = k.s.looseObject({ a: k.s.integer() }).parse(input);
  assert.equal(Object.getPrototypeOf(loose), Object.prototype);
  assert.deepEqual(Object.keys(loose), ["a"]);
});

test("looseObject drops unknown keys and still enforces the shape", () => {
  const schema = k.s.looseObject({
    id: k.s.string(),
    nested: k.s.looseObject({ ok: k.s.boolean() }),
  });
  assert.deepEqual(schema.parse({ id: "a", more: 1, nested: { ok: true, noise: [] } }), {
    id: "a",
    nested: { ok: true },
  });
  assert.deepEqual(issuesOf({ schema, input: { more: 1, nested: {} } }), [
    "id.required",
    "nested.ok.required",
  ]);
});

test("a shape can be reused to extend an object", () => {
  const base = k.s.object({ id: k.s.string() });
  const extended = k.s.object({ ...base.shape, name: k.s.string() });
  assert.deepEqual(extended.parse({ id: "1", name: "a" }), { id: "1", name: "a" });
  assert.deepEqual(issuesOf({ schema: extended, input: { name: "a" } }), ["id.required"]);
  assert.deepEqual(issuesOf({ schema: base, input: { id: "1", name: "a" } }), [
    "name.additionalProperties",
  ]);
});

test("array and record return new containers with the parsed items", () => {
  const trimmed = k.s.transform({ schema: k.s.string(), to: (text) => text.trim() });
  const input = [" a ", "b "];
  const parsed = k.s.array({ items: trimmed }).parse(input);
  assert.deepEqual(parsed, ["a", "b"]);
  assert.deepEqual(input, [" a ", "b "]);
  assert.deepEqual(k.s.record(trimmed).parse({ x: " a " }), { x: "a" });
});
