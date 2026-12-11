import { object, type ObjectInput, type ObjectOutput, type Shape } from "./builders.ts";

export const kFunction = <S extends Shape>(shape: S) => {
  const schema = object(shape);
  return <Result>(fn: (input: ObjectOutput<S>) => Result) =>
    (input: ObjectInput<S>) =>
      fn(schema.parse(input));
};

// Async so that invalid input rejects the promise instead of throwing at the call,
// and so that schemas with async refinements or transforms can be used.
export const kAsyncFunction = <S extends Shape>(shape: S) => {
  const schema = object(shape);
  return <Result>(fn: (input: ObjectOutput<S>) => Promise<Result>) =>
    async (input: ObjectInput<S>) =>
      fn(await schema.parseAsync(input));
};
