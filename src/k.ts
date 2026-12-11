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

const createSchema = <Output, Input = Output>({
  jsonSchema,
  validate,
}: {
  jsonSchema: JsonSchema;
  validate: (input: unknown) => Outcome<Output>;
}) => ({
  jsonSchema,
  validate,
  safeParse: (input: unknown) => {
    const outcome = validate(input);
    return "issues" in outcome
      ? { success: false as const, error: new KError(outcome) }
      : { success: true as const, data: outcome.value };
  },
  parse: (input: unknown) => {
    const outcome = validate(input);
    if ("issues" in outcome) throw new KError(outcome);
    return outcome.value;
  },
  // Standard Schema (https://standardschema.dev), so that libraries built on it accept a k schema.
  "~standard": {
    version: 1 as const,
    vendor: "k",
    validate: (input: unknown) => {
      const outcome = validate(input);
      if (!("issues" in outcome)) return outcome;
      return { issues: outcome.issues.map(({ path, keyword }) => ({ path, message: keyword })) };
    },
    // Never set: it only carries the two types for inference.
    types: undefined as { input: Input; output: Output } | undefined,
  },
});

export type KSchema<Output, Input = Output> = ReturnType<typeof createSchema<Output, Input>>;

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

const string = (options: Pick<Keywords, "minLength" | "maxLength" | "pattern" | "format"> = {}) => {
  const pattern = options.pattern === undefined ? undefined : new RegExp(options.pattern, "u");
  const isFormat = options.format === undefined ? undefined : formats[options.format];
  return createSchema<string>({
    jsonSchema: { type: "string", ...options } satisfies Keywords,
    validate: (input) => {
      if (typeof input !== "string") return failure("type");
      // JSON Schema counts code points, not UTF-16 units.
      const length = [...input].length;
      const issues = brokenRules([
        ["minLength", length < (options.minLength ?? 0)],
        ["maxLength", length > (options.maxLength ?? Infinity)],
        ["pattern", pattern !== undefined && !pattern.test(input)],
        ["format", isFormat !== undefined && !isFormat(input)],
      ]);
      return settle({ issues, value: input });
    },
  });
};

const numeric =
  ({ type, isType }: { type: "number" | "integer"; isType: (input: unknown) => boolean }) =>
  (options: Pick<Keywords, "minimum" | "maximum"> = {}) =>
    createSchema<number>({
      jsonSchema: { type, ...options } satisfies Keywords,
      validate: (input) => {
        if (typeof input !== "number" || !isType(input)) return failure("type");
        const issues = brokenRules([
          ["minimum", input < (options.minimum ?? -Infinity)],
          ["maximum", input > (options.maximum ?? Infinity)],
        ]);
        return settle({ issues, value: input });
      },
    });

const number = numeric({ type: "number", isType: Number.isFinite });

const integer = numeric({ type: "integer", isType: Number.isInteger });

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

type ArrayOptions<Output, Input> = { items: KSchema<Output, Input> } & Pick<
  Keywords,
  "minItems" | "maxItems"
>;

const array = <Output, Input>({ items, ...options }: ArrayOptions<Output, Input>) =>
  createSchema<Output[], Input[]>({
    jsonSchema: { type: "array", items: items.jsonSchema, ...options } satisfies Keywords,
    validate: (input) => {
      if (!Array.isArray(input)) return failure("type");
      // Array.from, not map: map would skip the holes of a sparse array.
      const children = collectChildren(
        Array.from(input, (item: unknown, index) => [index, items.validate(item)]),
      );
      const issues = brokenRules([
        ["minItems", input.length < (options.minItems ?? 0)],
        ["maxItems", input.length > (options.maxItems ?? Infinity)],
      ]);
      return settle({
        issues: [...issues, ...children.issues],
        value: children.entries.map(([, value]) => value),
      });
    },
  });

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

const objectBuilder =
  (unknownKeys: UnknownKeys) =>
  <S extends Shape>(shape: S) => {
    const entries = Object.entries(shape);
    const required = entries.filter(([, schema]) => "issues" in schema.validate(undefined));
    const properties = entries.map(([key, schema]) => [key, schema.jsonSchema]);
    const schema = createSchema<ObjectOutput<S>, ObjectInput<S>>({
      jsonSchema: {
        type: "object",
        properties: Object.fromEntries(properties),
        required: required.map(([key]) => key),
        ...unknownKeys.keywords,
      } satisfies Keywords,
      validate: (input) => {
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
    });
    return { ...schema, shape, unknownKeys };
  };

const object = objectBuilder({
  keywords: { additionalProperties: false },
  findIssues: (unknownKeys) =>
    unknownKeys.map((key) => ({ path: [key], keyword: "additionalProperties" })),
});

const looseObject = objectBuilder({ keywords: {}, findIssues: () => [] });

type ObjectSchema<S extends Shape> = { shape: S; unknownKeys: UnknownKeys };

// pick, omit and extend keep the strictness of the object they derive from.
const pick = <S extends Shape, Key extends keyof S>({
  schema,
  keys,
}: {
  schema: ObjectSchema<S>;
  keys: readonly Key[];
}) => {
  const kept = Object.entries(schema.shape).filter(([key]) => keys.some((name) => name === key));
  // Exactly the listed keys of the shape were kept.
  return objectBuilder(schema.unknownKeys)(Object.fromEntries(kept) as Pick<S, Key>);
};

const omit = <S extends Shape, Key extends keyof S>({
  schema,
  keys,
}: {
  schema: ObjectSchema<S>;
  keys: readonly Key[];
}) => {
  const kept = Object.entries(schema.shape).filter(([key]) => !keys.some((name) => name === key));
  // Exactly the listed keys of the shape were left out.
  return objectBuilder(schema.unknownKeys)(Object.fromEntries(kept) as Omit<S, Key>);
};

const extend = <S extends Shape, Extension extends Shape>({
  schema,
  shape,
}: {
  schema: ObjectSchema<S>;
  shape: Extension;
}) =>
  // A key of the extension replaces the same key of the original, which a plain `S & Extension` would not say.
  objectBuilder(schema.unknownKeys)({ ...schema.shape, ...shape } as Omit<S, keyof Extension> &
    Extension);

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

const nullable = <Schema extends AnySchema>(schema: Schema) => union([schema, enumeration([null])]);

const optional = <Output, Input>(schema: KSchema<Output, Input>) =>
  createSchema<Output | undefined, Input | undefined>({
    jsonSchema: schema.jsonSchema,
    validate: (input) => (input === undefined ? { value: undefined } : schema.validate(input)),
  });

const withDefault = <Output, Input>({
  schema,
  value,
}: {
  schema: KSchema<Output, Input>;
  value: NoInfer<Output>;
}) =>
  createSchema<Output, Input | undefined>({
    jsonSchema: { ...schema.jsonSchema, default: value },
    validate: (input) => (input === undefined ? { value } : schema.validate(input)),
  });

const transform = <Output, Input, Result>({
  schema,
  to,
}: {
  schema: KSchema<Output, Input>;
  to: (value: Output) => Result;
}) =>
  createSchema<Result, Input>({
    jsonSchema: schema.jsonSchema,
    validate: (input) => {
      const outcome = schema.validate(input);
      return "issues" in outcome ? outcome : { value: to(outcome.value) };
    },
  });

const pipe = <Output, Middle, Input>({
  from,
  to,
}: {
  from: KSchema<Middle, Input>;
  to: KSchema<Output, unknown>;
}) =>
  createSchema<Output, Input>({
    jsonSchema: from.jsonSchema,
    validate: (input) => {
      const outcome = from.validate(input);
      return "issues" in outcome ? outcome : to.validate(outcome.value);
    },
  });

// The brand exists only in the type: values of the same primitive can no longer be mixed up.
const brand = <Output, Input, const Brand extends string>(options: {
  schema: KSchema<Output, Input>;
  brand: Brand;
}) =>
  transform({
    schema: options.schema,
    to: (value) => value as Output & { readonly brand: Brand },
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
  array: <Output, Input>(options: ArrayOptions<Output, Input>) => acceptJson(array(options)),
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
    pick,
    omit,
    extend,
    union,
    nullable,
    optional,
    default: withDefault,
    transform,
    pipe,
    brand,
    fromJson,
  },
  f: kFunction,
  af: kAsyncFunction,
};
