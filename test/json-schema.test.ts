import assert from "node:assert/strict";
import { test } from "node:test";
import { k, type KSchema } from "../src/k.ts";

// The claim under test: a JSON value passes a schema exactly when it is valid against the
// schema's own `jsonSchema`. The judge below reads only the serialised JSON Schema and shares
// no code with k. Schemas and values are random but seeded, so a failure can be replayed.

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

type Document = {
  type?: "string" | "number" | "integer" | "boolean" | "array" | "object";
  enum?: Json[];
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  items?: false | Document;
  prefixItems?: Document[];
  minItems?: number;
  maxItems?: number;
  properties?: Record<string, Document>;
  required?: string[];
  additionalProperties?: false | Document;
  anyOf?: Document[];
  allOf?: Document[];
};

type Judged = { document: Document; value: Json };

const isObject = (value: Json): value is { [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isOfType = {
  string: (value: Json) => typeof value === "string",
  number: (value: Json) => typeof value === "number",
  integer: (value: Json) => typeof value === "number" && value % 1 === 0,
  boolean: (value: Json) => value === true || value === false,
  array: (value: Json) => Array.isArray(value),
  object: isObject,
};

const countCodePoints = (text: string) => {
  let count = 0;
  for (const codePoint of text) count += codePoint.length > 0 ? 1 : 0;
  return count;
};

const isValidText = ({ document, text }: { document: Document; text: string }) =>
  countCodePoints(text) >= (document.minLength ?? 0) &&
  countCodePoints(text) <= (document.maxLength ?? Infinity) &&
  (document.pattern === undefined || text.search(new RegExp(document.pattern, "u")) !== -1);

const isValidNumber = ({ document, amount }: { document: Document; amount: number }) =>
  !(document.minimum !== undefined && amount < document.minimum) &&
  !(document.maximum !== undefined && amount > document.maximum);

const isValidList = ({ document, list }: { document: Document; list: Json[] }) => {
  if (list.length < (document.minItems ?? 0) || list.length > (document.maxItems ?? Infinity))
    return false;
  return list.every((value, index) => {
    const item = document.prefixItems?.[index] ?? document.items;
    if (item === undefined) return true;
    return item !== false && isValid({ document: item, value });
  });
};

const isValidMember = ({
  document,
  key,
  value,
}: {
  document: Document;
  key: string;
  value: Json;
}) => {
  const property = document.properties?.[key];
  if (property !== undefined) return isValid({ document: property, value });
  if (document.additionalProperties === undefined) return true;
  if (document.additionalProperties === false) return false;
  return isValid({ document: document.additionalProperties, value });
};

const isValidMap = ({ document, map }: { document: Document; map: { [key: string]: Json } }) =>
  (document.required ?? []).every((key) => Object.hasOwn(map, key)) &&
  Object.entries(map).every(([key, value]) => isValidMember({ document, key, value }));

function isValid({ document, value }: Judged): boolean {
  if (document.type !== undefined && !isOfType[document.type](value)) return false;
  if (document.enum !== undefined && !document.enum.includes(value)) return false;
  if (
    document.anyOf !== undefined &&
    !document.anyOf.some((member) => isValid({ document: member, value }))
  ) {
    return false;
  }
  if (
    document.allOf !== undefined &&
    !document.allOf.every((member) => isValid({ document: member, value }))
  ) {
    return false;
  }
  if (typeof value === "string") return isValidText({ document, text: value });
  if (typeof value === "number") return isValidNumber({ document, amount: value });
  if (Array.isArray(value)) return isValidList({ document, list: value });
  if (isObject(value)) return isValidMap({ document, map: value });
  return true;
}

// mulberry32: a small seeded generator, so that every run draws the same cases.
const createRandom = (seed: number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    const mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    const remixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((remixed ^ (remixed >>> 14)) >>> 0) / 2 ** 32;
  };
};

type Random = ReturnType<typeof createRandom>;

const pick = <T>({ random, from }: { random: Random; from: readonly [T, ...T[]] }) =>
  from[Math.floor(random() * from.length)] ?? from[0];

const TEXTS = ["", "a", "ab", "abc", "abcdef", "A1", "12", "😀😀", "ż", "a b"] as const;
const AMOUNTS = [-3, -1.5, 0, 0.5, 1, 2, 3.25, 10] as const;
const PATTERNS = ["^[a-z]*$", "\\d", "^.{2}$", "\\p{L}"] as const;
const KEYS = ["a", "b", "c"] as const;
const SMALL = [0, 1, 2, 3] as const;

type Schema = KSchema<unknown, unknown>;

// Applies each step or skips it, so every combination of constraints gets drawn.
const applySome = <S>({
  random,
  schema,
  steps,
}: {
  random: Random;
  schema: S;
  steps: ((schema: S) => S)[];
}) => steps.reduce((current, step) => (random() < 0.5 ? step(current) : current), schema);

const leaves = [
  (random: Random) =>
    applySome({
      random,
      schema: k.s.string(),
      steps: [
        (schema) => schema.min(pick({ random, from: SMALL })),
        (schema) => schema.max(pick({ random, from: [2, 3, 5] })),
        (schema) => schema.pattern(pick({ random, from: PATTERNS })),
      ],
    }),
  (random: Random) =>
    applySome({
      random,
      schema: k.s.number(),
      steps: [
        (schema) => schema.min(pick({ random, from: [-2, 0, 1] })),
        (schema) => schema.max(pick({ random, from: [1, 2, 5] })),
      ],
    }),
  (random: Random) =>
    applySome({
      random,
      schema: k.s.integer(),
      steps: [(schema) => schema.min(pick({ random, from: [-2, 0, 1] }))],
    }),
  () => k.s.boolean(),
  (random: Random) => k.s.enum(["a", 1, true, null].filter(() => random() < 0.6)),
  () => k.s.unknown(),
] as const;

const randomKey = ({ random, depth }: { random: Random; depth: number }) => {
  const schema = randomSchema({ random, depth });
  const wrap = pick({
    random,
    from: [() => schema, () => schema, () => schema.optional(), () => k.s.boolean().default(true)],
  });
  return wrap();
};

const randomShape = ({ random, depth }: { random: Random; depth: number }) =>
  Object.fromEntries(
    KEYS.filter(() => random() < 0.7).map((key) => [key, randomKey({ random, depth })] as const),
  );

const containers = [
  ({ random, depth }: { random: Random; depth: number }) =>
    applySome({
      random,
      schema: k.s.array(randomSchema({ random, depth })),
      steps: [
        (schema) => schema.min(pick({ random, from: [1, 2] })),
        (schema) => schema.max(pick({ random, from: [2, 3] })),
      ],
    }),
  ({ random, depth }: { random: Random; depth: number }) =>
    k.s.object(randomShape({ random, depth })),
  ({ random, depth }: { random: Random; depth: number }) =>
    k.s.looseObject(randomShape({ random, depth })),
  ({ random, depth }: { random: Random; depth: number }) =>
    k.s.record(randomSchema({ random, depth })),
  ({ random, depth }: { random: Random; depth: number }) =>
    k.s.union([randomSchema({ random, depth }), randomSchema({ random, depth })]),
  ({ random, depth }: { random: Random; depth: number }) =>
    randomSchema({ random, depth }).nullable(),
  ({ random, depth }: { random: Random; depth: number }) =>
    k.s.tuple(SMALL.filter(() => random() < 0.5).map(() => randomSchema({ random, depth }))),
  ({ random, depth }: { random: Random; depth: number }) =>
    randomSchema({ random, depth }).and(randomSchema({ random, depth })),
] as const;

function randomSchema({ random, depth }: { random: Random; depth: number }): Schema {
  if (depth === 0 || random() < 0.3) return pick({ random, from: leaves })(random);
  return pick({ random, from: containers })({ random, depth: depth - 1 });
}

const randomJson = ({ random, depth }: { random: Random; depth: number }): Json => {
  const kind = depth === 0 ? Math.floor(random() * 4) : Math.floor(random() * 6);
  if (kind === 0) return null;
  if (kind === 1) return random() < 0.5;
  if (kind === 2) return pick({ random, from: AMOUNTS });
  if (kind === 3) return pick({ random, from: TEXTS });
  const length = Math.floor(random() * 3);
  const values = Array.from({ length }, () => randomJson({ random, depth: depth - 1 }));
  return kind === 4
    ? values
    : Object.fromEntries(values.map((value, index) => [KEYS[index] ?? "z", value]));
};

const sampleMap = ({ random, document }: { random: Random; document: Document }) => {
  const declared = Object.entries(document.properties ?? {})
    .filter(() => random() < 0.85)
    .map(([key, property]) => [key, sample({ random, document: property })] as const);
  const { additionalProperties } = document;
  const extraValue =
    additionalProperties === undefined || additionalProperties === false
      ? randomJson({ random, depth: 1 })
      : sample({ random, document: additionalProperties });
  return Object.fromEntries(random() < 0.25 ? [...declared, ["z", extraValue] as const] : declared);
};

const sampleList = ({ random, document }: { random: Random; document: Document }) => {
  const { items, prefixItems } = document;
  // A tuple mostly gets its exact length; a list gets up to three items.
  const wanted = prefixItems === undefined ? 0 : prefixItems.length;
  const length = prefixItems === undefined || random() < 0.15 ? Math.floor(random() * 4) : wanted;
  return Array.from({ length }, (_, index) => {
    const item = prefixItems?.[index] ?? items;
    return item === undefined || item === false ? null : sample({ random, document: item });
  });
};

// Mostly a value the document allows, sometimes not, so that both verdicts are well covered.
function sample({ random, document }: { random: Random; document: Document }): Json {
  if (random() < 0.08) return randomJson({ random, depth: 2 });
  if (document.enum !== undefined)
    return document.enum[Math.floor(random() * document.enum.length)] ?? null;
  if (document.anyOf !== undefined) {
    const member = document.anyOf[Math.floor(random() * document.anyOf.length)];
    return member === undefined ? null : sample({ random, document: member });
  }
  if (document.type === "string") return pick({ random, from: TEXTS });
  if (document.type === "number") return pick({ random, from: AMOUNTS });
  if (document.type === "integer") return pick({ random, from: [-3, 0, 1, 2, 10] });
  if (document.type === "boolean") return random() < 0.5;
  if (document.allOf !== undefined) {
    const [first] = document.allOf;
    return first === undefined ? null : sample({ random, document: first });
  }
  if (document.type === "array") return sampleList({ random, document });
  if (document.type === "object") return sampleMap({ random, document });
  return randomJson({ random, depth: 2 });
}

const SCHEMAS = 4000;
const VALUES_PER_SCHEMA = 8;

const drawCases = function* () {
  for (let seed = 1; seed <= SCHEMAS; seed += 1) {
    const random = createRandom(seed);
    const schema = randomSchema({ random, depth: 3 });
    // ts-pro-exception: the judge must read the schema as serialised JSON, the way any other tool would
    const document: Document = JSON.parse(JSON.stringify(schema.jsonSchema));
    for (let index = 0; index < VALUES_PER_SCHEMA; index += 1) {
      yield { seed, schema, document, value: sample({ random, document }) };
    }
  }
};

test("k and an independent JSON Schema judge agree on every random case", () => {
  const verdicts = { valid: 0, invalid: 0 };
  for (const { seed, schema, document, value } of drawCases()) {
    const expected = isValid({ document, value });
    const replay = `seed ${seed}: ${JSON.stringify(value)} against ${JSON.stringify(document)}`;
    assert.equal(schema.safeParse(value).success, expected, replay);
    verdicts[expected ? "valid" : "invalid"] += 1;
  }
  const total = SCHEMAS * VALUES_PER_SCHEMA;
  assert.equal(verdicts.valid + verdicts.invalid, total);
  assert.ok(verdicts.valid > total / 5, `only ${verdicts.valid} valid cases, the test is lopsided`);
  assert.ok(
    verdicts.invalid > total / 5,
    `only ${verdicts.invalid} invalid cases, the test is lopsided`,
  );
});

test("a schema read back from its own JSON Schema gives the same verdict", () => {
  for (const { seed, schema, document, value } of drawCases()) {
    const replay = `seed ${seed}: ${JSON.stringify(value)} against ${JSON.stringify(document)}`;
    const readBack = k.s.jsonSchema(document);
    assert.equal(readBack.safeParse(value).success, schema.safeParse(value).success, replay);
  }
});

test("parsed output is itself valid against the JSON Schema", () => {
  for (const { seed, schema, document, value } of drawCases()) {
    const parsed = schema.safeParse(value);
    // An intersection merges what its two sides produce, and a key one side added can be a key the other refuses.
    if (!parsed.success || JSON.stringify(document).includes('"allOf"')) continue;
    // ts-pro-exception: output of random schemas is typed unknown; the round trip proves it is JSON
    const output: Json = JSON.parse(JSON.stringify(parsed.data));
    assert.ok(isValid({ document, value: output }), `seed ${seed}`);
  }
});

test("every issue points at a value that exists in the input", () => {
  for (const { seed, schema, value } of drawCases()) {
    const outcome = schema.validate(value);
    if (!("issues" in outcome)) continue;
    assert.ok(outcome.issues.length > 0, `seed ${seed}: failed without an issue`);
    for (const { path, keyword } of outcome.issues) {
      const parent = path.slice(0, -1).reduce<unknown>((at, key) => Object(at)[key], value);
      const isMissingKey = keyword === "required";
      const leaf = path.at(-1);
      const exists = leaf === undefined || Object.hasOwn(Object(parent), leaf) !== isMissingKey;
      assert.ok(exists, `seed ${seed}: ${path.join(".")} (${keyword}) in ${JSON.stringify(value)}`);
    }
  }
});
