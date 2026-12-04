export const safeChatMetadata = "CASE WHEN json_valid(c.metadata) THEN c.metadata ELSE '{}' END";

// Both group summary and text search use the same exact set, including imported
// groups containing duplicate member IDs. The caller binds count followed by IDs.
export function groupMembershipPredicate(size: number): string {
  const members = `json_each(${safeChatMetadata}, '$.character_ids')`;
  const valid = "type = 'text' AND value != ''";
  return `(SELECT count(DISTINCT value) FROM ${members} WHERE ${valid}) = ?
    AND NOT EXISTS (SELECT 1 FROM ${members} WHERE ${valid}
      AND value NOT IN (${Array(size).fill("?").join(",")}))`;
}
