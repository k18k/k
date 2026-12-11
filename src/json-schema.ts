import {
  array,
  boolean,
  enumeration,
  integer,
  number,
  object,
  parseJson,
  record,
  recursive,
  string,
  union,
  unknown,
} from "./builders.ts";
import {
  brokenRules,
  createSchema,
  formats,
  isRecord,
  type Issue,
  KError,
  settle,
  under,
} from "./core.ts";

// TypeScript cannot infer a type that contains itself, so the document's type is written out;
// `documentSchema` below is checked against it.
type Document =
  | boolean
  | {
      $schema?: string;
      $id?: string;
      $anchor?: string;
      $comment?: string;
      $ref?: string;
      $defs?: Record<string, Document>;
      title?: string;
      description?: string;
      default?: unknown;
      examples?: unknown[];
      type?: "string" | "number" | "integer" | "boolean" | "array" | "object" | "null";
      enum?: (string | number | boolean | null)[];
      const?: string | number | boolean | null;
      minLength?: number;
      maxLength?: number;
      pattern?: string;
      format?: string;
      minimum?: number;
      maximum?: number;
      items?: Document;
      prefixItems?: Document[];
      minItems?: number;
      maxItems?: number;
      properties?: Record<string, Document>;
      required?: string[];
      additionalProperties?: Document;
      anyOf?: Document[];
      allOf?: Document[];
      contentMediaType?: string;
      contentSchema?: Document;
    };

type Rules = Exclude<Document, boolean>;

const primitive = union([string(), number(), boolean(), enumeration([null])]);

const count = integer().min(0).optional();

// The keywords k can read. A document that uses any other keyword is refused, not half understood.
const documentSchema = recursive<Document>({
  name: "schema",
  build: (self) =>
    union([
      boolean(),
      object({
        $schema: string().optional(),
        $id: string().optional(),
        $anchor: string().optional(),
        $comment: string().optional(),
        $ref: string().optional(),
        $defs: record(self).optional(),
        title: string().optional(),
        description: string().optional(),
        default: unknown(),
        examples: array(unknown()).optional(),
        type: enumeration([
          "string",
          "number",
          "integer",
          "boolean",
          "array",
          "object",
          "null",
        ]).optional(),
        enum: array(primitive).optional(),
        const: primitive.optional(),
        minLength: count,
        maxLength: count,
        pattern: string().optional(),
        format: string().optional(),
        minimum: number().optional(),
        maximum: number().optional(),
        items: self.optional(),
        prefixItems: array(self).optional(),
        minItems: count,
        maxItems: count,
        properties: record(self).optional(),
        required: array(string()).optional(),
        additionalProperties: self.optional(),
        anyOf: array(self).min(1).optional(),
        allOf: array(self).min(1).optional(),
        contentMediaType: string().optional(),
        contentSchema: self.optional(),
      }),
    ]),
});

type Target<Schema> = {
  document: Schema;
  input: unknown;
  resolve: (reference: string) => Document;
};

const isOfType = {
  string: (input: unknown) => typeof input === "string",
  number: (input: unknown) => Number.isFinite(input),
  integer: (input: unknown) => Number.isInteger(input),
  boolean: (input: unknown) => typeof input === "boolean",
  array: (input: unknown) => Array.isArray(input),
  object: isRecord,
  null: (input: unknown) => input === null,
};

const valueIssues = ({ document, input }: Target<Rules>) =>
  brokenRules([
    ["type", document.type !== undefined && !isOfType[document.type](input)],
    ["enum", document.enum !== undefined && !document.enum.some((value) => value === input)],
    ["enum", document.const !== undefined && document.const !== input],
  ]);

const stringIssues = ({ document, input }: Target<Rules>) => {
  if (typeof input !== "string") return [];
  const length = [...input].length;
  // Only the formats k knows are enforced; JSON Schema lets a reader ignore the rest.
  const isFormat = Object.entries(formats).find(([name]) => name === document.format)?.[1];
  return brokenRules([
    ["minLength", length < (document.minLength ?? 0)],
    ["maxLength", length > (document.maxLength ?? Infinity)],
    ["pattern", document.pattern !== undefined && !new RegExp(document.pattern, "u").test(input)],
    ["format", isFormat !== undefined && !isFormat(input)],
  ]);
};

const contentIssues = ({ document, input, resolve }: Target<Rules>) => {
  if (typeof input !== "string" || document.contentMediaType !== "application/json") return [];
  const parsed = parseJson(input);
  if ("issues" in parsed) return parsed.issues;
  const { contentSchema } = document;
  if (contentSchema === undefined) return [];
  return findIssues({ document: contentSchema, input: parsed.value, resolve });
};

const numberIssues = ({ document, input }: Target<Rules>) => {
  if (typeof input !== "number") return [];
  return brokenRules([
    ["minimum", input < (document.minimum ?? -Infinity)],
    ["maximum", input > (document.maximum ?? Infinity)],
  ]);
};

const arrayIssues = ({ document, input, resolve }: Target<Rules>) => {
  if (!Array.isArray(input)) return [];
  const items = Array.from(input, (item: unknown, index) => {
    const schema = document.prefixItems?.[index] ?? document.items;
    if (schema === undefined) return [];
    if (schema === false) return [{ path: [index], keyword: "items" } satisfies Issue];
    return under({ key: index, issues: findIssues({ document: schema, input: item, resolve }) });
  });
  const bounds = brokenRules([
    ["minItems", input.length < (document.minItems ?? 0)],
    ["maxItems", input.length > (document.maxItems ?? Infinity)],
  ]);
  return [...bounds, ...items.flat()];
};

const memberIssues = ({ document, input, resolve, key }: Target<Rules> & { key: string }) => {
  const { properties, additionalProperties } = document;
  if (properties !== undefined && Object.hasOwn(properties, key)) {
    return under({ key, issues: findIssues({ document: properties[key], input, resolve }) });
  }
  if (additionalProperties === undefined) return [];
  if (additionalProperties === false) {
    return [{ path: [key], keyword: "additionalProperties" } satisfies Issue];
  }
  return under({ key, issues: findIssues({ document: additionalProperties, input, resolve }) });
};

// As everywhere in k, a key set to undefined counts as absent.
const objectIssues = ({ document, input, resolve }: Target<Rules>) => {
  if (!isRecord(input)) return [];
  const present = Object.entries(input).filter(([, value]) => value !== undefined);
  const missing = (document.required ?? []).filter(
    (key) => !present.some(([name]) => name === key),
  );
  return [
    ...missing.map((key) => ({ path: [key], keyword: "required" }) satisfies Issue),
    ...present.flatMap(([key, value]) => memberIssues({ document, input: value, resolve, key })),
  ];
};

const combinedIssues = ({ document, input, resolve }: Target<Rules>) => {
  const isRefused = (member: Document) =>
    findIssues({ document: member, input, resolve }).length > 0;
  return [
    ...brokenRules([["anyOf", document.anyOf !== undefined && document.anyOf.every(isRefused)]]),
    ...(document.allOf ?? []).flatMap((member) => findIssues({ document: member, input, resolve })),
  ];
};

const referenceIssues = ({ document, input, resolve }: Target<Rules>) =>
  document.$ref === undefined
    ? []
    : findIssues({ document: resolve(document.$ref), input, resolve });

const rules = [
  referenceIssues,
  valueIssues,
  stringIssues,
  contentIssues,
  numberIssues,
  arrayIssues,
  objectIssues,
  combinedIssues,
];

// ts-pro-exception: the rules call this for nested schemas, and inference cannot resolve a function that reaches itself
function findIssues({ document, input, resolve }: Target<Document>): Issue[] {
  if (document === true) return [];
  if (document === false) return [{ path: [], keyword: "type" }];
  return rules.flatMap((rule) => rule({ document, input, resolve }));
}

const childrenOf = (document: Rules) =>
  [
    document.items,
    ...(document.prefixItems ?? []),
    ...Object.values(document.properties ?? {}),
    document.additionalProperties,
    ...(document.anyOf ?? []),
    ...(document.allOf ?? []),
    document.contentSchema,
    ...Object.values(document.$defs ?? {}),
  ].filter((child) => child !== undefined);

const schemasIn = (root: Document) => {
  const found: Rules[] = [];
  const pending = [root];
  while (pending.length > 0) {
    const document = pending.pop();
    if (typeof document !== "object") continue;
    found.push(document);
    pending.push(...childrenOf(document));
  }
  return found;
};

const stepInto = (node: unknown, segment: string) => {
  if (Array.isArray(node)) return node[Number(segment)];
  return isRecord(node) && Object.hasOwn(node, segment) ? node[segment] : undefined;
};

// RFC 6901: "/" separates the steps, and "~1" and "~0" stand for "/" and "~" inside one.
const followPointer = ({ root, pointer }: { root: Document; pointer: string }) => {
  const steps = pointer
    .split("/")
    .slice(1)
    .map((step) => decodeURIComponent(step).replaceAll("~1", "/").replaceAll("~0", "~"));
  const target = steps.reduce<unknown>(stepInto, root);
  return target === undefined ? undefined : documentSchema.parse(target);
};

// References inside the document only: "#", a pointer such as "#/$defs/user", or an anchor such as "#user".
const findTarget = ({
  root,
  schemas,
  reference,
}: {
  root: Document;
  schemas: Rules[];
  reference: string;
}) => {
  if (reference === "#") return root;
  if (reference.startsWith("#/")) return followPointer({ root, pointer: reference.slice(1) });
  return schemas.find((schema) => `#${schema.$anchor}` === reference);
};

const createResolver = (root: Document) => {
  const schemas = schemasIn(root);
  const references = schemas.flatMap(({ $ref }) => ($ref === undefined ? [] : [$ref]));
  const targets = new Map(
    references.map((reference) => {
      const target = findTarget({ root, schemas, reference });
      if (target === undefined) {
        const issues = [{ path: [reference], keyword: "required" } satisfies Issue];
        throw new KError({ code: "k.unresolved_reference", issues });
      }
      return [reference, target];
    }),
  );
  return (reference: string) => targets.get(reference) ?? true;
};

// Builds a schema from a JSON Schema document. It validates and returns the value unchanged;
// its type is unknown, since the document is only known when the program runs.
export const readJsonSchema = (document: unknown) => {
  const root = documentSchema.parse(document);
  const resolve = createResolver(root);
  return createSchema<unknown>({
    jsonSchema: typeof root === "object" ? root : root ? {} : { not: {} },
    isOptional: false,
    validate: (input) =>
      settle({ issues: findIssues({ document: root, input, resolve }), value: input }),
  });
};
