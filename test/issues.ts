import type { KSchema } from "../src/k.ts";

export const issuesOf = ({
  schema,
  input,
}: {
  schema: KSchema<unknown, unknown>;
  input: unknown;
}) => {
  const outcome = schema.validate(input);
  return "issues" in outcome
    ? outcome.issues.map(({ path, keyword }) => [...path, keyword].join("."))
    : [];
};
