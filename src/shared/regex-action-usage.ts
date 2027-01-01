interface RegexActionClaim {
  actionId: string;
  multiSelect?: boolean;
  claimGroup?: string;
}

export function regexActionSourceInstanceId(scriptId: string, matchIndex: number): string {
  return `${scriptId}:match:${matchIndex}`;
}

export function isRegexActionSourceInstanceId(value: unknown, scriptId: string): value is string {
  const prefix = `${scriptId}:match:`;
  return typeof value === "string" && value.startsWith(prefix) && /^(0|[1-9]\d{0,9})$/.test(value.slice(prefix.length));
}

export function regexActionClaimKey(instanceId: string, action: RegexActionClaim): string {
  // The slash keeps group keys distinct from all valid multi-select action IDs.
  if (action.claimGroup) return `${instanceId}:group/${action.claimGroup}`;
  return action.multiSelect ? `${instanceId}:${action.actionId}` : instanceId;
}

export function findRegexActionUsage<T extends { source_instance_id?: string }>(
  usage: Record<string, T> | undefined,
  action: RegexActionClaim & { instanceId: string; instanceAliases?: string[]; sourceInstanceId?: string },
  includePartialBlock = true,
): T | undefined {
  if (!usage) return;
  const { instanceId, instanceAliases = [], sourceInstanceId } = action;
  const instances = new Set([sourceInstanceId, instanceId, ...instanceAliases]);
  for (const instance of instances) {
    if (!instance) continue;
    const belongsToBlock = (entry: T | undefined): entry is T => !!entry && typeof entry === "object" && (
      !sourceInstanceId || (entry.source_instance_id
        ? entry.source_instance_id === sourceInstanceId
        : instance !== instanceId || instanceAliases.includes(instance))
    );
    const wholeBlock = usage[instance];
    if (belongsToBlock(wholeBlock)) return wholeBlock;
    const choiceKey = action.claimGroup ? regexActionClaimKey(instance, action) : `${instance}:${action.actionId}`;
    const choice = usage[choiceKey];
    if (belongsToBlock(choice)) return choice;
    if (!action.claimGroup && !action.multiSelect && includePartialBlock) {
      const partial = Object.entries(usage).find(([key, entry]) => key.startsWith(`${instance}:`) && belongsToBlock(entry));
      if (partial) return partial[1];
    }
  }
}
