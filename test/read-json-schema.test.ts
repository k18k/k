import assert from "node:assert/strict";
import { test } from "node:test";
import { k, KError } from "../src/k.ts";
import { issuesOf } from "./issues.ts";

const document = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Order",
  type: "object",
  properties: {
    id: { $ref: "#/$defs/id" },
    status: { enum: ["open", "shipped"] },
    kind: { const: "order" },
    note: { anyOf: [{ type: "string", maxLength: 5 }, { type: "null" }] },
    email: { type: "string", format: "email" },
    phone: { type: "string", format: "phone-number" },
    lines: { type: "array", minItems: 1, items: { $ref: "#line" } },
    point: { type: "array", prefixItems: [{ type: "number" }, { type: "number" }], items: false },
    parent: { $ref: "#" },
    "a/b~c": { $ref: "#/$defs/odd~1name~0" },
  },
  required: ["id", "lines"],
  additionalProperties: false,
  $defs: {
    id: { type: "string", pattern: "^ord_" },
    line: {
      $anchor: "line",
      type: "object",
      properties: {
        sku: { type: "string", minLength: 1 },
        quantity: { type: "integer", minimum: 1 },
      },
      required: ["sku"],
      additionalProperties: { type: "boolean" },
    },
    "odd/name~": { type: "integer", maximum: 9 },
  },
};

const order = k.s.jsonSchema(document);

test("a JSON Schema document becomes a schema that returns the value unchanged", () => {
  const input = {
    id: "ord_1",
    status: "open",
    kind: "order",
    note: null,
    email: "a@b.co",
    phone: "anything goes: unknown formats are not enforced",
    lines: [{ sku: "x", quantity: 2, gift: true }],
    point: [1, 2.5],
    parent: { id: "ord_0", lines: [{ sku: "y" }] },
    "a/b~c": 9,
  };
  assert.equal(order.parse(input), input);
  assert.deepEqual(order.jsonSchema, document);
});

test("it reports each issue with its path and JSON Schema keyword", () => {
  const input = {
    id: "usr_1",
    status: "lost",
    kind: "invoice",
    note: "too long",
    email: "nope",
    lines: [{ quantity: 0, gift: "yes" }],
    point: [1, "2", 3],
    parent: { id: "ord_0", lines: [] },
    "a/b~c": 10,
    extra: true,
  };
  assert.deepEqual(issuesOf({ schema: order, input }), [
    "id.pattern",
    "status.enum",
    "kind.enum",
    "note.anyOf",
    "email.format",
    "lines.0.sku.required",
    "lines.0.quantity.minimum",
    "lines.0.gift.type",
    "point.1.type",
    "point.2.items",
    "parent.lines.minItems",
    "a/b~c.maximum",
    "extra.additionalProperties",
  ]);
  assert.deepEqual(issuesOf({ schema: order, input: {} }), ["id.required", "lines.required"]);
  assert.deepEqual(issuesOf({ schema: order, input: [] }), ["type"]);
});

test("keywords apply only to the kind of value they are about", () => {
  const schema = k.s.jsonSchema({ minLength: 2, minimum: 5, minItems: 1, required: ["a"] });
  for (const input of ["ab", 5, [0], { a: 1 }, null, true])
    assert.deepEqual(issuesOf({ schema, input }), []);
  assert.deepEqual(issuesOf({ schema, input: "a" }), ["minLength"]);
  assert.deepEqual(issuesOf({ schema, input: 4 }), ["minimum"]);
  assert.deepEqual(issuesOf({ schema, input: [] }), ["minItems"]);
  assert.deepEqual(issuesOf({ schema, input: {} }), ["a.required"]);
});

test("true accepts everything and false nothing", () => {
  assert.deepEqual(issuesOf({ schema: k.s.jsonSchema(true), input: 1 }), []);
  assert.deepEqual(issuesOf({ schema: k.s.jsonSchema({}), input: null }), []);
  assert.deepEqual(issuesOf({ schema: k.s.jsonSchema(false), input: 1 }), ["type"]);
  assert.deepEqual(
    issuesOf({ schema: k.s.jsonSchema({ properties: { a: false } }), input: { a: 1 } }),
    ["a.type"],
  );
  assert.deepEqual(k.s.jsonSchema(true).jsonSchema, {});
  assert.deepEqual(k.s.jsonSchema(false).jsonSchema, { not: {} });
});

test("what k writes, k reads back: recursion, JSON text, intersections", () => {
  type Category = { name: string; children: Category[] };
  const category = k.s.recursive<Category>({
    name: "category",
    build: (self) => k.s.object({ name: k.s.string(), children: k.s.array(self) }),
  });
  const readCategory = k.s.jsonSchema(category.jsonSchema);
  const deep = { name: "a", children: [{ name: "b", children: [{ name: 3, children: [] }] }] };
  assert.deepEqual(issuesOf({ schema: readCategory, input: deep }), [
    "children.0.children.0.name.type",
  ]);
  assert.deepEqual(issuesOf({ schema: readCategory, input: { name: "a", children: [] } }), []);

  const payload = k.s.jsonSchema(k.s.fromJson.object({ id: k.s.string() }).jsonSchema);
  assert.deepEqual(issuesOf({ schema: payload, input: '{"id":"a"}' }), []);
  assert.deepEqual(issuesOf({ schema: payload, input: { id: "a" } }), []);
  assert.deepEqual(issuesOf({ schema: payload, input: '{"id":1}' }), ["anyOf"]);
  assert.deepEqual(issuesOf({ schema: payload, input: "{" }), ["anyOf"]);
  const text = k.s.jsonSchema({
    type: "string",
    contentMediaType: "application/json",
    contentSchema: { type: "array" },
  });
  assert.deepEqual(issuesOf({ schema: text, input: "{" }), ["contentMediaType"]);
  assert.deepEqual(issuesOf({ schema: text, input: "{}" }), ["type"]);
  assert.deepEqual(
    issuesOf({ schema: k.s.jsonSchema({ contentMediaType: "application/json" }), input: "[]" }),
    [],
  );
  assert.deepEqual(
    issuesOf({ schema: k.s.jsonSchema({ contentMediaType: "text/plain" }), input: "{" }),
    [],
  );

  const both = k.s.jsonSchema(k.s.string().min(2).and(k.s.string().pattern("^a")).jsonSchema);
  assert.deepEqual(issuesOf({ schema: both, input: "b" }), ["minLength", "pattern"]);
});

test("a document with a keyword k cannot read is refused when the schema is defined", () => {
  assert.throws(
    () => k.s.jsonSchema({ type: "object", properties: { a: { oneOf: [{ type: "string" }] } } }),
    (error) => {
      assert.ok(error instanceof KError);
      assert.equal(error.code, "k.invalid_input");
      const places = error.issues.map(({ path, keyword }) => [...path, keyword].join("."));
      assert.ok(places.includes("properties.a.oneOf.additionalProperties"), places.join(", "));
      return true;
    },
  );
  assert.throws(() => k.s.jsonSchema({ minLength: "2" }), KError);
  assert.throws(() => k.s.jsonSchema("string"), KError);
  assert.throws(() => k.s.jsonSchema({ type: "text" }), KError);
});

test("a reference that leads nowhere is refused when the schema is defined", () => {
  const unresolved = [
    { $ref: "#/$defs/missing" },
    { $ref: "#missing" },
    { $ref: "https://example.com/other.json" },
    { properties: { a: { $ref: "#/properties/b/0" } } },
  ];
  for (const broken of unresolved) {
    assert.throws(
      () => k.s.jsonSchema(broken),
      (error) => error instanceof KError && error.code === "k.unresolved_reference",
    );
  }
  // A pointer may land on a schema inside a list.
  const second = k.s.jsonSchema({
    prefixItems: [{ type: "string" }, { type: "integer" }],
    properties: { a: { $ref: "#/prefixItems/1" } },
  });
  assert.deepEqual(issuesOf({ schema: second, input: { a: 1.5 } }), ["a.type"]);
  // A pointer that lands on something that is not a schema is refused too.
  assert.throws(
    () => k.s.jsonSchema({ required: ["a"], properties: { a: { $ref: "#/required" } } }),
    KError,
  );
});
