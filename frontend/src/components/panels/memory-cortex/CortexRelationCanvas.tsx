import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { Maximize, Minus, Plus } from "lucide-react";
import CortexEntityIcon from "./CortexEntityIcon";
import type { Point, RelationNode, SentimentTone, layoutRelationWeb } from "./cortex-relation-web";
import styles from "./CortexRelationWeb.module.css";

interface Camera extends Point {
  zoom: number;
}

export type RelationSpotlight =
  | { kind: "type"; value: string }
  | { kind: "sentiment"; value: SentimentTone };

export interface RelationHoverTarget {
  nodeId: string;
  selfLoop?: boolean;
}

const FIT: Camera = { x: 0, y: 0, zoom: 1 };
const ZOOM_STEP = 1.35;
const zeroSize = { width: 0, height: 0 };

interface Props {
  layout: ReturnType<typeof layoutRelationWeb>;
  nodes: Map<string, RelationNode>;
  sentiments: Map<string, { tone: SentimentTone; label: string }>;
  focusId: string | undefined;
  focusType: string | undefined;
  hoverTarget: RelationHoverTarget | null;
  onHoverChange: (target: RelationHoverTarget | null) => void;
  spotlight: RelationSpotlight | null;
  onSelect: (id: string) => void;
  typeLabel: (type: string) => string;
  onWidthChange: (wide: boolean) => void;
}

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

export default function CortexRelationCanvas({
  layout,
  nodes,
  sentiments,
  focusId,
  focusType,
  hoverTarget,
  onHoverChange,
  spotlight,
  onSelect,
  typeLabel,
  onWidthChange,
}: Props) {
  const { t } = useTranslation("panels", { keyPrefix: "memoryCortexPanel.relationWeb" });
  const viewportRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(zeroSize);
  const [camera, setCamera] = useState(FIT);
  const animFrame = useRef<number | null>(null);
  const gesture = useRef({
    pointers: new Map<number, Point>(),
    start: { x: 0, y: 0 },
    moved: false,
  });

  const cancelAnimation = useCallback(() => {
    if (animFrame.current !== null) {
      cancelAnimationFrame(animFrame.current);
      animFrame.current = null;
    }
  }, []);

  useEffect(() => cancelAnimation, [cancelAnimation]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current!;
    function measure() {
      const { clientWidth: width, clientHeight: height } = viewport;
      setSize((previous) => (previous.width === width && previous.height === height ? previous : { width, height }));
      onWidthChange(width >= 475);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [onWidthChange]);

  const horizMargin = size.width < 475 ? Math.min(size.width * 0.34, 136) : Math.min(size.width * 0.28, 124);
  const vertMargin = size.height >= 340 ? 84 : 74;
  const fitScale = Math.min(
    size.width >= 475 ? 1.35 : 1.12,
    Math.max(size.width - horizMargin, 1) / Math.max(layout.width, 1),
    Math.max(size.height - vertMargin, 1) / Math.max(layout.height, 1),
  );
  const maxZoom = Math.max(1.5, 2.2 / fitScale);

  const contain = useCallback((next: Camera): Camera => {
    const scale = next.zoom * fitScale;
    const maxX = Math.max(0, (size.width + layout.width * scale) / 2 - 24);
    const maxY = Math.max(0, (size.height + layout.height * scale) / 2 - 24);
    return {
      ...next,
      x: Math.max(-maxX, Math.min(maxX, next.x)),
      y: Math.max(-maxY, Math.min(maxY, next.y)),
    };
  }, [fitScale, layout.height, layout.width, size.height, size.width]);

  const view = contain({ ...camera, zoom: Math.min(camera.zoom, maxZoom) });
  const scale = view.zoom * fitScale;
  const origin = {
    x: size.width / 2 + view.x - layout.center.x * scale,
    y: size.height / 2 - 4 + view.y - layout.center.y * scale,
  };

  const animateToCamera = useCallback((target: Camera) => {
    cancelAnimation();
    const clampedTarget = contain({ ...target, zoom: Math.max(1, Math.min(maxZoom, target.zoom)) });
    if (prefersReducedMotion()) {
      setCamera(clampedTarget);
      return;
    }
    const startCamera = view;
    const startTime = performance.now();
    const duration = 180;
    function step(now: number) {
      const progress = Math.min(1, (now - startTime) / duration);
      const ease = 1 - (1 - progress) ** 3;
      setCamera({
        x: startCamera.x + (clampedTarget.x - startCamera.x) * ease,
        y: startCamera.y + (clampedTarget.y - startCamera.y) * ease,
        zoom: startCamera.zoom + (clampedTarget.zoom - startCamera.zoom) * ease,
      });
      if (progress < 1) {
        animFrame.current = requestAnimationFrame(step);
      } else {
        animFrame.current = null;
      }
    }
    animFrame.current = requestAnimationFrame(step);
  }, [cancelAnimation, contain, maxZoom, view]);

  const changeCamera = useCallback((ratio: number, from: Point, to = from, smooth = false) => {
    cancelAnimation();
    const computeNext = (previous: Camera) => {
      const current = contain({ ...previous, zoom: Math.min(previous.zoom, maxZoom) });
      const zoom = Math.max(1, Math.min(maxZoom, current.zoom * ratio));
      const change = zoom / current.zoom;
      return contain({
        zoom,
        x: to.x + (current.x - from.x) * change,
        y: to.y + (current.y - from.y) * change,
      });
    };
    if (smooth) {
      animateToCamera(computeNext(view));
    } else {
      setCamera(computeNext);
    }
  }, [animateToCamera, cancelAnimation, contain, maxZoom, view]);

  // Support trackpad pinch & Ctrl/Meta+Wheel zoom without hijacking normal scroll.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    function handleWheel(event: WheelEvent) {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = viewport!.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const point: Point = {
        x: ((event.clientX - rect.left) * size.width) / rect.width - size.width / 2,
        y: ((event.clientY - rect.top) * size.height) / rect.height - size.height / 2,
      };
      const factor = Math.exp(-event.deltaY * 0.008);
      changeCamera(factor, point, point, false);
    }
    viewport.addEventListener("wheel", handleWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", handleWheel);
  }, [changeCamera, size.height, size.width]);

  function pointerPosition(event: PointerEvent<HTMLDivElement>): Point {
    // The drawer can be CSS-zoomed. Convert screen pixels to the viewport's
    // coordinate system, with its center as the zoom origin.
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) * size.width) / rect.width - size.width / 2,
      y: ((event.clientY - rect.top) * size.height) / rect.height - size.height / 2,
    };
  }

  function startPointer(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    cancelAnimation();
    const { pointers } = gesture.current;
    if (pointers.size >= 2) return;
    const point = pointerPosition(event);
    if (!pointers.size) {
      gesture.current.start = point;
      gesture.current.moved = false;
    }
    pointers.set(event.pointerId, point);
  }

  function movePointer(event: PointerEvent<HTMLDivElement>) {
    const { pointers, start, moved } = gesture.current;
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const next = pointerPosition(event);
    pointers.set(event.pointerId, next);
    if (!moved && pointers.size === 1 && Math.hypot(next.x - start.x, next.y - start.y) < 5) return;
    if (!moved || !event.currentTarget.hasPointerCapture(event.pointerId)) {
      for (const id of pointers.keys()) event.currentTarget.setPointerCapture(id);
      gesture.current.moved = true;
    }

    const second = [...pointers.entries()].find(([id]) => id !== event.pointerId)?.[1];
    if (!second) {
      changeCamera(1, moved ? previous : start, next);
      return;
    }
    const before = Math.hypot(previous.x - second.x, previous.y - second.y);
    const after = Math.hypot(next.x - second.x, next.y - second.y);
    changeCamera(before > 1 ? after / before : 1, {
      x: (previous.x + second.x) / 2,
      y: (previous.y + second.y) / 2,
    }, {
      x: (next.x + second.x) / 2,
      y: (next.y + second.y) / 2,
    });
  }

  function endPointer(event: PointerEvent<HTMLDivElement>) {
    gesture.current.pointers.delete(event.pointerId);
  }

  // Determine synaptic highlight sets from hover or legend spotlight.
  const activeHover = hoverTarget && layout.positions.some((p) => p.id === hoverTarget.nodeId) ? hoverTarget : null;

  const { highlightedNodes, highlightedEdges, hasDimming } = useMemo(() => {
    const hiNodes = new Set<string>();
    const hiEdges = new Set<string>();

    if (activeHover) {
      const hoverId = activeHover.nodeId;
      if (focusId) {
        // Hovering the central focus node keeps the entire focused constellation bright.
        // Only hovering a neighbor (or a self-loop row in the inspector) isolates an edge.
        if (hoverId === focusId && !activeHover.selfLoop) {
          return { highlightedNodes: hiNodes, highlightedEdges: hiEdges, hasDimming: false };
        }
        hiNodes.add(focusId);
        hiNodes.add(hoverId);
        for (const edge of layout.edges.values()) {
          if (activeHover.selfLoop && edge.selfLoop && edge.source === focusId) {
            hiEdges.add(edge.key);
          } else if (!activeHover.selfLoop && hoverId !== focusId && (edge.source === hoverId || edge.target === hoverId)) {
            hiEdges.add(edge.key);
          }
        }
        return { highlightedNodes: hiNodes, highlightedEdges: hiEdges, hasDimming: hiEdges.size > 0 };
      }

      hiNodes.add(hoverId);
      for (const edge of layout.edges.values()) {
        if (edge.source === hoverId || edge.target === hoverId) {
          hiEdges.add(edge.key);
          hiNodes.add(edge.source);
          hiNodes.add(edge.target);
        }
      }
      return { highlightedNodes: hiNodes, highlightedEdges: hiEdges, hasDimming: true };
    }

    if (spotlight) {
      for (const pos of layout.positions) {
        const node = nodes.get(pos.id);
        if (!node) continue;
        if (spotlight.kind === "type" && node.type === spotlight.value) hiNodes.add(pos.id);
        if (spotlight.kind === "sentiment" && sentiments.get(pos.id)?.tone === spotlight.value) hiNodes.add(pos.id);
      }
      for (const edge of layout.edges.values()) {
        if (spotlight.kind === "sentiment" && edge.sentiment === spotlight.value) {
          hiEdges.add(edge.key);
          hiNodes.add(edge.source);
          hiNodes.add(edge.target);
        } else if (spotlight.kind === "type" && hiNodes.has(edge.source) && hiNodes.has(edge.target)) {
          hiEdges.add(edge.key);
        }
      }
      return { highlightedNodes: hiNodes, highlightedEdges: hiEdges, hasDimming: hiNodes.size > 0 || hiEdges.size > 0 };
    }

    return { highlightedNodes: hiNodes, highlightedEdges: hiEdges, hasDimming: false };
  }, [activeHover, focusId, layout.edges, layout.positions, nodes, sentiments, spotlight]);

  // Painter's order: dimmed edges first, highlighted edges on top.
  const orderedEdges = useMemo(() => {
    const list = [...layout.edges.values()];
    if (!hasDimming) return list;
    return list.sort((a, b) => Number(highlightedEdges.has(a.key)) - Number(highlightedEdges.has(b.key)));
  }, [hasDimming, highlightedEdges, layout.edges]);

  const center = { x: 0, y: 0 };
  const compactNodes = focusId ? scale < 0.54 : scale < 0.74;
  const dotSize = Math.max(8, Math.min(32, scale * 40));

  return (
    <div
      className={styles.canvas}
      data-focused={Boolean(focusId)}
      data-entity-type={focusType}
      data-dimming={hasDimming}
    >
      <div
        ref={viewportRef}
        className={styles.viewport}
        role="group"
        aria-label={t("viewport")}
        tabIndex={0}
        onPointerDown={startPointer}
        onPointerMove={movePointer}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onPointerLeave={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) endPointer(event);
        }}
        onLostPointerCapture={(event) => {
          if (event.target === event.currentTarget) endPointer(event);
        }}
        onDoubleClick={(event) => {
          if (event.target === event.currentTarget) animateToCamera(FIT);
        }}
        onClickCapture={(event) => {
          if (event.detail && gesture.current.moved) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          switch (event.key) {
            case "+":
            case "=":
              changeCamera(ZOOM_STEP, center, center, true);
              break;
            case "-":
              changeCamera(1 / ZOOM_STEP, center, center, true);
              break;
            case "Home":
              animateToCamera(FIT);
              break;
            case "ArrowLeft":
              changeCamera(1, center, { x: 40, y: 0 });
              break;
            case "ArrowRight":
              changeCamera(1, center, { x: -40, y: 0 });
              break;
            case "ArrowUp":
              changeCamera(1, center, { x: 0, y: 40 });
              break;
            case "ArrowDown":
              changeCamera(1, center, { x: 0, y: -40 });
              break;
            default:
              return;
          }
          event.preventDefault();
        }}
      >
        <svg className={styles.lines} width="100%" height="100%" aria-hidden="true">
          <g transform={`translate(${origin.x} ${origin.y}) scale(${scale})`}>
            {/* Subtle inner reference ring in focused mode */}
            {focusId && layout.clusters.map((cluster) => (
              <circle
                key={`inner:${cluster.clusterId}`}
                cx={cluster.x}
                cy={cluster.y}
                r={cluster.radius * 0.42}
                className={styles.innerAstrolabeRing}
              />
            ))}

            {/* Astrolabe orbit rings + subtle cardinal ticks */}
            {layout.rings.map((ring) => {
              const tickIn = ring.radius - 4;
              const tickOut = ring.radius + 4;
              return (
                <g key={`${ring.x}:${ring.y}:${ring.radius}`} className={styles.ringGroup}>
                  <circle cx={ring.x} cy={ring.y} r={ring.radius} className={styles.ring} />
                  {(focusId || ring.ringIndex === 1) && (
                    <g className={styles.ringTicks}>
                      <line x1={ring.x} y1={ring.y - tickOut} x2={ring.x} y2={ring.y - tickIn} />
                      <line x1={ring.x} y1={ring.y + tickIn} x2={ring.x} y2={ring.y + tickOut} />
                      <line x1={ring.x - tickOut} y1={ring.y} x2={ring.x - tickIn} y2={ring.y} />
                      <line x1={ring.x + tickIn} y1={ring.y} x2={ring.x + tickOut} y2={ring.y} />
                    </g>
                  )}
                </g>
              );
            })}

            {/* Crisp single-pass curved synaptic filaments */}
            {orderedEdges.map((edge) => {
              const isHighlighted = highlightedEdges.has(edge.key);
              const isDimmed = hasDimming && !isHighlighted;
              const coreWidth = (1.15 + edge.strength * 1.55) * (isHighlighted ? 1.2 : 1);
              const showMidGlyph = !edge.selfLoop && (Boolean(focusId) || isHighlighted) && !isDimmed;
              const angleDeg = (edge.tangentAngle * 180) / Math.PI;
              const glyphScale = 1 / Math.max(0.55, Math.min(1.4, scale));

              return (
                <g
                  key={edge.key}
                  className={styles.edgeGroup}
                  data-sentiment={edge.sentiment}
                  data-active={edge.active}
                  data-highlight={isHighlighted}
                  data-dimmed={isDimmed}
                >
                  {edge.echoPath && (
                    <path
                      d={edge.echoPath}
                      className={styles.edgeEcho}
                      data-active={edge.active}
                      style={{ strokeWidth: Math.max(0.95, coreWidth * 0.56) }}
                    />
                  )}
                  <path
                    d={edge.path}
                    className={styles.edge}
                    data-active={edge.active}
                    style={{ strokeWidth: coreWidth }}
                  />
                  {showMidGlyph && (
                    <g transform={`translate(${edge.mid.x} ${edge.mid.y}) rotate(${angleDeg}) scale(${glyphScale})`}>
                      {edge.direction === "both" ? (
                        <path d="M 0 -3.2 L 3.2 0 L 0 3.2 L -3.2 0 Z" className={styles.edgeGem} />
                      ) : (
                        <path d="M -3 -2.7 L 2.6 0 L -3 2.7" className={styles.edgeChevron} />
                      )}
                    </g>
                  )}
                </g>
              );
            })}
          </g>
        </svg>

        {/* Sculpted entity loci positioned via transform to avoid per-frame layout reflow */}
        {size.width > 0 && layout.positions.map((position) => {
          const node = nodes.get(position.id)!;
          const sentiment = sentiments.get(node.id)!;
          const selected = focusId === node.id;
          const isHighlighted = highlightedNodes.has(node.id);
          const isDimmed = hasDimming && !isHighlighted;
          const x = origin.x + position.x * scale;
          const y = origin.y + position.y * scale;

          const baseNodeSize = selected
            ? size.height < 300 ? 38 : 42
            : focusId
              ? Math.max(24, Math.min(34, dotSize * (0.94 + position.weight * 0.14)))
              : Math.max(11, Math.min(36, dotSize * (0.88 + position.weight * 0.34)));

          const targetSize = Math.max(baseNodeSize, Math.min(44, scale * 90));
          const showHalo = selected || (position.isClusterHub && !focusId && node.neighbors.size >= 2);

          return (
            <button
              key={node.id}
              type="button"
              className={styles.node}
              data-entity-type={node.type}
              data-sentiment={sentiment.tone}
              data-compact={compactNodes && !selected}
              data-hub={position.isClusterHub}
              data-highlight={isHighlighted}
              data-dimmed={isDimmed}
              aria-label={t("nodeLabel", { name: node.name, type: typeLabel(node.type) })}
              aria-description={sentiment.label}
              aria-pressed={selected}
              autoFocus={selected}
              style={{
                transform: `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`,
                "--node-size": `${baseNodeSize}px`,
                "--target-size": `${targetSize}px`,
              } as CSSProperties}
              onClick={() => {
                onHoverChange(null);
                onSelect(node.id);
              }}
              onPointerEnter={(event) => {
                if (event.pointerType !== "touch") onHoverChange({ nodeId: node.id });
              }}
              onPointerLeave={(event) => {
                if (event.pointerType !== "touch") onHoverChange(null);
              }}
              onFocus={(event) => {
                if (!event.currentTarget.matches(":focus-visible")) return;
                onHoverChange({ nodeId: node.id });
                const nextX = Math.max(32, Math.min(size.width - 32, x));
                const nextY = Math.max(25, Math.min(size.height - 38, y));
                if (nextX !== x || nextY !== y) changeCamera(1, center, { x: nextX - x, y: nextY - y });
              }}
              onBlur={() => onHoverChange(null)}
            >
              {showHalo && <span className={styles.nodeHalo} aria-hidden="true" />}
              <span className={styles.nodeDot}>
                {baseNodeSize >= 19 ? (
                  <CortexEntityIcon entityType={node.type} size={Math.round(baseNodeSize * 0.48)} aria-hidden="true" />
                ) : (
                  <span className={styles.sentimentDot} aria-hidden="true" />
                )}
              </span>
              <span className={styles.nodeName}>{node.name}</span>
            </button>
          );
        })}
      </div>

      {/* Seamless non-overlapping Astrolabe Control Strip */}
      <div className={styles.canvasBar}>
        <span className={styles.panHint}>{t("panHint")}</span>
        <div className={styles.zoomControls} role="group" aria-label={t("zoomControls")}>
          <button
            type="button"
            aria-label={t("zoomOut")}
            title={t("zoomOut")}
            disabled={view.zoom <= 1.001}
            onClick={() => changeCamera(1 / ZOOM_STEP, center, center, true)}
          >
            <Minus size={15} />
          </button>
          <button
            type="button"
            aria-label={t("fit")}
            title={t("fit")}
            onClick={() => animateToCamera(FIT)}
          >
            <Maximize size={13} />
          </button>
          <button
            type="button"
            aria-label={t("zoomIn")}
            title={t("zoomIn")}
            disabled={view.zoom >= maxZoom - 0.001}
            onClick={() => changeCamera(ZOOM_STEP, center, center, true)}
          >
            <Plus size={15} />
          </button>
        </div>
      </div>
    </div>
  );
}
