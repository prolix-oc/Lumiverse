type OutputEntry = { id: string; order_value: number; priority?: number };

// Selection gives constants first claim on the budget. Restore priority and discovery
// within owner-requested insertion slots only after that decision has been made.
export function sortForInsertion<T extends OutputEntry>(
  rows: T[],
  activationOrderById?: ReadonlyMap<string, number>,
): T[] {
  rows.sort((a, b) => b.order_value - a.order_value);
  if (activationOrderById?.size) {
    const scoped = rows.filter(e => activationOrderById.has(e.id));
    scoped.sort((a, b) => b.order_value - a.order_value || (b.priority ?? 0) - (a.priority ?? 0)
      || activationOrderById.get(a.id)! - activationOrderById.get(b.id)!);
    let next = 0;
    for (let i = 0; i < rows.length; i++) {
      if (activationOrderById.has(rows[i]!.id)) rows[i] = scoped[next++]!;
    }
  }
  return rows.reverse();
}

export function orderWorldInfoForOutput<T extends OutputEntry>(
  entries: T[],
  insertionOrderByEntryId: ReadonlyMap<string, string>,
  runtimePlacementIds: ReadonlySet<string>,
  activationOrderById?: ReadonlyMap<string, number>,
): T[] {
  if (insertionOrderByEntryId.size === 0) return entries;
  const groups = new Map<string, { indices: number[]; entries: T[] }>();
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    const extensionId = insertionOrderByEntryId.get(entry.id);
    if (extensionId === undefined || runtimePlacementIds.has(entry.id)) continue;
    let group = groups.get(extensionId);
    if (!group) {
      group = { indices: [], entries: [] };
      groups.set(extensionId, group);
    }
    group.indices.push(index);
    group.entries.push(entry);
  }
  let ordered = entries;
  for (const group of groups.values()) {
    if (group.entries.length < 2) continue;
    if (ordered === entries) ordered = [...entries];
    sortForInsertion(group.entries, activationOrderById);
    for (let index = 0; index < group.indices.length; index++) {
      ordered[group.indices[index]] = group.entries[index];
    }
  }
  return ordered;
}
