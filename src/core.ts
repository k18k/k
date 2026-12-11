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

export const formats = {
  date: isDate,
  "date-time": (text: string) => {
    const date = DATE_TIME.exec(text)?.[1];
    return date !== undefined && isDate(date) && !Number.isNaN(Date.parse(text));
  },
  email: (text: string) => EMAIL.test(text),
  uri: (text: string) => URL.canParse(text),
  uuid: (text: string) => UUID.test(text),
};

export type JsonSchema = { readonly [keyword: string]: unknown };

export type Keywords = {
  type?: "string" | "number" | "integer" | "boolean" | "array" | "object";
  enum?: readonly (string | number | boolean | null)[];
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: keyof typeof formats;
  minimum?: number;
  maximum?: number;
  items?: false | JsonSchema;
  prefixItems?: JsonSchema[];
  minItems?: number;
  maxItems?: number;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: false | JsonSchema;
  anyOf?: JsonSchema[];
  allOf?: JsonSchema[];
  contentMediaType?: "application/json";
  contentSchema?: JsonSchema;
};

export type Key = string | number;

type Keyword = Exclude<keyof Keywords, "properties" | "prefixItems" | "allOf" | "contentSchema">;

// `refine` is the one keyword that is not JSON Schema: a refinement raised the issue and gave it a code.
export type Issue = { path: Key[]; keyword: Keyword | "refine"; code?: string };

export type Outcome<T> = { issues: Issue[] } | { value: T };

export type MaybePromise<T> = T | Promise<T>;

const ERROR_CODES = ["k.invalid_input", "k.async_schema", "k.unresolved_reference"] as const;

export class KError extends Error {
  code;
  issues;

  constructor({ code, issues }: { code: (typeof ERROR_CODES)[number]; issues: Issue[] }) {
    const places = issues.map((issue) => `${issue.path.join(".")}: ${issue.code ?? issue.keyword}`);
    super(code === "k.invalid_input" ? places.join(", ") : [code, ...places].join(" "));
    this.name = "KError";
    this.code = code;
    this.issues = issues;
  }
}

// Runs `to` now when `from` is a value, and later when it is a promise, so that one
// implementation serves both sync and async schemas.
export const chain = <T, Result>({
  from,
  to,
}: {
  from: MaybePromise<T>;
  to: (value: T) => MaybePromise<Result>;
}) => (from instanceof Promise ? from.then(to) : to(from));

export const settleAll = <T>(values: MaybePromise<T>[]) =>
  values.every((value): value is T => !(value instanceof Promise)) ? values : Promise.all(values);

export const failure = (keyword: Issue["keyword"]) => ({
  issues: [{ path: [], keyword } satisfies Issue],
});

export const settle = <T>({ issues, value }: { issues: Issue[]; value: T }) =>
  issues.length > 0 ? { issues } : { value };

export const brokenRules = (rules: [Issue["keyword"], boolean][]) =>
  rules
    .filter(([, isBroken]) => isBroken)
    .map(([keyword]) => ({ path: [], keyword }) satisfies Issue);

export const under = ({ key, issues }: { key: Key; issues: Issue[] }) =>
  issues.map((issue) => ({ ...issue, path: [key, ...issue.path] }));

export const isRecord = (input: unknown): input is Record<string, unknown> =>
  typeof input === "object" && input !== null && !Array.isArray(input);

const collectChildren = <T>(children: [Key, Outcome<T>][]) => ({
  issues: children.flatMap(([key, outcome]) =>
    "issues" in outcome ? under({ key, issues: outcome.issues }) : [],
  ),
  entries: children.flatMap(([key, outcome]) =>
    "issues" in outcome ? [] : [[key, outcome.value] satisfies [Key, T]],
  ),
});

// Waits for every child, then gathers the issues under their keys and the values beside them.
export const validateChildren = <T>(children: [Key, MaybePromise<Outcome<T>>][]) => {
  const keyed = children.map(([key, outcome]) =>
    chain({ from: outcome, to: (settled) => [key, settled] satisfies [Key, Outcome<T>] }),
  );
  return chain({ from: settleAll(keyed), to: collectChildren });
};

type SafeResult<Output> = { success: true; data: Output } | { success: false; error: KError };

export type KSchema<Output, Input = Output> = {
  jsonSchema: JsonSchema;
  isOptional: boolean;
  validate: (input: unknown) => MaybePromise<Outcome<Output>>;
  parse: (input: unknown) => Output;
  safeParse: (input: unknown) => SafeResult<Output>;
  parseAsync: (input: unknown) => Promise<Output>;
  safeParseAsync: (input: unknown) => Promise<SafeResult<Output>>;
  "~standard": {
    version: 1;
    vendor: "k";
    validate: (
      input: unknown,
    ) => MaybePromise<{ value: Output } | { issues: { path: Key[]; message: string }[] }>;
    types: { input: Input; output: Output } | undefined;
  };
  optional(): KSchema<Output | undefined, Input | undefined>;
  nullable(): KSchema<Output | null, Input | null>;
  default(value: Output): KSchema<Output, Input | undefined>;
  transform<Result>(to: (value: Output) => Result): KSchema<Awaited<Result>, Input>;
  pipe<Next>(next: KSchema<Next, unknown>): KSchema<Next, Input>;
  refine(refinement: {
    code: string;
    is: (value: Output) => MaybePromise<boolean>;
  }): KSchema<Output, Input>;
  and<Other, OtherInput>(
    other: KSchema<Other, OtherInput>,
  ): KSchema<Output & Other, Input & OtherInput>;
  brand<const Brand extends string>(
    brand: Brand,
  ): KSchema<Output & { readonly brand: Brand }, Input>;
};

export type AnySchema = KSchema<unknown, unknown>;

export type KOutput<Schema extends AnySchema> = ReturnType<Schema["parse"]>;

export type KInput<Schema extends AnySchema> = NonNullable<Schema["~standard"]["types"]>["input"];

type Definition<Output> = Pick<KSchema<Output>, "jsonSchema" | "isOptional" | "validate">;

const toResult = <Output>(outcome: Outcome<Output>) =>
  "issues" in outcome
    ? ({
        success: false,
        error: new KError({ code: "k.invalid_input", issues: outcome.issues }),
      } satisfies SafeResult<Output>)
    : ({ success: true, data: outcome.value } satisfies SafeResult<Output>);

const unwrap = <Output>(result: SafeResult<Output>) => {
  if (!result.success) throw result.error;
  return result.data;
};

const assertSettled: <T>(outcome: MaybePromise<T>) => asserts outcome is T = (outcome) => {
  if (outcome instanceof Promise) throw new KError({ code: "k.async_schema", issues: [] });
};

// Two objects merge key by key; anything else passed both sides unchanged, so either one stands for it.
const mergeValues = ({ left, right }: { left: unknown; right: unknown }) =>
  isRecord(left) && isRecord(right) ? { ...left, ...right } : left;

// ts-pro-exception: a schema's methods return schemas, and inference cannot resolve a type that refers to itself
export const createSchema = <Output, Input = Output>({
  jsonSchema,
  isOptional,
  validate,
}: Definition<Output>): KSchema<Output, Input> => {
  const validateSync = (input: unknown) => {
    const outcome = validate(input);
    assertSettled(outcome);
    return outcome;
  };
  const then = <Next>(to: (value: Output) => MaybePromise<Outcome<Next>>) =>
    createSchema<Next, Input>({
      jsonSchema,
      isOptional,
      validate: (input) =>
        chain({
          from: validate(input),
          to: (outcome) => ("issues" in outcome ? outcome : to(outcome.value)),
        }),
    });
  return {
    jsonSchema,
    isOptional,
    validate,
    parse: (input) => unwrap(toResult(validateSync(input))),
    safeParse: (input) => toResult(validateSync(input)),
    parseAsync: async (input) => unwrap(toResult(await validate(input))),
    safeParseAsync: async (input) => toResult(await validate(input)),
    // Standard Schema (https://standardschema.dev), so that libraries built on it accept a k schema.
    "~standard": {
      version: 1,
      vendor: "k",
      validate: (input) =>
        chain({
          from: validate(input),
          to: (outcome) =>
            "issues" in outcome
              ? {
                  issues: outcome.issues.map((issue) => ({
                    path: issue.path,
                    message: issue.code ?? issue.keyword,
                  })),
                }
              : outcome,
        }),
      // Never set: it only carries the two types for inference.
      types: undefined,
    },
    optional: () =>
      createSchema<Output | undefined, Input | undefined>({
        jsonSchema,
        isOptional: true,
        validate: (input) => (input === undefined ? { value: undefined } : validate(input)),
      }),
    nullable: () =>
      createSchema<Output | null, Input | null>({
        jsonSchema: { anyOf: [jsonSchema, { enum: [null] }] } satisfies Keywords,
        isOptional,
        validate: (input) => (input === null ? { value: null } : validate(input)),
      }),
    default: (value) =>
      createSchema({
        jsonSchema: { ...jsonSchema, default: value },
        isOptional: true,
        validate: (input) => (input === undefined ? { value } : validate(input)),
      }),
    transform: <Result>(to: (value: Output) => Result) =>
      then((value) =>
        // chain waits when `to` returned a promise, which is what Awaited says.
        chain({ from: to(value), to: (result) => ({ value: result as Awaited<Result> }) }),
      ),
    pipe: (next) => then((value) => next.validate(value)),
    refine: ({ code, is }) =>
      then<Output>((value) =>
        chain({
          from: is(value),
          to: (isValid) =>
            isValid
              ? { value }
              : { issues: [{ path: [], keyword: "refine", code } satisfies Issue] },
        }),
      ),
    and: <Other, OtherInput>(other: KSchema<Other, OtherInput>) =>
      createSchema<Output & Other, Input & OtherInput>({
        jsonSchema: { allOf: [jsonSchema, other.jsonSchema] } satisfies Keywords,
        isOptional: isOptional && other.isOptional,
        validate: (input) =>
          chain({
            from: validateChildren<unknown>([
              ["left", validate(input)],
              ["right", other.validate(input)],
            ]),
            to: ({ issues, entries }) =>
              settle({
                // Both sides judged the same value, so their issues belong at its own path.
                issues: issues.map((issue) => ({ ...issue, path: issue.path.slice(1) })),
                // Each side validated its half of the merged value.
                value: mergeValues({ left: entries[0]?.[1], right: entries[1]?.[1] }) as Output &
                  Other,
              }),
          }),
      }),
    // The brand exists only in the type: values of the same primitive can no longer be mixed up.
    brand: <const Brand extends string>() =>
      then((value) => ({ value: value as Output & { readonly brand: Brand } })),
  };
};
