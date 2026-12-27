export interface ToolValidationIssue {
  path: string;
  code: string;
  message: string;
}

export type ToolValidationResult<TInput = unknown> =
  | { success: true; data: TInput }
  | { success: false; errors: ToolValidationIssue[] };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
