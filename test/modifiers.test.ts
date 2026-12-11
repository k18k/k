import assert from "node:assert/strict";
import { test } from "node:test";
import { k, KError } from "../src/k.ts";
import { issuesOf } from "./issues.ts";

test("optional accepts undefined and nothing else extra", () => {
  const schema = k.s.optional(k.s.string());
  assert.equal(schema.parse(undefined), undefined);
  assert.equal(schema.parse("a"), "a");
  assert.deepEqual(issuesOf({ schema, input: null }), ["type"]);
  assert.deepEqual(schema.jsonSchema, { type: "string" });
});

test("nullable accepts null, and undefined is still missing", () => {
  const schema = k.s.nullable(k.s.integer());
  assert.equal(schema.parse(null), null);
  assert.equal(schema.parse(3), 3);
  assert.deepEqual(issuesOf({ schema, input: undefined }), ["anyOf"]);
  assert.deepEqual(schema.jsonSchema, { anyOf: [{ type: "integer" }, { enum: [null] }] });
  assert.deepEqual(issuesOf({ schema: k.s.object({ id: schema }), input: {} }), ["id.required"]);
});

test("default fills in undefined only", () => {
  const schema = k.s.default({ schema: k.s.enum(["asc", "desc"]), value: "asc" });
  assert.equal(schema.parse(undefined), "asc");
  assert.equal(schema.parse("desc"), "desc");
  assert.deepEqual(issuesOf({ schema, input: null }), ["enum"]);
  assert.deepEqual(issuesOf({ schema, input: "up" }), ["enum"]);
  assert.deepEqual(schema.jsonSchema, { enum: ["asc", "desc"], default: "asc" });
});

test("a key with a default may be left out and is always present in the output", () => {
  const schema = k.s.object({
    page: k.s.default({ schema: k.s.integer({ minimum: 1 }), value: 1 }),
    memberId: k.s.default({ schema: k.s.nullable(k.s.string()), value: null }),
  });
  assert.deepEqual(schema.parse({}), { page: 1, memberId: null });
  assert.deepEqual(schema.parse({ page: 3, memberId: "m" }), { page: 3, memberId: "m" });
  assert.deepEqual(issuesOf({ schema, input: { page: 0 } }), ["page.minimum"]);
});

test("union takes the first member that accepts and does not run the rest", (t) => {
  const second = t.mock.fn((text: string) => `second:${text}`);
  const schema = k.s.union([
    k.s.transform({ schema: k.s.string({ maxLength: 1 }), to: (text) => `first:${text}` }),
    k.s.transform({ schema: k.s.string(), to: second }),
    k.s.integer(),
  ]);
  assert.equal(schema.parse("a"), "first:a");
  assert.equal(second.mock.callCount(), 0);
  assert.equal(schema.parse("ab"), "second:ab");
  assert.equal(schema.parse(7), 7);
  assert.deepEqual(issuesOf({ schema, input: 7.5 }), ["anyOf"]);
  assert.deepEqual(issuesOf({ schema: k.s.object({ x: schema }), input: { x: null } }), [
    "x.anyOf",
  ]);
});

test("a union of objects tells its variants apart by their keys", () => {
  const entryTime = k.s.union([
    k.s.object({ kind: k.s.enum(["fromTo"]), from: k.s.string(), to: k.s.string() }),
    k.s.object({ kind: k.s.enum(["amount"]), workedMinutes: k.s.integer({ minimum: 1 }) }),
  ]);
  assert.deepEqual(entryTime.parse({ kind: "amount", workedMinutes: 30 }), {
    kind: "amount",
    workedMinutes: 30,
  });
  assert.deepEqual(issuesOf({ schema: entryTime, input: { kind: "amount", from: "a", to: "b" } }), [
    "anyOf",
  ]);
});

test("transform runs after validation and only on valid input", (t) => {
  const split = t.mock.fn((list: string) => list.split(","));
  const schema = k.s.transform({ schema: k.s.string({ minLength: 1 }), to: split });
  assert.deepEqual(schema.parse("a,b"), ["a", "b"]);
  assert.deepEqual(issuesOf({ schema, input: "" }), ["minLength"]);
  assert.deepEqual(issuesOf({ schema, input: 5 }), ["type"]);
  assert.equal(split.mock.callCount(), 1);
  assert.deepEqual(schema.jsonSchema, { type: "string", minLength: 1 });
});

test("pipe validates the result of the first schema with the second", () => {
  const trimmed = k.s.pipe({
    from: k.s.transform({ schema: k.s.string(), to: (text) => text.trim() }),
    to: k.s.string({ minLength: 1, maxLength: 3 }),
  });
  assert.equal(trimmed.parse("  ab "), "ab");
  assert.deepEqual(issuesOf({ schema: trimmed, input: "   " }), ["minLength"]);
  assert.deepEqual(issuesOf({ schema: trimmed, input: 1 }), ["type"]);

  const port = k.s.pipe({
    from: k.s.transform({ schema: k.s.string(), to: Number }),
    to: k.s.integer({ minimum: 1 }),
  });
  assert.equal(port.parse("8080"), 8080);
  assert.deepEqual(issuesOf({ schema: port, input: "8080.5" }), ["type"]);
  assert.deepEqual(issuesOf({ schema: port, input: "abc" }), ["type"]);
  assert.deepEqual(issuesOf({ schema: port, input: "0" }), ["minimum"]);
  assert.deepEqual(port.jsonSchema, { type: "string" });
});

test("a fallback for invalid input is a union with a constant", () => {
  const theme = k.s.union([
    k.s.enum(["light", "dark"]),
    k.s.transform({ schema: k.s.unknown(), to: () => "light" as const }),
  ]);
  assert.equal(theme.parse("dark"), "dark");
  assert.equal(theme.parse("neon"), "light");
  assert.equal(theme.parse(undefined), "light");
});

type OrderId = string & { readonly brand: "OrderId" };

test("custom takes a type guard and its own JSON Schema", () => {
  const orderId = k.s.custom({
    jsonSchema: { type: "string", pattern: "^ord_" },
    is: (input): input is OrderId => typeof input === "string" && input.startsWith("ord_"),
  });
  const id: OrderId = orderId.parse("ord_1");
  assert.equal(id, "ord_1");
  assert.deepEqual(issuesOf({ schema: orderId, input: "usr_1" }), ["type"]);
  assert.deepEqual(orderId.jsonSchema, { type: "string", pattern: "^ord_" });
  assert.deepEqual(issuesOf({ schema: k.s.array({ items: orderId }), input: ["ord_1", 2] }), [
    "1.type",
  ]);
});

test("a key is required exactly when its schema rejects undefined", () => {
  const maybeDate = k.s.custom({
    jsonSchema: { type: "string", format: "date" },
    is: (input): input is string | undefined => input === undefined || typeof input === "string",
  });
  const schema = k.s.object({
    plain: k.s.string(),
    nullable: k.s.nullable(k.s.string()),
    optional: k.s.optional(k.s.string()),
    withDefault: k.s.default({ schema: k.s.string(), value: "" }),
    unknown: k.s.unknown(),
    union: k.s.union([k.s.integer(), k.s.optional(k.s.string())]),
    transformed: k.s.transform({
      schema: k.s.optional(k.s.string()),
      to: (text) => text ?? "none",
    }),
    custom: maybeDate,
  });
  assert.deepEqual(schema.jsonSchema["required"], ["plain", "nullable"]);
  assert.deepEqual(schema.parse({ plain: "a", nullable: null }), {
    plain: "a",
    nullable: null,
    withDefault: "",
    transformed: "none",
  });
  assert.deepEqual(issuesOf({ schema, input: {} }), ["plain.required", "nullable.required"]);
});

const user = k.s.object({
  id: k.s.string(),
  name: k.s.string({ minLength: 1 }),
  email: k.s.optional(k.s.string({ format: "email" })),
});

test("pick keeps only the listed keys", () => {
  const schema = k.s.pick({ schema: user, keys: ["id", "email"] });
  assert.deepEqual(schema.parse({ id: "1" }), { id: "1" });
  assert.deepEqual(Object.keys(schema.shape), ["id", "email"]);
  assert.deepEqual(schema.jsonSchema["required"], ["id"]);
  assert.deepEqual(issuesOf({ schema, input: { id: "1", name: "a" } }), [
    "name.additionalProperties",
  ]);
});

test("omit leaves the listed keys out", () => {
  const schema = k.s.omit({ schema: user, keys: ["id"] });
  assert.deepEqual(schema.parse({ name: "a" }), { name: "a" });
  assert.deepEqual(Object.keys(schema.shape), ["name", "email"]);
  assert.deepEqual(issuesOf({ schema, input: { id: "1", name: "a" } }), [
    "id.additionalProperties",
  ]);
});

test("extend adds keys and replaces the ones it names again", () => {
  const schema = k.s.extend({ schema: user, shape: { id: k.s.integer(), admin: k.s.boolean() } });
  assert.deepEqual(schema.parse({ id: 1, name: "a", admin: true }), {
    id: 1,
    name: "a",
    admin: true,
  });
  assert.deepEqual(issuesOf({ schema, input: { id: "1", name: "a" } }), [
    "id.type",
    "admin.required",
  ]);
  assert.deepEqual(issuesOf({ schema: user, input: { id: "1", name: "a" } }), []);
});

test("derived objects keep the strictness of the original and can be derived again", () => {
  const loose = k.s.looseObject(user.shape);
  const picked = k.s.pick({ schema: loose, keys: ["id"] });
  assert.deepEqual(picked.parse({ id: "1", name: "a", other: 1 }), { id: "1" });

  const chained = k.s.extend({
    schema: k.s.omit({ schema: picked, keys: [] }),
    shape: { n: k.s.integer() },
  });
  assert.deepEqual(chained.parse({ id: "1", n: 2, noise: true }), { id: "1", n: 2 });

  const strict = k.s.extend({ schema: k.s.pick({ schema: user, keys: ["id"] }), shape: {} });
  assert.deepEqual(issuesOf({ schema: strict, input: { id: "1", other: 1 } }), [
    "other.additionalProperties",
  ]);
});

test("brand changes the type only", () => {
  const userId = k.s.brand({ schema: k.s.string({ format: "uuid" }), brand: "UserId" });
  assert.equal(
    userId.parse("123e4567-e89b-42d3-a456-426614174000"),
    "123e4567-e89b-42d3-a456-426614174000",
  );
  assert.deepEqual(issuesOf({ schema: userId, input: "not-a-uuid" }), ["format"]);
  assert.deepEqual(userId.jsonSchema, { type: "string", format: "uuid" });
});

test("fromJson takes the value or its JSON text, and is called directly", () => {
  const payloadParser = k.s.fromJson.object({
    id: k.s.string(),
    count: k.s.default({ schema: k.s.integer(), value: 1 }),
  });
  assert.deepEqual(payloadParser({ id: "abc" }), { id: "abc", count: 1 });
  assert.deepEqual(payloadParser('{"id":"def","count":2}'), { id: "def", count: 2 });
  assert.deepEqual(payloadParser.parse('{"id":"def"}'), { id: "def", count: 1 });
  assert.equal(payloadParser.safeParse('{"id":1}').success, false);
});

test("fromJson reports text that is not JSON, and JSON of the wrong shape", () => {
  const schema = k.s.fromJson.object({ id: k.s.string() });
  assert.deepEqual(issuesOf({ schema, input: "{id: 1}" }), ["contentMediaType"]);
  assert.deepEqual(issuesOf({ schema, input: "" }), ["contentMediaType"]);
  assert.deepEqual(issuesOf({ schema, input: '{"id":1,"more":true}' }), [
    "more.additionalProperties",
    "id.type",
  ]);
  assert.deepEqual(issuesOf({ schema, input: '"text"' }), ["type"]);
  assert.deepEqual(issuesOf({ schema, input: "null" }), ["type"]);
  assert.deepEqual(issuesOf({ schema, input: 5 }), ["type"]);
  assert.throws(() => schema("{"), KError);
});

test("fromJson covers the other containers and nests inside objects", () => {
  assert.deepEqual(k.s.fromJson.array({ items: k.s.integer(), maxItems: 2 })("[1,2]"), [1, 2]);
  assert.deepEqual(k.s.fromJson.record(k.s.boolean())('{"a":true}'), { a: true });
  assert.deepEqual(k.s.fromJson.looseObject({ a: k.s.integer() })('{"a":1,"b":2}'), { a: 1 });
  assert.deepEqual(
    issuesOf({ schema: k.s.fromJson.array({ items: k.s.integer() }), input: "[1,2.5]" }),
    ["1.type"],
  );

  const event = k.s.object({
    kind: k.s.string(),
    payload: k.s.fromJson.object({ id: k.s.string() }),
  });
  assert.deepEqual(event.parse({ kind: "a", payload: '{"id":"x"}' }), {
    kind: "a",
    payload: { id: "x" },
  });
  assert.deepEqual(issuesOf({ schema: event, input: { kind: "a", payload: "{}" } }), [
    "payload.id.required",
  ]);
});

test("fromJson describes both forms in its JSON Schema", () => {
  const inner = {
    type: "object",
    properties: { id: { type: "string" } },
    required: ["id"],
    additionalProperties: false,
  };
  assert.deepEqual(k.s.fromJson.object({ id: k.s.string() }).jsonSchema, {
    anyOf: [inner, { type: "string", contentMediaType: "application/json", contentSchema: inner }],
  });
});
