import {
  type AnySchema,
  brokenRules,
  chain,
  createSchema,
  failure,
  formats,
  isRecord,
  type Issue,
  type KInput,
  type KOutput,
  type KSchema,
  type Keywords,
  type JsonSchema,
  type MaybePromise,
  type Outcome,
  settle,
  validateChildren,
} from "./core.ts";

type StringKeywords = Pick<Keywords, "minLength" | "maxLength" | "pattern" | "format">;

export type KString = KSchema<string> & {
  min(minLength: number): KString;
  max(maxLength: number): KString;
  pattern(pattern: string): KString;
  format(format: keyof typeof formats): KString;
};

// ts-pro-exception: a string's methods return strings, and inference cannot resolve a type that refers to itself
const buildString = (keywords: StringKeywords): KString => {
  const pattern = keywords.pattern === undefined ? undefined : new RegExp(keywords.pattern, "u");
  const isFormat = keywords.format === undefined ? undefined : formats[keywords.format];
  const schema = createSchema<string>({
    jsonSchema: { type: "string", ...keywords } satisfies Keywords,
    isOptional: false,
    validate: (input) => {
      if (typeof input !== "string") return failure("type");
      // JSON Schema counts code points, not UTF-16 units.
      const length = [...input].length;
      const issues = brokenRules([
        ["minLength", length < (keywords.minLength ?? 0)],
        ["maxLength", length > (keywords.maxLength ?? Infinity)],
        ["pattern", pattern !== undefined && !pattern.test(input)],
        ["format", isFormat !== undefined && !isFormat(input)],
      ]);
      return settle({ issues, value: input });
    },
  });
  return {
    ...schema,
    min: (minLength) => buildString({ ...keywords, minLength }),
    max: (maxLength) => buildString({ ...keywords, maxLength }),
    pattern: (source) => buildString({ ...keywords, pattern: source }),
    format: (format) => buildString({ ...keywords, format }),
  };
};

export const string = () => buildString({});

type NumberKeywords = Pick<Keywords, "type" | "minimum" | "maximum">;

export type KNumber = KSchema<number> & {
  min(minimum: number): KNumber;
  max(maximum: number): KNumber;
};

const numeric = (isType: (input: unknown) => boolean) => {
  // ts-pro-exception: a number's methods return numbers, and inference cannot resolve a type that refers to itself
  const build = (keywords: NumberKeywords): KNumber => ({
    ...createSchema<number>({
      jsonSchema: keywords,
      isOptional: false,
      validate: (input) => {
        if (typeof input !== "number" || !isType(input)) return failure("type");
        const issues = brokenRules([
          ["minimum", input < (keywords.minimum ?? -Infinity)],
          ["maximum", input > (keywords.maximum ?? Infinity)],
        ]);
        return settle({ issues, value: input });
      },
    }),
    min: (minimum) => build({ ...keywords, minimum }),
    max: (maximum) => build({ ...keywords, maximum }),
  });
  return build;
};

const buildNumber = numeric(Number.isFinite);

export const number = () => buildNumber({ type: "number" });

const buildInteger = numeric(Number.isInteger);

export const integer = () => buildInteger({ type: "integer" });

export const boolean = () =>
  createSchema<boolean>({
    jsonSchema: { type: "boolean" } satisfies Keywords,
    isOptional: false,
    validate: (input) => (typeof input === "boolean" ? { value: input } : failure("type")),
  });

export const enumeration = <const Values extends NonNullable<Keywords["enum"]>>(values: Values) =>
  createSchema<Values[number]>({
    jsonSchema: { enum: values } satisfies Keywords,
    isOptional: false,
    validate: (input) => {
      const found = values.find((value) => value === input);
      return found === undefined ? failure("enum") : { value: found };
    },
  });

export const unknown = () =>
  createSchema<unknown>({
    jsonSchema: {},
    isOptional: true,
    validate: (input) => ({ value: input }),
  });

export const custom = <T>({
  jsonSchema,
  is,
}: {
  jsonSchema: JsonSchema;
  is: (input: unknown) => input is T;
}) =>
  createSchema<T>({
    jsonSchema,
    isOptional: is(undefined),
    validate: (input) => (is(input) ? { value: input } : failure("type")),
  });

export type KArray<Output, Input> = KSchema<Output[], Input[]> & {
  min(minItems: number): KArray<Output, Input>;
  max(maxItems: number): KArray<Output, Input>;
};

// ts-pro-exception: an array's methods return arrays, and inference cannot resolve a type that refers to itself
const buildArray = <Output, Input>({
  items,
  keywords,
}: {
  items: KSchema<Output, Input>;
  keywords: Pick<Keywords, "minItems" | "maxItems">;
}): KArray<Output, Input> => ({
  ...createSchema<Output[], Input[]>({
    jsonSchema: { type: "array", items: items.jsonSchema, ...keywords } satisfies Keywords,
    isOptional: false,
    validate: (input) => {
      if (!Array.isArray(input)) return failure("type");
      const issues = brokenRules([
        ["minItems", input.length < (keywords.minItems ?? 0)],
        ["maxItems", input.length > (keywords.maxItems ?? Infinity)],
      ]);
      // Array.from, not map: map would skip the holes of a sparse array.
      const children = Array.from(
        input,
        (item: unknown, index) => [index, items.validate(item)] satisfies [number, unknown],
      );
      return chain({
        from: validateChildren<Output>(children),
        to: ({ issues: childIssues, entries }) =>
          settle({ issues: [...issues, ...childIssues], value: entries.map(([, value]) => value) }),
      });
    },
  }),
  min: (minItems) => buildArray({ items, keywords: { ...keywords, minItems } }),
  max: (maxItems) => buildArray({ items, keywords: { ...keywords, maxItems } }),
});

export const array = <Output, Input>(items: KSchema<Output, Input>) =>
  buildArray({ items, keywords: {} });

export type TupleOutput<Members extends readonly AnySchema[]> = {
  -readonly [Index in keyof Members]: KOutput<Members[Index]>;
};

export type TupleInput<Members extends readonly AnySchema[]> = {
  -readonly [Index in keyof Members]: KInput<Members[Index]>;
};

export const tuple = <const Members extends readonly AnySchema[]>(members: Members) =>
  createSchema<TupleOutput<Members>, TupleInput<Members>>({
    jsonSchema: {
      type: "array",
      prefixItems: members.map((member) => member.jsonSchema),
      items: false,
      minItems: members.length,
    } satisfies Keywords,
    isOptional: false,
    validate: (input) => {
      if (!Array.isArray(input)) return failure("type");
      const extra = Array.from(input.keys()).slice(members.length);
      const issues = [
        ...brokenRules([["minItems", input.length < members.length]]),
        ...extra.map((index) => ({ path: [index], keyword: "items" }) satisfies Issue),
      ];
      const present = members.slice(0, input.length);
      return chain({
        from: validateChildren<unknown>(
          present.map((member, index) => [index, member.validate(input[index])]),
        ),
        to: ({ issues: childIssues, entries }) =>
          settle({
            issues: [...issues, ...childIssues],
            // One value per member, each validated by that member.
            value: entries.map(([, value]) => value) as TupleOutput<Members>,
          }),
      });
    },
  });

export const record = <Output, Input>(values: KSchema<Output, Input>) =>
  createSchema<Record<string, Output>, Record<string, Input>>({
    jsonSchema: { type: "object", additionalProperties: values.jsonSchema } satisfies Keywords,
    isOptional: false,
    validate: (input) => {
      if (!isRecord(input)) return failure("type");
      const children = Object.entries(input).map(
        ([key, value]) => [key, values.validate(value)] satisfies [string, unknown],
      );
      return chain({
        from: validateChildren<Output>(children),
        to: ({ issues, entries }) => settle({ issues, value: Object.fromEntries(entries) }),
      });
    },
  });

export type Shape = Record<string, AnySchema>;

type OptionalKeys<T> = { [Key in keyof T]: undefined extends T[Key] ? Key : never }[keyof T];

// A key whose value may be undefined may also be left out.
type WithOptionalKeys<T> = {
  [Key in Exclude<keyof T, OptionalKeys<T>>]: T[Key];
} & {
  [Key in OptionalKeys<T>]?: T[Key];
} extends infer Flat
  ? { [Key in keyof Flat]: Flat[Key] }
  : never;

export type ObjectOutput<S extends Shape> = WithOptionalKeys<{
  [Key in keyof S]: KOutput<S[Key]>;
}>;

export type ObjectInput<S extends Shape> = WithOptionalKeys<{ [Key in keyof S]: KInput<S[Key]> }>;

export type PartialShape<S extends Shape> = {
  [Key in keyof S]: KSchema<KOutput<S[Key]> | undefined, KInput<S[Key]> | undefined>;
};

export type KObject<S extends Shape> = KSchema<ObjectOutput<S>, ObjectInput<S>> & {
  shape: S;
  pick<Key extends keyof S>(keys: readonly Key[]): KObject<Pick<S, Key>>;
  omit<Key extends keyof S>(keys: readonly Key[]): KObject<Omit<S, Key>>;
  extend<Extension extends Shape>(shape: Extension): KObject<Omit<S, keyof Extension> & Extension>;
  partial(): KObject<PartialShape<S>>;
};

type UnknownKeys = {
  keywords: Pick<Keywords, "additionalProperties">;
  findIssues: (unknownKeys: string[]) => Issue[];
};

const validateKey = ({
  input,
  key,
  schema,
}: {
  input: Record<string, unknown>;
  key: string;
  schema: AnySchema;
}) => {
  // Own keys only: an inherited member such as `constructor` is not part of the data.
  const value = Object.hasOwn(input, key) ? input[key] : undefined;
  return value === undefined && !schema.isOptional ? failure("required") : schema.validate(value);
};

const objectDefinition = <S extends Shape>({
  shape,
  unknownKeys,
}: {
  shape: S;
  unknownKeys: UnknownKeys;
}) => {
  const entries = Object.entries(shape);
  const properties = entries.map(([key, schema]) => [key, schema.jsonSchema]);
  return {
    jsonSchema: {
      type: "object",
      properties: Object.fromEntries(properties),
      required: entries.filter(([, schema]) => !schema.isOptional).map(([key]) => key),
      ...unknownKeys.keywords,
    } satisfies Keywords,
    isOptional: false,
    validate: (input: unknown) => {
      if (!isRecord(input)) return failure("type");
      const unlisted = Object.keys(input).filter((key) => !Object.hasOwn(shape, key));
      const children = entries.map(
        ([key, schema]) => [key, validateKey({ input, key, schema })] satisfies [string, unknown],
      );
      return chain({
        from: validateChildren<unknown>(children),
        to: ({ issues, entries: parsed }) =>
          settle({
            issues: [...unknownKeys.findIssues(unlisted), ...issues],
            // The entries were validated key by key against the shape just above.
            value: Object.fromEntries(
              parsed.filter(([, value]) => value !== undefined),
            ) as ObjectOutput<S>,
          }),
      });
    },
  };
};

// pick, omit, extend and partial keep the strictness of the object they derive from.
const objectBuilder = (unknownKeys: UnknownKeys) => {
  // ts-pro-exception: an object's methods return objects, and inference cannot resolve a type that refers to itself
  const build = <S extends Shape>(shape: S): KObject<S> => {
    const entries = Object.entries(shape);
    const isListed = ({ key, keys }: { key: string; keys: readonly PropertyKey[] }) =>
      keys.some((name) => name === key);
    return {
      ...createSchema<ObjectOutput<S>, ObjectInput<S>>(objectDefinition({ shape, unknownKeys })),
      shape,
      // The casts say which keys of the shape each filter or map kept.
      pick: <Key extends keyof S>(keys: readonly Key[]) =>
        build(
          Object.fromEntries(entries.filter(([key]) => isListed({ key, keys }))) as Pick<S, Key>,
        ),
      omit: <Key extends keyof S>(keys: readonly Key[]) =>
        build(
          Object.fromEntries(entries.filter(([key]) => !isListed({ key, keys }))) as Omit<S, Key>,
        ),
      // A key of the extension replaces the same key of the original, which `S & Extension` would not say.
      extend: <Extension extends Shape>(extension: Extension) =>
        build({ ...shape, ...extension } as Omit<S, keyof Extension> & Extension),
      partial: () =>
        build(
          Object.fromEntries(
            entries.map(([key, schema]) => [key, schema.optional()]),
          ) as PartialShape<S>,
        ),
    };
  };
  return build;
};

export const object = objectBuilder({
  keywords: { additionalProperties: false },
  findIssues: (unknownKeys) =>
    unknownKeys.map((key) => ({ path: [key], keyword: "additionalProperties" })),
});

export const looseObject = objectBuilder({ keywords: {}, findIssues: () => [] });

// A member that refused the value's very type was never a candidate.
const isCandidate = (issues: Issue[]) =>
  !issues.some(({ path, keyword }) => path.length === 0 && keyword === "type");

// The closest member is the candidate with the fewest issues; the first one wins a tie.
const closestIssues = (failures: Issue[][]) =>
  failures.filter(isCandidate).toSorted((left, right) => left.length - right.length)[0] ?? [];

// ts-pro-exception: tries the members in turn by calling itself, which inference cannot resolve
const tryMembers = ({
  members,
  input,
  failures,
}: {
  members: readonly AnySchema[];
  input: unknown;
  failures: Issue[][];
}): MaybePromise<Outcome<unknown>> => {
  const [member, ...rest] = members;
  if (member === undefined) {
    return { issues: [...failure("anyOf").issues, ...closestIssues(failures)] };
  }
  return chain({
    from: member.validate(input),
    to: (outcome) =>
      "issues" in outcome
        ? tryMembers({ members: rest, input, failures: [...failures, outcome.issues] })
        : outcome,
  });
};

export const union = <const Members extends readonly AnySchema[]>(members: Members) =>
  createSchema<KOutput<Members[number]>, KInput<Members[number]>>({
    jsonSchema: { anyOf: members.map((member) => member.jsonSchema) } satisfies Keywords,
    isOptional: members.some((member) => member.isOptional),
    validate: (input) =>
      // Each member's outcome carries that member's output type; the union of them is the output.
      tryMembers({ members, input, failures: [] }) as MaybePromise<
        Outcome<KOutput<Members[number]>>
      >,
  });

// A schema that contains itself. TypeScript cannot infer such a type, so it is given: recursive<Category>(...).
export const recursive = <Output>({
  name,
  build,
}: {
  name: string;
  build: (self: KSchema<Output>) => KSchema<Output>;
}) => {
  const self = createSchema<Output>({
    jsonSchema: { $ref: `#${name}` },
    isOptional: false,
    validate: (input) => built.validate(input),
  });
  const built = build(self);
  return createSchema<Output>({
    jsonSchema: { $anchor: name, ...built.jsonSchema },
    isOptional: built.isOptional,
    validate: built.validate,
  });
};

export const parseJson = (text: string) => {
  try {
    const value: unknown = JSON.parse(text);
    return { value };
  } catch {
    return failure("contentMediaType");
  }
};

// The result is the schema and, called directly, its parse: it takes the value or its JSON text.
const acceptJson = <Output, Input>(schema: KSchema<Output, Input>) => {
  const accepting = createSchema<Output, Input | string>({
    jsonSchema: {
      anyOf: [
        schema.jsonSchema,
        { type: "string", contentMediaType: "application/json", contentSchema: schema.jsonSchema },
      ],
    } satisfies Keywords,
    isOptional: false,
    validate: (input) => {
      if (typeof input !== "string") return schema.validate(input);
      const parsed = parseJson(input);
      return "issues" in parsed ? parsed : schema.validate(parsed.value);
    },
  });
  return Object.assign((input: Input | string) => accepting.parse(input), accepting);
};

export const fromJson = {
  object: <S extends Shape>(shape: S) => acceptJson(object(shape)),
  looseObject: <S extends Shape>(shape: S) => acceptJson(looseObject(shape)),
  array: <Output, Input>(items: KSchema<Output, Input>) => acceptJson(array(items)),
  record: <Output, Input>(values: KSchema<Output, Input>) => acceptJson(record(values)),
};
