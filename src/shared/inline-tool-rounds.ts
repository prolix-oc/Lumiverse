export const INLINE_TOOL_ROUND_LIMIT_SETTING = "inlineToolMaxRounds";
export const MAX_ACCOUNT_INLINE_TOOL_ROUNDS = 20;

export function isAccountInlineToolRoundLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) &&
    value >= 1 && value <= MAX_ACCOUNT_INLINE_TOOL_ROUNDS;
}
