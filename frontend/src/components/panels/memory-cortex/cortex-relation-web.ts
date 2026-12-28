import type { CortexEntity, CortexRelation } from "@/api/memory-cortex";

export interface Point {
  x: number;
  y: number;
}

export interface RelationNode {
  id: string;
  name: string;
  type: string;
  aliases: string[];
  neighbors: Set<string>;
  relations: CortexRelation[];
}

export type SentimentRange = [low: number, high: number];
export const SENTIMENT_TONES = ["positive", "neutral", "negative", "mixed"] as const;
export type SentimentTone = (typeof SENTIMENT_TONES)[number];

export function getRelationSentimentRange(relation: Pick<CortexRelation, "sentimentRange" | "sentiment">): SentimentRange {
  const range = relation.sentimentRange;
  if (range && Number.isFinite(range[0]) && Number.isFinite(range[1])) {
    return [Math.min(...range), Math.max(...range)];
  }
  const score = Number.isFinite(relation.sentiment) ? relation.sentiment : 0;
  return [score, score];
}

export function getSentimentTone([low, high]: SentimentRange): SentimentTone {
  // Cortex records conflicting evidence at ±0.1. The Relations list uses
  // ±0.2 to distinguish a standalone score from neutral.
  if (low <= -0.1 && high >= 0.1) return "mixed";
  if (high > 0.2) return "positive";
  if (low < -0.2) return "negative";
  return "neutral";
}

export function indexRelations(
  entities: Pick<CortexEntity, "id" | "name" | "entityType" | "aliases">[],
  relations: CortexRelation[],
) {
  const entitiesById = new Map(entities.map((entity) => [entity.id, entity]));
  const nodes = new Map<string, RelationNode>();
  const addNode = (id: string, name: string | undefined) => {
    const existing = nodes.get(id);
    if (existing) return existing;
    const entity = entitiesById.get(id);
    const node: RelationNode = {
      id,
      name: entity?.name || name || id.slice(0, 8),
      type: entity?.entityType || "unknown",
      aliases: entity?.aliases ?? [],
      neighbors: new Set(),
      relations: [],
    };
    nodes.set(id, node);
    return node;
  };

  for (const relation of relations) {
    const source = addNode(relation.sourceEntityId, relation.sourceName);
    const target = addNode(relation.targetEntityId, relation.targetName);
    source.relations.push(relation);
    if (source !== target) {
      source.neighbors.add(target.id);
      target.neighbors.add(source.id);
      target.relations.push(relation);
    }
  }
  return nodes;
}

type PositionedNode = { id: string } & Point;
type Ring = { radius: number } & Point;

const RING_SPACING = 116;
const CLUSTER_PADDING = 70;

function arrangeCluster(ids: string[]) {
  const nodes: PositionedNode[] = [{ id: ids[0], x: 0, y: 0 }];
  const rings: Ring[] = [];
  let radius = 0;
  for (let start = 1, ring = 0; start < ids.length; ring++) {
    radius += RING_SPACING;
    const count = Math.min(ids.length - start, Math.floor(2 * Math.PI * radius / 96));
    const phase = count <= 2 ? 0 : -Math.PI / 2 + (ring % 2) * Math.PI / count;
    for (let index = 0; index < count; index++) {
      const angle = phase + index * (2 * Math.PI / count);
      nodes.push({ id: ids[start + index], x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
    }
    if (count >= 3) rings.push({ radius, x: 0, y: 0 });
    start += count;
  }
  // Use the same extent in both axes so the overview can pack clusters into rows.
  return { nodes, rings, size: (radius + CLUSTER_PADDING) * 2 };
}

export function layoutRelationWeb(
  nodes: Map<string, RelationNode>,
  relations: CortexRelation[],
  focus: RelationNode | undefined,
  wide: boolean,
) {
  function compareIds(a: string, b: string) {
    return nodes.get(a)!.name.localeCompare(nodes.get(b)!.name) || a.localeCompare(b);
  }

  const clusters: ReturnType<typeof arrangeCluster>[] = [];
  if (focus) {
    clusters.push(arrangeCluster([focus.id, ...[...focus.neighbors].sort(compareIds)]));
  } else {
    const hubOrder = [...nodes.values()].sort((a, b) => b.neighbors.size - a.neighbors.size || compareIds(a.id, b.id));
    const seen = new Set<string>();
    for (const hub of hubOrder) {
      if (seen.has(hub.id)) continue;
      const cluster = [hub.id];
      seen.add(hub.id);
      for (let index = 0; index < cluster.length; index++) {
        const neighbors = [...nodes.get(cluster[index])!.neighbors].sort(compareIds);
        for (const id of neighbors) {
          if (seen.has(id)) continue;
          seen.add(id);
          cluster.push(id);
        }
      }
      clusters.push(arrangeCluster(cluster));
    }
    clusters.sort((a, b) => b.size - a.size);
  }

  const positions = new Map<string, PositionedNode>();
  const rings: Ring[] = [];
  const area = clusters.reduce((total, cluster) => total + cluster.size ** 2, 0);
  const largest = clusters[0]?.size ?? 0;
  const minimumWidth = wide ? largest + (clusters[1]?.size ?? 0) : largest;
  const rowWidth = Math.max(minimumWidth, Math.sqrt(area * (wide ? 1.6 : 0.85)));
  let column = 0;
  let row = 0;
  let rowHeight = 0;
  for (const cluster of clusters) {
    if (column + cluster.size > rowWidth) {
      row += rowHeight;
      column = 0;
      rowHeight = 0;
    }
    const x = column + cluster.size / 2;
    const y = row + cluster.size / 2;
    for (const node of cluster.nodes) positions.set(node.id, { ...node, x: node.x + x, y: node.y + y });
    for (const ring of cluster.rings) rings.push({ ...ring, x, y });
    column += cluster.size;
    rowHeight = Math.max(rowHeight, cluster.size);
  }

  const edges = new Map<string, { path: string; active: boolean }>();
  const sentiments = new Map<string, SentimentRange>();
  function extendSentiment(id: string, range: SentimentRange) {
    const existing = sentiments.get(id);
    sentiments.set(id, existing ? [Math.min(existing[0], range[0]), Math.max(existing[1], range[1])] : range);
  }
  for (const relation of focus?.relations ?? relations) {
    const [source, target] = [relation.sourceEntityId, relation.targetEntityId].sort();
    const range = getRelationSentimentRange(relation);
    extendSentiment(source, range);
    if (source !== target) extendSentiment(target, range);
    const from = positions.get(source)!;
    const to = positions.get(target)!;
    const key = JSON.stringify([source, target]);
    const existing = edges.get(key);
    if (existing) {
      existing.active ||= relation.status === "active";
      continue;
    }
    const { x, y } = from;
    const path = source === target
      ? `M ${x} ${y} C ${x - 44} ${y - 58}, ${x + 44} ${y - 58}, ${x} ${y}`
      : `M ${x} ${y} L ${to.x} ${to.y}`;
    edges.set(key, { path, active: relation.status === "active" });
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { x, y } of positions.values()) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  // Keep the selected entity in the center unless it has a single spoke.
  const center = focus && focus.neighbors.size > 1 ? positions.get(focus.id)! : {
    x: positions.size ? (minX + maxX) / 2 : 0,
    y: positions.size ? (minY + maxY) / 2 : 0,
  };
  return {
    positions: [...positions.values()],
    rings,
    edges,
    sentiments,
    center,
    width: positions.size ? 2 * Math.max(center.x - minX, maxX - center.x) : 0,
    height: positions.size ? 2 * Math.max(center.y - minY, maxY - center.y) : 0,
  };
}
