export type UnionToIntersection<U> = (U extends unknown ? (argument: U) => void : never) extends (
  argument: infer I,
) => void
  ? I
  : never;

export type TestResult = { success: true } | { success: false; error: string };

export const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};
