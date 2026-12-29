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
  salience: number;
  neighbors: Set<string>;
  relations: CortexRelation[];
}

export type SentimentRange = [low: number, high: number];
export const SENTIMENT_TONES = ["positive", "neutral", "negative", "mixed"] as const;
export type SentimentTone = (typeof SENTIMENT_TONES)[number];

export interface PositionedNode extends Point {
  id: string;
  clusterId: number;
  isClusterHub: boolean;
  ringIndex: number;
  weight: number;
  angle: number;
}

export interface OrbitRing extends Point {
  radius: number;
  clusterId: number;
  ringIndex: number;
  nodeCount: number;
}

export interface ClusterHalo extends Point {
  clusterId: number;
  hubId: string;
  radius: number;
  nodeCount: number;
}

export type EdgeDirection = "outgoing" | "incoming" | "both" | "self" | "directed";

export interface RelationEdge {
  key: string;
  source: string;
  target: string;
  path: string;
  echoPath: string | null;
  mid: Point;
  tangentAngle: number;
  active: boolean;
  sentiment: SentimentTone;
  sentimentRange: SentimentRange;
  strength: number;
  count: number;
  reciprocal: boolean;
  selfLoop: boolean;
  hasContradiction: boolean;
  primaryLabel: string;
  direction: EdgeDirection;
}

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

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function extendRange(existing: SentimentRange | undefined, range: SentimentRange): SentimentRange {
  return existing ? [Math.min(existing[0], range[0]), Math.max(existing[1], range[1])] : range;
}

function formatRelationBrief(relation: CortexRelation): string {
  const label = relation.relationLabel?.trim();
  if (label) return label;
  return relation.relationType.replaceAll("_", " ");
}

function relationWeight(relation: CortexRelation): number {
  const s = Number.isFinite(relation.strength) ? relation.strength : 0.5;
  const e = Number.isFinite(relation.edgeSalience) ? relation.edgeSalience : s;
  return clamp(Math.max(s, e * 0.9), 0.15, 1);
}

export function indexRelations(
  entities: Pick<CortexEntity, "id" | "name" | "entityType" | "aliases" | "salienceAvg">[],
  relations: CortexRelation[],
) {
  const entitiesById = new Map(entities.map((entity) => [entity.id, entity]));
  const nodes = new Map<string, RelationNode>();
  const addNode = (id: string, name: string | undefined) => {
    const existing = nodes.get(id);
    if (existing) return existing;
    const entity = entitiesById.get(id);
    const salience = typeof entity?.salienceAvg === "number" && Number.isFinite(entity.salienceAvg)
      ? clamp(entity.salienceAvg, 0, 1)
      : 0.5;
    const node: RelationNode = {
      id,
      name: entity?.name || name || id.slice(0, 8),
      type: entity?.entityType || "unknown",
      aliases: entity?.aliases ?? [],
      salience,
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

interface RawClusterNode extends Point {
  id: string;
  isClusterHub: boolean;
  ringIndex: number;
  angle: number;
}

interface RawRing extends Point {
  radius: number;
  ringIndex: number;
  nodeCount: number;
}

const RING_SPACING = 118;
const CLUSTER_PADDING = 72;
const MIN_CLUSTER_HEIGHT = 264;

function arrangeCluster(ids: string[], allNodes: Map<string, RelationNode>) {
  const nodes: RawClusterNode[] = [];
  const rings: RawRing[] = [];
  let radius = 0;

  if (ids.length === 2) {
    // Balance a two-node constellation symmetrically around its midpoint.
    const halfSpan = RING_SPACING * 0.5;
    nodes.push(
      { id: ids[0], x: -halfSpan, y: 0, isClusterHub: true, ringIndex: 0, angle: Math.PI },
      { id: ids[1], x: halfSpan, y: 0, isClusterHub: false, ringIndex: 1, angle: 0 },
    );
    radius = halfSpan;
  } else if (ids.length === 3 && allNodes.get(ids[1])?.neighbors.has(ids[2])) {
    // Arrange a closed 3-node triad as a balanced celestial triangle so chords never cross the hub.
    const r = RING_SPACING * 0.72;
    const angles = [-Math.PI / 2, Math.PI / 6, (5 * Math.PI) / 6];
    for (let i = 0; i < 3; i++) {
      nodes.push({
        id: ids[i],
        x: Math.cos(angles[i]) * r,
        y: Math.sin(angles[i]) * r,
        isClusterHub: i === 0,
        ringIndex: i === 0 ? 0 : 1,
        angle: angles[i],
      });
    }
    radius = r;
    rings.push({ radius: r, x: 0, y: 0, ringIndex: 1, nodeCount: 3 });
  } else {
    nodes.push({ id: ids[0], x: 0, y: 0, isClusterHub: true, ringIndex: 0, angle: 0 });
    for (let start = 1, ring = 0; start < ids.length; ring++) {
      radius += RING_SPACING;
      const count = Math.min(ids.length - start, Math.floor((2 * Math.PI * radius) / 96));
      const phase = count <= 2 ? 0 : -Math.PI / 2 + ((ring % 2) * Math.PI) / count;
      for (let index = 0; index < count; index++) {
        const angle = phase + index * ((2 * Math.PI) / count);
        nodes.push({
          id: ids[start + index],
          x: Math.cos(angle) * radius,
          y: Math.sin(angle) * radius,
          isClusterHub: false,
          ringIndex: ring + 1,
          angle,
        });
      }
      if (count >= 3) rings.push({ radius, x: 0, y: 0, ringIndex: ring + 1, nodeCount: count });
      start += count;
    }
  }

  let extentX = 0;
  let extentY = 0;
  for (const n of nodes) {
    extentX = Math.max(extentX, Math.abs(n.x));
    extentY = Math.max(extentY, Math.abs(n.y));
  }
  const width = (extentX + CLUSTER_PADDING) * 2;
  const height = Math.max(MIN_CLUSTER_HEIGHT, (extentY + CLUSTER_PADDING) * 2);

  return {
    nodes,
    rings,
    hubId: ids[0],
    outerRadius: Math.max(radius, Math.hypot(extentX, extentY)),
    width,
    height,
    area: width * height,
  };
}

function chooseSelfLoopAngle(origin: Point, neighborPoints: Point[]): number {
  if (neighborPoints.length === 0) return -Math.PI / 2;
  const angles = neighborPoints
    .map((pt) => Math.atan2(pt.y - origin.y, pt.x - origin.x))
    .sort((a, b) => a - b);

  // Pick the widest open angular gap, favoring upper-hemisphere gaps and
  // avoiding +PI/2 where the node's own name badge sits.
  let bestAngle = -Math.PI / 4;
  let bestScore = -Infinity;
  for (let i = 0; i < angles.length; i++) {
    const start = angles[i];
    const end = i + 1 < angles.length ? angles[i + 1] : angles[0] + Math.PI * 2;
    const gap = end - start;
    const mid = start + gap / 2;
    const normalized = Math.atan2(Math.sin(mid), Math.cos(mid));
    const downDistance = Math.abs(Math.atan2(Math.sin(normalized - Math.PI / 2), Math.cos(normalized - Math.PI / 2)));
    const labelPenalty = downDistance < 0.85 ? 0.85 : 0;
    const upperBonus = Math.sin(normalized) < -0.15 ? 0.18 : 0;
    const score = gap + upperBonus - labelPenalty;
    if (score > bestScore) {
      bestScore = score;
      bestAngle = normalized;
    }
  }
  return bestAngle;
}

function quadraticArc(from: Point, to: Point, bend: number): { path: string; mid: Point } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy) || 1;
  const nx = -dy / dist;
  const ny = dx / dist;
  const cx = (from.x + to.x) / 2 + nx * bend;
  const cy = (from.y + to.y) / 2 + ny * bend;
  return {
    path: `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${to.x.toFixed(1)} ${to.y.toFixed(1)}`,
    mid: {
      x: 0.25 * from.x + 0.5 * cx + 0.25 * to.x,
      y: 0.25 * from.y + 0.5 * cy + 0.25 * to.y,
    },
  };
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

  const rawClusters: ReturnType<typeof arrangeCluster>[] = [];
  if (focus) {
    rawClusters.push(arrangeCluster([focus.id, ...[...focus.neighbors].sort(compareIds)], nodes));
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
      rawClusters.push(arrangeCluster(cluster, nodes));
    }
    rawClusters.sort((a, b) => b.area - a.area);
  }

  const maxDegree = Math.max(1, ...[...nodes.values()].map((node) => node.neighbors.size));
  const totalArea = rawClusters.reduce((total, cluster) => total + cluster.area, 0);
  const largestWidth = rawClusters[0]?.width ?? 0;
  const minimumWidth = wide ? largestWidth + (rawClusters[1]?.width ?? 0) : largestWidth;
  const rowWidthLimit = Math.max(minimumWidth, Math.sqrt(totalArea * (wide ? 1.65 : 0.85)));

  // Pack clusters into balanced rows, centering smaller rows horizontally and
  // aligning constellations to the optical midline of their row.
  const rows: Array<{ clusters: typeof rawClusters; width: number; height: number }> = [];
  let currentRow: { clusters: typeof rawClusters; width: number; height: number } = { clusters: [], width: 0, height: 0 };
  for (const cluster of rawClusters) {
    if (currentRow.clusters.length > 0 && currentRow.width + cluster.width > rowWidthLimit) {
      rows.push(currentRow);
      currentRow = { clusters: [], width: 0, height: 0 };
    }
    currentRow.clusters.push(cluster);
    currentRow.width += cluster.width;
    currentRow.height = Math.max(currentRow.height, cluster.height);
  }
  if (currentRow.clusters.length > 0) rows.push(currentRow);

  const widestRow = rows.reduce((max, r) => Math.max(max, r.width), 0);
  const positions = new Map<string, PositionedNode>();
  const rings: OrbitRing[] = [];
  const clusters: ClusterHalo[] = [];
  const clusterCenters = new Map<number, Point>();

  let yCursor = 0;
  let clusterId = 0;
  for (const row of rows) {
    let xCursor = (widestRow - row.width) / 2;
    const rowCenterY = yCursor + row.height / 2;
    for (const cluster of row.clusters) {
      const cx = xCursor + cluster.width / 2;
      const cy = rowCenterY;
      clusterCenters.set(clusterId, { x: cx, y: cy });
      clusters.push({
        clusterId,
        hubId: cluster.hubId,
        x: cx,
        y: cy,
        radius: Math.max(58, cluster.outerRadius + 28),
        nodeCount: cluster.nodes.length,
      });
      for (const node of cluster.nodes) {
        const meta = nodes.get(node.id);
        const degreeNorm = Math.sqrt((meta?.neighbors.size ?? 0) / maxDegree);
        const salience = meta?.salience ?? 0.5;
        const weight = clamp(0.68 * degreeNorm + 0.32 * salience, 0, 1);
        positions.set(node.id, {
          id: node.id,
          x: node.x + cx,
          y: node.y + cy,
          clusterId,
          isClusterHub: node.isClusterHub,
          ringIndex: node.ringIndex,
          weight,
          angle: node.angle,
        });
      }
      for (const ring of cluster.rings) {
        rings.push({
          x: ring.x + cx,
          y: ring.y + cy,
          radius: ring.radius,
          clusterId,
          ringIndex: ring.ringIndex,
          nodeCount: ring.nodeCount,
        });
      }
      xCursor += cluster.width;
      clusterId++;
    }
    yCursor += row.height;
  }

  // Group relations per undirected endpoint pair while summarizing node & edge sentiments.
  const sentiments = new Map<string, SentimentRange>();
  const groupedEdges = new Map<string, {
    source: string;
    target: string;
    relations: CortexRelation[];
    active: boolean;
    sentimentRange: SentimentRange;
    hasSourceToTarget: boolean;
    hasTargetToSource: boolean;
    hasContradiction: boolean;
  }>();

  for (const relation of focus?.relations ?? relations) {
    const [source, target] = [relation.sourceEntityId, relation.targetEntityId].sort();
    const range = getRelationSentimentRange(relation);
    sentiments.set(source, extendRange(sentiments.get(source), range));
    if (source !== target) sentiments.set(target, extendRange(sentiments.get(target), range));

    const key = JSON.stringify([source, target]);
    const isForward = relation.sourceEntityId === source;
    const existing = groupedEdges.get(key);
    if (existing) {
      existing.relations.push(relation);
      existing.active ||= relation.status === "active";
      existing.sentimentRange = extendRange(existing.sentimentRange, range);
      existing.hasSourceToTarget ||= isForward;
      existing.hasTargetToSource ||= !isForward;
      existing.hasContradiction ||= relation.contradictionFlag !== "none";
    } else {
      groupedEdges.set(key, {
        source,
        target,
        relations: [relation],
        active: relation.status === "active",
        sentimentRange: range,
        hasSourceToTarget: isForward,
        hasTargetToSource: !isForward,
        hasContradiction: relation.contradictionFlag !== "none",
      });
    }
  }

  // Precompute visible neighbor coordinates for collision-free self-loop orientation.
  const visibleNeighbors = new Map<string, Point[]>();
  for (const group of groupedEdges.values()) {
    if (group.source === group.target) continue;
    const fromPos = positions.get(group.source);
    const toPos = positions.get(group.target);
    if (!fromPos || !toPos) continue;
    const listA = visibleNeighbors.get(group.source) ?? [];
    listA.push(toPos);
    visibleNeighbors.set(group.source, listA);
    const listB = visibleNeighbors.get(group.target) ?? [];
    listB.push(fromPos);
    visibleNeighbors.set(group.target, listB);
  }

  const edges = new Map<string, RelationEdge>();
  for (const [key, group] of groupedEdges) {
    const fromPos = positions.get(group.source)!;
    const toPos = positions.get(group.target)!;
    const activeRels = group.relations.filter((r) => r.status === "active");
    const candidateRels = activeRels.length > 0 ? activeRels : group.relations;
    const strongest = candidateRels.reduce((best, r) => (relationWeight(r) > relationWeight(best) ? r : best), candidateRels[0]);
    const strength = relationWeight(strongest);
    const sentiment = getSentimentTone(group.sentimentRange);
    const reciprocal = group.source !== group.target && group.hasSourceToTarget && group.hasTargetToSource;
    const selfLoop = group.source === group.target;

    // Orient path endpoints along logical flow direction when directed so
    // tangent arrows and shimmer naturally follow the relationship direction.
    let start = fromPos;
    let end = toPos;
    let direction: EdgeDirection = "directed";
    if (selfLoop) {
      direction = "self";
    } else if (focus) {
      const focusIsSource = group.source === focus.id;
      const focusOut = focusIsSource ? group.hasSourceToTarget : group.hasTargetToSource;
      const focusIn = focusIsSource ? group.hasTargetToSource : group.hasSourceToTarget;
      direction = focusOut && focusIn ? "both" : focusOut ? "outgoing" : "incoming";
      const focusPos = focusIsSource ? fromPos : toPos;
      const peerPos = focusIsSource ? toPos : fromPos;
      if (direction === "incoming") {
        start = peerPos;
        end = focusPos;
      } else {
        start = focusPos;
        end = peerPos;
      }
    } else if (reciprocal) {
      direction = "both";
    } else if (!group.hasSourceToTarget && group.hasTargetToSource) {
      start = toPos;
      end = fromPos;
    }

    if (selfLoop) {
      const loopAngle = chooseSelfLoopAngle(fromPos, visibleNeighbors.get(group.source) ?? []);
      const dirX = Math.cos(loopAngle);
      const dirY = Math.sin(loopAngle);
      const perpX = -dirY;
      const perpY = dirX;
      const reach = 56;
      const spread = 34;
      const c1x = fromPos.x + dirX * reach - perpX * spread;
      const c1y = fromPos.y + dirY * reach - perpY * spread;
      const c2x = fromPos.x + dirX * reach + perpX * spread;
      const c2y = fromPos.y + dirY * reach + perpY * spread;
      const path = `M ${fromPos.x.toFixed(1)} ${fromPos.y.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${fromPos.x.toFixed(1)} ${fromPos.y.toFixed(1)}`;
      const mid = { x: fromPos.x + dirX * (reach * 0.75), y: fromPos.y + dirY * (reach * 0.75) };
      edges.set(key, {
        key,
        source: group.source,
        target: group.target,
        path,
        echoPath: null,
        mid,
        tangentAngle: loopAngle + Math.PI / 2,
        active: group.active,
        sentiment,
        sentimentRange: group.sentimentRange,
        strength,
        count: group.relations.length,
        reciprocal: false,
        selfLoop: true,
        hasContradiction: group.hasContradiction,
        primaryLabel: formatRelationBrief(strongest),
        direction,
      });
      continue;
    }

    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const dist = Math.hypot(dx, dy) || 1;
    const tangentAngle = Math.atan2(dy, dx);
    let bend: number;
    let echoPath: string | null = null;

    if (focus) {
      // Gentle consistent astrolabe sweep around the focal hub.
      bend = Math.min(20, dist * 0.1);
      if (group.relations.length >= 2) {
        echoPath = quadraticArc(start, end, -bend * 0.95).path;
      }
    } else {
      const clusterCenter = clusterCenters.get(fromPos.clusterId) ?? { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
      const isSpoke = fromPos.isClusterHub || toPos.isClusterHub;
      if (isSpoke) {
        bend = Math.min(13, dist * 0.08);
      } else {
        // Bow inter-node chords away from the cluster hub so they orbit rather than slash across it.
        const nx = -dy / dist;
        const ny = dx / dist;
        const mx = (start.x + end.x) / 2;
        const my = (start.y + end.y) / 2;
        const dot = (mx - clusterCenter.x) * nx + (my - clusterCenter.y) * ny;
        const outward = dot >= 0 ? 1 : -1;
        bend = outward * Math.min(34, dist * 0.19);
      }
      if (group.relations.length >= 2) {
        const echoOffset = Math.min(16, dist * 0.13);
        const echoBend = bend >= 0 ? bend - echoOffset : bend + echoOffset;
        echoPath = quadraticArc(start, end, echoBend).path;
      }
    }

    const arc = quadraticArc(start, end, bend);
    edges.set(key, {
      key,
      source: group.source,
      target: group.target,
      path: arc.path,
      echoPath,
      mid: arc.mid,
      tangentAngle,
      active: group.active,
      sentiment,
      sentimentRange: group.sentimentRange,
      strength,
      count: group.relations.length,
      reciprocal,
      selfLoop: false,
      hasContradiction: group.hasContradiction,
      primaryLabel: formatRelationBrief(strongest),
      direction,
    });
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
    clusters,
    edges,
    sentiments,
    center,
    width: positions.size ? 2 * Math.max(center.x - minX, maxX - center.x) : 0,
    height: positions.size ? 2 * Math.max(center.y - minY, maxY - center.y) : 0,
  };
}
