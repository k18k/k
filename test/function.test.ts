import assert from "node:assert/strict";
import { test } from "node:test";
import { k, KError } from "../src/k.ts";

// Stands in for a caller the compiler does not check: plain JavaScript, JSON, `any`.
const callUnchecked = ({ fn, input }: { fn: (input: never) => unknown; input: unknown }) =>
  fn(input as never);

const shape = {
  port: k.s.integer({ minimum: 1 }),
  host: k.s.default({ schema: k.s.string(), value: "localhost" }),
  tags: k.s.optional(k.s.array({ items: k.s.string() })),
};

test("k.f hands the function the parsed input and returns its result", (t) => {
  const body = t.mock.fn(({ port, host }: { port: number; host: string }) => `${host}:${port}`);
  const createIngress = k.f(shape)(body);

  assert.equal(createIngress({ port: 400 }), "localhost:400");
  assert.equal(createIngress({ port: 1, host: "example.com", tags: ["a"] }), "example.com:1");
  assert.deepEqual(body.mock.calls[0]?.arguments, [{ port: 400, host: "localhost" }]);
});

test("k.f gives the function a copy of the caller's object", () => {
  const input = { port: 400, tags: ["a"] };
  const received = k.f(shape)((parsed) => parsed)(input);
  assert.deepEqual(received, { port: 400, host: "localhost", tags: ["a"] });
  assert.notEqual(received, input);
  assert.notEqual(received.tags, input.tags);
});

test("k.f throws a KError and never runs the function on invalid input", (t) => {
  const body = t.mock.fn(() => "ran");
  const fn = k.f(shape)(body);
  const invalid = [
    { port: "400" },
    { port: 0 },
    {},
    { port: 1, extra: true },
    null,
    undefined,
    "x",
  ];

  for (const input of invalid) assert.throws(() => callUnchecked({ fn, input }), KError);
  assert.equal(body.mock.callCount(), 0);
});

test("k.f lets the function's own errors through untouched", () => {
  const failure = new Error("boom");
  const fn = k.f({})(() => {
    throw failure;
  });
  assert.throws(
    () => fn({}),
    (error) => error === failure,
  );
});

test("k.f validates on every call, with no state kept between calls", () => {
  const fn = k.f({ n: k.s.integer() })(({ n }) => n * 2);
  assert.throws(() => callUnchecked({ fn, input: { n: "1" } }), KError);
  assert.equal(fn({ n: 2 }), 4);
  assert.throws(() => callUnchecked({ fn, input: { n: 2.5 } }), KError);
  assert.equal(fn({ n: 3 }), 6);
});

test("k.af resolves with the function's result", async () => {
  const double = k.af({ n: k.s.integer() })(async ({ n }) => n * 2);
  assert.equal(await double({ n: 21 }), 42);
});

test("k.af rejects on invalid input instead of throwing at the call", async (t) => {
  const body = t.mock.fn(async () => "ran");
  const fn = k.af({ n: k.s.integer() })(body);

  const pending = callUnchecked({ fn, input: { n: "1" } });
  assert.ok(pending instanceof Promise);
  await assert.rejects(
    pending,
    (error) => error instanceof KError && error.issues[0]?.keyword === "type",
  );
  assert.equal(body.mock.callCount(), 0);
});

test("k.af rejects with the function's own error", async () => {
  const failure = new Error("boom");
  const fn = k.af({})(async () => {
    throw failure;
  });
  await assert.rejects(fn({}), (error) => error === failure);
});

test("k.f around an async function throws at the call, which is what k.af is for", () => {
  const fn = k.f({ n: k.s.integer() })(async ({ n }) => n);
  assert.throws(() => callUnchecked({ fn, input: {} }), KError);
});
