import assert from "node:assert/strict";
import { test } from "node:test";
import { k, KError } from "../src/k.ts";
import { issuesOf } from "./issues.ts";

test("tuple fixes the length and gives each position its own schema", () => {
  const schema = k.s.tuple([
    k.s.string(),
    k.s.integer(),
    k.s.string().transform((text) => text.length),
  ]);
  assert.deepEqual(schema.parse(["a", 1, "abc"]), ["a", 1, 3]);
  assert.deepEqual(issuesOf({ schema, input: ["a", 1] }), ["minItems"]);
  assert.deepEqual(issuesOf({ schema, input: ["a", 1, "b", true, null] }), ["3.items", "4.items"]);
  assert.deepEqual(issuesOf({ schema, input: [1, "a"] }), ["minItems", "0.type", "1.type"]);
  assert.deepEqual(issuesOf({ schema, input: "abc" }), ["type"]);
  assert.deepEqual(k.s.tuple([k.s.string(), k.s.integer()]).jsonSchema, {
    type: "array",
    prefixItems: [{ type: "string" }, { type: "integer" }],
    items: false,
    minItems: 2,
  });
  assert.deepEqual(k.s.tuple([]).parse([]), []);
});

test("and requires both schemas and merges what two objects produce", () => {
  const named = k.s.looseObject({ name: k.s.string() });
  const aged = k.s.looseObject({ age: k.s.integer().default(0) });
  const person = named.and(aged);
  assert.deepEqual(person.parse({ name: "a", age: 3, noise: true }), { name: "a", age: 3 });
  assert.deepEqual(person.parse({ name: "a" }), { name: "a", age: 0 });
  assert.deepEqual(issuesOf({ schema: person, input: { age: "x" } }), [
    "name.required",
    "age.type",
  ]);
  assert.deepEqual(person.jsonSchema, { allOf: [named.jsonSchema, aged.jsonSchema] });

  const code = k.s.string().min(2).and(k.s.string().pattern("^a"));
  assert.equal(code.parse("ab"), "ab");
  assert.deepEqual(issuesOf({ schema: code, input: "b" }), ["minLength", "pattern"]);
});

test("and of two strict objects refuses each other's keys, as their JSON Schema says", () => {
  const schema = k.s.object({ a: k.s.string() }).and(k.s.object({ b: k.s.string() }));
  assert.deepEqual(issuesOf({ schema, input: { a: "1", b: "2" } }), [
    "b.additionalProperties",
    "a.additionalProperties",
  ]);
});

type Category = { name: string; children: Category[] };

const category = k.s.recursive<Category>({
  name: "category",
  build: (self) => k.s.object({ name: k.s.string(), children: k.s.array(self) }),
});

test("a recursive schema validates to any depth", () => {
  const tree = { name: "root", children: [{ name: "a", children: [{ name: "b", children: [] }] }] };
  assert.deepEqual(category.parse(tree), tree);
  const broken = {
    name: "root",
    children: [{ name: "a", children: [{ name: 1, children: [], x: 1 }] }],
  };
  assert.deepEqual(issuesOf({ schema: category, input: broken }), [
    "children.0.children.0.x.additionalProperties",
    "children.0.children.0.name.type",
  ]);
  assert.deepEqual(category.jsonSchema, {
    $anchor: "category",
    type: "object",
    properties: {
      name: { type: "string" },
      children: { type: "array", items: { $ref: "#category" } },
    },
    required: ["name", "children"],
    additionalProperties: false,
  });
});

test("partial makes every key optional and keeps the rest", () => {
  const user = k.s.object({
    id: k.s.string(),
    age: k.s.integer().min(0),
    role: k.s.enum(["a", "b"]).default("a"),
  });
  const patch = user.partial();
  assert.deepEqual(patch.parse({}), {});
  assert.deepEqual(patch.parse({ age: 3 }), { age: 3 });
  assert.deepEqual(issuesOf({ schema: patch, input: { age: -1, other: 1 } }), [
    "other.additionalProperties",
    "age.minimum",
  ]);
  assert.deepEqual(patch.jsonSchema["required"], []);
  assert.deepEqual(user.jsonSchema["required"], ["id", "age"]);
  assert.deepEqual(k.s.looseObject(user.shape).partial().parse({ other: 1 }), {});
  assert.deepEqual(patch.pick(["id"]).parse({}), {});
});

test("refine adds a rule with its own code", (t) => {
  const isEven = t.mock.fn((amount: number) => amount % 2 === 0);
  const even = k.s.integer().min(0).refine({ code: "order.odd_quantity", is: isEven });
  assert.equal(even.parse(4), 4);
  assert.deepEqual(even.validate(3), {
    issues: [{ path: [], keyword: "refine", code: "order.odd_quantity" }],
  });
  assert.deepEqual(
    issuesOf({ schema: k.s.object({ lines: k.s.array(even) }), input: { lines: [2, 5] } }),
    ["lines.1.order.odd_quantity"],
  );

  // A refinement only sees values the schema already accepted.
  assert.deepEqual(issuesOf({ schema: even, input: -1 }), ["minimum"]);
  assert.deepEqual(issuesOf({ schema: even, input: "4" }), ["type"]);
  assert.equal(isEven.mock.callCount(), 4);

  assert.throws(
    () => even.parse(3),
    (error) => error instanceof KError && error.message === ": order.odd_quantity",
  );
  assert.deepEqual(even["~standard"].validate(3), {
    issues: [{ path: [], message: "order.odd_quantity" }],
  });
  assert.deepEqual(even.jsonSchema, { type: "integer", minimum: 0 });
});

test("refinements chain, and a refined object reports at the object", () => {
  const period = k.s
    .object({ from: k.s.string().format("date"), to: k.s.string().format("date") })
    .refine({ code: "period.ends_before_start", is: ({ from, to }) => from <= to })
    .refine({ code: "period.too_long", is: ({ from, to }) => from.slice(0, 4) === to.slice(0, 4) });
  assert.deepEqual(issuesOf({ schema: period, input: { from: "2024-05-02", to: "2024-05-01" } }), [
    "period.ends_before_start",
  ]);
  assert.deepEqual(issuesOf({ schema: period, input: { from: "2024-05-02", to: "2025-05-01" } }), [
    "period.too_long",
  ]);
  assert.deepEqual(
    issuesOf({ schema: k.s.array(period), input: [{ from: "2024-05-02", to: "2024-01-01" }] }),
    ["0.period.ends_before_start"],
  );
});

const taken = new Set(["admin", "root"]);

const freeName = k.s
  .string()
  .min(2)
  .refine({ code: "user.name_taken", is: async (name) => !taken.has(name) });

test("an async refinement needs parseAsync, and parse says so", async () => {
  assert.equal(await freeName.parseAsync("kim"), "kim");
  await assert.rejects(freeName.parseAsync("admin"), (error) => {
    assert.ok(error instanceof KError);
    assert.deepEqual(error.issues, [{ path: [], keyword: "refine", code: "user.name_taken" }]);
    return true;
  });
  const failed = await freeName.safeParseAsync("root");
  assert.equal(failed.success, false);

  assert.throws(
    () => freeName.parse("kim"),
    (error) => error instanceof KError && error.code === "k.async_schema",
  );
  assert.throws(
    () => freeName.safeParse("kim"),
    (error) => error instanceof KError && error.code === "k.async_schema",
  );
  // Input the sync rules already refuse never reaches the async one, so parse can still answer.
  assert.deepEqual(issuesOf({ schema: freeName, input: "a" }), ["minLength"]);
});

test("async rules work inside every container", async () => {
  const schema = k.s.object({
    owner: freeName,
    members: k.s.array(freeName).max(3),
    pair: k.s.tuple([freeName, k.s.integer()]),
    byRole: k.s.record(freeName),
    either: k.s.union([k.s.integer(), freeName]),
    both: freeName.and(k.s.string().max(5)),
    maybe: freeName.optional(),
    token: k.s.string().transform(async (text) => text.length),
  });
  const input = {
    owner: "kim",
    members: ["lee", "ann"],
    pair: ["bo", 1],
    byRole: { dev: "sam" },
    either: "max",
    both: "eve",
    token: "abcd",
  };
  assert.deepEqual(await schema.parseAsync(input), { ...input, token: 4 });

  const result = await schema.safeParseAsync({
    ...input,
    owner: "admin",
    members: ["lee", "root", "x"],
    pair: ["admin", 1.5],
    byRole: { dev: "root" },
    either: "admin",
    both: "admin",
    maybe: "root",
  });
  assert.equal(result.success, false);
  const places = result.error?.issues.map((issue) =>
    [...issue.path, issue.code ?? issue.keyword].join("."),
  );
  assert.deepEqual(places, [
    "owner.user.name_taken",
    "members.1.user.name_taken",
    "members.2.minLength",
    "pair.0.user.name_taken",
    "pair.1.type",
    "byRole.dev.user.name_taken",
    "either.anyOf",
    "either.user.name_taken",
    "both.user.name_taken",
    "maybe.user.name_taken",
  ]);
});

test("parseAsync works on sync schemas, and Standard Schema returns a promise only when it must", async () => {
  assert.equal(await k.s.integer().parseAsync(1), 1);
  assert.deepEqual(k.s.integer()["~standard"].validate(1), { value: 1 });
  const pending = freeName["~standard"].validate("admin");
  assert.ok(pending instanceof Promise);
  assert.deepEqual(await pending, { issues: [{ path: [], message: "user.name_taken" }] });
});

test("k.af accepts async schemas, and k.f refuses them", async () => {
  const createUser = k.af({ name: freeName })(async ({ name }) => `created ${name}`);
  assert.equal(await createUser({ name: "kim" }), "created kim");
  await assert.rejects(createUser({ name: "admin" }), KError);

  const createNow = k.f({ name: freeName })(({ name }) => name);
  assert.throws(
    () => createNow({ name: "kim" }),
    (error) => error instanceof KError && error.code === "k.async_schema",
  );
});
