import assert from "node:assert/strict";
import { test } from "node:test";
import { k, KError } from "../src/k.ts";

const schema = k.s.object({
  port: k.s.integer({ minimum: 1 }),
  mode: k.s.enum(["http", "tcp"]),
  tags: k.s.array({ items: k.s.string() }),
});

const invalid = { port: 0, mode: "udp", tags: ["a", 1], debug: true };

const issues = [
  { path: ["debug"], keyword: "additionalProperties" },
  { path: ["port"], keyword: "minimum" },
  { path: ["mode"], keyword: "enum" },
  { path: ["tags", 1], keyword: "type" },
];

test("parse throws a KError carrying a code and every issue", () => {
  assert.throws(
    () => schema.parse(invalid),
    (error) => {
      assert.ok(error instanceof KError);
      assert.ok(error instanceof Error);
      assert.equal(error.name, "KError");
      assert.equal(error.code, "k.invalid_input");
      assert.deepEqual(error.issues, issues);
      assert.equal(
        error.message,
        "debug: additionalProperties, port: minimum, mode: enum, tags.1: type",
      );
      return true;
    },
  );
});

test("an issue on the top-level value has an empty path", () => {
  const result = k.s.string().safeParse(1);
  assert.equal(result.success, false);
  assert.deepEqual(result.error?.issues, [{ path: [], keyword: "type" }]);
  assert.equal(result.error?.message, ": type");
});

test("safeParse reports the same issues without throwing", () => {
  const failed = schema.safeParse(invalid);
  assert.equal(failed.success, false);
  assert.ok(failed.error instanceof KError);
  assert.deepEqual(failed.error.issues, issues);

  const passed = schema.safeParse({ port: 1, mode: "tcp", tags: [] });
  assert.equal(passed.success, true);
  assert.deepEqual(passed.data, { port: 1, mode: "tcp", tags: [] });
});

test("validate returns the issues or the value as plain data", () => {
  assert.deepEqual(schema.validate(invalid), { issues });
  assert.deepEqual(k.s.integer().validate(3), { value: 3 });
});
