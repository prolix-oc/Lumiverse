/** Z.ai models that require thinking and accept the same reasoning effort levels. */
export function zaiRequiresThinking(model: string | null | undefined): boolean {
  return !!model && /^glm-5\.[34](?:$|[\[.:@-])/i.test(model);
}

/** Z.ai model families with documented support for `tool_stream`. */
export function supportsZaiToolStreaming(model: string | null | undefined): boolean {
  return !!model && /^glm-(?:5(?:\.[1-4])?|4\.[67])(?:$|[\[:@-])/i.test(model);
}
