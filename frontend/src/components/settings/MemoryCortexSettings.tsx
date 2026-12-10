import { useState, useEffect, useCallback, useMemo, useId } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  Brain,
  Sparkles,
  Users,
  Network,
  Activity,
  BarChart3,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  Gauge,
  Shield,
  Trash2,
  Settings2,
  Zap,
  BookOpen,
  Heart,
  MessageSquareQuote,
  Plus,
} from "lucide-react";
import { Toggle } from "@/components/shared/Toggle";
import NumericInput from "@/components/shared/NumericInput";
import { useStore } from "@/store";
import {
  memoryCortexApi,
  resolveCortexSidecarVisibility,
  type CortexConfig,
  type CortexModelEndpoint,
  type CortexModelFallbackPair,
  type CortexUsageStats,
} from "@/api/memory-cortex";
import ConnectionSelect from "@/components/shared/ConnectionSelect";
import SidecarConnectionPicker from "@/components/shared/SidecarConnectionPicker";
import { getReasoningBindingSummary } from "@/lib/reasoning-binding";
import { readProductivityFeature } from "@/lib/spindle/productivity-feature-toggles";
import { wsClient } from "@/ws/client";
import { EventType } from "@/ws/events";
import styles from "./MemoryCortexSettings.module.css";
import clsx from "clsx";

type PresetMode = "simple" | "standard" | "advanced";
type EntityFilterType = "character" | "location" | "item" | "faction" | "concept" | "event";

const ENTITY_FILTER_TYPES: EntityFilterType[] = ["character", "location", "item", "faction", "concept", "event"];

const THOUGHT_MARKER_PRESETS = [
  { label: "<think>", prefix: "<think>\n", suffix: "\n</think>" },
  { label: "<thinking>", prefix: "<thinking>\n", suffix: "\n</thinking>" },
  { label: "<reasoning>", prefix: "<reasoning>\n", suffix: "\n</reasoning>" },
];

function formatRebuildStatusLine(
  t: TFunction<"settings">,
  progress: {
    phase?: string;
    inFlightBatches?: number;
    lastProviderRequestAt?: number | null;
    lastProviderResponseMs?: number | null;
  },
  fallback: string,
): string {
  const parts: string[] = [];
  if (progress.phase) {
    parts.push(t(`memoryCortex.rebuildPhase.${progress.phase}`, { defaultValue: progress.phase }));
  }
  if (typeof progress.inFlightBatches === "number" && progress.inFlightBatches > 0) {
    parts.push(t("memoryCortex.rebuildBatchesInFlight", { count: progress.inFlightBatches }));
  }
  if (progress.lastProviderRequestAt) {
    const seconds = Math.max(0, Math.round((Date.now() - progress.lastProviderRequestAt) / 1000));
    parts.push(t("memoryCortex.rebuildLastRequest", { seconds }));
  }
  if (typeof progress.lastProviderResponseMs === "number") {
    parts.push(t("memoryCortex.rebuildLastResponse", {
      seconds: (progress.lastProviderResponseMs / 1000).toFixed(1),
    }));
  }
  return parts.join(" · ") || fallback;
}

function emptyCortexEndpoint(): CortexModelEndpoint {
  return { connectionProfileId: null, model: null };
}

function extrasFromPair(pair: CortexModelFallbackPair): CortexModelEndpoint[] {
  return [
    ...(pair.secondary ? [pair.secondary] : []),
    ...(pair.fallbacks ?? []),
  ];
}

function pairFromPrimaryAndExtras(
  primary: CortexModelEndpoint,
  extras: CortexModelEndpoint[],
): CortexModelFallbackPair {
  const cleaned: CortexModelEndpoint[] = [];
  const seen = new Set<string>();
  for (const extra of extras) {
    const id = extra.connectionProfileId;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    cleaned.push({ connectionProfileId: id, model: extra.model ?? null });
  }
  const fallbacks = cleaned.slice(1);
  return {
    primary,
    secondary: cleaned[0] ?? null,
    ...(fallbacks.length > 0 ? { fallbacks } : {}),
  };
}

function CortexFallbackList({
  pair,
  onChange,
  firstTestId,
  extraTestIdPrefix,
  addTestId,
  firstLabel,
  extraLabel,
  addLabel,
  hint,
}: {
  pair: CortexModelFallbackPair;
  onChange: (pair: CortexModelFallbackPair) => void;
  firstTestId: string;
  extraTestIdPrefix: string;
  addTestId: string;
  firstLabel: string;
  extraLabel: (n: number) => string;
  addLabel: string;
  hint: string;
}) {
  const { t } = useTranslation("settings");
  const [drafts, setDrafts] = useState<Array<{ key: string; endpoint: CortexModelEndpoint }>>([]);
  const configured = extrasFromPair(pair);
  const display: Array<{ key: string; endpoint: CortexModelEndpoint }> = [
    ...configured.map((endpoint) => ({
      key: endpoint.connectionProfileId || "secondary",
      endpoint,
    })),
    ...drafts.map((draft) => ({ key: draft.key, endpoint: draft.endpoint })),
  ];

  const commit = (next: CortexModelEndpoint[]) => {
    const persisted: CortexModelEndpoint[] = [];
    const leftover: Array<{ key: string; endpoint: CortexModelEndpoint }> = [];
    next.forEach((endpoint, index) => {
      if (endpoint.connectionProfileId) {
        persisted.push(endpoint);
        return;
      }
      leftover.push({ key: `draft-${index}-${leftover.length}`, endpoint });
    });
    onChange(pairFromPrimaryAndExtras(pair.primary, persisted));
    setDrafts(leftover);
  };

  return (
    <>
      {display.map((row, index) => (
        <SidecarConnectionPicker
          key={row.key}
          label={t("memoryCortex.connection")}
          ariaLabel={index === 0 ? firstLabel : extraLabel(index + 1)}
          placeholder={t("memoryCortex.connectionNone")}
          connectionProfileId={row.endpoint.connectionProfileId}
          model={row.endpoint.model}
          onConnectionChange={(id) => {
            const next = display.map((entry) => entry.endpoint);
            next[index] = { connectionProfileId: id, model: null };
            commit(next);
          }}
          onModelChange={(value) => {
            const next = display.map((entry) => entry.endpoint);
            if (!next[index]?.connectionProfileId) return;
            next[index] = { ...next[index], model: value };
            commit(next);
          }}
          testId={index === 0 ? firstTestId : `${extraTestIdPrefix}-${index}`}
          hint={hint}
          onRemove={() => commit(display.map((entry) => entry.endpoint).filter((_, i) => i !== index))}
          removeLabel={t("memoryCortex.removeFallback", { defaultValue: "Remove fallback" })}
          removeTestId={index === 0 ? `${extraTestIdPrefix}-remove` : `${extraTestIdPrefix}-remove-${index}`}
        />
      ))}
      <div className={styles.addFallbackRow}>
        <button
          type="button"
          className={styles.addBtn}
          data-testid={addTestId}
          onClick={() => {
            setDrafts((current) => [
              ...current,
              { key: `draft-${Date.now()}-${current.length}`, endpoint: emptyCortexEndpoint() },
            ]);
          }}
        >
          <Plus size={12} />
          {addLabel}
        </button>
      </div>
    </>
  );
}

export default function MemoryCortexSettings() {
  const startupLagId = useId();
  const recentLagId = useId();
  const { t } = useTranslation("settings");
  const addToast = useStore((s) => s.addToast);
  const openModal = useStore((s) => s.openModal);
  const showCortexSecondaryUi = useStore((s) => readProductivityFeature(s, "showCortexSecondaryUi"));

  const presetDescriptions = useMemo((): Record<PresetMode, { label: string; desc: string; icon: typeof Zap }> => ({
    simple: {
      label: t("memoryCortex.presetSimple"),
      desc: t("memoryCortex.presetSimpleDesc"),
      icon: Zap,
    },
    standard: {
      label: t("memoryCortex.presetStandard"),
      desc: t("memoryCortex.presetStandardDesc"),
      icon: BookOpen,
    },
    advanced: {
      label: t("memoryCortex.presetAdvanced"),
      desc: t("memoryCortex.presetAdvancedDesc"),
      icon: Settings2,
    },
  }), [t]);

  const formatterOptions = useMemo(() => [
    { value: "shadow" as const, label: t("memoryCortex.formatterShadow"), desc: t("memoryCortex.formatterShadowDesc") },
    { value: "attributed" as const, label: t("memoryCortex.formatterAttributed"), desc: t("memoryCortex.formatterAttributedDesc") },
    { value: "clinical" as const, label: t("memoryCortex.formatterClinical"), desc: t("memoryCortex.formatterClinicalDesc") },
    { value: "minimal" as const, label: t("memoryCortex.formatterMinimal"), desc: t("memoryCortex.formatterMinimalDesc") },
  ], [t]);

  const entityFilterLabel = useCallback((type: EntityFilterType) => t(`memoryCortex.entity.${type}`), [t]);

  const [config, setConfig] = useState<CortexConfig | null>(null);
  const [stats, setStats] = useState<CortexUsageStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [rebuilding, setRebuilding] = useState(false);
  const [rebuildProgress, setRebuildProgress] = useState<{
    current: number;
    total: number;
    percent: number;
    phase?: string;
    inFlightBatches?: number;
    lastProviderRequestAt?: number | null;
    lastProviderResponseMs?: number | null;
  } | null>(null);
  // Wall-clock "now" tick driving the "X seconds ago" subtext so it updates
  // while a long LLM call is mid-flight even without new WS events.
  const [, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!rebuilding) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [rebuilding]);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [whitelistInput, setWhitelistInput] = useState("");
  const [scaffoldInput, setScaffoldInput] = useState("");

  // Connection profiles for sidecar picker
  const profiles = useStore((s) => s.profiles);
  const hasDecisionConnections = useStore((s) => s.decisionProfiles.length > 0);
  const [sidecarVisibility, setSidecarVisibility] = useState<"ok" | "unavailable" | "timeout" | null>(null);

  // Active chat for stats (if available)
  const activeChatId = useStore((s) => s.activeChatId);

  const activeThoughtPreset = THOUGHT_MARKER_PRESETS.find(
    (preset) => preset.prefix === config?.thoughtMarkers.prefix && preset.suffix === config?.thoughtMarkers.suffix,
  );
  const selectedSidecarProfile = profiles.find((p) => p.id === config?.sidecar?.connectionProfileId) || null;
  const sidecarReasoningBinding = selectedSidecarProfile?.metadata?.reasoningBindings?.settings;
  const queryGeneration = config?.queryGeneration ?? {
    primary: { connectionProfileId: config?.sidecar?.connectionProfileId ?? null, model: config?.sidecar?.model ?? null },
    secondary: null,
  };
  const memorySummarization = config?.memorySummarization ?? {
    primary: { connectionProfileId: config?.sidecar?.connectionProfileId ?? null, model: config?.sidecar?.model ?? null },
    secondary: null,
  };

  const handleOpenDiagnostics = useCallback(() => {
    openModal("memoryCortexDiagnostics", { chatId: activeChatId || null });
  }, [activeChatId, openModal]);

  const loadConfig = useCallback(async () => {
    try {
      const cfg = await memoryCortexApi.getConfig();
      setConfig(cfg);
      setShowAdvanced(cfg.presetMode === "advanced");
    } catch (err) {
      addToast({ type: "error", message: t("memoryCortex.loadFailed") });
    } finally {
      setLoading(false);
    }
  }, [addToast, t]);

  const loadStats = useCallback(async () => {
    if (!activeChatId) return;
    try {
      const s = await memoryCortexApi.getStats(activeChatId);
      setStats(s);
    } catch {
      // Non-fatal
    }
  }, [activeChatId]);

  useEffect(() => { loadConfig(); }, [loadConfig]);
  useEffect(() => { loadStats(); }, [loadStats]);

  // On mount: check if a rebuild is already running (survives browser close)
  useEffect(() => {
    if (!activeChatId) return;
    memoryCortexApi.getRebuildStatus(activeChatId).then((status) => {
      if (status.status === "processing") {
        setRebuilding(true);
        setRebuildProgress({
          current: status.current ?? 0,
          total: status.total ?? 0,
          percent: status.percent ?? 0,
          phase: (status as any).phase,
          inFlightBatches: (status as any).inFlightBatches,
          lastProviderRequestAt: (status as any).lastProviderRequestAt,
          lastProviderResponseMs: (status as any).lastProviderResponseMs,
        });
      } else if (status.status === "complete") {
        // Silently refresh stats — the WS event handles the live toast notification.
        // Showing a toast here would fire every time the panel opens (stale "complete" state).
        loadStats();
      }
    }).catch(() => { /* non-fatal */ });
  }, [activeChatId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Listen for rebuild progress via WebSocket
  useEffect(() => {
    const unsub = wsClient.on(EventType.CORTEX_REBUILD_PROGRESS, (payload: any) => {
      if (!payload || payload.chatId !== activeChatId) return;
      if (payload.status === "processing") {
        setRebuildProgress({
          current: payload.current,
          total: payload.total,
          percent: payload.percent,
          phase: payload.phase,
          inFlightBatches: payload.inFlightBatches,
          lastProviderRequestAt: payload.lastProviderRequestAt,
          lastProviderResponseMs: payload.lastProviderResponseMs,
        });
      } else if (payload.status === "complete") {
        setRebuilding(false);
        setRebuildProgress(null);
        addToast({
          type: "success",
          message: t("memoryCortex.rebuildComplete", {
            chunks: payload.chunksProcessed,
            entities: payload.entitiesFound,
            relations: payload.relationsFound,
          }),
        });
        loadStats();
      } else if (payload.status === "error") {
        setRebuilding(false);
        setRebuildProgress(null);
        addToast({ type: "error", message: payload.error || t("memoryCortex.rebuildFailed") });
      }
    });
    return () => unsub();
  }, [activeChatId, addToast, loadStats, t]);
  useEffect(() => {
    let cancelled = false;
    const profileId = config?.sidecar?.connectionProfileId
      || config?.queryGeneration?.primary?.connectionProfileId
      || null;
    const profileMissing = !!profileId && !profiles.some((profile) => profile.id === profileId);
    const apply = (
      health: Parameters<typeof resolveCortexSidecarVisibility>[0]["health"],
      ingestion: Parameters<typeof resolveCortexSidecarVisibility>[0]["ingestion"],
    ) => {
      if (cancelled) return;
      setSidecarVisibility(resolveCortexSidecarVisibility({ health, ingestion, profileMissing }));
    };
    apply(null, null);
    void (async () => {
      const [health, ingestion] = await Promise.all([
        memoryCortexApi.getHealth({ probeConnectivity: false }).catch(() => null),
        activeChatId ? memoryCortexApi.getIngestionStatus(activeChatId).catch(() => null) : Promise.resolve(null),
      ]);
      apply(health?.sidecar ?? null, ingestion);
    })();
    return () => { cancelled = true; };
  }, [
    activeChatId,
    config?.sidecar?.connectionProfileId,
    config?.queryGeneration?.primary?.connectionProfileId,
    profiles,
  ]);

  const updateConfig = useCallback(async (patch: Partial<CortexConfig>) => {
    if (!config) return;
    const optimistic = { ...config, ...patch };
    setConfig(optimistic);
    try {
      const updated = await memoryCortexApi.updateConfig(patch);
      setConfig(updated);
    } catch {
      setConfig(config); // Revert
      addToast({ type: "error", message: t("memoryCortex.saveFailed") });
    }
  }, [config, addToast, t]);

  const withPrimaryEndpoint = (
    connectionProfileId: string | null,
    model: string | null,
  ): Partial<CortexConfig> => {
    const primary = { connectionProfileId, model };
    const nextQuery: CortexModelFallbackPair = {
      primary,
      secondary: config?.queryGeneration?.secondary ?? null,
      fallbacks: config?.queryGeneration?.fallbacks,
    };
    const nextSummary: CortexModelFallbackPair = {
      primary,
      secondary: config?.memorySummarization?.secondary ?? null,
      fallbacks: config?.memorySummarization?.fallbacks,
    };
    return {
      sidecar: { ...config!.sidecar, connectionProfileId, model },
      queryGeneration: nextQuery,
      memorySummarization: nextSummary,
    };
  };

  const updateEndpointPair = (
    key: "queryGeneration" | "memorySummarization",
    pair: CortexModelFallbackPair,
  ) => {
    updateConfig({ [key]: pair });
  };

  const updateThoughtMarkers = useCallback((patch: Partial<CortexConfig["thoughtMarkers"]>) => {
    if (!config) return;
    updateConfig({
      thoughtMarkers: {
        ...config.thoughtMarkers,
        ...patch,
      },
    });
  }, [config, updateConfig]);

  const applyPreset = async (mode: PresetMode) => {
    try {
      const updated = await memoryCortexApi.applyPreset(mode);
      setConfig(updated);
      setShowAdvanced(mode === "advanced");
      const presetLabels: Record<PresetMode, string> = {
        simple: t("memoryCortex.presetSimple"),
        standard: t("memoryCortex.presetStandard"),
        advanced: t("memoryCortex.presetAdvanced"),
      };
      addToast({
        type: "success",
        message: t("memoryCortex.presetApplied", { mode: presetLabels[mode] }),
      });
    } catch {
      addToast({ type: "error", message: t("memoryCortex.presetFailed") });
    }
  };

  const handleRebuild = async () => {
    if (!activeChatId) {
      addToast({ type: "warning", message: t("memoryCortex.openChatFirst") });
      return;
    }
    setRebuilding(true);
    setRebuildProgress(null);
    try {
      const result = await memoryCortexApi.rebuild(activeChatId);
      if (result.status === "skipped") {
        setRebuilding(false);
        addToast({ type: "warning", message: t(result.reason === "cortex_recent_lag"
          ? "memoryCortex.recentMessageLagNoChunks" : "memoryCortex.rebuildStartFailed") });
      }
    } catch (err: any) {
      setRebuilding(false);
      addToast({ type: "error", message: err.message || t("memoryCortex.rebuildStartFailed") });
    }
  };

  const addWhitelistTerm = () => {
    const term = whitelistInput.trim();
    if (!term || !config) return;
    if (config.entityWhitelist.includes(term)) {
      addToast({ type: "warning", message: t("memoryCortex.whitelistAlready", { term }) });
      return;
    }
    updateConfig({ entityWhitelist: [...config.entityWhitelist, term] });
    setWhitelistInput("");
  };

  const removeWhitelistTerm = (term: string) => {
    if (!config) return;
    updateConfig({ entityWhitelist: config.entityWhitelist.filter((t) => t !== term) });
  };

  const addScaffoldTag = () => {
    if (!config) return;
    const tag = scaffoldInput.trim().toLowerCase().replace(/^<|>$|\//g, "");
    if (!tag || !/^[a-z0-9_]+$/.test(tag)) {
      addToast({ type: "warning", message: t("memoryCortex.invalidTag") });
      return;
    }
    const existing = config.nonProseScaffoldTags ?? [];
    if (existing.includes(tag)) {
      addToast({ type: "warning", message: t("memoryCortex.scaffoldAlready", { tag }) });
      return;
    }
    updateConfig({ nonProseScaffoldTags: [...existing, tag] });
    setScaffoldInput("");
  };

  const removeScaffoldTag = (tag: string) => {
    if (!config) return;
    updateConfig({ nonProseScaffoldTags: (config.nonProseScaffoldTags ?? []).filter((t) => t !== tag) });
  };

  const parseFilterLines = (value: string) => value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const updateEntityFilter = (
    type: EntityFilterType,
    field: "protectedTerms" | "rejectedTerms" | "cleanupPatterns",
    value: string,
  ) => {
    if (!config) return;
    updateConfig({
      entityExtractionFilters: {
        ...config.entityExtractionFilters,
        [type]: {
          ...config.entityExtractionFilters[type],
          [field]: parseFilterLines(value),
        },
      },
    });
  };

  if (loading || !config) {
    return <div className={styles.container}><div className={styles.loadingText}>{t("memoryCortex.loading")}</div></div>;
  }

  const isAdvanced = config.presetMode === "advanced" || showAdvanced;

  return (
    <div className={styles.container}>
      {/* ── Master Toggle ── */}
      <div className={styles.section}>
        <div className={styles.sectionHeader}>
          <Brain size={14} />
          <span>{t("memoryCortex.title")}</span>
          <div className={styles.sectionHeaderActions}>
            <button type="button" className={styles.actionBtn} onClick={handleOpenDiagnostics}>
              <Activity size={12} />
              {t("memoryCortex.diagnostics")}
            </button>
            <span className={clsx(styles.statusDot, config.enabled ? styles.statusActive : styles.statusInactive)} />
            <span className={styles.statusLabel}>{config.enabled ? t("memoryCortex.active") : t("memoryCortex.off")}</span>
          </div>
        </div>
        <div className={styles.toggleRow}>
          <Toggle.Checkbox
            checked={config.enabled}
            onChange={(v) => updateConfig({ enabled: v })}
            label={t("memoryCortex.enable")}
            hint={t("memoryCortex.enableHint")}
          />
        </div>
        <div className={styles.toggleRow}>
          <Toggle.Checkbox
            checked={config.autoWarmup}
            onChange={(v) => updateConfig({ autoWarmup: v })}
            label={t("memoryCortex.warmup")}
            hint={t("memoryCortex.warmupHint")}
          />
        </div>
        <div className={styles.infoRow}>
          <div className={styles.infoLabel}>
            <label htmlFor={startupLagId}>{t("memoryCortex.startupMessageLag")}</label>
            <p id={`${startupLagId}-hint`} className={styles.pickerHint}>{t("memoryCortex.startupMessageLagHint")}</p>
          </div>
          <NumericInput
            id={startupLagId}
            className={styles.numberInput}
            aria-describedby={`${startupLagId}-hint`}
            value={config.startupMessageLag}
            min={0}
            max={100}
            step={1}
            integer
            commitOnBlur
            onChange={(value) => { if (value !== null) updateConfig({ startupMessageLag: value }); }}
          />
        </div>
        <div className={styles.infoRow}>
          <div className={styles.infoLabel}>
            <label htmlFor={recentLagId}>{t("memoryCortex.recentMessageLag")}</label>
            <p id={`${recentLagId}-hint`} className={styles.pickerHint}>{t("memoryCortex.recentMessageLagHint")}</p>
          </div>
          <NumericInput
            id={recentLagId}
            className={styles.numberInput}
            aria-describedby={`${recentLagId}-hint`}
            value={config.recentMessageLag}
            min={0}
            max={100}
            step={1}
            integer
            commitOnBlur
            onChange={(value) => { if (value !== null) updateConfig({ recentMessageLag: value }); }}
          />
        </div>
      </div>

      {!config.enabled ? (
        <div className={styles.disabledNotice}>
          <p>{t("memoryCortex.disabledNotice1")}</p>
          <p>{t("memoryCortex.disabledNotice2")}</p>
        </div>
      ) : (
        <>
          {/* ── Preset Selector ── */}
          <div className={styles.section}>
            <div className={styles.sectionHeader}>
              <Gauge size={14} />
              <span>{t("memoryCortex.mode")}</span>
            </div>
            <div className={styles.presetGrid}>
              {(Object.entries(presetDescriptions) as [PresetMode, typeof presetDescriptions.simple][]).map(
                ([mode, { label, desc, icon: Icon }]) => (
                  <button
                    key={mode}
                    className={clsx(styles.presetCard, config.presetMode === mode && styles.presetCardActive)}
                    onClick={() => applyPreset(mode)}
                  >
                    <div className={styles.presetCardHeader}>
                      <Icon size={16} />
                      <span>{label}</span>
                    </div>
                    <p className={styles.presetCardDesc}>{desc}</p>
                  </button>
                ),
              )}
            </div>
          </div>

          {/* ── Context Formatting ── */}
          <div className={styles.section}>
            <div className={styles.sectionHeader}>
              <BookOpen size={14} />
              <span>{t("memoryCortex.historyReplacement")}</span>
            </div>
            <div className={styles.toggleRow}>
              <Toggle.Checkbox
                checked={config.replaceConsolidatedMessagesInContext ?? false}
                onChange={(v) => updateConfig({ replaceConsolidatedMessagesInContext: v })}
                label={t("memoryCortex.replaceConsolidatedMessagesInContext")}
                hint={t("memoryCortex.replaceConsolidatedMessagesInContextHint")}
              />
            </div>
            <div className={styles.toggleRow}>
              <Toggle.Checkbox
                checked={config.replaceArcSummariesInContext ?? false}
                onChange={(v) => updateConfig({ replaceArcSummariesInContext: v })}
                label={t("memoryCortex.replaceArcSummariesInContext")}
                hint={t("memoryCortex.replaceArcSummariesInContextHint")}
              />
            </div>
            <div className={styles.hintText}>{t("memoryCortex.historyReplacementHint")}</div>
          </div>

          <div className={styles.section}>
            <div className={styles.sectionHeader}>
              <Sparkles size={14} />
              <span>{t("memoryCortex.formattingSection")}</span>
            </div>
            <div className={styles.toggleRow}>
              <Toggle.Checkbox
                checked={config.useChatMemoryFormatting}
                onChange={(v) => updateConfig({ useChatMemoryFormatting: v })}
                label={t("memoryCortex.useLtmFormatting")}
                hint={t("memoryCortex.useLtmFormattingHint")}
              />
            </div>
            <div className={styles.formatterGrid}>
              {formatterOptions.map((opt) => (
                <button
                  key={opt.value}
                  className={clsx(styles.formatterOption, config.formatterMode === opt.value && styles.formatterOptionActive)}
                  onClick={() => updateConfig({ formatterMode: opt.value as any })}
                >
                  <div className={styles.formatterLabel}>{opt.label}</div>
                  <div className={styles.formatterDesc}>{opt.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className={styles.section}>
            <div className={styles.sectionHeader}>
              <MessageSquareQuote size={14} />
              <span>{t("memoryCortex.thoughtMarkers")}</span>
            </div>
            <div className={styles.hintText}>
              {t("memoryCortex.thoughtMarkersHint")}
            </div>
            <div className={styles.presetRow}>
              {THOUGHT_MARKER_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className={clsx(styles.presetBtn, activeThoughtPreset?.label === preset.label && styles.presetBtnActive)}
                  onClick={() => updateThoughtMarkers({ prefix: preset.prefix, suffix: preset.suffix })}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className={styles.markerGrid}>
              <label className={styles.markerField}>
                <span className={styles.markerLabel}>{t("memoryCortex.thoughtPrefix")}</span>
                <textarea
                  className={styles.textareaInput}
                  value={config.thoughtMarkers.prefix}
                  onChange={(e) => updateThoughtMarkers({ prefix: e.target.value })}
                  placeholder="<think>"
                  rows={3}
                />
              </label>
              <label className={styles.markerField}>
                <span className={styles.markerLabel}>{t("memoryCortex.thoughtSuffix")}</span>
                <textarea
                  className={styles.textareaInput}
                  value={config.thoughtMarkers.suffix}
                  onChange={(e) => updateThoughtMarkers({ suffix: e.target.value })}
                  placeholder="</think>"
                  rows={3}
                />
              </label>
            </div>
          </div>

          {/* ── Sidecar AI Connection (Tier 2) ── */}
          <div className={styles.section}>
            <div className={styles.sectionHeader}>
              <Zap size={14} />
              <span>{t("memoryCortex.sidecarTitle")}</span>
            </div>
            <div className={styles.hintText}>
              {t("memoryCortex.sidecarHint")}
            </div>
            {sidecarVisibility === "unavailable" && (
              <div className={styles.hintText} data-cortex-sidecar-state="unavailable" role="status">
                {t("memoryCortex.sidecarUnavailable", { defaultValue: "Sidecar unavailable. Check the connection profile and API key." })}
              </div>
            )}
            {sidecarVisibility === "timeout" && (
              <div className={styles.hintText} data-cortex-sidecar-state="timeout" role="status">
                {t("memoryCortex.sidecarTimeoutState", { defaultValue: "Sidecar timed out. Configured fallback connections are tried once each before applying the failure policy." })}
              </div>
            )}
            {config.sidecar.connectionProfileId && (
              <div className={styles.hintText}>
                {sidecarReasoningBinding
                  ? t("memoryCortex.sidecarReasoningBound", { summary: getReasoningBindingSummary(sidecarReasoningBinding) })
                  : t("memoryCortex.sidecarReasoningGlobal")}
              </div>
            )}
            <SidecarConnectionPicker
              label={t("memoryCortex.connection")}
              ariaLabel={t("memoryCortex.connection")}
              connectionProfileId={config.sidecar.connectionProfileId}
              model={config.sidecar.model}
              onConnectionChange={(id) => {
                updateConfig({
                  ...withPrimaryEndpoint(id, null),
                  entityExtractionMode: id ? "sidecar" : "heuristic",
                  salienceScoringMode: id ? "sidecar" : "heuristic",
                  consolidation: { ...config.consolidation, useSidecar: !!id },
                });
              }}
              onModelChange={(value) => updateConfig(withPrimaryEndpoint(config.sidecar.connectionProfileId, value))}
              testId="cortex-sidecar-connection"
              hint={t("memoryCortex.modelBrowseHint")}
            />
            {config.sidecar.connectionProfileId && (
              <>
                {showCortexSecondaryUi && (
                <CortexFallbackList
                  pair={queryGeneration}
                  onChange={(next) => updateEndpointPair("queryGeneration", next)}
                  firstTestId="cortex-query-secondary-connection"
                  extraTestIdPrefix="cortex-query-fallback"
                  addTestId="cortex-query-add-fallback"
                  firstLabel={t("memoryCortex.querySecondaryConnection", { defaultValue: "Extraction secondary" })}
                  extraLabel={(n) => t("memoryCortex.queryFallbackConnection", { defaultValue: "Extraction fallback {{n}}", n })}
                  addLabel={t("memoryCortex.addFallback", { defaultValue: "Add fallback" })}
                  hint={t("memoryCortex.modelBrowseHint")}
                />
                )}
                {showCortexSecondaryUi && (
                <CortexFallbackList
                  pair={memorySummarization}
                  onChange={(next) => updateEndpointPair("memorySummarization", next)}
                  firstTestId="cortex-summary-secondary-connection"
                  extraTestIdPrefix="cortex-summary-fallback"
                  addTestId="cortex-summary-add-fallback"
                  firstLabel={t("memoryCortex.summarySecondaryConnection", { defaultValue: "Summary secondary" })}
                  extraLabel={(n) => t("memoryCortex.summaryFallbackConnection", { defaultValue: "Summary fallback {{n}}", n })}
                  addLabel={t("memoryCortex.addFallback", { defaultValue: "Add fallback" })}
                  hint={t("memoryCortex.modelBrowseHint")}
                />
                )}
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.temperature")}</span>
                  <NumericInput className={styles.numberInput} value={config.sidecar.temperature} min={0} max={2} step={0.05} onChange={(value) => updateConfig({ sidecar: { ...config.sidecar, temperature: value ?? 0.1 } })} />
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.topP")}</span>
                  <NumericInput className={styles.numberInput} value={config.sidecar.topP} min={0} max={1} step={0.05} onChange={(value) => updateConfig({ sidecar: { ...config.sidecar, topP: value ?? 1.0 } })} />
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.maxOutputTokens")}</span>
                  <NumericInput
                    className={styles.numberInput}
                    value={config.sidecar.maxTokens ?? 4096}
                    min={512}
                    max={65536}
                    step={256}
                    integer
                    onChange={(value) => updateConfig({ sidecar: { ...config.sidecar, maxTokens: value ?? 4096 } })}
                  />
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.entityExtraction")}</span>
                  <select className={styles.selectInput} value={config.entityExtractionMode} onChange={(e) => updateConfig({ entityExtractionMode: e.target.value as any })}>
                    <option value="heuristic">{t("memoryCortex.modeHeuristic")}</option>
                    <option value="sidecar">{t("memoryCortex.modeSidecar")}</option>
                    <option value="off">{t("memoryCortex.modeOff")}</option>
                  </select>
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.importanceScoring")}</span>
                  <select className={styles.selectInput} value={config.salienceScoringMode} onChange={(e) => updateConfig({ salienceScoringMode: e.target.value as any })}>
                    <option value="heuristic">{t("memoryCortex.modeHeuristic")}</option>
                    <option value="sidecar">{t("memoryCortex.modeSidecar")}</option>
                  </select>
                </div>
                <div className={styles.toggleRow}>
                  <Toggle.Checkbox
                    checked={config.consolidation.useSidecar}
                    onChange={(v) => updateConfig({ consolidation: { ...config.consolidation, useSidecar: v } })}
                    label={t("memoryCortex.aiSummaries")}
                    hint={t("memoryCortex.aiSummariesHint")}
                  />
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.chunksPerRequest")}</span>
                  <NumericInput className={styles.numberInput} value={config.sidecar.chunkBatchSize ?? 5} min={1} max={20} step={1} integer onChange={(value) => updateConfig({ sidecar: { ...config.sidecar, chunkBatchSize: value ?? 5 } })} />
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.parallelRequests")}</span>
                  <NumericInput className={styles.numberInput} value={config.sidecar.rebuildConcurrency ?? 3} min={1} max={10} step={1} integer onChange={(value) => updateConfig({ sidecar: { ...config.sidecar, rebuildConcurrency: value ?? 3 } })} />
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.rpmLimit")}</span>
                  <NumericInput className={styles.numberInput} value={config.sidecar.requestsPerMinute ?? 0} min={0} max={600} step={1} integer onChange={(value) => updateConfig({ sidecar: { ...config.sidecar, requestsPerMinute: value ?? 0 } })} />
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.sidecarTimeout")}</span>
                  <NumericInput className={styles.numberInput} value={Math.round((config.sidecarTimeoutMs ?? 60000) / 1000)} min={0} max={300} step={5} integer onChange={(value) => updateConfig({ sidecarTimeoutMs: (value ?? 60) * 1000 })} />
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.retrievalTimeout")}</span>
                  <NumericInput className={styles.numberInput} value={Math.round((config.retrievalTimeoutMs ?? 60000) / 1000)} min={0} max={300} step={5} integer onChange={(value) => updateConfig({ retrievalTimeoutMs: (value ?? 60) * 1000 })} />
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.onSidecarFailure")}</span>
                  <select
                    className={styles.selectInput}
                    value={config.sidecarReliability?.fallback ?? "heuristic"}
                    onChange={(e) => updateConfig({
                      sidecarReliability: {
                        ...config.sidecarReliability,
                        fallback: e.target.value as "heuristic" | "skip",
                      },
                    })}
                  >
                    <option value="heuristic">{t("memoryCortex.fallbackHeuristic")}</option>
                    <option value="skip">{t("memoryCortex.fallbackSkip")}</option>
                  </select>
                </div>
                <div className={styles.hintText}>
                  {t("memoryCortex.sidecarLongHint")}
                </div>
              </>
            )}
          </div>

          <div className={styles.section}>
            <div className={styles.sectionHeader}><Shield size={14} /><span>{t("memoryCortex.arbitrationTitle")}</span></div>
            <div className={styles.toggleRow}>
              <Toggle.Checkbox checked={config.sidecarReliability?.arbitratesHeuristics ?? false}
                disabled={!hasDecisionConnections && !config.sidecarReliability?.arbitratesHeuristics}
                onChange={(v) => updateConfig({ sidecarReliability: { ...config.sidecarReliability, arbitratesHeuristics: v } })}
                label={t("memoryCortex.arbitratesHeuristics")} hint={t(hasDecisionConnections ? "memoryCortex.arbitratesHeuristicsHint" : "memoryCortex.arbitrationNeedsConnection")} />
            </div>
            {config.sidecarReliability?.arbitratesHeuristics && (() => {
              const arbitration = config.arbitration ?? { backend: "decision" as const, connectionProfileId: null, model: null, timeoutMs: 30000, maxInputTokens: 16384, requestsPerMinute: 0, minConfidence: 0.8 };
              const update = (patch: Partial<typeof arbitration>) => updateConfig({ arbitration: { ...arbitration, ...patch } });
              return <>
                <ConnectionSelect kind="decision" value={arbitration.connectionProfileId ?? ""}
                  onChange={(id) => update({ connectionProfileId: id || null, model: null })}
                  withModel seedDefaultModel={false} modelValue={arbitration.model ?? ""}
                  onModelChange={(model) => update({ model: model || null })} clearable portal
                  ariaLabel={t("memoryCortex.decisionConnection")} modelPlaceholder={t("memoryCortex.useConnectionDefault")} />
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.arbitrationInputLimit")}</span>
                  <NumericInput className={styles.numberInput} value={arbitration.maxInputTokens ?? 16384} min={1024} max={262144} step={1024} integer
                    onChange={(v) => update({ maxInputTokens: v ?? 16384 })} />
                </div>
                <div className={styles.hintText}>{t("memoryCortex.arbitrationInputLimitHint")}</div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.arbitrationConfidence")}</span>
                  <NumericInput className={styles.numberInput} value={arbitration.minConfidence} min={0} max={1} step={0.05}
                    onChange={(v) => update({ minConfidence: v ?? 0.8 })} />
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.rpmLimit")}</span>
                  <NumericInput className={styles.numberInput} value={arbitration.requestsPerMinute} min={0} max={600} integer
                    onChange={(v) => update({ requestsPerMinute: v ?? 0 })} />
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.arbitrationTimeout")}</span>
                  <NumericInput className={styles.numberInput} value={arbitration.timeoutMs / 1000} min={0.1} max={30} step={1}
                    onChange={(v) => update({ timeoutMs: (v ?? 30) * 1000 })} />
                </div>
                <div className={styles.toggleRow}>
                  <Toggle.Checkbox checked={config.sidecarReliability.gradesExistingRecords}
                    onChange={(v) => updateConfig({ sidecarReliability: { ...config.sidecarReliability, gradesExistingRecords: v } })}
                    label={t("memoryCortex.pruneGraph")} hint={t("memoryCortex.pruneGraphHint")} />
                </div>
                <div className={styles.hintText}>{t("memoryCortex.arbitrationHint")}</div>
              </>;
            })()}
          </div>

          {/* ── Entity Whitelist ── */}
          <div className={styles.section}>
            <div className={styles.sectionHeader}>
              <Shield size={14} />
              <span>{t("memoryCortex.whitelist")}</span>
            </div>
            <div className={styles.whitelistHint}>
              {t("memoryCortex.whitelistHint")}
            </div>
            <div className={styles.whitelistInput}>
              <input
                type="text"
                value={whitelistInput}
                onChange={(e) => setWhitelistInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addWhitelistTerm()}
                placeholder={t("memoryCortex.whitelistPlaceholder")}
                className={styles.textInput}
              />
              <button onClick={addWhitelistTerm} className={styles.addBtn} disabled={!whitelistInput.trim()}>
                {t("memoryCortex.add")}
              </button>
            </div>
            {config.entityWhitelist.length > 0 && (
              <div className={styles.whitelistTags}>
                {config.entityWhitelist.map((term) => (
                  <span key={term} className={styles.tag}>
                    {term}
                    <button onClick={() => removeWhitelistTerm(term)} className={styles.tagRemove}>&times;</button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* ── Non-prose Scaffold Tags ── */}
          <div className={styles.section}>
            <div className={styles.sectionHeader}>
              <Shield size={14} />
              <span>{t("memoryCortex.scaffoldTags")}</span>
            </div>
            <div className={styles.whitelistHint}>
              {t("memoryCortex.scaffoldHint")}
            </div>
            <div className={styles.whitelistInput}>
              <input
                type="text"
                value={scaffoldInput}
                onChange={(e) => setScaffoldInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addScaffoldTag()}
                placeholder={t("memoryCortex.scaffoldPlaceholder")}
                className={styles.textInput}
              />
              <button onClick={addScaffoldTag} className={styles.addBtn} disabled={!scaffoldInput.trim()}>
                {t("memoryCortex.add")}
              </button>
            </div>
            {(config.nonProseScaffoldTags ?? []).length > 0 && (
              <div className={styles.whitelistTags}>
                {(config.nonProseScaffoldTags ?? []).map((tag) => (
                  <span key={tag} className={styles.tag}>
                    &lt;{tag}&gt;
                    <button onClick={() => removeScaffoldTag(tag)} className={styles.tagRemove}>&times;</button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* ── Advanced Settings (collapsible) ── */}
          {isAdvanced && (
            <>
              <button className={styles.advancedToggle} onClick={() => setShowAdvanced((v) => !v)}>
                {showAdvanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span>{t("memoryCortex.advancedSettings")}</span>
              </button>

              {showAdvanced && (
                <>
                  {/* Retrieval tuning */}
                  <div className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <Heart size={14} />
                      <span>{t("memoryCortex.retrieval")}</span>
                    </div>
                    <div className={styles.toggleRow}>
                      <Toggle.Checkbox checked={config.retrieval.emotionalResonance} onChange={(v) => updateConfig({ retrieval: { ...config.retrieval, emotionalResonance: v } })} label={t("memoryCortex.emotionalResonance")} hint={t("memoryCortex.emotionalResonanceHint")} />
                    </div>
                    <div className={styles.toggleRow}>
                      <Toggle.Checkbox checked={config.retrieval.diversitySelection} onChange={(v) => updateConfig({ retrieval: { ...config.retrieval, diversitySelection: v } })} label={t("memoryCortex.diversitySelection")} hint={t("memoryCortex.diversitySelectionHint")} />
                    </div>
                    <div className={styles.toggleRow}>
                      <Toggle.Checkbox checked={config.retrieval.entityContextInjection} onChange={(v) => updateConfig({ retrieval: { ...config.retrieval, entityContextInjection: v } })} label={t("memoryCortex.entitySnapshots")} hint={t("memoryCortex.entitySnapshotsHint")} />
                    </div>
                    <div className={styles.toggleRow}>
                      <Toggle.Checkbox checked={config.retrieval.relationshipInjection} onChange={(v) => updateConfig({ retrieval: { ...config.retrieval, relationshipInjection: v } })} label={t("memoryCortex.relationshipEdges")} hint={t("memoryCortex.relationshipEdgesHint")} />
                    </div>
                    <div className={styles.toggleRow}>
                      <Toggle.Checkbox checked={config.retrieval.arcInjection} onChange={(v) => updateConfig({ retrieval: { ...config.retrieval, arcInjection: v } })} label={t("memoryCortex.arcSummaries")} hint={t("memoryCortex.arcSummariesHint")} />
                    </div>
                    <div className={styles.infoRow}>
                      <span className={styles.infoLabel}>{t("memoryCortex.contextTokenBudget")}</span>
                      <NumericInput className={styles.numberInput} value={config.contextTokenBudget} min={100} max={2000} step={50} integer onChange={(value) => updateConfig({ contextTokenBudget: value ?? 600 })} />
                    </div>
                  </div>

                  {/* Decay */}
                  <div className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <Network size={14} />
                      <span>{t("memoryCortex.memoryDecay")}</span>
                    </div>
                    <div className={styles.infoRow}>
                      <span className={styles.infoLabel}>{t("memoryCortex.halfLifeTurns")}</span>
                      <NumericInput className={styles.numberInput} value={config.decay.halfLifeTurns} min={100} max={5000} step={50} integer onChange={(value) => updateConfig({ decay: { ...config.decay, halfLifeTurns: value ?? 500 } })} />
                    </div>
                    <div className={styles.infoRow}>
                      <span className={styles.infoLabel}>{t("memoryCortex.coreMemoryThreshold")}</span>
                      <NumericInput className={styles.numberInput} value={config.decay.coreMemoryThreshold} min={0} max={1} step={0.05} onChange={(value) => updateConfig({ decay: { ...config.decay, coreMemoryThreshold: value ?? 0.7 } })} />
                    </div>
                    <div className={styles.hintText}>
                      {t("memoryCortex.coreMemoryHint")}
                    </div>
                  </div>

                  {/* Consolidation */}
                  <div className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <BookOpen size={14} />
                      <span>{t("memoryCortex.consolidation")}</span>
                    </div>
                    <div className={styles.toggleRow}>
                      <Toggle.Checkbox checked={config.consolidation.enabled} onChange={(v) => updateConfig({ consolidation: { ...config.consolidation, enabled: v } })} label={t("memoryCortex.enableConsolidation")} hint={t("memoryCortex.enableConsolidationHint")} />
                    </div>
                    <div className={styles.whitelistHint}>{t("memoryCortex.consolidationIntervalHint")}</div>
                    {([
                      ["chunkThreshold", "consolidationThreshold"],
                      ["chunksPerConsolidation", "consolidationBatchSize"],
                      ["arcThreshold", "consolidationArcThreshold"],
                    ] as const).map(([field, label]) => (
                      <label className={styles.infoRow} key={field}>
                        <span className={styles.infoLabel}>{t(`memoryCortex.${label}`)}</span>
                        <NumericInput className={styles.numberInput} value={config.consolidation[field]}
                          aria-label={t(`memoryCortex.${label}`)} data-testid={`cortex-consolidation-${field}`}
                          min={1} step={1} integer commitOnBlur disabled={!config.consolidation.enabled}
                          onChange={(value) => updateConfig({ consolidation: { ...config.consolidation, [field]: value ?? config.consolidation[field] } })} />
                      </label>
                    ))}
                  </div>

                  <div className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <Shield size={14} />
                      <span>{t("memoryCortex.entityFilters")}</span>
                    </div>
                    <div className={styles.whitelistHint}>
                      {t("memoryCortex.entityFiltersHint")}
                    </div>
                    {ENTITY_FILTER_TYPES.map((type) => {
                      const rules = config.entityExtractionFilters[type];
                      return (
                        <div key={type} className={styles.filterGroup}>
                          <div className={styles.filterGroupHeader}>{entityFilterLabel(type)}</div>
                          <div className={styles.filterGrid}>
                            <label className={styles.filterField}>
                              <span>{t("memoryCortex.protectedTerms")}</span>
                              <textarea
                                key={`${type}-protected-${rules.protectedTerms.join("\n")}`}
                                defaultValue={rules.protectedTerms.join("\n")}
                                onBlur={(e) => updateEntityFilter(type, "protectedTerms", e.target.value)}
                                className={styles.textareaInput}
                                placeholder={t("memoryCortex.filterPlaceholderLine")}
                              />
                            </label>
                            <label className={styles.filterField}>
                              <span>{t("memoryCortex.rejectedTerms")}</span>
                              <textarea
                                key={`${type}-rejected-${rules.rejectedTerms.join("\n")}`}
                                defaultValue={rules.rejectedTerms.join("\n")}
                                onBlur={(e) => updateEntityFilter(type, "rejectedTerms", e.target.value)}
                                className={styles.textareaInput}
                                placeholder={t("memoryCortex.filterPlaceholderLine")}
                              />
                            </label>
                            <label className={styles.filterField}>
                              <span>{t("memoryCortex.cleanupRegexes")}</span>
                              <textarea
                                key={`${type}-cleanup-${rules.cleanupPatterns.join("\n")}`}
                                defaultValue={rules.cleanupPatterns.join("\n")}
                                onBlur={(e) => updateEntityFilter(type, "cleanupPatterns", e.target.value)}
                                className={styles.textareaInput}
                                placeholder={t("memoryCortex.filterPlaceholderRegex")}
                              />
                            </label>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </>
          )}

          {/* ── Usage Stats ── */}
          {stats && (
            <div className={styles.section}>
              <div className={styles.sectionHeader}>
                <BarChart3 size={14} />
                <span>{t("memoryCortex.chatStats")}</span>
                <div className={styles.sectionHeaderActions}>
                  <button className={styles.actionBtn} onClick={handleRebuild} disabled={rebuilding}>
                    <RefreshCw size={12} className={rebuilding ? styles.spinning : ""} />
                    {rebuilding
                      ? rebuildProgress
                        ? `${rebuildProgress.percent}% (${rebuildProgress.current}/${rebuildProgress.total})`
                        : t("memoryCortex.rebuildStarting")
                      : t("memoryCortex.rebuild")}
                  </button>
                </div>
              </div>
              {rebuilding && rebuildProgress && (
                <div className={styles.hintText}>
                  {formatRebuildStatusLine(t, rebuildProgress, t("memoryCortex.working"))}
                </div>
              )}
              <div className={styles.grid}>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.memoryChunks")}</span>
                  <span className={styles.infoValue}>{t("memoryCortex.memoryChunksValue", { chunks: stats.chunkCount, vectorized: stats.vectorizedChunkCount })}</span>
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.entities")}</span>
                  <span className={styles.infoValue}>{t("memoryCortex.entitiesValue", { active: stats.activeEntityCount, total: stats.entityCount })}</span>
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.relations")}</span>
                  <span className={styles.infoValue}>{stats.relationCount}</span>
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.consolidations")}</span>
                  <span className={styles.infoValue}>{stats.consolidationCount}</span>
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.estEmbeddingCalls")}</span>
                  <span className={styles.infoValue}>{stats.estimatedEmbeddingCalls}</span>
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.lastIngestion")}</span>
                  <span className={styles.infoValue}>
                    {stats.ingestionTelemetry.last
                      ? t("memoryCortex.lastIngestionValue", {
                        ms: Math.round(stats.ingestionTelemetry.last.totalMs),
                        mode: stats.ingestionTelemetry.last.mode,
                      })
                      : t("memoryCortex.noSamples")}
                  </span>
                </div>
                <div className={styles.infoRow}>
                  <span className={styles.infoLabel}>{t("memoryCortex.avgIngestion")}</span>
                  <span className={styles.infoValue}>
                    {stats.ingestionTelemetry.samples > 0
                      ? t("memoryCortex.avgIngestionValue", {
                        ms: Math.round(stats.ingestionTelemetry.averages.totalMs),
                        count: stats.ingestionTelemetry.samples,
                      })
                      : t("memoryCortex.noSamples")}
                  </span>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
