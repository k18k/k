const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const EMAIL =
  /^(?!\.)(?!.*\.\.)[A-Za-z0-9_'+\-.]*[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The round trip rejects dates the calendar does not have, such as 30 February.
const isDate = (text: string) => {
  const time = Date.parse(`${text}T00:00:00Z`);
  return DATE.test(text) && !Number.isNaN(time) && new Date(time).toISOString().startsWith(text);
};

const formats = {
  date: isDate,
  "date-time": (text: string) => {
    const date = DATE_TIME.exec(text)?.[1];
    return date !== undefined && isDate(date) && !Number.isNaN(Date.parse(text));
  },
  email: (text: string) => EMAIL.test(text),
  uri: (text: string) => URL.canParse(text),
  uuid: (text: string) => UUID.test(text),
};

type JsonSchema = { readonly [keyword: string]: unknown };

type Keywords = {
  type?: "string" | "number" | "integer" | "boolean" | "array" | "object";
  enum?: readonly (string | number | boolean | null)[];
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: keyof typeof formats;
  minimum?: number;
  maximum?: number;
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: false | JsonSchema;
  anyOf?: JsonSchema[];
  contentMediaType?: "application/json";
  contentSchema?: JsonSchema;
};

type Key = string | number;

type Issue = {
  path: Key[];
  keyword: Exclude<keyof Keywords, "items" | "properties" | "contentSchema">;
};

type Outcome<T> = { issues: Issue[] } | { value: T };

export class KError extends Error {
  code = "k.invalid_input" as const;
  issues;

  constructor({ issues }: { issues: Issue[] }) {
    super(issues.map(({ path, keyword }) => `${path.join(".")}: ${keyword}`).join(", "));
    this.name = "KError";
    this.issues = issues;
  }
}

export type KSchema<Output, Input = Output> = {
  jsonSchema: JsonSchema;
  validate: (input: unknown) => Outcome<Output>;
  parse: (input: unknown) => Output;
  safeParse: (
    input: unknown,
  ) => { success: true; data: Output } | { success: false; error: KError };
  "~standard": {
    version: 1;
    vendor: "k";
    validate: (
      input: unknown,
    ) => { value: Output } | { issues: { path: Key[]; message: string }[] };
    types: { input: Input; output: Output } | undefined;
  };
  optional(): KSchema<Output | undefined, Input | undefined>;
  nullable(): KSchema<Output | null, Input | null>;
  default(value: Output): KSchema<Output, Input | undefined>;
  transform<Result>(to: (value: Output) => Result): KSchema<Result, Input>;
  pipe<Next>(next: KSchema<Next, unknown>): KSchema<Next, Input>;
  brand<const Brand extends string>(
    brand: Brand,
  ): KSchema<Output & { readonly brand: Brand }, Input>;
};

type Definition<Output> = {
  jsonSchema: JsonSchema;
  validate: (input: unknown) => Outcome<Output>;
};

// ts-pro-exception: a schema's methods return schemas, and inference cannot resolve a type that refers to itself
const createSchema = <Output, Input = Output>({
  jsonSchema,
  validate,
}: Definition<Output>): KSchema<Output, Input> => ({
  jsonSchema,
  validate,
  parse: (input) => {
    const outcome = validate(input);
    if ("issues" in outcome) throw new KError(outcome);
    return outcome.value;
  },
  safeParse: (input) => {
    const outcome = validate(input);
    return "issues" in outcome
      ? { success: false, error: new KError(outcome) }
      : { success: true, data: outcome.value };
  },
  // Standard Schema (https://standardschema.dev), so that libraries built on it accept a k schema.
  "~standard": {
    version: 1,
    vendor: "k",
    validate: (input) => {
      const outcome = validate(input);
      if (!("issues" in outcome)) return outcome;
      return { issues: outcome.issues.map(({ path, keyword }) => ({ path, message: keyword })) };
    },
    // Never set: it only carries the two types for inference.
    types: undefined,
  },
  optional: () =>
    createSchema<Output | undefined, Input | undefined>({
      jsonSchema,
      validate: (input) => (input === undefined ? { value: undefined } : validate(input)),
    }),
  nullable: () =>
    createSchema<Output | null, Input | null>({
      jsonSchema: { anyOf: [jsonSchema, { enum: [null] }] } satisfies Keywords,
      validate: (input) => (input === null ? { value: null } : validate(input)),
    }),
  default: (value) =>
    createSchema({
      jsonSchema: { ...jsonSchema, default: value },
      validate: (input) => (input === undefined ? { value } : validate(input)),
    }),
  transform: (to) =>
    createSchema({
      jsonSchema,
      validate: (input) => {
        const outcome = validate(input);
        return "issues" in outcome ? outcome : { value: to(outcome.value) };
      },
    }),
  pipe: (next) =>
    createSchema({
      jsonSchema,
      validate: (input) => {
        const outcome = validate(input);
        return "issues" in outcome ? outcome : next.validate(outcome.value);
      },
    }),
  // The brand exists only in the type: values of the same primitive can no longer be mixed up.
  brand: <const Brand extends string>() =>
    createSchema({
      jsonSchema,
      validate: (input) => validate(input) as Outcome<Output & { readonly brand: Brand }>,
    }),
});

type AnySchema = KSchema<unknown, unknown>;

export type KOutput<Schema extends AnySchema> = ReturnType<Schema["parse"]>;

export type KInput<Schema extends AnySchema> = NonNullable<Schema["~standard"]["types"]>["input"];

const failure = (keyword: Issue["keyword"]) => ({
  issues: [{ path: [], keyword } satisfies Issue],
});

const settle = <T>({ issues, value }: { issues: Issue[]; value: T }) =>
  issues.length > 0 ? { issues } : { value };

const brokenRules = (rules: [Issue["keyword"], boolean][]) =>
  rules
    .filter(([, isBroken]) => isBroken)
    .map(([keyword]) => ({ path: [], keyword }) satisfies Issue);

const collectChildren = <T>(children: [Key, Outcome<T>][]) => ({
  issues: children.flatMap(([key, outcome]) =>
    "issues" in outcome
      ? outcome.issues.map((issue) => ({ ...issue, path: [key, ...issue.path] }))
      : [],
  ),
  entries: children.flatMap(([key, outcome]) =>
    "issues" in outcome ? [] : [[key, outcome.value] satisfies [Key, T]],
  ),
});

type StringKeywords = Pick<Keywords, "minLength" | "maxLength" | "pattern" | "format">;

type KString = KSchema<string> & {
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

const string = () => buildString({});

type NumberKeywords = Pick<Keywords, "type" | "minimum" | "maximum">;

type KNumber = KSchema<number> & {
  min(minimum: number): KNumber;
  max(maximum: number): KNumber;
};

const numeric = (isType: (input: unknown) => boolean) => {
  // ts-pro-exception: a number's methods return numbers, and inference cannot resolve a type that refers to itself
  const build = (keywords: NumberKeywords): KNumber => ({
    ...createSchema<number>({
      jsonSchema: keywords,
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

const number = () => buildNumber({ type: "number" });

const buildInteger = numeric(Number.isInteger);

const integer = () => buildInteger({ type: "integer" });

const boolean = () =>
  createSchema<boolean>({
    jsonSchema: { type: "boolean" } satisfies Keywords,
    validate: (input) => (typeof input === "boolean" ? { value: input } : failure("type")),
  });

const enumeration = <const Values extends NonNullable<Keywords["enum"]>>(values: Values) =>
  createSchema<Values[number]>({
    jsonSchema: { enum: values } satisfies Keywords,
    validate: (input) => {
      const found = values.find((value) => value === input);
      return found === undefined ? failure("enum") : { value: found };
    },
  });

const unknown = () =>
  createSchema<unknown>({ jsonSchema: {}, validate: (input) => ({ value: input }) });

const custom = <T>({
  jsonSchema,
  is,
}: {
  jsonSchema: JsonSchema;
  is: (input: unknown) => input is T;
}) =>
  createSchema<T>({
    jsonSchema,
    validate: (input) => (is(input) ? { value: input } : failure("type")),
  });

type KArray<Output, Input> = KSchema<Output[], Input[]> & {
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
    validate: (input) => {
      if (!Array.isArray(input)) return failure("type");
      // Array.from, not map: map would skip the holes of a sparse array.
      const children = collectChildren(
        Array.from(input, (item: unknown, index) => [index, items.validate(item)]),
      );
      const issues = brokenRules([
        ["minItems", input.length < (keywords.minItems ?? 0)],
        ["maxItems", input.length > (keywords.maxItems ?? Infinity)],
      ]);
      return settle({
        issues: [...issues, ...children.issues],
        value: children.entries.map(([, value]) => value),
      });
    },
  }),
  min: (minItems) => buildArray({ items, keywords: { ...keywords, minItems } }),
  max: (maxItems) => buildArray({ items, keywords: { ...keywords, maxItems } }),
});

const array = <Output, Input>(items: KSchema<Output, Input>) => buildArray({ items, keywords: {} });

const isRecord = (input: unknown): input is Record<string, unknown> =>
  typeof input === "object" && input !== null && !Array.isArray(input);

const record = <Output, Input>(values: KSchema<Output, Input>) =>
  createSchema<Record<string, Output>, Record<string, Input>>({
    jsonSchema: { type: "object", additionalProperties: values.jsonSchema } satisfies Keywords,
    validate: (input) => {
      if (!isRecord(input)) return failure("type");
      const children = collectChildren(
        Object.entries(input).map(([key, value]) => [key, values.validate(value)]),
      );
      return settle({ issues: children.issues, value: Object.fromEntries(children.entries) });
    },
  });

type Shape = Record<string, AnySchema>;

type OptionalKeys<T> = { [Key in keyof T]: undefined extends T[Key] ? Key : never }[keyof T];

// A key whose value may be undefined may also be left out.
type WithOptionalKeys<T> = {
  [Key in Exclude<keyof T, OptionalKeys<T>>]: T[Key];
} & {
  [Key in OptionalKeys<T>]?: T[Key];
} extends infer Flat
  ? { [Key in keyof Flat]: Flat[Key] }
  : never;

type ObjectOutput<S extends Shape> = WithOptionalKeys<{ [Key in keyof S]: KOutput<S[Key]> }>;

type ObjectInput<S extends Shape> = WithOptionalKeys<{ [Key in keyof S]: KInput<S[Key]> }>;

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
  const outcome = schema.validate(value);
  return value === undefined && "issues" in outcome ? failure("required") : outcome;
};

type UnknownKeys = {
  keywords: Pick<Keywords, "additionalProperties">;
  findIssues: (unknownKeys: string[]) => Issue[];
};

type KObject<S extends Shape> = KSchema<ObjectOutput<S>, ObjectInput<S>> & {
  shape: S;
  pick<Key extends keyof S>(keys: readonly Key[]): KObject<Pick<S, Key>>;
  omit<Key extends keyof S>(keys: readonly Key[]): KObject<Omit<S, Key>>;
  extend<Extension extends Shape>(shape: Extension): KObject<Omit<S, keyof Extension> & Extension>;
};

const objectDefinition = <S extends Shape>({
  shape,
  unknownKeys,
}: {
  shape: S;
  unknownKeys: UnknownKeys;
}) => {
  const entries = Object.entries(shape);
  const required = entries.filter(([, schema]) => "issues" in schema.validate(undefined));
  const properties = entries.map(([key, schema]) => [key, schema.jsonSchema]);
  return {
    jsonSchema: {
      type: "object",
      properties: Object.fromEntries(properties),
      required: required.map(([key]) => key),
      ...unknownKeys.keywords,
    } satisfies Keywords,
    validate: (input: unknown) => {
      if (!isRecord(input)) return failure("type");
      const children = collectChildren<unknown>(
        entries.map(([key, schema]) => [key, validateKey({ input, key, schema })]),
      );
      const unlisted = Object.keys(input).filter((key) => !Object.hasOwn(shape, key));
      const present = children.entries.filter(([, value]) => value !== undefined);
      return settle({
        issues: [...unknownKeys.findIssues(unlisted), ...children.issues],
        // The entries were validated key by key against the shape just above.
        value: Object.fromEntries(present) as ObjectOutput<S>,
      });
    },
  };
};

// pick, omit and extend keep the strictness of the object they derive from.
const objectBuilder = (unknownKeys: UnknownKeys) => {
  // ts-pro-exception: an object's methods return objects, and inference cannot resolve a type that refers to itself
  const build = <S extends Shape>(shape: S): KObject<S> => {
    const entries = Object.entries(shape);
    return {
      ...createSchema<ObjectOutput<S>, ObjectInput<S>>(objectDefinition({ shape, unknownKeys })),
      shape,
      // The casts say which keys of the shape the filter kept.
      pick: <Key extends keyof S>(keys: readonly Key[]) =>
        build(
          Object.fromEntries(entries.filter(([key]) => keys.some((name) => name === key))) as Pick<
            S,
            Key
          >,
        ),
      omit: <Key extends keyof S>(keys: readonly Key[]) =>
        build(
          Object.fromEntries(entries.filter(([key]) => !keys.some((name) => name === key))) as Omit<
            S,
            Key
          >,
        ),
      // A key of the extension replaces the same key of the original, which `S & Extension` would not say.
      extend: <Extension extends Shape>(extension: Extension) =>
        build({ ...shape, ...extension } as Omit<S, keyof Extension> & Extension),
    };
  };
  return build;
};

const object = objectBuilder({
  keywords: { additionalProperties: false },
  findIssues: (unknownKeys) =>
    unknownKeys.map((key) => ({ path: [key], keyword: "additionalProperties" })),
});

const looseObject = objectBuilder({ keywords: {}, findIssues: () => [] });

const union = <const Members extends readonly AnySchema[]>(members: Members) =>
  createSchema<KOutput<Members[number]>, KInput<Members[number]>>({
    jsonSchema: { anyOf: members.map((member) => member.jsonSchema) } satisfies Keywords,
    validate: (input) => {
      const outcomes = members.values().map((member) => member.validate(input));
      const passed = outcomes.find((outcome) => !("issues" in outcome));
      // Each member's outcome carries that member's output type; the union of them is the output.
      return (passed ?? failure("anyOf")) as Outcome<KOutput<Members[number]>>;
    },
  });

const parseJson = (text: string) => {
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
    validate: (input) => {
      if (typeof input !== "string") return schema.validate(input);
      const parsed = parseJson(input);
      return "issues" in parsed ? parsed : schema.validate(parsed.value);
    },
  });
  return Object.assign((input: Input | string) => accepting.parse(input), accepting);
};

const fromJson = {
  object: <S extends Shape>(shape: S) => acceptJson(object(shape)),
  looseObject: <S extends Shape>(shape: S) => acceptJson(looseObject(shape)),
  array: <Output, Input>(items: KSchema<Output, Input>) => acceptJson(array(items)),
  record: <Output, Input>(values: KSchema<Output, Input>) => acceptJson(record(values)),
};

const kFunction = <S extends Shape>(shape: S) => {
  const schema = object(shape);
  return <Result>(fn: (input: ObjectOutput<S>) => Result) =>
    (input: ObjectInput<S>) =>
      fn(schema.parse(input));
};

// Async so that invalid input rejects the promise instead of throwing at the call.
const kAsyncFunction = <S extends Shape>(shape: S) => {
  const schema = object(shape);
  return <Result>(fn: (input: ObjectOutput<S>) => Promise<Result>) =>
    async (input: ObjectInput<S>) =>
      fn(schema.parse(input));
};

export const k = {
  s: {
    string,
    number,
    integer,
    boolean,
    enum: enumeration,
    unknown,
    custom,
    array,
    record,
    object,
    looseObject,
    union,
    fromJson,
  },
  f: kFunction,
  af: kAsyncFunction,
};
