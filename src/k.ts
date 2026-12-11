import {
  array,
  boolean,
  custom,
  enumeration,
  fromJson,
  integer,
  looseObject,
  number,
  object,
  record,
  recursive,
  string,
  tuple,
  union,
  unknown,
} from "./builders.ts";
import { kAsyncFunction, kFunction } from "./function.ts";
import { readJsonSchema } from "./json-schema.ts";

export { KError, type KInput, type KOutput, type KSchema } from "./core.ts";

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
    tuple,
    record,
    object,
    looseObject,
    union,
    recursive,
    fromJson,
    jsonSchema: readJsonSchema,
  },
  f: kFunction,
  af: kAsyncFunction,
};
