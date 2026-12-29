import { useCallback, useMemo, useState, type CSSProperties, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, Network, RotateCcw, Search } from "lucide-react";
import type { CortexEntity, CortexRelation } from "@/api/memory-cortex";
import CortexRelationCanvas, { type RelationHoverTarget, type RelationSpotlight } from "./CortexRelationCanvas";
import CortexEntityIcon from "./CortexEntityIcon";
import {
  getRelationSentimentRange,
  getSentimentTone,
  indexRelations,
  layoutRelationWeb,
  SENTIMENT_TONES,
  type SentimentRange,
  type SentimentTone,
} from "./cortex-relation-web";
import styles from "./CortexRelationWeb.module.css";

interface Props {
  entities: CortexEntity[];
  relations: CortexRelation[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}

function sentimentBarGeometry([low, high]: SentimentRange): { leftPct: number; widthPct: number } {
  const clampScore = (v: number) => Math.max(-1, Math.min(1, v));
  const lo = ((clampScore(low) + 1) / 2) * 100;
  const hi = ((clampScore(high) + 1) / 2) * 100;
  const minSpan = 7;
  const span = Math.max(minSpan, hi - lo);
  const left = Math.max(0, Math.min(100 - span, (lo + hi) / 2 - span / 2));
  return { leftPct: left, widthPct: span };
}

export default function CortexRelationWeb({ entities, relations, selectedId, onSelect }: Props) {
  const { t, i18n } = useTranslation("panels", { keyPrefix: "memoryCortexPanel.relationWeb" });
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [wide, setWide] = useState(false);
  const [hoverTarget, setHoverTarget] = useState<RelationHoverTarget | null>(null);
  const [spotlight, setSpotlight] = useState<RelationSpotlight | null>(null);

  const nodes = useMemo(() => indexRelations(entities, relations), [entities, relations]);
  const focus = selectedId ? nodes.get(selectedId) : undefined;
  const layout = useMemo(() => layoutRelationWeb(nodes, relations, focus, wide), [nodes, relations, focus, wide]);

  const scoreFormat = useMemo(() => new Intl.NumberFormat(i18n.language, {
    maximumFractionDigits: 2,
    signDisplay: "exceptZero",
  }), [i18n.language]);

  const describeSentiment = useCallback((range: SentimentRange) => {
    const [low, high] = range;
    const tone = getSentimentTone(range);
    const score = scoreFormat.format(low);
    return {
      tone,
      range,
      label: t("sentiment.description", {
        tone: t(`sentiment.${tone}`),
        range: low === high ? score : `${score} … ${scoreFormat.format(high)}`,
      }),
    };
  }, [scoreFormat, t]);

  const sentiments = useMemo(() => new Map(Array.from(layout.sentiments, ([id, range]) => [
    id, describeSentiment(range),
  ])), [describeSentiment, layout.sentiments]);

  const focusedSentiment = focus && sentiments.get(focus.id);
  const focusedSpectrum = focusedSentiment ? sentimentBarGeometry(focusedSentiment.range) : null;
  const types = useMemo(() => [...new Set([...nodes.values()].map((node) => node.type))].sort(), [nodes]);
  const hasInactiveEdge = useMemo(() => [...layout.edges.values()].some((edge) => !edge.active), [layout.edges]);

  const term = query.trim().toLocaleLowerCase();
  const matches = useMemo(() => {
    if (!term) return [];
    return [...nodes.values()].filter((node) =>
      node.name.toLocaleLowerCase().includes(term) || node.aliases.some((alias) => alias.toLocaleLowerCase().includes(term)),
    ).sort((a, b) => a.name.localeCompare(b.name));
  }, [nodes, term]);

  const showMatches = searchOpen && Boolean(term);
  const typeLabel = (type: string) => t(`types.${type}`, { defaultValue: type });

  function select(id: string | null) {
    setQuery("");
    setSearchOpen(false);
    setHoverTarget(null);
    setSpotlight(null);
    onSelect(id);
  }

  function toggleSpotlight(next: RelationSpotlight) {
    setSpotlight((current) =>
      current && current.kind === next.kind && current.value === next.value ? null : next,
    );
  }

  if (nodes.size === 0) {
    return (
      <div className={styles.empty}>
        <span className={styles.emptyOrb} aria-hidden="true">
          <Network size={22} strokeWidth={1.5} />
        </span>
        <strong>{t("emptyTitle")}</strong>
        <span>{t("emptyHint")}</span>
      </div>
    );
  }

  return (
    <div className={styles.scroll}>
      <div className={styles.toolbar}>
        <div
          className={styles.search}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setSearchOpen(false);
          }}
        >
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            className={styles.searchInput}
            value={query}
            aria-label={t("search")}
            placeholder={t("search")}
            onChange={(event) => {
              setQuery(event.target.value);
              setSearchOpen(true);
            }}
            onFocus={() => setSearchOpen(true)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && showMatches) {
                event.stopPropagation();
                setSearchOpen(false);
              } else if (event.key === "Enter" && showMatches && matches.length > 0) {
                event.preventDefault();
                select(matches[0].id);
              }
            }}
          />
          {showMatches && (
            <div className={styles.searchResults} aria-label={t("searchResults")}>
              {matches.length === 0 && <div className={styles.noMatches} role="status">{t("noMatches")}</div>}
              {matches.map((node) => (
                <button
                  type="button"
                  className={styles.searchResult}
                  key={node.id}
                  data-entity-type={node.type}
                  onMouseDown={(event) => {
                    // WebKit blurs the search field before clicking an unfocused button.
                    event.preventDefault();
                  }}
                  onClick={() => select(node.id)}
                >
                  <span className={styles.searchBadge} aria-hidden="true">
                    <CortexEntityIcon entityType={node.type} size={13} />
                  </span>
                  <span>{node.name}</span>
                  <small>{typeLabel(node.type)}</small>
                </button>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          className={styles.overview}
          data-active={Boolean(focus)}
          disabled={!focus}
          onClick={() => select(null)}
        >
          <Network size={15} aria-hidden="true" />
          <span>{t("overview")}</span>
        </button>
      </div>

      <div className={styles.body}>
        <CortexRelationCanvas
          key={focus ? `focus:${focus.id}` : "overview"}
          layout={layout}
          nodes={nodes}
          sentiments={sentiments}
          focusId={focus?.id}
          focusType={focus?.type}
          hoverTarget={hoverTarget}
          onHoverChange={setHoverTarget}
          spotlight={spotlight}
          onSelect={select}
          typeLabel={typeLabel}
          onWidthChange={setWide}
        />

        <aside className={styles.inspector} aria-label={t("details")}>
          {focus ? (
            <header className={styles.detailsHeader} data-entity-type={focus.type} data-focused="true">
              <div className={styles.detailsMetaRow}>
                <span className={styles.detailsType}>
                  <CortexEntityIcon entityType={focus.type} size={12} aria-hidden="true" />
                  {typeLabel(focus.type)}
                </span>
                <span className={styles.relationCountPill}>
                  {t("relationCount", { count: focus.relations.length })}
                </span>
              </div>
              <h3>{focus.name}</h3>
              {focusedSentiment && focusedSpectrum && (
                <div className={styles.sentimentSummary} data-sentiment={focusedSentiment.tone}>
                  <span className={styles.sentimentLabel}>
                    <span className={styles.sentimentPulse} aria-hidden="true" />
                    {focusedSentiment.label}
                  </span>
                  <div className={styles.sentimentTrack} aria-hidden="true">
                    <span className={styles.sentimentZero} />
                    <span
                      className={styles.sentimentSpan}
                      style={{
                        left: `${focusedSpectrum.leftPct}%`,
                        width: `${focusedSpectrum.widthPct}%`,
                      }}
                    />
                  </div>
                </div>
              )}
            </header>
          ) : (
            <header className={styles.detailsHeader}>
              <h3>{t("entityCount", { count: nodes.size })}</h3>
              <span className={styles.overviewHint}>{t("overviewHint")}</span>
            </header>
          )}

          {focus && (
            <ul className={styles.connections}>
              {focus.relations.map((relation) => {
                const outgoing = relation.sourceEntityId === focus.id;
                const neighbor = nodes.get(outgoing ? relation.targetEntityId : relation.sourceEntityId)!;
                const isSelf = neighbor === focus;
                const Direction = isSelf ? RotateCcw : outgoing ? ArrowRight : ArrowLeft;
                const relationType = relation.relationType.replaceAll("_", " ");
                const sentiment = describeSentiment(getRelationSentimentRange(relation));
                const strengthPct = Math.round(
                  Math.max(0.18, Math.min(1, Number.isFinite(relation.strength) ? relation.strength : 0.5)) * 100,
                );
                const isInactive = relation.status !== "active";
                const isHighlighted = hoverTarget !== null
                  && hoverTarget.nodeId === neighbor.id
                  && Boolean(hoverTarget.selfLoop) === isSelf;

                const detail = (
                  <>
                    <span
                      className={styles.neighborBadge}
                      data-entity-type={neighbor.type}
                      data-sentiment={sentiment.tone}
                      aria-hidden="true"
                    >
                      <CortexEntityIcon entityType={neighbor.type} size={14} />
                    </span>
                    <span className={styles.connectionText}>
                      <span className={styles.connectionHeadline}>
                        <strong>{neighbor.name}</strong>
                        <Direction size={12} className={styles.direction} aria-hidden="true" />
                        <span className={styles.srOnly}>
                          {t(isSelf ? "selfRelation" : outgoing ? "outgoing" : "incoming")}
                        </span>
                      </span>
                      <span className={styles.connectionSubline}>
                        <span>{relation.relationLabel ? `${relation.relationLabel} · ${relationType}` : relationType}</span>
                        {isInactive && (
                          <span className={styles.statusChip}>
                            {t(`statuses.${relation.status}`, { defaultValue: relation.status })}
                          </span>
                        )}
                      </span>
                      <span className={styles.srOnly}>{sentiment.label}</span>
                    </span>
                    <span
                      className={styles.strengthMeter}
                      style={{ "--strength": `${strengthPct}%` } as CSSProperties}
                      aria-hidden="true"
                    >
                      <span className={styles.strengthFill} />
                    </span>
                  </>
                );

                const hoverHandlers = {
                  onPointerEnter: (event: PointerEvent) => {
                    if (event.pointerType !== "touch") setHoverTarget({ nodeId: neighbor.id, selfLoop: isSelf });
                  },
                  onPointerLeave: (event: PointerEvent) => {
                    if (event.pointerType !== "touch") setHoverTarget(null);
                  },
                  onFocus: () => setHoverTarget({ nodeId: neighbor.id, selfLoop: isSelf }),
                  onBlur: () => setHoverTarget(null),
                };

                return (
                  <li key={relation.id}>
                    {isSelf ? (
                      <div
                        className={styles.connection}
                        data-sentiment={sentiment.tone}
                        data-inactive={isInactive}
                        data-highlight={isHighlighted}
                        {...hoverHandlers}
                      >
                        {detail}
                      </div>
                    ) : (
                      <button
                        type="button"
                        className={styles.connection}
                        data-sentiment={sentiment.tone}
                        data-inactive={isInactive}
                        data-highlight={isHighlighted}
                        onClick={() => select(neighbor.id)}
                        {...hoverHandlers}
                      >
                        {detail}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <div className={styles.legendSection}>
            <ul className={styles.legend} aria-label={t("sentiment.legend")}>
              <li className={styles.legendTitle}>{t("sentiment.legend")}</li>
              {SENTIMENT_TONES.map((tone: SentimentTone) => {
                const pressed = spotlight?.kind === "sentiment" && spotlight.value === tone;
                return (
                  <li key={tone} data-sentiment={tone}>
                    <button
                      type="button"
                      className={styles.legendChip}
                      aria-pressed={pressed}
                      onClick={() => toggleSpotlight({ kind: "sentiment", value: tone })}
                    >
                      <span className={styles.sentimentSample} aria-hidden="true" />
                      {t(`sentiment.${tone}`)}
                    </button>
                  </li>
                );
              })}
            </ul>

            <ul className={styles.legend} aria-label={t("legend")}>
              {types.map((type) => {
                const pressed = spotlight?.kind === "type" && spotlight.value === type;
                return (
                  <li key={type} data-entity-type={type}>
                    <button
                      type="button"
                      className={styles.legendChip}
                      aria-pressed={pressed}
                      onClick={() => toggleSpotlight({ kind: "type", value: type })}
                    >
                      <span className={styles.swatch} aria-hidden="true" />
                      {typeLabel(type)}
                    </button>
                  </li>
                );
              })}
              {hasInactiveEdge && (
                <li className={styles.legendStatic}>
                  <span className={styles.dashedSample} aria-hidden="true" />
                  {t("inactiveEdge")}
                </li>
              )}
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}
