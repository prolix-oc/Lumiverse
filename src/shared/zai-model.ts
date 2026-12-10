/** Z.ai models that require thinking and accept the same reasoning effort levels. */
export function zaiRequiresThinking(model: string | null | undefined): boolean {
  return !!model && /^glm-5\.[34](?:$|[\[.:@-])/i.test(model);
}
