import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { k } from "../src/k.ts";

const schema = k.s.object({ id: k.s.string(), tags: k.s.array(k.s.string()) });

test("every schema implements Standard Schema v1", () => {
  const standard = schema["~standard"];
  assert.equal(standard.version, 1);
  assert.equal(standard.vendor, "k");
  assert.equal(standard.types, undefined);
  assert.deepEqual(standard.validate({ id: "a", tags: [] }), { value: { id: "a", tags: [] } });
  assert.deepEqual(standard.validate({ tags: ["a", 1] }), {
    issues: [
      { path: ["id"], message: "required" },
      { path: ["tags", 1], message: "type" },
    ],
  });
});

test("wrapped schemas implement Standard Schema too", () => {
  const wrapped = [
    schema.optional(),
    schema.nullable(),
    k.s.union([schema, k.s.string()]),
    schema.transform(({ id }) => id),
    k.s.string().default(""),
    k.s.looseObject({}),
  ];
  for (const { "~standard": standard } of wrapped) {
    assert.equal(standard.version, 1);
    assert.equal(typeof standard.validate, "function");
  }
});

test("the published build exposes the same API as the source", async () => {
  const built = await import("@k18k/k");
  assert.deepEqual(Object.keys(built).toSorted(), ["KError", "k"]);
  assert.deepEqual(Object.keys(built.k.s), Object.keys(k.s));
  assert.deepEqual(Object.keys(built.k), Object.keys(k));

  const createIngress = built.k.f({ port: built.k.s.integer().min(1) })(({ port }) => port);
  assert.equal(createIngress({ port: 400 }), 400);
  assert.throws(() => createIngress({ port: 0 }), built.KError);
});

test("the published build has no imports and every exported file exists", () => {
  const packageFile: unknown = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  const { exports, dependencies } = k.s
    .looseObject({ exports: k.s.record(k.s.string()), dependencies: k.s.unknown().optional() })
    .parse(packageFile);

  assert.equal(dependencies, undefined);
  for (const target of Object.values(exports)) {
    assert.ok(existsSync(new URL(`../${target}`, import.meta.url)), `${target} is missing`);
  }
  const entry = exports["."];
  assert.ok(entry !== undefined);
  assert.doesNotMatch(
    readFileSync(new URL(`../${entry}`, import.meta.url), "utf8"),
    /^\s*import\s/m,
  );
});
