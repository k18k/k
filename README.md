# k

A small schema validator that reads and writes JSON Schema, and functions that validate their own input, both when you compile and when you run.

- **Small.** 5.8 kB gzipped, zero dependencies.
- **JSON Schema both ways.** Every schema is also a plain JSON Schema object, and a JSON Schema document can be read back into a schema.
- **Declare once.** A function's input is written one time; its TypeScript type and its runtime check both come from that.
- **Standard Schema.** Every schema implements [Standard Schema](https://standardschema.dev), so frameworks built on it (oRPC, tRPC, Hono, TanStack Form and others) accept a k schema as is and type their handlers from it.

```ts
import { k } from "@k18k/k";

const createIngress = k.f({
  port: k.s.integer().min(1).max(65535),
  host: k.s.string().default("localhost"),
})(({ port, host }) => `${host}:${port}`);

createIngress({ port: 400 }); // "localhost:400"
createIngress({ port: "400" }); // compile error, and a KError at runtime
```

## Contents

- [Install](#install)
- [Schemas: `k.s`](#schemas-ks)
- [Functions: `k.f` and `k.af`](#functions-kf-and-kaf)
- [JSON Schema](#json-schema)
- [Errors](#errors)
- [Async validation](#async-validation)
- [Custom types](#custom-types)
- [Behaviour worth knowing](#behaviour-worth-knowing)
- [Development](#development)
- [Releasing](#releasing)
- [Licence](#licence)

## Install

k installs straight from its public GitHub repository, with no account, token or registry setup:

```sh
npm install "git+https://github.com/k18k/k.git#semver:^0.3.0" --allow-git=root
```

npm 12 and newer refuse git dependencies unless told otherwise, which is what `--allow-git=root` is for. To keep later installs working, put the setting in an `.npmrc` file next to your `package.json`:

```ini
allow-git=root
```

npm builds k while fetching it. It then reports that k's `prepare` script was blocked at install; that second run is not needed. To silence the report:

```sh
npm deny-scripts @k18k/k
```

k is an ES module. It runs on Node.js 22 or newer and in current browsers and bundlers. Its types need TypeScript 5.4 or newer.

## Schemas: `k.s`

A schema describes a value. It checks an unknown value against that description and hands it back typed. A schema is built from a builder and then narrowed with chained methods; every method returns a new schema.

```ts
import { k, type KOutput } from "@k18k/k";

const config = k.s.object({
  port: k.s.integer().min(1).max(65535),
  host: k.s.string().min(1),
  mode: k.s.enum(["http", "tcp"]),
  tags: k.s.array(k.s.string()).max(10).optional(),
});

type Config = KOutput<typeof config>;
// { port: number; host: string; mode: "http" | "tcp"; tags?: string[] }

const parsed = config.parse(JSON.parse(text)); // a Config, or throws a KError
```

### Values

| Builder            | Accepts                          | Its own methods                                   |
| ------------------ | -------------------------------- | ------------------------------------------------- |
| `k.s.string()`     | a string                         | `.min(n)`, `.max(n)`, `.pattern(p)`, `.format(f)` |
| `k.s.number()`     | a finite number                  | `.min(n)`, `.max(n)`                              |
| `k.s.integer()`    | a whole number                   | `.min(n)`, `.max(n)`                              |
| `k.s.boolean()`    | `true` or `false`                |                                                   |
| `k.s.enum(values)` | one of the listed values         |                                                   |
| `k.s.unknown()`    | anything                         |                                                   |
| `k.s.custom(...)`  | what your own type guard accepts | see [Custom types](#custom-types)                 |

- On a string, `min` and `max` bound its length in characters (Unicode code points), so `"😀"` has length 1.
- `pattern` takes a regular expression written as a string. It is not anchored: use `^` and `$` to match the whole string.
- On a number, `min` and `max` are inclusive bounds.
- `format` takes `"email"`, `"uri"`, `"uuid"`, `"date"` (`2024-02-29`) or `"date-time"` (`2024-02-29T10:00:00Z`; an offset such as `+02:00` is allowed).

`k.s.enum` takes strings, numbers, booleans and `null`. Its type is the union of the values, with no `as const` needed. A single fixed value is an enum of one: `k.s.enum(["update"])`.

### Containers

| Builder                      | Accepts                                                     | Its own methods                                   |
| ---------------------------- | ----------------------------------------------------------- | ------------------------------------------------- |
| `k.s.array(items)`           | an array whose every item matches `items`                   | `.min(n)`, `.max(n)`                              |
| `k.s.tuple([first, second])` | an array of exactly that length, one schema per position    |                                                   |
| `k.s.object(shape)`          | an object with exactly the keys of `shape`                  | `.pick`, `.omit`, `.extend`, `.partial`, `.shape` |
| `k.s.looseObject(shape)`     | an object with the keys of `shape`; other keys are dropped  | the same                                          |
| `k.s.record(values)`         | an object with any keys, whose every value matches `values` |                                                   |
| `k.s.union([first, second])` | what any member accepts; the first member that accepts wins |                                                   |

A key is optional when its schema is: end it with `.optional()` or `.default(value)`.

An object can be derived from another, so each fact about it is written once:

```ts
const user = k.s.object({
  id: k.s.string().format("uuid"),
  name: k.s.string().min(1),
  email: k.s.string().format("email"),
});

const newUser = user.omit(["id"]);
const userName = user.pick(["id", "name"]);
const admin = user.extend({ permissions: k.s.array(k.s.string()) });
const userPatch = user.omit(["id"]).partial(); // every key optional
```

A derived object stays strict or loose like the one it came from. In `extend`, a key that is named again replaces the original.

### Methods every schema has

| Method                  | What it does                                                          |
| ----------------------- | --------------------------------------------------------------------- |
| `.optional()`           | also accepts `undefined`                                              |
| `.nullable()`           | also accepts `null`                                                   |
| `.default(value)`       | replaces `undefined` with `value`                                     |
| `.transform(fn)`        | after validation, maps the value through `fn`                         |
| `.pipe(next)`           | after validation, validates the result with the schema `next`         |
| `.refine({ code, is })` | adds your own rule; a value `is` refuses is reported with your `code` |
| `.and(other)`           | must also match `other`; two objects are merged into one              |
| `.brand(name)`          | marks the output type with a brand; the value is unchanged            |

The order of a chain is the order things happen in, so constraints come before wrappers: `k.s.string().min(1).optional()`.

`transform` and `pipe` cover trimming, conversion and fallbacks:

```ts
// Trim, then validate what is left.
const name = k.s
  .string()
  .transform((text) => text.trim())
  .pipe(k.s.string().min(1).max(80));

// A number that arrives as text, such as an environment variable.
const port = k.s.string().transform(Number).pipe(k.s.integer().min(1));

// A fallback for invalid input.
const theme = k.s.union([
  k.s.enum(["light", "dark"]),
  k.s.unknown().transform(() => "light" as const),
]);
```

`refine` is for a rule no keyword expresses. It only runs on values the schema already accepted, and its code is what the issue reports:

```ts
const period = k.s
  .object({ from: k.s.string().format("date"), to: k.s.string().format("date") })
  .refine({ code: "period.ends_before_start", is: ({ from, to }) => from <= to });

period.safeParse({ from: "2024-05-02", to: "2024-05-01" });
// issues: [{ path: [], keyword: "refine", code: "period.ends_before_start" }]
```

A brand keeps values of the same primitive from being mixed up. The parsed value gets a type that only this schema produces, while callers still pass a plain value in:

```ts
const userId = k.s.string().format("uuid").brand("UserId");
type UserId = KOutput<typeof userId>; // string & { readonly brand: "UserId" }

const loadUser = k.f({ id: userId })(({ id }) => findUser(id)); // takes a string, hands on a UserId
```

### Recursive schemas

A schema that contains itself is built with `k.s.recursive`. TypeScript cannot infer a type that refers to itself, so you write the type and give it a name for the JSON Schema:

```ts
type Category = { name: string; children: Category[] };

const category = k.s.recursive<Category>({
  name: "category",
  build: (self) => k.s.object({ name: k.s.string(), children: k.s.array(self) }),
});
```

### JSON text: `k.s.fromJson`

`k.s.fromJson` builds a schema that takes a value or the JSON text of that value, for payloads that arrive either way: a queue message, a form field, a webhook body. The result is also a function, so you call it directly:

```ts
const payloadParser = k.s.fromJson.object({ id: k.s.string() });

payloadParser({ id: "abc" }); // { id: "abc" }
payloadParser('{"id":"def"}'); // { id: "def" }
payloadParser("{not json"); // throws a KError: contentMediaType
```

It exists for the containers: `k.s.fromJson.object`, `.looseObject`, `.array` and `.record`, each taking what the plain builder takes. Everything a schema has is there too (`payloadParser.safeParse`, `.jsonSchema`), and it can sit inside another schema, for a key that holds JSON text.

### What a schema gives you

| Member                         | What it is                                                                        |
| ------------------------------ | --------------------------------------------------------------------------------- |
| `schema.parse(input)`          | Returns the parsed value, or throws a `KError` listing every issue                |
| `schema.safeParse(input)`      | Returns `{ success: true, data }` or `{ success: false, error }`                  |
| `schema.parseAsync(input)`     | The same as `parse`, as a promise; see [Async validation](#async-validation)      |
| `schema.safeParseAsync(input)` | The same as `safeParse`, as a promise                                             |
| `schema.validate(input)`       | The same as plain data: `{ value }` or `{ issues }`                               |
| `schema.jsonSchema`            | The schema as a plain JSON Schema object                                          |
| `schema.isOptional`            | Whether the schema accepts `undefined`, which makes an object key optional        |
| `schema["~standard"]`          | The Standard Schema interface                                                     |
| `KOutput<typeof schema>`       | The type `parse` returns                                                          |
| `KInput<typeof schema>`        | The type `parse` accepts; it differs from the output under a default or transform |

Use `safeParse` when invalid input is an expected case and not an error:

```ts
const result = config.safeParse(input);
if (!result.success) return { status: 400, issues: result.error.issues };
result.data; // a Config
```

## Functions: `k.f` and `k.af`

`k.f(shape)(fn)` returns a function that takes one object. The object's type comes from `shape`, so wrong calls fail to compile, and every call is validated before `fn` runs, so wrong calls from untyped code, JSON or `any` fail too.

```ts
const resize = k.f({
  width: k.s.integer().min(1),
  height: k.s.integer().min(1),
  fit: k.s.enum(["cover", "contain"]).default("cover"),
})(({ width, height, fit }) => {
  // width: number, height: number, fit: "cover" | "contain"
});

resize({ width: 800, height: 600 });
resize({ width: 800 }); // compile error: height is missing
resize({ width: 0, height: 600 }); // compiles, throws a KError: width is below the minimum
```

`shape` is what you would pass to `k.s.object`. The caller passes the input type, `fn` receives the parsed output (defaults filled in, transforms applied), and the return type is whatever `fn` returns.

`k.af` is the same for functions that return a promise. Invalid input rejects the returned promise, so one `await` or `.catch()` handles validation errors and the function's own errors alike. With `k.f`, an async function would throw at the call, before any promise exists. `k.af` also accepts schemas with async rules, which `k.f` cannot.

```ts
const loadUser = k.af({ id: k.s.string().min(1) })(async ({ id }) => {
  return database.users.find(id);
});

await loadUser({ id: "" }); // rejects with a KError
```

## JSON Schema

### Writing

`schema.jsonSchema` is ready to serialise and hand to anything that speaks JSON Schema: OpenAPI documents, LLM tool definitions, form generators, other validators.

```ts
JSON.stringify(config.jsonSchema, null, 2);
```

```json
{
  "type": "object",
  "properties": {
    "port": { "type": "integer", "minimum": 1, "maximum": 65535 },
    "host": { "type": "string", "minLength": 1 },
    "mode": { "enum": ["http", "tcp"] },
    "tags": { "type": "array", "items": { "type": "string" }, "maxItems": 10 }
  },
  "required": ["port", "host", "mode"],
  "additionalProperties": false
}
```

The JSON Schema describes the input a schema accepts: a JSON value passes `parse` if and only if it is valid against `jsonSchema`. The tests check this on thousands of random schemas and values against an independent JSON Schema reader. Four things step outside that guarantee, because JSON Schema cannot express them or the test does not cover them: a `refine` rule, the second half of a `pipe`, the guard of a `custom` type, and `format`.

| k                          | JSON Schema                                                                |
| -------------------------- | -------------------------------------------------------------------------- |
| `.min`, `.max` on a string | `minLength`, `maxLength`                                                   |
| `.min`, `.max` on a number | `minimum`, `maximum`                                                       |
| `.min`, `.max` on an array | `minItems`, `maxItems`                                                     |
| `k.s.tuple`                | `prefixItems`, with `items: false` and `minItems`                          |
| `k.s.record`               | `additionalProperties`                                                     |
| `k.s.union`, `.nullable()` | `anyOf`                                                                    |
| `.and(other)`              | `allOf`                                                                    |
| `.default(value)`          | `default`                                                                  |
| `k.s.recursive`            | `$anchor` on the schema, `$ref` where it contains itself                   |
| `k.s.fromJson`             | `anyOf` of the value and a string with `contentMediaType`, `contentSchema` |

### Reading

`k.s.jsonSchema(document)` builds a schema from a JSON Schema document. Use it when the schema is data: fetched from a service, stored with a record, written by another tool.

```ts
const order = k.s.jsonSchema({
  type: "object",
  properties: {
    id: { type: "string", pattern: "^ord_" },
    lines: { type: "array", minItems: 1, items: { $ref: "#/$defs/line" } },
  },
  required: ["id", "lines"],
  $defs: { line: { type: "object", properties: { sku: { type: "string" } }, required: ["sku"] } },
});

order.safeParse({ id: "usr_1", lines: [] });
// issues: [{ path: ["id"], keyword: "pattern" }, { path: ["lines"], keyword: "minItems" }]
```

- It reads the keywords in the table above, plus `type`, `enum`, `const`, `pattern`, `format`, `properties`, `required`, `items`, `$defs`, and the annotations `$schema`, `$id`, `$comment`, `title`, `description` and `examples`.
- `$ref` may point inside the document: `#`, a pointer such as `#/$defs/line`, or an anchor such as `#line`.
- A document with any other keyword, or a reference that leads nowhere, is refused with a `KError` when the schema is defined, not half understood.
- The value is validated and returned unchanged, typed `unknown`, since the document is only known when the program runs. `default` is not applied.
- Of the formats, only the five k knows are enforced.

## Errors

`parse`, `k.f` and `k.af` fail with a `KError`. It carries a `code` and every issue found, not only the first.

```ts
import { KError } from "@k18k/k";

try {
  config.parse({ port: 0, host: "localhost", mode: "udp", debug: true });
} catch (error) {
  if (error instanceof KError) {
    error.code; // "k.invalid_input"
    error.issues;
    // [
    //   { path: ["debug"], keyword: "additionalProperties" },
    //   { path: ["port"], keyword: "minimum" },
    //   { path: ["mode"], keyword: "enum" },
    // ]
    error.message; // "debug: additionalProperties, port: minimum, mode: enum"
  }
}
```

An issue is where the value sits and which JSON Schema keyword it failed. `path` holds object keys and array indexes, so `["tags", 1]` is the second tag; an empty path is the top-level value.

| Keyword                | Meaning                                                             |
| ---------------------- | ------------------------------------------------------------------- |
| `type`                 | The value is not of the schema's type, or a custom guard refused it |
| `enum`                 | The value is not one of the listed values                           |
| `required`             | A required key is missing                                           |
| `additionalProperties` | The object has a key the shape does not list                        |
| `anyOf`                | No member of the union accepts the value                            |
| `minLength`            | The string is too short                                             |
| `maxLength`            | The string is too long                                              |
| `pattern`              | The string does not match the pattern                               |
| `format`               | The string is not in the named format                               |
| `minimum`              | The number is too small                                             |
| `maximum`              | The number is too large                                             |
| `minItems`             | The array or tuple is too short                                     |
| `maxItems`             | The array is too long                                               |
| `items`                | The tuple has an item past its last position                        |
| `contentMediaType`     | The text given to a `fromJson` schema is not JSON                   |
| `refine`               | A `refine` rule refused the value; the issue also has its `code`    |

Issues hold codes, not sentences, so you can map them to messages in any language.

A failed union reports `anyOf`, followed by the issues of the member that came closest: the one with the fewest issues among those that accepted the value's type.

```ts
const entry = k.s.union([
  k.s.object({ kind: k.s.enum(["range"]), from: k.s.string(), to: k.s.string() }),
  k.s.object({ kind: k.s.enum(["amount"]), minutes: k.s.integer().min(1) }),
]);

entry.safeParse({ kind: "amount", minutes: 0 });
// issues: [{ path: [], keyword: "anyOf" }, { path: ["minutes"], keyword: "minimum" }]
```

`KError` has two other codes, both for mistakes in the program and not in the input:

| Code                     | Meaning                                                              |
| ------------------------ | -------------------------------------------------------------------- |
| `k.async_schema`         | `parse` or `safeParse` met an async rule; use `parseAsync`           |
| `k.unresolved_reference` | A document given to `k.s.jsonSchema` has a `$ref` that leads nowhere |

## Async validation

The function given to `refine` or `transform` may be async, for a rule that needs a lookup:

```ts
const freeName = k.s
  .string()
  .min(2)
  .refine({ code: "user.name_taken", is: async (name) => !(await users.exists(name)) });

await freeName.parseAsync("kim"); // "kim"
await freeName.safeParseAsync("admin"); // issues: [{ path: [], keyword: "refine", code: "user.name_taken" }]
```

- A schema with an async rule anywhere inside it is parsed with `parseAsync` or `safeParseAsync`. `parse` throws a `KError` with the code `k.async_schema` when it meets the async rule.
- `parseAsync` works on every schema, so it is the safe choice when you do not know.
- Sync rules still run first: input they refuse never reaches the async rule.
- Async rules in one object or array run at the same time, not one after another.
- `k.af` uses `parseAsync`.

## Custom types

`k.s.custom` turns your own type guard into a schema. You say what it accepts and how to describe it in JSON Schema; k gives it `parse`, typing and a place in objects, arrays, unions and `k.f`.

```ts
const date = k.s.custom({
  jsonSchema: {},
  is: (input): input is Date => input instanceof Date && !Number.isNaN(input.getTime()),
});

const schedule = k.f({ at: date })(({ at }) => at.toISOString());
```

`k.s.custom` covers anything k has no builder for: a `Date`, a file, a class instance. `jsonSchema` may hold any JSON Schema keywords; use `{}` when the value has no JSON form. A failed guard is reported with the keyword `type`. To add a rule or a brand to an existing schema, `.refine` and `.brand` are shorter.

## Behaviour worth knowing

- **Objects are strict.** With `k.s.object`, a key that the shape does not list is an issue; it is not silently dropped. Use `k.s.looseObject` for data you do not control, such as another service's response.
- **`undefined` means absent.** A key set to `undefined` is treated as missing, and a key whose parsed value is `undefined` is left out of the output.
- **`null` is not `undefined`.** An optional key set to `null` is an issue; use `.nullable()` to allow it.
- **`number` rejects `NaN` and `Infinity`**, because JSON cannot represent them.
- **`parse` returns a copy** of objects and arrays, so later changes to the input do not reach the parsed value.
- **Nothing is converted unless you say so.** `"400"` is not a number and `1` is not `true`; conversions are written with `transform`.
- **Only an object's own keys count.** Inherited members such as `toString` are never read as data, and a `__proto__` key in JSON is treated as an ordinary unknown key.
- **`and` of two strict objects refuses each other's keys**, exactly as their JSON Schema does. Combine loose objects with `and`, or use `extend`.
- **A union is tried in order.** The first member that accepts wins, so put the more specific member first.

## Development

Development needs Node.js 26 or newer, which runs the TypeScript source and tests directly.

```sh
npm install      # also builds dist/
npm run build    # the ES module and its type declarations, into dist/
npm run check    # type-check the source and the tests
npm test         # builds, type-checks, then runs the tests with coverage
npm run lint
npm run fmt
```

| Source file                              | What it holds                                                      |
| ---------------------------------------- | ------------------------------------------------------------------ |
| [src/core.ts](src/core.ts)               | The schema type, the methods every schema has, issues and `KError` |
| [src/builders.ts](src/builders.ts)       | Every builder under `k.s`                                          |
| [src/json-schema.ts](src/json-schema.ts) | `k.s.jsonSchema`, the reader of JSON Schema documents              |
| [src/function.ts](src/function.ts)       | `k.f` and `k.af`                                                   |
| [src/k.ts](src/k.ts)                     | The entry point                                                    |

The build is [tsdown](https://tsdown.dev), configured in [tsdown.config.ts](tsdown.config.ts). It also writes the `exports` field of `package.json`, so do not edit that by hand.

The tests are in [test/](test/):

| File                       | What it covers                                                                                |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| `builders.test.ts`         | Every builder against tables of valid and invalid values, and the edge cases of objects       |
| `modifiers.test.ts`        | The methods every schema has, unions, custom types and `fromJson`                             |
| `advanced.test.ts`         | Tuples, `and`, recursion, `partial`, `refine` and async validation                            |
| `read-json-schema.test.ts` | Reading JSON Schema documents                                                                 |
| `function.test.ts`         | `k.f` and `k.af`                                                                              |
| `error.test.ts`            | `KError`, `safeParse` and `validate`                                                          |
| `types.test.ts`            | The inferred types; a wrong type there fails `npm run check`, not the test run                |
| `json-schema.test.ts`      | Random schemas and values: k, an independent JSON Schema reader and k's own reader must agree |
| `interop.test.ts`          | Standard Schema, and the built package in `dist/`                                             |

## Releasing

A release is a version tag; installs pick the newest tag that matches their range.

```sh
npm version minor   # sets the version, commits and tags it
git push --follow-tags
```

## Licence

Public domain, under the [Unlicense](LICENSE).
