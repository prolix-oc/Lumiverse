import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { Maximize, Minus, Plus } from "lucide-react";
import CortexEntityIcon from "./CortexEntityIcon";
import type { Point, RelationNode, SentimentTone, layoutRelationWeb } from "./cortex-relation-web";
import styles from "./CortexRelationWeb.module.css";

interface Camera extends Point {
  zoom: number;
}

const FIT: Camera = { x: 0, y: 0, zoom: 1 };
const ZOOM_STEP = 1.35;
const zeroSize = { width: 0, height: 0 };

interface Props {
  layout: ReturnType<typeof layoutRelationWeb>;
  nodes: Map<string, RelationNode>;
  sentiments: Map<string, { tone: SentimentTone; label: string }>;
  focusId: string | undefined;
  onSelect: (id: string) => void;
  typeLabel: (type: string) => string;
  onWidthChange: (wide: boolean) => void;
}

export default function CortexRelationCanvas({ layout, nodes, sentiments, focusId, onSelect, typeLabel, onWidthChange }: Props) {
  const { t } = useTranslation("panels", { keyPrefix: "memoryCortexPanel.relationWeb" });
  const viewportRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(zeroSize);
  const [camera, setCamera] = useState(FIT);
  const gesture = useRef({
    pointers: new Map<number, Point>(),
    start: { x: 0, y: 0 },
    moved: false,
  });

  useLayoutEffect(() => {
    const viewport = viewportRef.current!;
    function measure() {
      const { clientWidth: width, clientHeight: height } = viewport;
      setSize((previous) => previous.width === width && previous.height === height ? previous : { width, height });
      onWidthChange(width >= 475);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [onWidthChange]);

  const fitScale = Math.min(
    size.width >= 475 ? 1.35 : 1.1,
    Math.max(size.width - Math.min(size.width * 0.31, 120), 1) / Math.max(layout.width, 1),
    Math.max(size.height - 70, 1) / Math.max(layout.height, 1),
  );
  const maxZoom = 2 / fitScale;

  function contain(next: Camera): Camera {
    const scale = next.zoom * fitScale;
    const maxX = Math.max(0, (size.width + layout.width * scale) / 2 - 24);
    const maxY = Math.max(0, (size.height + layout.height * scale) / 2 - 24);
    return { ...next, x: Math.max(-maxX, Math.min(maxX, next.x)), y: Math.max(-maxY, Math.min(maxY, next.y)) };
  }

  const view = contain({ ...camera, zoom: Math.min(camera.zoom, maxZoom) });
  const scale = view.zoom * fitScale;
  const origin = {
    x: size.width / 2 + view.x - layout.center.x * scale,
    y: size.height / 2 + view.y - layout.center.y * scale,
  };

  function changeCamera(ratio: number, from: Point, to = from) {
    setCamera((previous) => {
      const current = contain({ ...previous, zoom: Math.min(previous.zoom, maxZoom) });
      const zoom = Math.max(1, Math.min(maxZoom, current.zoom * ratio));
      const change = zoom / current.zoom;
      return contain({
        zoom,
        x: to.x + (current.x - from.x) * change,
        y: to.y + (current.y - from.y) * change,
      });
    });
  }

  function pointerPosition(event: PointerEvent<HTMLDivElement>): Point {
    // The drawer can be CSS-zoomed. Convert screen pixels to the viewport's
    // coordinate system, with its center as the zoom origin.
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * size.width / rect.width - size.width / 2,
      y: (event.clientY - rect.top) * size.height / rect.height - size.height / 2,
    };
  }

  function startPointer(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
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

  const center = { x: 0, y: 0 };
  const compactNodes = scale < 0.61;
  const dotSize = Math.max(6, Math.min(32, scale * 40));

  return (
    <div className={styles.canvas} data-focused={Boolean(focusId)}>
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
        onClickCapture={(event) => {
          if (event.detail && gesture.current.moved) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          switch (event.key) {
            case "+": case "=": changeCamera(ZOOM_STEP, center); break;
            case "-": changeCamera(1 / ZOOM_STEP, center); break;
            case "Home": setCamera(FIT); break;
            case "ArrowLeft": changeCamera(1, center, { x: 40, y: 0 }); break;
            case "ArrowRight": changeCamera(1, center, { x: -40, y: 0 }); break;
            case "ArrowUp": changeCamera(1, center, { x: 0, y: 40 }); break;
            case "ArrowDown": changeCamera(1, center, { x: 0, y: -40 }); break;
            default: return;
          }
          event.preventDefault();
        }}
      >
        <svg className={styles.lines} width="100%" height="100%" aria-hidden="true">
          <g transform={`translate(${origin.x} ${origin.y}) scale(${scale})`}>
            {layout.rings.map(({ x, y, radius }) => (
              <circle key={`${x}:${y}:${radius}`} cx={x} cy={y} r={radius} className={styles.ring} />
            ))}
            {[...layout.edges].map(([key, { path, active }]) => (
              <path key={key} d={path} className={styles.edge} data-active={active} />
            ))}
          </g>
        </svg>
        {size.width > 0 && layout.positions.map((position) => {
          const node = nodes.get(position.id)!;
          const sentiment = sentiments.get(node.id)!;
          const selected = focusId === node.id;
          const x = origin.x + position.x * scale;
          const y = origin.y + position.y * scale;
          const nodeSize = selected ? 36 : dotSize;
          return (
            <button
              key={node.id}
              type="button"
              className={styles.node}
              data-entity-type={node.type}
              data-sentiment={sentiment.tone}
              data-compact={compactNodes && !selected}
              aria-label={t("nodeLabel", { name: node.name, type: typeLabel(node.type) })}
              aria-description={sentiment.label}
              aria-pressed={selected}
              title={`${node.name} · ${sentiment.label}`}
              autoFocus={selected}
              style={{ left: x, top: y, "--node-size": `${nodeSize}px`,
                "--target-size": `${Math.max(nodeSize, Math.min(44, scale * 90))}px` } as CSSProperties}
              onClick={() => onSelect(node.id)}
              onFocus={(event) => {
                if (!event.currentTarget.matches(":focus-visible")) return;
                const nextX = Math.max(32, Math.min(size.width - 32, x));
                const nextY = Math.max(25, Math.min(size.height - 38, y));
                if (nextX !== x || nextY !== y) changeCamera(1, center, { x: nextX - x, y: nextY - y });
              }}
            >
              <span className={styles.nodeDot}>
                {nodeSize >= 19
                  ? <CortexEntityIcon entityType={node.type} size={Math.round(nodeSize * 0.52)} aria-hidden="true" />
                  : <span className={styles.sentimentDot} aria-hidden="true" />}
              </span>
              <span className={styles.nodeName}>{node.name}</span>
            </button>
          );
        })}
      </div>
      <div className={styles.canvasFooter}>
        <span>{t("panHint")}</span>
        <div className={styles.zoomControls} role="group" aria-label={t("zoomControls")}>
          <button type="button" aria-label={t("zoomOut")} title={t("zoomOut")} disabled={view.zoom <= 1}
            onClick={() => changeCamera(1 / ZOOM_STEP, center)}><Minus size={16} /></button>
          <button type="button" aria-label={t("fit")} title={t("fit")} onClick={() => setCamera(FIT)}><Maximize size={14} /></button>
          <button type="button" aria-label={t("zoomIn")} title={t("zoomIn")} disabled={view.zoom >= maxZoom}
            onClick={() => changeCamera(ZOOM_STEP, center)}><Plus size={16} /></button>
        </div>
      </div>
    </div>
  );
}
