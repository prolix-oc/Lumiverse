import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, Network, RotateCcw, Search } from "lucide-react";
import type { CortexEntity, CortexRelation } from "@/api/memory-cortex";
import CortexRelationCanvas from "./CortexRelationCanvas";
import CortexEntityIcon from "./CortexEntityIcon";
import { getRelationSentimentRange, getSentimentTone, indexRelations, layoutRelationWeb, SENTIMENT_TONES, type SentimentRange } from "./cortex-relation-web";
import styles from "./CortexRelationWeb.module.css";

interface Props {
  entities: CortexEntity[];
  relations: CortexRelation[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}

export default function CortexRelationWeb({ entities, relations, selectedId, onSelect }: Props) {
  const { t, i18n } = useTranslation("panels", { keyPrefix: "memoryCortexPanel.relationWeb" });
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [wide, setWide] = useState(false);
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
  const types = useMemo(() => [...new Set([...nodes.values()].map((node) => node.type))].sort(), [nodes]);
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
    onSelect(id);
  }

  if (nodes.size === 0) {
    return (
      <div className={styles.empty}>
        <Network size={24} strokeWidth={1.5} aria-hidden="true" />
        <strong>{t("emptyTitle")}</strong>
        <span>{t("emptyHint")}</span>
      </div>
    );
  }

  return (
    <div className={styles.scroll}>
      <div className={styles.toolbar}>
        <div className={styles.search} onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setSearchOpen(false);
        }}>
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            className={styles.searchInput}
            value={query}
            aria-label={t("search")}
            placeholder={t("search")}
            onChange={(event) => { setQuery(event.target.value); setSearchOpen(true); }}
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
                <button type="button" className={styles.searchResult} key={node.id}
                  data-entity-type={node.type}
                  onMouseDown={(event) => {
                    // WebKit blurs the search field before clicking an unfocused button.
                    event.preventDefault();
                  }}
                  onClick={() => select(node.id)}>
                  <CortexEntityIcon entityType={node.type} size={15} aria-hidden="true" />
                  <span>{node.name}</span>
                  <small>{typeLabel(node.type)}</small>
                </button>
              ))}
            </div>
          )}
        </div>
        <button type="button" className={styles.overview} disabled={!focus} onClick={() => select(null)}>
          <Network size={15} aria-hidden="true" />
          {t("overview")}
        </button>
      </div>

      <div className={styles.body}>
        <CortexRelationCanvas
          key={focus ? `focus:${focus.id}` : "overview"}
          layout={layout}
          nodes={nodes}
          sentiments={sentiments}
          focusId={focus?.id}
          onSelect={select}
          typeLabel={typeLabel}
          onWidthChange={setWide}
        />
        <aside className={styles.inspector} aria-label={t("details")}>
          {focus ? (
            <header className={styles.detailsHeader} data-entity-type={focus.type}>
              <div className={styles.detailsType}>
                <span className={styles.swatch} />
                {typeLabel(focus.type)}
              </div>
              <h3>{focus.name}</h3>
              <span>{t("relationCount", { count: focus.relations.length })}</span>
              {focusedSentiment && (
                <span className={styles.sentimentLabel} data-sentiment={focusedSentiment.tone}>
                  {focusedSentiment.label}
                </span>
              )}
            </header>
          ) : (
            <header className={styles.detailsHeader}>
              <h3>{t("entityCount", { count: nodes.size })}</h3>
              <span>{t("overviewHint")}</span>
            </header>
          )}
          <ul className={styles.legend} aria-label={t("sentiment.legend")}>
            <li className={styles.sentimentKey}>{t("sentiment.legend")}</li>
            {SENTIMENT_TONES.map((tone) => (
              <li key={tone} data-sentiment={tone}>
                <span className={styles.sentimentSample} />
                {t(`sentiment.${tone}`)}
              </li>
            ))}
          </ul>
          {focus && (
            <ul className={styles.connections}>
              {focus.relations.map((relation) => {
                const outgoing = relation.sourceEntityId === focus.id;
                const neighbor = nodes.get(outgoing ? relation.targetEntityId : relation.sourceEntityId)!;
                const Direction = neighbor === focus ? RotateCcw : outgoing ? ArrowRight : ArrowLeft;
                const relationType = relation.relationType.replaceAll("_", " ");
                const sentiment = describeSentiment(getRelationSentimentRange(relation));
                const detail = (
                  <>
                    <Direction size={14} className={styles.direction} aria-hidden="true" />
                    <span className={styles.srOnly}>
                      {t(neighbor === focus ? "selfRelation" : outgoing ? "outgoing" : "incoming")}
                    </span>
                    <span className={styles.neighborIcon} data-sentiment={sentiment.tone} title={sentiment.label} aria-hidden="true">
                      <CortexEntityIcon entityType={neighbor.type} size={14} />
                    </span>
                    <span className={styles.connectionText}>
                      <strong>{neighbor.name}</strong>
                      <span>
                        {relation.relationLabel ? `${relation.relationLabel} · ${relationType}` : relationType}
                        {relation.status !== "active" && ` · ${t(`statuses.${relation.status}`, { defaultValue: relation.status })}`}
                      </span>
                      <span className={styles.srOnly}>{sentiment.label}</span>
                    </span>
                  </>
                );
                return (
                  <li key={relation.id}>
                    {neighbor === focus ? <div className={styles.connection}>{detail}</div> :
                      <button type="button" className={styles.connection} onClick={() => select(neighbor.id)}>{detail}</button>}
                  </li>
                );
              })}
            </ul>
          )}
          <ul className={styles.legend} aria-label={t("legend")}>
            {types.map((type) => (
              <li key={type} data-entity-type={type}><span className={styles.swatch} />{typeLabel(type)}</li>
            ))}
            {[...layout.edges.values()].some((edge) => !edge.active) && (
              <li><span className={styles.dashedSample} />{t("inactiveEdge")}</li>
            )}
          </ul>
        </aside>
      </div>
    </div>
  );
}
