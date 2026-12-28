import { expect, test } from "bun:test";
import type { CortexRelation } from "@/api/memory-cortex";
import { getRelationSentimentRange, getSentimentTone, indexRelations, layoutRelationWeb } from "./cortex-relation-web";

function relation(id: string, source: string, target: string, status = "active"): CortexRelation {
  return {
    id, chatId: "story", sourceEntityId: source, targetEntityId: target,
    sourceName: source.toUpperCase(), targetName: target.toUpperCase(),
    status, relationType: "ally", relationLabel: null, strength: 1, sentiment: 0,
    evidenceChunkIds: [], firstEstablishedAt: null, lastReinforcedAt: null,
    contradictionFlag: "none", contradictionPeerId: null, sentimentRange: null,
    supersededBy: null, edgeSalience: 1, decayRate: 0, labelAliases: [],
    mergedInto: null, userEditedAt: null,
  };
}

test("keeps parallel and reciprocal records navigable through a single visual connection", () => {
  const relations = [
    relation("former", "a", "b", "former"),
    relation("return", "b", "a"),
    relation("self", "a", "a", "dormant"),
  ];
  const nodes = indexRelations([{ id: "a", name: "Avery", entityType: "character", aliases: ["Ava"] }], relations);
  const focus = nodes.get("a")!;
  expect(focus.aliases).toEqual(["Ava"]);
  expect(focus.neighbors).toEqual(new Set(["b"]));
  expect(focus.relations.map(({ id }) => id)).toEqual(["former", "return", "self"]);
  expect(nodes.get("b")).toMatchObject({ name: "B", type: "unknown" });
  const layout = layoutRelationWeb(nodes, relations, focus, false);
  expect(layout.positions.map(({ id }) => id)).toEqual(["a", "b"]);
  expect([...layout.edges.values()].map(({ active }) => active)).toEqual([true, false]);
});

test("packs disconnected groups for the canvas width while focus follows only direct connections", () => {
  const relations = [relation("one", "a", "b"), relation("two", "b", "c"), relation("three", "x", "y")];
  const nodes = indexRelations([], relations);
  const wide = layoutRelationWeb(nodes, relations, undefined, true);
  const narrow = layoutRelationWeb(nodes, relations, undefined, false);
  expect(wide.positions).toHaveLength(5);
  expect(wide.width).toBeGreaterThan(wide.height);
  expect(narrow.height).toBeGreaterThan(narrow.width);
  const focus = layoutRelationWeb(nodes, relations, nodes.get("a"), false);
  expect(focus.positions.map(({ id }) => id)).toEqual(["a", "b"]);
  expect(focus.edges.size).toBe(1);
  expect(layoutRelationWeb(new Map(), [], undefined, false).positions).toEqual([]);
});

test("uses recorded sentiment ranges and falls back to the score for older records", () => {
  const recorded = getRelationSentimentRange({ sentiment: 0.8, sentimentRange: [-0.1, 0.25] });
  expect(recorded).toEqual([-0.1, 0.25]);
  expect(getSentimentTone(recorded)).toBe("mixed");
  expect(getSentimentTone(getRelationSentimentRange({ sentiment: 0.8, sentimentRange: null }))).toBe("positive");
  expect(getSentimentTone([-0.65, -0.2])).toBe("negative");
  expect(getSentimentTone([-0.2, 0.03])).toBe("neutral");
});

test("summarizes the displayed relationships for each node and keeps reciprocal evidence", () => {
  const relations: CortexRelation[] = [
    { ...relation("first", "a", "b"), sentiment: 0.6 },
    { ...relation("reciprocal", "b", "a"), sentiment: -0.4 },
    { ...relation("second", "a", "c"), sentiment: 0.7 },
    { ...relation("neighbor", "c", "d"), sentimentRange: [-0.9, 0.4] },
  ];
  const nodes = indexRelations([], relations);
  const overview = layoutRelationWeb(nodes, relations, undefined, true);
  expect(overview.sentiments.get("c")).toEqual([-0.9, 0.7]);
  const focused = layoutRelationWeb(nodes, relations, nodes.get("a"), true);
  expect(focused.sentiments.get("a")).toEqual([-0.4, 0.7]);
  expect(focused.sentiments.get("b")).toEqual([-0.4, 0.6]);
  expect(focused.sentiments.get("c")).toEqual([0.7, 0.7]);
  expect(focused.sentiments.has("d")).toBe(false);
});
