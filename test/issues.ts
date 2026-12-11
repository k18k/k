import type { KSchema } from "../src/k.ts";

// Each issue as one string: its path, then its own code if a refinement gave one, else its keyword.
export const issuesOf = ({
  schema,
  input,
}: {
  schema: KSchema<unknown, unknown>;
  input: unknown;
}) => {
  const result = schema.safeParse(input);
  return result.success
    ? []
    : result.error.issues.map((issue) => [...issue.path, issue.code ?? issue.keyword].join("."));
};
