import assert from "node:assert/strict";
import { test } from "node:test";
import { k, type KInput, type KOutput } from "../src/k.ts";

// These assertions are checked by the compiler (`npm run check`): a wrong type fails to compile.
type Equal<Left, Right> =
  (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;

type OrderId = string & { readonly brand: "OrderId" };

const orderId = k.s.custom({
  jsonSchema: { type: "string" },
  is: (input): input is OrderId => typeof input === "string",
});

const order = k.s.object({
  id: orderId,
  quantity: k.s.integer(),
  price: k.s.number(),
  paid: k.s.boolean(),
  status: k.s.enum(["open", "shipped", 404, null]),
  note: k.s.string().optional(),
  customerId: k.s.string().nullable(),
  currency: k.s.enum(["EUR", "USD"]).default("EUR"),
  lines: k.s.array(k.s.object({ sku: k.s.string() })),
  labels: k.s.record(k.s.boolean()),
  meta: k.s.unknown(),
  total: k.s.string().transform(Number),
  source: k.s.union([k.s.enum(["web"]), k.s.integer()]),
});

test("an object's output type follows its shape", () => {
  const isExact: Equal<
    KOutput<typeof order>,
    {
      id: OrderId;
      quantity: number;
      price: number;
      paid: boolean;
      status: "open" | "shipped" | 404 | null;
      note?: string | undefined;
      customerId: string | null;
      currency: "EUR" | "USD";
      lines: { sku: string }[];
      labels: Record<string, boolean>;
      meta?: unknown;
      total: number;
      source: "web" | number;
    }
  > = true;
  assert.ok(isExact);
});

test("an object's input type differs where a default or a transform applies", () => {
  const isExact: Equal<
    KInput<typeof order>,
    {
      id: OrderId;
      quantity: number;
      price: number;
      paid: boolean;
      status: "open" | "shipped" | 404 | null;
      note?: string | undefined;
      customerId: string | null;
      currency?: "EUR" | "USD" | undefined;
      lines: { sku: string }[];
      labels: Record<string, boolean>;
      meta?: unknown;
      total: string;
      source: "web" | number;
    }
  > = true;
  assert.ok(isExact);
});

test("wrappers compose their types", () => {
  const trimmed = k.s
    .string()
    .optional()
    .transform((text) => text?.length)
    .pipe(k.s.integer());
  const checks: [
    Equal<KOutput<typeof trimmed>, number>,
    Equal<KInput<typeof trimmed>, string | undefined>,
    Equal<KOutput<ReturnType<typeof k.s.unknown>>, unknown>,
    Equal<KOutput<typeof orderId>, OrderId>,
    Equal<KInput<typeof order.shape.currency>, "EUR" | "USD" | undefined>,
    Equal<KOutput<typeof order.shape.currency>, "EUR" | "USD">,
  ] = [true, true, true, true, true, true];
  assert.ok(checks.every(Boolean));
});

test("safeParse narrows on success", () => {
  const result = k.s.integer().safeParse(1);
  const data = result.success ? result.data : result.error.issues.length;
  const isExact: Equal<typeof data, number> = true;
  assert.ok(isExact);
});

test("k.f takes the input type and passes the output type on", () => {
  const createOrder = k.f({
    quantity: k.s.integer().default(1),
    note: k.s.string().optional(),
  })((input) => input);
  const load = k.af({ id: orderId })(async ({ id }) => id.length);

  const checks: [
    Equal<
      Parameters<typeof createOrder>,
      [{ quantity?: number | undefined; note?: string | undefined }]
    >,
    Equal<ReturnType<typeof createOrder>, { quantity: number; note?: string | undefined }>,
    Equal<Parameters<typeof load>, [{ id: OrderId }]>,
    Equal<ReturnType<typeof load>, Promise<number>>,
  ] = [true, true, true, true];
  assert.ok(checks.every(Boolean));
});

test("Standard Schema carries both types for libraries that infer from it", () => {
  type Types = NonNullable<(typeof order.shape.total)["~standard"]["types"]>;
  const checks: [Equal<Types["input"], string>, Equal<Types["output"], number>] = [true, true];
  assert.ok(checks.every(Boolean));
});

test("pick, omit and extend derive the object's type", () => {
  const user = k.s.object({
    id: k.s.string(),
    name: k.s.string(),
    age: k.s.integer().optional(),
  });
  const picked = user.pick(["id", "age"]);
  const omitted = user.omit(["age"]);
  const extended = user.extend({ id: k.s.integer(), admin: k.s.boolean() });

  const checks: [
    Equal<KOutput<typeof picked>, { id: string; age?: number | undefined }>,
    Equal<KOutput<typeof omitted>, { id: string; name: string }>,
    Equal<
      KOutput<typeof extended>,
      { name: string; age?: number | undefined; id: number; admin: boolean }
    >,
  ] = [true, true, true];
  assert.ok(checks.every(Boolean));
});

test("a brand is on the output and never on the input", () => {
  const userId = k.s.string().brand("UserId");
  const orderId = k.s.string().brand("OrderId");
  const load = k.f({ id: userId })(({ id }) => id);

  const checks: [
    Equal<KOutput<typeof userId>, string & { readonly brand: "UserId" }>,
    Equal<KInput<typeof userId>, string>,
    Equal<Parameters<typeof load>, [{ id: string }]>,
    Equal<ReturnType<typeof load>, string & { readonly brand: "UserId" }>,
    Equal<KOutput<typeof userId> extends KOutput<typeof orderId> ? true : false, false>,
  ] = [true, true, true, true, true];
  assert.ok(checks.every(Boolean));
});

test("fromJson accepts the input type or a string and returns the output type", () => {
  const payloadParser = k.s.fromJson.object({
    id: k.s.string(),
    count: k.s.integer().default(1),
  });
  const list = k.s.fromJson.array(k.s.boolean());

  const checks: [
    Equal<Parameters<typeof payloadParser>, [string | { id: string; count?: number | undefined }]>,
    Equal<ReturnType<typeof payloadParser>, { id: string; count: number }>,
    Equal<KOutput<typeof payloadParser>, { id: string; count: number }>,
    Equal<KInput<typeof list>, string | boolean[]>,
    Equal<ReturnType<typeof list>, boolean[]>,
  ] = [true, true, true, true, true];
  assert.ok(checks.every(Boolean));
});

test("tuple, and, partial and refine keep precise types", () => {
  const point = k.s.tuple([k.s.number(), k.s.string().transform(Number), k.s.boolean().optional()]);
  const person = k.s
    .looseObject({ name: k.s.string() })
    .and(k.s.looseObject({ age: k.s.integer() }));
  const patch = k.s.object({ id: k.s.string(), tags: k.s.array(k.s.string()) }).partial();
  const even = k.s.integer().refine({ code: "odd", is: (amount) => amount % 2 === 0 });

  const checks: [
    Equal<KOutput<typeof point>, [number, number, boolean | undefined]>,
    Equal<KInput<typeof point>, [number, string, boolean | undefined]>,
    Equal<KOutput<typeof person>, { name: string } & { age: number }>,
    Equal<KOutput<typeof patch>, { id?: string | undefined; tags?: string[] | undefined }>,
    Equal<KOutput<typeof even>, number>,
  ] = [true, true, true, true, true];
  assert.ok(checks.every(Boolean));
});

test("recursive, async and read schemas have the types they are given", () => {
  type Category = { name: string; children: Category[] };
  const category = k.s.recursive<Category>({
    name: "category",
    build: (self) => k.s.object({ name: k.s.string(), children: k.s.array(self) }),
  });
  const length = k.s.string().transform(async (text) => text.length);
  const read = k.s.jsonSchema({ type: "string" });

  const checks: [
    Equal<KOutput<typeof category>, Category>,
    Equal<KOutput<typeof length>, number>,
    Equal<ReturnType<typeof length.parseAsync>, Promise<number>>,
    Equal<KOutput<typeof read>, unknown>,
  ] = [true, true, true, true];
  assert.ok(checks.every(Boolean));
});
