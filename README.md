# k

A tiny schema validator that emits JSON Schema, and functions that validate their own input, both when you compile and when you run.

- **Small.** One source file, 2.8 kB gzipped, zero dependencies.
- **JSON Schema native.** Every schema is also a plain JSON Schema object, and its options are JSON Schema keywords.
- **Declare once.** A function's input is written one time; its TypeScript type and its runtime check both come from that.
- **Standard Schema.** Every schema implements [Standard Schema](https://standardschema.dev), so frameworks built on it (oRPC, tRPC, Hono, TanStack Form and others) accept a k schema as is and type their handlers from it.

```ts
import { k } from "@k18k/k";

const createIngress = k.f({
  port: k.s.integer({ minimum: 1, maximum: 65535 }),
  host: k.s.default({ schema: k.s.string(), value: "localhost" }),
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
- [Custom types](#custom-types)
- [Behaviour worth knowing](#behaviour-worth-knowing)
- [What k does not do](#what-k-does-not-do)
- [Development](#development)
- [Publishing](#publishing)
- [Licence](#licence)

## Install

k is published to GitHub Packages, not to the public npm registry. GitHub Packages asks for a token even to install a public package.

1. Create a GitHub personal access token (classic) with the `read:packages` scope.
2. Point the `@k18k` scope at GitHub Packages in an `.npmrc` file, next to your `package.json` or in your home folder:

   ```ini
   @k18k:registry=https://npm.pkg.github.com
   //npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
   ```

   Keep the token itself in the `GITHUB_TOKEN` environment variable, not in the file.

3. Install:

   ```sh
   npm install @k18k/k
   ```

k is an ES module. It runs on Node.js 22 or newer and in current browsers and bundlers. Its types need TypeScript 5.4 or newer.

## Schemas: `k.s`

A schema describes a value. It checks an unknown value against that description and hands it back typed.

```ts
import { k, type KOutput } from "@k18k/k";

const config = k.s.object({
  port: k.s.integer({ minimum: 1, maximum: 65535 }),
  host: k.s.string({ minLength: 1 }),
  mode: k.s.enum(["http", "tcp"]),
  tags: k.s.optional(k.s.array({ items: k.s.string() })),
});

type Config = KOutput<typeof config>;
// { port: number; host: string; mode: "http" | "tcp"; tags?: string[] }

const parsed = config.parse(JSON.parse(text)); // a Config, or throws a KError
```

### Values

| Builder                | Accepts                          | Options                                       |
| ---------------------- | -------------------------------- | --------------------------------------------- |
| `k.s.string(options)`  | a string                         | `minLength`, `maxLength`, `pattern`, `format` |
| `k.s.number(options)`  | a finite number                  | `minimum`, `maximum`                          |
| `k.s.integer(options)` | a whole number                   | `minimum`, `maximum`                          |
| `k.s.boolean()`        | `true` or `false`                |                                               |
| `k.s.enum(values)`     | one of the listed values         |                                               |
| `k.s.unknown()`        | anything                         |                                               |
| `k.s.custom(options)`  | what your own type guard accepts | see [Custom types](#custom-types)             |

The options are JSON Schema keywords and mean what JSON Schema says they mean:

- `minLength` and `maxLength` count characters (Unicode code points), so `"😀"` has length 1.
- `pattern` is a regular expression written as a string. It is not anchored: use `^` and `$` to match the whole string.
- `minimum` and `maximum` are inclusive.
- `format` is one of `"email"`, `"uri"`, `"uuid"`, `"date"` (`2024-02-29`) and `"date-time"` (`2024-02-29T10:00:00Z`; an offset such as `+02:00` is allowed). Unlike most JSON Schema tools, k enforces the format.

`k.s.enum` takes strings, numbers, booleans and `null`. Its type is the union of the values, with no `as const` needed. A single fixed value is an enum of one: `k.s.enum(["update"])`.

### Containers

| Builder                                    | Accepts                                                     |
| ------------------------------------------ | ----------------------------------------------------------- |
| `k.s.array({ items, minItems, maxItems })` | an array whose every item matches `items`                   |
| `k.s.object(shape)`                        | an object with exactly the keys of `shape`                  |
| `k.s.looseObject(shape)`                   | an object with the keys of `shape`; other keys are dropped  |
| `k.s.record(values)`                       | an object with any keys, whose every value matches `values` |
| `k.s.union([first, second])`               | what any member accepts; the first member that accepts wins |

A key is optional when its schema accepts `undefined`: wrap it in `k.s.optional` or `k.s.default`.

An object can be derived from another, so each fact about it is written once:

```ts
const user = k.s.object({
  id: k.s.string({ format: "uuid" }),
  name: k.s.string({ minLength: 1 }),
  email: k.s.string({ format: "email" }),
});

const newUser = k.s.omit({ schema: user, keys: ["id"] });
const userName = k.s.pick({ schema: user, keys: ["id", "name"] });
const admin = k.s.extend({
  schema: user,
  shape: { permissions: k.s.array({ items: k.s.string() }) },
});
```

| Deriver                         | Result                                                               |
| ------------------------------- | -------------------------------------------------------------------- |
| `k.s.pick({ schema, keys })`    | an object with only the listed keys                                  |
| `k.s.omit({ schema, keys })`    | an object without the listed keys                                    |
| `k.s.extend({ schema, shape })` | an object with the keys of `shape` added; a repeated key is replaced |

A derived object stays strict or loose like the one it came from, and can be derived again. `schema.shape` holds the shape an object was built from.

### Wrappers

| Wrapper                          | What it does                                               |
| -------------------------------- | ---------------------------------------------------------- |
| `k.s.optional(schema)`           | also accepts `undefined`                                   |
| `k.s.nullable(schema)`           | also accepts `null`                                        |
| `k.s.default({ schema, value })` | replaces `undefined` with `value`                          |
| `k.s.transform({ schema, to })`  | validates with `schema`, then maps the value through `to`  |
| `k.s.pipe({ from, to })`         | validates with `from`, then validates its output with `to` |
| `k.s.brand({ schema, brand })`   | marks the output type with a brand; the value is unchanged |

A brand keeps values of the same primitive from being mixed up. The parsed value gets a type that only this schema produces, while callers still pass a plain value in:

```ts
const userId = k.s.brand({ schema: k.s.string({ format: "uuid" }), brand: "UserId" });
type UserId = KOutput<typeof userId>; // string & { readonly brand: "UserId" }

const loadUser = k.f({ id: userId })(({ id }) => findUser(id)); // takes a string, hands on a UserId
```

`transform` and `pipe` cover trimming, conversion and fallbacks:

```ts
// Trim, then validate what is left.
const name = k.s.pipe({
  from: k.s.transform({ schema: k.s.string(), to: (text) => text.trim() }),
  to: k.s.string({ minLength: 1, maxLength: 80 }),
});

// A number that arrives as text, such as an environment variable.
const port = k.s.pipe({
  from: k.s.transform({ schema: k.s.string(), to: Number }),
  to: k.s.integer({ minimum: 1 }),
});

// A fallback for invalid input.
const theme = k.s.union([
  k.s.enum(["light", "dark"]),
  k.s.transform({ schema: k.s.unknown(), to: () => "light" as const }),
]);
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

| Member                    | What it is                                                                        |
| ------------------------- | --------------------------------------------------------------------------------- |
| `schema.parse(input)`     | Returns the parsed value, or throws a `KError` listing every issue                |
| `schema.safeParse(input)` | Returns `{ success: true, data }` or `{ success: false, error }`; never throws    |
| `schema.validate(input)`  | The same as plain data: `{ value }` or `{ issues }`                               |
| `schema.jsonSchema`       | The schema as a plain JSON Schema object                                          |
| `schema.shape`            | On objects only: the shape it was built from                                      |
| `schema["~standard"]`     | The Standard Schema interface                                                     |
| `KOutput<typeof schema>`  | The type `parse` returns                                                          |
| `KInput<typeof schema>`   | The type `parse` accepts; it differs from the output under a default or transform |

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
  width: k.s.integer({ minimum: 1 }),
  height: k.s.integer({ minimum: 1 }),
  fit: k.s.default({ schema: k.s.enum(["cover", "contain"]), value: "cover" }),
})(({ width, height, fit }) => {
  // width: number, height: number, fit: "cover" | "contain"
});

resize({ width: 800, height: 600 });
resize({ width: 800 }); // compile error: height is missing
resize({ width: 0, height: 600 }); // compiles, throws a KError: width is below the minimum
```

`shape` is what you would pass to `k.s.object`. The caller passes the input type, `fn` receives the parsed output (defaults filled in, transforms applied), and the return type is whatever `fn` returns.

`k.af` is the same for functions that return a promise. The difference is where invalid input surfaces: `k.af` rejects the returned promise, so one `await` or `.catch()` handles validation errors and the function's own errors alike. With `k.f`, an async function would throw at the call, before any promise exists.

```ts
const loadUser = k.af({ id: k.s.string({ minLength: 1 }) })(async ({ id }) => {
  return database.users.find(id);
});

await loadUser({ id: "" }); // rejects with a KError
```

## JSON Schema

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
    "tags": { "type": "array", "items": { "type": "string" } }
  },
  "required": ["port", "host", "mode"],
  "additionalProperties": false
}
```

The JSON Schema describes the input a schema accepts: a JSON value passes `parse` if and only if it is valid against `jsonSchema`. The tests check this on thousands of random schemas and values against an independent JSON Schema reader. Three things step outside that guarantee, because JSON Schema cannot express them or the reader does not check them: the second half of a `pipe`, the guard of a `custom` type, and `format`.

`k.s.nullable` and `k.s.union` are written as `anyOf`, `k.s.record` as `additionalProperties`, and `k.s.default` adds the `default` keyword. A `fromJson` schema is an `anyOf` of the value and a string with `contentMediaType` and `contentSchema`.

k only writes JSON Schema; it does not read an existing JSON Schema document into a k schema.

## Errors

`parse`, `k.f` and `k.af` fail with a `KError`. It carries a fixed `code` and every issue found, not only the first.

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
| `minItems`             | The array is too short                                              |
| `maxItems`             | The array is too long                                               |
| `contentMediaType`     | The text given to a `fromJson` schema is not JSON                   |

Issues hold codes, not sentences, so you can map them to messages in any language.

## Custom types

`k.s.custom` turns your own type guard into a schema. You say what it accepts and how to describe it in JSON Schema; k gives it `parse`, typing and a place in objects, arrays, unions and `k.f`.

```ts
type OrderId = string & { readonly brand: "OrderId" };

const orderId = k.s.custom({
  jsonSchema: { type: "string", pattern: "^ord_[a-z0-9]+$" },
  is: (input): input is OrderId => typeof input === "string" && /^ord_[a-z0-9]+$/.test(input),
});

const cancelOrder = k.f({ id: orderId })(({ id }) => {
  // id: OrderId, a type only this schema can produce
});
```

For a brand on top of an existing schema, `k.s.brand` is shorter. `k.s.custom` covers anything k has no builder for: a `Date`, a tuple, a file, a class instance. `jsonSchema` may hold any JSON Schema keywords; use `{}` when the value has no JSON form. A failed guard is reported with the keyword `type`.

## Behaviour worth knowing

- **Objects are strict.** With `k.s.object`, a key that the shape does not list is an issue; it is not silently dropped. Use `k.s.looseObject` for data you do not control, such as another service's response.
- **`undefined` means absent.** A key set to `undefined` is treated as missing, and a key whose parsed value is `undefined` is left out of the output.
- **`null` is not `undefined`.** An optional key set to `null` is an issue; use `k.s.nullable` to allow it.
- **`number` rejects `NaN` and `Infinity`**, because JSON cannot represent them.
- **`parse` returns a copy** of objects and arrays, so later changes to the input do not reach the parsed value.
- **Nothing is converted unless you say so.** `"400"` is not a number and `1` is not `true`; conversions are written with `transform`.
- **Only an object's own keys count.** Inherited members such as `toString` are never read as data, and a `__proto__` key in JSON is treated as an ordinary unknown key.
- **Defining an object probes its keys.** To know which keys are required, `k.s.object` validates `undefined` against each key's schema once, so a `transform` function behind an optional schema runs once at definition.

## What k does not do

k stays small by leaving these out: tuples, intersections, recursive schemas, `partial`, refinements with their own error codes, async validation, and reading JSON Schema documents. A union reports one `anyOf` issue and does not say which member came closest.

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

The source is [src/k.ts](src/k.ts). The build is [tsdown](https://tsdown.dev), configured in [tsdown.config.ts](tsdown.config.ts). It also writes the `exports` field of `package.json`, so do not edit that by hand.

The tests are in [test/](test/):

| File                  | What it covers                                                                                |
| --------------------- | --------------------------------------------------------------------------------------------- |
| `builders.test.ts`    | Every builder against tables of valid and invalid values, and the edge cases of objects       |
| `modifiers.test.ts`   | The wrappers, unions and custom types                                                         |
| `function.test.ts`    | `k.f` and `k.af`                                                                              |
| `error.test.ts`       | `KError`, `safeParse` and `validate`                                                          |
| `types.test.ts`       | The inferred types; a wrong type there fails `npm run check`, not the test run                |
| `json-schema.test.ts` | Random schemas and values, judged by an independent JSON Schema reader that must agree with k |
| `interop.test.ts`     | Standard Schema, and the built package in `dist/`                                             |

## Publishing

The package publishes to GitHub Packages under the `k18k` owner; `publishConfig` in `package.json` already points there.

1. Log in once with a GitHub token that has the `write:packages` scope:

   ```sh
   npm login --scope=@k18k --registry=https://npm.pkg.github.com
   ```

2. Set the new version and publish. Publishing builds `dist/` first.

   ```sh
   npm version patch
   npm publish
   ```

Only `dist/`, `package.json`, the licence and this README go into the published package.

## Licence

Public domain, under the [Unlicense](LICENSE).
