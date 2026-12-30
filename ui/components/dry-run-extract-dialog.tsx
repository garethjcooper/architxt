"use client";

import { useState, useEffect, useMemo, useRef, useId } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Loader2,
  Play,
  AlertCircle,
  X,
  FileText,
  ChevronDown,
  Calendar as CalendarIcon,
  Copy,
  Download,
  Trash2,
  Plus,
  Footprints,
  RotateCcw,
} from "lucide-react";
import { colorForType } from '@/lib/graph/render-utils';
import {
  ServerBankSelectors,
  SelectorServer,
  SelectorBank,
} from "@/app/research-shared/server-bank-selectors";
import { usePersistentServerBank } from "@/lib/use-persistent-server-bank";
import {
  serversApi,
  contextsApi,
  hindsightApi,
  entitiesApi,
  entityTypesApi,
  documentsApi,
} from "@/lib/api/client";
import { toast } from "sonner";
import { formatErrorValue } from "@/lib/error-format";
import { downloadMarkdown } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { parseISO, format, isValid } from "date-fns";
import type { Entity, EntityType, Server } from "@/lib/types";

interface MinimalContext {
  id: number;
  description: string;
}

interface DryRunExtractDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialContent?: string | null;
  initialContext?: string | null;
  initialTimestamp?: string | null;
  contexts?: MinimalContext[];
  /** Document ID so successful dry-runs can be persisted server-side. */
  documentId?: number | null;
}

interface EntityLabel {
  key: string;
  tag: boolean;
  type: "multi-values";
  description: string;
  values: { value: string; description: string }[];
  optional: boolean;
}

interface Fact {
  text: string;
  fact_type: string;
  occurred_start: string | null;
  occurred_end: string | null;
  entities: string[];
}

interface StoredRun {
  id: number;
  run_label: string | null;
  server_id: number | null;
  bank_id: string | null;
  context: string | null;
  retain_mission: string | null;
  extraction_mode: string | null;
  timestamp: string | null;
  entity_label_source: string | null;
  free_form_entities: boolean;
  facts: Fact[];
  usage: any;
  content_snapshot: string | null;
  model: string | null;
  created_at: string;
}

function simpleHash(str: string): string {
  let h = 5381;
  for (let i = 0; i < str.length; i += 1) {
    h = (h * 33) ^ str.charCodeAt(i);
  }
  return (h >>> 0).toString(16);
}

function hydrateFact(raw: any): Fact {
  return {
    text: String(raw?.text ?? ""),
    fact_type: String(raw?.fact_type ?? raw?.type ?? "fact"),
    occurred_start: raw?.occurred_start ?? null,
    occurred_end: raw?.occurred_end ?? null,
    entities: Array.isArray(raw?.entities) ? raw.entities.map(String) : [],
  };
}

export function DryRunExtractDialog({
  open,
  onOpenChange,
  initialContent = "",
  initialContext = "",
  initialTimestamp = "",
  contexts: propContexts = [],
  documentId = null,
}: DryRunExtractDialogProps) {
  const [servers, setServers] = useState<SelectorServer[]>([]);
  const [banks, setBanks] = useState<SelectorBank[]>([]);
  const [loadingServers, setLoadingServers] = useState(false);
  const [loadingBanks, setLoadingBanks] = useState(false);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<{ facts: Fact[]; usage: any } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [contexts, setContexts] = useState<MinimalContext[]>(propContexts);
  const [contextPickerOpen, setContextPickerOpen] = useState(false);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);
  const contextComboRef = useRef<HTMLDivElement>(null);
  const contextTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [contextComboWidth, setContextComboWidth] = useState<
    number | undefined
  >(undefined);

  const {
    selectedServerId,
    setSelectedServerId,
    selectedBankId,
    setSelectedBankId,
  } = usePersistentServerBank(servers, banks);

  const [content, setContent] = useState(initialContent || "");
  const [context, setContext] = useState(initialContext || "");
  const [timestamp, setTimestamp] = useState<string>(initialTimestamp || "");
  const [entityLabelSource, setEntityLabelSource] = useState<
    "bank" | "architxt"
  >("bank");
  const [entitiesAllowFreeForm, setEntitiesAllowFreeForm] = useState(false);
  const [entityFilter, setEntityFilter] = useState<
    "all" | "matched" | "unmatched"
  >("all");
  const [retainExtractionMode, setRetainExtractionMode] = useState<
    "bank" | "concise" | "verbose" | "verbatim"
  >("bank");
  const [bankLabels, setBankLabels] = useState<EntityLabel[]>([]);
  const [architxtLabels, setArchitxtLabels] = useState<EntityLabel[]>([]);
  const [loadingBankLabels, setLoadingBankLabels] = useState(false);
  const [selectedResultEntity, setSelectedResultEntity] = useState<
    string | null
  >(null);
  const [retainMission, setRetainMission] = useState("");
  const [bankModel, setBankModel] = useState<string | null>(null);
  const [bankExtractionMode, setBankExtractionMode] = useState<string | null>(null);
  const [previousRuns, setPreviousRuns] = useState<StoredRun[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [savingRun, setSavingRun] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<number | null>(null);
  const freeFormSwitchId = useId();

  useEffect(() => {
    if (open) {
      const newContent = initialContent || "";
      const newContext = initialContext || "";
      setContent(newContent);
      setContext(newContext);
      setTimestamp(initialTimestamp || "");
      setEntityLabelSource("bank");
      setEntitiesAllowFreeForm(false);
      setBankLabels([]);
      setRetainMission("");
      setBankModel(null);
      setPreviousRuns([]);
      setSelectedRunId(null);
      setResults(null);
      setError(null);
      setEntityFilter("all");
      loadServers();
      loadArchitxtLabels();
      if (propContexts.length === 0) {
        loadContexts();
      } else {
        setContexts(propContexts);
      }
    }
  }, [open, initialContent, initialContext, initialTimestamp, propContexts]);

  useEffect(() => {
    if (!open) return;
    const updateWidth = () => {
      if (contextTextareaRef.current) {
        setContextComboWidth(
          contextTextareaRef.current.getBoundingClientRect().width,
        );
      }
    };
    updateWidth();
    window.addEventListener("resize", updateWidth);
    return () => window.removeEventListener("resize", updateWidth);
  }, [open]);

  useEffect(() => {
    if (!selectedServerId) {
      setBanks([]);
      return;
    }
    loadBanks(parseInt(selectedServerId, 10));
  }, [selectedServerId]);

  const loadServers = async () => {
    setLoadingServers(true);
    try {
      const data = await serversApi.list();
      const list = Array.isArray(data) ? data : [];
      setServers(
        list.map((s: Server) => ({
          id: s.id,
          name: s.name,
          base_url: s.base_url,
        })),
      );
    } catch (err) {
      toast.error("Failed to load servers");
    } finally {
      setLoadingServers(false);
    }
  };

  const loadContexts = async () => {
    try {
      const data = await contextsApi.list();
      setContexts(Array.isArray(data) ? data.filter((c) => c.generated_by !== 'system') : []);
    } catch (err) {
      setContexts([]);
    }
  };

  const loadBanks = async (serverId: number) => {
    setLoadingBanks(true);
    setBanks([]);
    try {
      const data = await serversApi.listBanks(serverId);
      const list = Array.isArray(data) ? data : [];
      setBanks(
        list.map((b: SelectorBank) => ({ bank_id: b.bank_id, name: b.name })),
      );
    } catch (err) {
      toast.error("Failed to load banks");
    } finally {
      setLoadingBanks(false);
    }
  };

  const loadBankLabels = async (serverId: number, bankId: string) => {
    setLoadingBankLabels(true);
    try {
      const data = await hindsightApi.getBankConfig(serverId, bankId);
      const rawLabels = data?.config?.entity_labels || [];
      const labels = Array.isArray(rawLabels)
        ? rawLabels
            .filter((l: any) => l.type === "multi-values")
            .map((l: any) => ({
              key: l.key || "",
              tag: !!l.tag,
              type: "multi-values" as const,
              description: l.description || l.key || "",
              values: Array.isArray(l.values)
                ? l.values.map((v: any) => ({
                    value: String(v.value ?? ""),
                    description: String(v.description ?? ""),
                  }))
                : [],
              optional: l.optional !== false,
            }))
        : [];
      setBankLabels(labels);
      setRetainMission(data?.config?.retain_mission || "");
      const model =
        data?.config?.model ?? data?.config?.llm?.default_model ?? null;
      setBankModel(typeof model === "string" ? model : null);
      const extractionMode =
        data?.config?.retain_extraction_mode ?? null;
      setBankExtractionMode(
        typeof extractionMode === "string" ? extractionMode : null,
      );
    } catch (err) {
      setBankLabels([]);
      setRetainMission("");
      setBankModel(null);
      setBankExtractionMode(null);
    } finally {
      setLoadingBankLabels(false);
    }
  };

  const loadArchitxtLabels = async () => {
    try {
      const [entitiesData, typesData] = await Promise.all([
        entitiesApi.list(),
        entityTypesApi.list(),
      ]);
      const entities = Array.isArray(entitiesData) ? entitiesData : [];
      const types = Array.isArray(typesData) ? typesData : [];
      const typeMap = new Map<number, EntityType>();
      for (const t of types) typeMap.set(t.id, t);

      const byType = new Map<
        string,
        { description: string; entries: { id: string; name: string }[] }
      >();
      for (const e of entities) {
        const typeName = e.type_name;
        const type = typeMap.get(e.type_id);
        if (!byType.has(typeName)) {
          byType.set(typeName, {
            description: type?.description || typeName,
            entries: [],
          });
        }
        byType.get(typeName)!.entries.push({ id: e.entity_id, name: e.name });
      }

      const labels: EntityLabel[] = [];
      for (const [typeName, data] of byType) {
        labels.push({
          key: typeName,
          tag: true,
          type: "multi-values",
          description: data.description || typeName,
          values: data.entries.map((e) => ({
            value: e.id,
            description: e.name || "",
          })),
          optional: true,
        });
      }
      setArchitxtLabels(labels);
    } catch (err) {
      setArchitxtLabels([]);
    }
  };

  useEffect(() => {
    if (!open || !selectedServerId || !selectedBankId) {
      setBankLabels([]);
      return;
    }
    loadBankLabels(parseInt(selectedServerId, 10), selectedBankId);
  }, [open, selectedServerId, selectedBankId]);

  useEffect(() => {
    if (!open || !documentId || !selectedServerId || !selectedBankId) {
      setPreviousRuns([]);
      return;
    }
    let cancelled = false;
    const load = async () => {
      setLoadingRuns(true);
      try {
        const runs = await documentsApi.listRetainRuns(documentId);
        if (!cancelled) setPreviousRuns(Array.isArray(runs) ? runs : []);
      } catch (err) {
        if (!cancelled) setPreviousRuns([]);
      } finally {
        if (!cancelled) setLoadingRuns(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [open, documentId, selectedServerId, selectedBankId]);

  const handleRun = async () => {
    if (!selectedServerId || !selectedBankId) {
      toast.error("Select a server and bank first");
      return;
    }
    if (!content.trim()) {
      toast.error("Content is required for dry-run extraction");
      return;
    }

    setRunning(true);
    setResults(null);
    setError(null);
    setSelectedResultEntity(null);

    try {
      const body: any = { content: content.trim() };
      if (context.trim()) body.context = context.trim();
      if (timestamp.trim()) body.timestamp = timestamp.trim();
      if (entityLabelSource === "bank" && bankLabels.length > 0) {
        body.entity_labels = bankLabels;
      } else if (
        entityLabelSource === "architxt" &&
        architxtLabels.length > 0
      ) {
        body.entity_labels = architxtLabels;
      }
      body.entities_allow_free_form = entitiesAllowFreeForm;
      if (retainExtractionMode !== "bank") {
        body.retain_extraction_mode = retainExtractionMode;
      }

      const result = await hindsightApi.dryRunExtract(
        parseInt(selectedServerId, 10),
        selectedBankId,
        body,
      );
      setResults(result);
      toast.success(
        `Dry-run complete — ${result.facts?.length ?? 0} facts, ${result.usage?.total_tokens ?? 0} tokens`,
      );
    } catch (err) {
      const message = formatErrorValue(err);
      setError(message);
      toast.error(`Dry-run failed: ${message}`);
    } finally {
      setRunning(false);
    }
  };

  const requestClose = () => {
    if (running) {
      setConfirmCloseOpen(true);
    } else {
      onOpenChange(false);
    }
  };

  const canRun =
    !!selectedServerId && !!selectedBankId && content.trim().length > 0;

  const contextOptions = useMemo(() => {
    return contexts.filter((c) => c.description && c.description.trim());
  }, [contexts]);

  const activeEntityLabels =
    entityLabelSource === "bank"
      ? bankLabels
      : entityLabelSource === "architxt"
        ? architxtLabels
        : [];
  const configuredEntitySet = useMemo(() => {
    const set = new Set<string>();
    for (const label of activeEntityLabels) {
      set.add(label.key);
      for (const v of label.values) {
        set.add(v.description);
        set.add(v.value);
      }
    }
    return set;
  }, [activeEntityLabels]);

  const resolveEntity = (
    raw: string,
  ): {
    raw: string;
    label: string;
    type: string | null;
    id: string;
    configured: boolean;
  } => {
    // If the string already has a type:entity_id form, parse it.
    const colonIdx = raw.indexOf(":");
    const hasTypePrefix = colonIdx > 0 && colonIdx < raw.length - 1;
    const prefixType = hasTypePrefix ? raw.slice(0, colonIdx) : null;
    const rest = hasTypePrefix ? raw.slice(colonIdx + 1) : raw;

    // Try to resolve against the active configured labels.
    for (const label of activeEntityLabels) {
      for (const v of label.values) {
        if (v.value === raw || v.description === raw || v.value === rest) {
          const id = v.value;
          const type = label.key;
          return {
            raw,
            label: v.description || v.value,
            type,
            id: id.startsWith(`${type}:`) ? id.slice(type.length + 1) : id,
            configured: true,
          };
        }
      }
    }

    // No configured label match — fall back to whatever we can infer from the raw string.
    if (prefixType) {
      return {
        raw,
        label: raw,
        type: prefixType,
        id: rest,
        configured: false,
      };
    }
    return { raw, label: raw, type: null, id: raw, configured: false };
  };

  const resultEntities = useMemo(() => {
    if (!results?.facts) return [];
    const map = new Map<
      string,
      {
        raw: string;
        label: string;
        type: string | null;
        id: string;
        configured: boolean;
        factCount: number;
      }
    >();
    for (const fact of results.facts) {
      for (const entity of fact.entities ?? []) {
        const existing = map.get(entity);
        if (existing) {
          existing.factCount += 1;
        } else {
          const resolved = resolveEntity(entity);
          map.set(entity, { ...resolved, factCount: 1 });
        }
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      a.label.localeCompare(b.label),
    );
  }, [results, activeEntityLabels]);

  const exportPayload = useMemo(() => {
    return {
      exportedAt: new Date().toISOString(),
      serverId: selectedServerId ?? undefined,
      bankId: selectedBankId ?? undefined,
      context: context.trim() || undefined,
      retainMission: retainMission.trim() || undefined,
      extractionMode:
        (retainExtractionMode === "bank"
          ? bankExtractionMode
          : retainExtractionMode) ?? undefined,
      timestamp: timestamp.trim() || undefined,
      entityLabelSource,
      entitiesAllowFreeForm,
      usage: results?.usage ?? undefined,
      model: bankModel ?? undefined,
      facts: (results?.facts ?? []).map((fact, idx) => ({
        index: idx + 1,
        fact: fact.text,
        factType: fact.fact_type || "fact",
        occurredStart: fact.occurred_start ?? undefined,
        occurredEnd: fact.occurred_end ?? undefined,
        entities: fact.entities ?? [],
      })),
    };
  }, [
    selectedServerId,
    selectedBankId,
    context,
    retainMission,
    retainExtractionMode,
    timestamp,
    entityLabelSource,
    entitiesAllowFreeForm,
    results,
    bankExtractionMode,
    bankModel,
  ]);

  const exportMarkdown = useMemo(() => {
    const p = exportPayload;
    const headerTitle = "Dry-Run Result";
    const lines: string[] = [];
    lines.push(`# ${headerTitle}`);
    lines.push("");
    lines.push("## Run Metadata");
    lines.push("");
    lines.push(`- **Exported at**: ${p.exportedAt}`);
    if (p.serverId && p.bankId) {
      lines.push(`- **Server / Bank**: ${p.serverId} / ${p.bankId}`);
    }
    if (p.extractionMode) {
      lines.push(`- **Extraction Mode**: ${p.extractionMode}`);
    }
    if (p.timestamp) {
      lines.push(`- **Document Date**: ${p.timestamp}`);
    }
    lines.push(`- **Entity Label Source**: ${p.entityLabelSource}`);
    lines.push(`- **Free-form Entities**: ${p.entitiesAllowFreeForm ? "Yes" : "No"}`);
    if (p.usage) {
      lines.push(`- **Tokens**: ${p.usage.total_tokens ?? "?"} total (${p.usage.input_tokens ?? "?"} in / ${p.usage.output_tokens ?? "?"} out)`);
    }
    if (p.model) {
      lines.push(`- **Model**: ${p.model}`);
    }
    lines.push("");
    lines.push("## Context");
    lines.push("");
    lines.push(p.context || "_No context provided._");
    lines.push("");
    lines.push("## Retain Mission");
    lines.push("");
    lines.push(p.retainMission || "_No retain mission set._");
    lines.push("");
    lines.push("## Extracted Facts");
    lines.push("");
    if (p.facts.length === 0) {
      lines.push("_No facts extracted._");
    } else {
      lines.push("| # | Fact | Type | Entities | Date Range |");
      lines.push("|---|------|------|----------|------------|");
      for (const f of p.facts) {
        const dateRange =
          f.occurredStart || f.occurredEnd
            ? `${f.occurredStart ?? ""}${f.occurredEnd && f.occurredEnd !== f.occurredStart ? ` → ${f.occurredEnd}` : ""}`
            : "";
        const escapedFact = String(f.fact || "").replace(/\|/g, "\\|").replace(/\n/g, " ");
        const entities = f.entities.length ? f.entities.join(", ") : "_none_";
        lines.push(`| ${f.index} | ${escapedFact} | ${f.factType} | ${entities} | ${dateRange} |`);
      }
    }
    lines.push("");
    lines.push("## Raw Payload (for re-import / diff)");
    lines.push("");
    lines.push("```json");
    lines.push(JSON.stringify(p, null, 2));
    lines.push("```");
    lines.push("");
    return lines.join("\n");
  }, [exportPayload]);

  const handleCopyMarkdown = () => {
    navigator.clipboard.writeText(exportMarkdown).then(() => {
      toast.success("Dry-run result copied as Markdown");
    });
  };

  const handleDownloadMarkdown = () => {
    const title = `dry-run-${selectedBankId || "result"}`;
    downloadMarkdown(exportMarkdown, title);
  };

  const filteredResultEntities = useMemo(() => {
    if (entityFilter === "all") return resultEntities;
    if (entityFilter === "matched")
      return resultEntities.filter((e) => e.configured);
    return resultEntities.filter((e) => !e.configured);
  }, [resultEntities, entityFilter]);

  const matchedCount = useMemo(
    () => resultEntities.filter((e) => e.configured).length,
    [resultEntities],
  );
  const unmatchedCount = useMemo(
    () => resultEntities.filter((e) => !e.configured).length,
    [resultEntities],
  );

  const filteredFacts = useMemo(() => {
    if (!results?.facts) return [];
    if (!selectedResultEntity) return results.facts;
    return results.facts.filter((fact) =>
      (fact.entities ?? []).includes(selectedResultEntity),
    );
  }, [results, selectedResultEntity]);

  const loadRuns = async () => {
    if (!documentId) return;
    setLoadingRuns(true);
    try {
      const runs = await documentsApi.listRetainRuns(documentId);
      setPreviousRuns(Array.isArray(runs) ? runs : []);
    } catch (err) {
      setPreviousRuns([]);
    } finally {
      setLoadingRuns(false);
    }
  };

  const handleSaveRun = async () => {
    if (!documentId || !results || !selectedServerId || !selectedBankId) {
      toast.error("Run a dry-run with a document, server and bank selected before saving");
      return;
    }
    setSavingRun(true);
    try {
      await documentsApi.createRetainRun(documentId, {
        server_id: parseInt(selectedServerId, 10),
        bank_id: selectedBankId,
        context: context.trim() || null,
        retain_mission: retainMission.trim() || null,
        extraction_mode:
          (retainExtractionMode === "bank"
            ? bankExtractionMode
            : retainExtractionMode) ?? null,
        timestamp: timestamp.trim() || null,
        entity_label_source: entityLabelSource,
        free_form_entities: entitiesAllowFreeForm,
        content_snapshot: content.trim() || null,
        content_hash: content.trim() ? simpleHash(content.trim()) : null,
        facts: results.facts,
        usage: results.usage,
        model: bankModel ?? null,
      });
      toast.success("Run saved");
      await loadRuns();
    } catch (err) {
      toast.error(`Failed to save run: ${formatErrorValue(err)}`);
    } finally {
      setSavingRun(false);
    }
  };

  const handleLoadRun = async (runId: number) => {
    if (!documentId) return;
    try {
      const run = await documentsApi.getRetainRun(documentId, runId);
      if (run.server_id) setSelectedServerId(String(run.server_id));
      if (run.bank_id) setSelectedBankId(run.bank_id);
      setContent(run.content_snapshot || "");
      setContext(run.context || "");
      setTimestamp(run.timestamp || "");
      setRetainMission(run.retain_mission || "");
      setRetainExtractionMode(
        (run.extraction_mode as typeof retainExtractionMode) || "bank",
      );
      setEntityLabelSource(
        (run.entity_label_source as typeof entityLabelSource) || "bank",
      );
      setEntitiesAllowFreeForm(run.free_form_entities ?? false);
      setBankModel(run.model ?? null);
      setSelectedRunId(run.id);
      setResults({
        facts: (run.facts ?? []).map(hydrateFact),
        usage: run.usage ?? undefined,
      });
      toast.success(`Loaded run ${run.run_label || `#${run.id}`}`);
    } catch (err) {
      toast.error(`Failed to load run: ${formatErrorValue(err)}`);
    }
  };

  const handleDeleteRun = async (runId: number) => {
    if (!documentId) return;
    try {
      await documentsApi.deleteRetainRun(documentId, runId);
      toast.success("Run deleted");
      setPreviousRuns((prev) => prev.filter((r) => r.id !== runId));
      if (selectedRunId === runId) {
        setSelectedRunId(null);
        resetRunState();
      }
    } catch (err) {
      toast.error(`Failed to delete run: ${formatErrorValue(err)}`);
    }
  };

  const resetRunState = () => {
    setContent(initialContent || "");
    setContext(initialContext || "");
    setTimestamp(initialTimestamp || "");
    setEntityLabelSource("bank");
    setEntitiesAllowFreeForm(false);
    setResults(null);
    setError(null);
    setEntityFilter("all");
    setRetainExtractionMode("bank");
    setSelectedRunId(null);
    // Re-derive bank defaults so mission/mode/labels are not left empty.
    if (selectedServerId && selectedBankId) {
      loadBankLabels(parseInt(selectedServerId, 10), selectedBankId);
    } else {
      setBankLabels([]);
      setRetainMission("");
      setBankModel(null);
      setBankExtractionMode(null);
    }
  };

  const handleResetRun = () => {
    resetRunState();
    toast.info("Run reset to default state");
  };

  const runOptions = useMemo(() => {
    return previousRuns.map((r) => ({
      value: String(r.id),
      label: `Run #${r.id} · ${new Date(r.created_at).toLocaleString()} · ${r.facts?.length ?? 0} facts`,
    }));
  }, [previousRuns]);

  return (
    <>
      <Dialog open={open} onOpenChange={requestClose}>
        <DialogContent className="!w-[85vw] !max-w-none h-[85vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold text-foreground-default">
              Dry-Run Extraction
            </DialogTitle>
          </DialogHeader>

        <div className="flex flex-col gap-4 overflow-hidden flex-1 min-h-0">
          {/* Controls */}
          <div className="flex flex-col gap-2 shrink-0">
            {/* Hindsight server / bank selectors + saved runs + run label */}
            <div className="shrink-0">
              <ServerBankSelectors
                servers={servers}
                selectedServerId={selectedServerId}
                setSelectedServerId={setSelectedServerId}
                banks={banks}
                selectedBankId={selectedBankId}
                setSelectedBankId={setSelectedBankId}
                loadingBanks={loadingBanks}
                disabled={running}
              >
                {documentId != null && (
                  <>
                    <Footprints className="h-4 w-4 text-foreground-subtle shrink-0" />
                    <select
                      className="h-8 rounded-md border border-border-default bg-surface-card px-2.5 text-sm text-foreground-muted focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle outline-none disabled:opacity-50 shrink-0 w-[360px]"
                      value={selectedRunId != null ? String(selectedRunId) : ""}
                      onChange={(e) => {
                        const value = e.target.value;
                        if (!value) return;
                        const id = parseInt(value, 10);
                        if (!Number.isNaN(id)) handleLoadRun(id);
                      }}
                      disabled={loadingRuns || runOptions.length === 0}
                    >
                      <option value="">
                        {loadingRuns
                          ? "Loading..."
                          : runOptions.length === 0
                            ? "No saved runs"
                            : "Load run..."}
                      </option>
                      {runOptions.map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!results || savingRun}
                        onClick={handleSaveRun}
                        className="h-8 px-2.5 flex items-center gap-1"
                        title="Save current run"
                      >
                        {savingRun ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Plus className="h-3.5 w-3.5" />
                        )}
                        Save Run
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={selectedRunId == null}
                        onClick={() =>
                          selectedRunId != null && handleDeleteRun(selectedRunId)
                        }
                        className="h-8 px-2.5 flex items-center gap-1 text-destructive-fg hover:text-destructive-fg hover:bg-destructive-bg"
                        title="Delete selected run"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete Run
                      </Button>
                    </div>
                  </>
                )}
              </ServerBankSelectors>
            </div>

            {/* Options area */}
            <div className="flex gap-3 h-48 overflow-hidden">
              {/* Left: Context */}
              <div className="flex flex-col gap-1.5 h-full w-[28%]">
                {/* Editable context combo */}
                <div className="flex flex-col gap-1.5 h-full">
                  <Label
                    htmlFor="dryrun-context"
                    className="text-xs uppercase text-foreground-subtle font-medium shrink-0"
                  >
                    Context
                  </Label>
                  <div
                    className="relative flex-1 min-h-0 flex gap-1.5 items-start"
                    ref={contextComboRef}
                  >
                    <textarea
                      id="dryrun-context"
                      ref={contextTextareaRef}
                      value={context}
                      onChange={(e) => setContext(e.target.value)}
                      placeholder="Optional context string"
                      className="flex-1 min-h-0 h-full rounded-lg border border-border-default bg-transparent px-3 py-2 text-sm text-foreground-default placeholder:text-foreground-subtle focus:outline-none focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle focus:ring-focus-ring-subtle resize-none custom-scrollbar"
                    />
                    <Popover
                      open={contextPickerOpen}
                      onOpenChange={setContextPickerOpen}
                    >
                      <PopoverTrigger
                        className={`group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-border-default bg-surface-card hover:bg-surface-panel h-full w-8 focus-visible:ring-2 focus-visible:ring-focus-ring-subtle focus-visible:border-transparent outline-none ${contextPickerOpen ? "bg-surface-panel" : ""}`}
                        aria-label="Pick a stored context"
                        title="Pick a stored context"
                      >
                        <ChevronDown
                          className={`h-4 w-4 text-foreground-faint transition-transform ${contextPickerOpen ? "rotate-180" : ""}`}
                        />
                      </PopoverTrigger>
                      {contextOptions.length > 0 && (
                        <PopoverContent
                          align="start"
                          side="bottom"
                          sideOffset={4}
                          anchor={contextComboRef}
                          className="max-h-60 overflow-y-auto custom-scrollbar rounded-lg border border-border-default bg-surface-panel p-1 shadow-md"
                          style={{ width: contextComboWidth }}
                        >
                          {contextOptions.map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => {
                                setContext(c.description);
                                setContextPickerOpen(false);
                              }}
                              className="w-full text-left px-3 py-2 text-sm text-foreground-muted rounded hover:bg-surface-panel focus:bg-surface-panel focus:outline-none truncate"
                              title={c.description}
                            >
                              {c.description}
                            </button>
                          ))}
                        </PopoverContent>
                      )}
                    </Popover>
                  </div>
                </div>
              </div>

              {/* Middle: Retain Mission + Entity Labels */}
              <div className="flex flex-row gap-[18px] flex-1 min-h-0 overflow-hidden">
                <div className="flex flex-col gap-1.5 w-[70%] min-h-0">
                  <span className="text-xs uppercase text-foreground-subtle font-medium shrink-0">
                    Retain Mission
                  </span>
                  <textarea
                    value={retainMission}
                    onChange={(e) => setRetainMission(e.target.value)}
                    placeholder="No retain mission set for this bank."
                    className="flex-1 min-h-0 h-full w-full rounded-lg border border-border-default bg-transparent px-3 py-2 text-sm text-foreground-default placeholder:text-foreground-subtle resize-none custom-scrollbar focus:outline-none focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle focus:ring-focus-ring-subtle"
                  />
                </div>

                <div className="flex flex-col gap-1.5 flex-1 min-h-0">
                  <span className="block text-xs uppercase text-foreground-subtle font-medium">
                    Entity Labels
                  </span>
                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="inline-flex rounded-lg border border-border-default p-0.5 bg-surface-card">
                      {(["bank", "architxt"] as const).map((source) => {
                        const labels =
                          source === "bank"
                            ? bankLabels
                            : source === "architxt"
                              ? architxtLabels
                              : [];
                        const isActive = entityLabelSource === source;
                        const keys = labels.length;
                        const values = labels.reduce(
                          (sum, l) => sum + l.values.length,
                          0,
                        );
                        return (
                          <button
                            key={source}
                            type="button"
                            onClick={() => setEntityLabelSource(source)}
                            disabled={keys === 0}
                            className={`px-3 py-1.5 text-xs rounded-md transition-colors ${
                              isActive
                                ? "bg-accent-primary-solid text-foreground-default"
                                : "text-foreground-faint hover:text-foreground-default hover:bg-surface-panel disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-foreground-faint"
                            }`}
                          >
                            {source === "bank" &&
                              (keys > 0
                                ? `Bank (${keys} keys, ${values} values)`
                                : "Bank")}
                            {source === "architxt" &&
                              (keys > 0
                                ? `Architxt (${keys} keys, ${values} values)`
                                : "Architxt")}
                          </button>
                        );
                      })}
                    </div>
                    {loadingBankLabels && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-foreground-subtle" />
                    )}
                  </div>
                  <label
                    htmlFor={freeFormSwitchId}
                    className="flex items-center gap-2 text-xs text-foreground-faint cursor-pointer select-none"
                  >
                    <Switch
                      id={freeFormSwitchId}
                      checked={entitiesAllowFreeForm}
                      onCheckedChange={setEntitiesAllowFreeForm}
                      aria-label="Allow free-form entities"
                    />
                    Allow free-form entities
                  </label>
                </div>
              </div>

              {/* Right: Extraction Mode + Document Date */}
              <div className="flex flex-col gap-2 w-56 shrink-0 min-h-0 overflow-hidden">
                <div className="space-y-1.5">
                  <Label className="text-xs uppercase text-foreground-subtle font-medium">
                    Extraction Mode
                  </Label>
                  <select
                    value={retainExtractionMode}
                    onChange={(e) =>
                      setRetainExtractionMode(
                        e.target.value as typeof retainExtractionMode,
                      )
                    }
                    className="w-full h-10 rounded-md border border-border-default bg-surface-card px-2.5 text-sm text-foreground-muted focus:border-accent-primary-bd focus:ring-2 focus:ring-focus-ring-subtle outline-none"
                  >
                    <option value="bank">Bank (use bank value)</option>
                    <option value="concise">concise</option>
                    <option value="verbose">verbose</option>
                    <option value="verbatim">verbatim</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs uppercase text-foreground-subtle font-medium">
                    Document Date
                  </Label>
                  <Popover>
                    <PopoverTrigger>
                      <div
                        className={cn(
                          "w-full justify-start text-left font-normal cursor-pointer inline-flex items-center rounded-lg border border-border-strong bg-transparent px-3 py-2 text-foreground-default hover:bg-surface-card transition-colors text-sm",
                          !timestamp && "text-foreground-subtle",
                        )}
                      >
                        <CalendarIcon className="mr-2 h-4 w-4 text-foreground-subtle shrink-0" />
                        {timestamp ? (
                          <span className="text-foreground-default">
                            {(() => {
                              try {
                                const d = parseISO(timestamp);
                                if (isNaN(d.getTime()))
                                  throw new Error("invalid");
                                return format(d, "dd/MM/yyyy HH:mm:ss");
                              } catch {
                                return timestamp;
                              }
                            })()}
                          </span>
                        ) : (
                          <span>dd/mm/yyyy hh:mm</span>
                        )}
                      </div>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0 bg-[oklch(0.20_0_0)] border-border-strong">
                      <div className="p-3">
                        <Calendar
                          mode="single"
                          selected={(() => {
                            try {
                              const d = parseISO(timestamp);
                              return isNaN(d.getTime()) ? undefined : d;
                            } catch {
                              return undefined;
                            }
                          })()}
                          onSelect={(date) => {
                            if (date) {
                              const current = (() => {
                                try {
                                  const d = parseISO(timestamp);
                                  return isNaN(d.getTime()) ? undefined : d;
                                } catch {
                                  return undefined;
                                }
                              })();
                              const result = new Date(date);
                              if (current) {
                                result.setHours(
                                  current.getHours(),
                                  current.getMinutes(),
                                  current.getSeconds(),
                                  0,
                                );
                              }
                              setTimestamp(result.toISOString());
                            }
                          }}
                          className="text-foreground-default"
                        />
                        {/* Time inputs */}
                        <div className="flex items-center gap-2 px-2 pt-2 border-t border-border-default">
                          <div className="flex items-center gap-1.5">
                            <label className="text-[11px] text-foreground-subtle uppercase">
                              Time
                            </label>
                            <input
                              type="text"
                              pattern="[0-9]{2}:[0-9]{2}:[0-9]{2}"
                              placeholder="HH:MM:SS"
                              value={(() => {
                                try {
                                  const d = parseISO(timestamp);
                                  return isNaN(d.getTime())
                                    ? ""
                                    : format(d, "HH:mm:ss");
                                } catch {
                                  return "";
                                }
                              })()}
                              onChange={(e) => {
                                const [hours, minutes, seconds] = e.target.value
                                  .split(":")
                                  .map(Number);
                                const base = (() => {
                                  try {
                                    const d = parseISO(timestamp);
                                    return isNaN(d.getTime()) ? new Date() : d;
                                  } catch {
                                    return new Date();
                                  }
                                })();
                                base.setHours(
                                  hours || 0,
                                  minutes || 0,
                                  seconds || 0,
                                  0,
                                );
                                setTimestamp(base.toISOString());
                              }}
                              className="bg-surface-overlay border border-border-default rounded px-2 py-1 text-xs text-foreground-default focus:outline-none focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle w-[90px]"
                            />
                          </div>
                          <div className="flex items-center gap-1 ml-auto">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-badge-info-fg hover:text-badge-info-fg hover:bg-transparent"
                              onClick={() => setTimestamp("")}
                            >
                              Clear
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-badge-info-fg hover:text-badge-info-fg hover:bg-transparent"
                              onClick={() =>
                                setTimestamp(new Date().toISOString())
                              }
                            >
                              Now
                            </Button>
                          </div>
                        </div>
                      </div>
                    </PopoverContent>
                  </Popover>
                </div>

              </div>
            </div>
          </div>

          <div className="border-t border-border-default shrink-0" />

          {/* Lower grid: Extracted Facts + Mission/Content */}
          <div className="grid grid-cols-2 gap-6 overflow-hidden flex-1 min-h-0">
            {/* Left — Extracted Facts */}
            <div className="flex flex-col gap-3 flex-1 min-h-0 overflow-hidden">
              <div className="flex items-center gap-2 text-sm text-foreground-faint shrink-0">
                Extracted Facts
              </div>

              {error && (
                <div className="p-3 rounded bg-destructive-bg border border-destructive-bd text-destructive-fg text-sm flex items-start gap-2 shrink-0">
                  <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                  {error}
                </div>
              )}

              {!results && !error && !running && (
                <div className="flex-1 flex items-center justify-center text-foreground-placeholder text-sm">
                  Click Run Dry-Run to preview extraction results.
                </div>
              )}

              {running && (
                <div className="flex-1 flex flex-col items-center justify-center gap-2 text-foreground-subtle">
                  <Loader2 className="h-6 w-6 animate-spin" />
                  <span className="text-sm">Calling Hindsight...</span>
                </div>
              )}

              {results && (
                <div className="flex-1 flex flex-col gap-3 overflow-hidden">
                  <div className="flex items-center gap-3 text-xs text-foreground-subtle shrink-0 flex-wrap">
                    <span className="bg-surface-card px-2 py-1 rounded">
                      {results.facts?.length ?? 0} facts
                    </span>
                    {results.usage && (
                      <span className="bg-surface-card px-2 py-1 rounded">
                        {results.usage.total_tokens ?? 0} tokens
                      </span>
                    )}
                    {(retainExtractionMode === "bank"
                      ? bankExtractionMode
                      : retainExtractionMode) && (
                      <span className="bg-surface-card px-2 py-1 rounded">
                        mode: {retainExtractionMode === "bank"
                          ? bankExtractionMode
                          : retainExtractionMode}
                      </span>
                    )}
                    {bankModel && (
                      <span className="bg-surface-card px-2 py-1 rounded">
                        model: {bankModel}
                      </span>
                    )}
                  </div>

                  <div className="flex-1 grid grid-cols-[30%_1fr] gap-4 min-h-0">
                    {/* Left — Detected Entities */}
                    <div className="flex flex-col min-h-0 rounded-md border border-border-default bg-surface-panel overflow-hidden">
                      <div className="flex items-center justify-between px-2.5 py-2 border-b border-border-default bg-accent-primary-bg shrink-0">
                        <span className="text-[11px] font-medium text-accent-primary-fg">
                          ENTITIES
                        </span>
                        <div className="flex items-center gap-1.5">
                          {(
                            [
                              {
                                key: "all",
                                label: "All",
                                count: resultEntities.length,
                              },
                              {
                                key: "matched",
                                label: "Matched",
                                count: matchedCount,
                              },
                              {
                                key: "unmatched",
                                label: "Unmatched",
                                count: unmatchedCount,
                              },
                            ] as const
                          ).map((b) => {
                            const isActive = entityFilter === b.key;
                            return (
                              <button
                                key={b.key}
                                type="button"
                                onClick={() => setEntityFilter(b.key)}
                                className={cn(
                                  "px-2 py-1 text-[10px] rounded transition-colors border",
                                  isActive
                                    ? "bg-accent-secondary-bg border-accent-primary-bd/50 text-accent-primary-fg"
                                    : "border-border-default text-foreground-subtle hover:text-foreground-muted hover:bg-surface-card",
                                )}
                              >
                                {b.label} ({b.count})
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <div className="flex-1 overflow-y-auto custom-scrollbar p-1.5 space-y-1">
                        {filteredResultEntities.length === 0 ? (
                          <div className="text-foreground-placeholder text-xs px-1.5 py-2">
                            No entities found.
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => setSelectedResultEntity(null)}
                              className={cn(
                                "w-full text-left px-2 py-1.5 rounded text-xs transition-colors",
                                selectedResultEntity === null
                                  ? "bg-accent-primary-bg text-accent-primary-fg"
                                  : "text-foreground-faint hover:bg-surface-panel",
                              )}
                            >
                              All facts
                            </button>
                            {filteredResultEntities.map(
                              ({
                                raw,
                                label,
                                type,
                                id,
                                configured,
                                factCount,
                              }) => {
                                const typeColor = type
                                  ? colorForType(type)
                                  : colorForType("found");
                                const qualifiedId =
                                  type && !id.startsWith(`${type}:`)
                                    ? `${type}:${id}`
                                    : id;
                                return (
                                  <button
                                    key={raw}
                                    type="button"
                                    onClick={() => setSelectedResultEntity(raw)}
                                    className={cn(
                                      "w-full flex items-center gap-2 rounded border px-2 py-1.5 min-h-[2.8125rem] text-left transition-colors",
                                      selectedResultEntity === raw
                                        ? "bg-accent-primary-bg border-accent-secondary-bd"
                                        : "border-border-subtle bg-surface-inset hover:bg-surface-card",
                                    )}
                                    style={{
                                      borderLeftColor: typeColor,
                                      borderLeftWidth: 3,
                                    }}
                                  >
                                    <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                                      <div
                                        className={cn(
                                          "text-xs truncate capitalize",
                                          selectedResultEntity === raw
                                            ? "text-accent-primary-fg"
                                            : "text-foreground-default",
                                        )}
                                        title={label}
                                      >
                                        {label}
                                      </div>
                                      {type && (
                                        <div
                                          className="text-[10px] text-foreground-subtle font-mono truncate"
                                          title={qualifiedId}
                                        >
                                          {qualifiedId}
                                        </div>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0 ml-2">
                                      {configured && (
                                        <span className="text-[9px] uppercase px-1 py-0.5 rounded border border-accent-secondary-bd bg-accent-secondary-bg/50 text-accent-secondary-fg">
                                          label
                                        </span>
                                      )}
                                      <span className="text-[10px] text-foreground-subtle font-mono">
                                        {factCount}
                                      </span>
                                    </div>
                                  </button>
                                );
                              },
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {/* Right — Fact Cards */}
                    <div className="flex-1 overflow-y-auto custom-scrollbar space-y-3 pr-1 min-h-0">
                      {filteredFacts.length === 0 ? (
                        <div className="text-foreground-placeholder text-sm">
                          No facts for this selection.
                        </div>
                      ) : (
                        filteredFacts.map((fact, idx) => (
                          <div
                            key={idx}
                            className="p-3 rounded-md border border-border-default bg-surface-card"
                          >
                            <div className="flex items-center gap-2 mb-2">
                              <span className="text-[10px] uppercase font-medium text-accent-secondary-fg bg-accent-secondary-bg/50 px-1.5 py-0.5 rounded">
                                {fact.fact_type || "fact"}
                              </span>
                              {fact.occurred_start && (
                                <span className="text-[10px] text-foreground-subtle">
                                  {fact.occurred_start}
                                  {fact.occurred_end &&
                                  fact.occurred_end !== fact.occurred_start
                                    ? ` → ${fact.occurred_end}`
                                    : ""}
                                </span>
                              )}
                            </div>
                            <p className="text-sm text-foreground-muted mb-2">
                              {fact.text}
                            </p>
                            {(fact.entities ?? []).length > 0 && (
                              <div className="flex flex-wrap gap-1.5">
                                {fact.entities.map((entity, eIdx) => (
                                  <span
                                    key={eIdx}
                                    className={cn(
                                      "text-[10px] px-1.5 py-0.5 rounded bg-surface-card",
                                      selectedResultEntity &&
                                        entity === selectedResultEntity
                                        ? "bg-accent-secondary-bg text-accent-primary-fg"
                                        : "text-foreground-subtle",
                                    )}
                                  >
                                    {entity}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Right — Content */}
            <div className="flex flex-col gap-3 min-h-0 overflow-hidden">
              {/* Content */}
              <div className="flex items-center justify-between">
                <span className="text-xs uppercase text-foreground-subtle font-medium">
                  Content
                </span>
                <span className="text-[10px] text-foreground-placeholder">
                  {content.length} chars
                </span>
              </div>

              <div className="flex flex-col flex-1 rounded-lg border border-border-strong bg-surface-overlay overflow-hidden">
                {content ? (
                  <>
                    <div className="flex items-center justify-between px-3 py-1.5 border-b border-border-default flex-shrink-0">
                      <span className="text-[10px] text-foreground-subtle font-sans">
                        Document content
                      </span>
                    </div>
                    <textarea
                      value={content}
                      onChange={(e) => setContent(e.target.value)}
                      className="flex-1 p-3 bg-transparent text-foreground-muted font-mono text-[13px] leading-relaxed resize-none outline-none custom-scrollbar"
                      placeholder="Paste or type the content to preview extraction against..."
                      spellCheck={false}
                    />
                  </>
                ) : (
                  <div className="flex flex-col items-center justify-center h-full text-foreground-subtle">
                    <FileText className="h-8 w-8 mb-2 opacity-50" />
                    <p className="text-sm">No content available</p>
                    <p className="text-xs mt-1">
                      Content appears after extraction
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
        {/* Actions */}
        <div className="flex justify-between items-center gap-3 pt-4 border-t border-border-default shrink-0">
          <div className="flex items-center gap-2">
            {results && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleCopyMarkdown}
                  className="flex items-center gap-2"
                >
                  <Copy className="h-4 w-4" />
                  Copy as Markdown
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleDownloadMarkdown}
                  className="flex items-center gap-2"
                >
                  <Download className="h-4 w-4" />
                  Save as Markdown
                </Button>
              </>
            )}
          </div>
          <div className="flex items-center gap-3">
            <Button
              variant="outline"
              size="sm"
              disabled={selectedRunId == null}
              onClick={handleResetRun}
              className="flex items-center gap-2"
              title="Unload the selected run and reset to defaults"
            >
              <RotateCcw className="h-4 w-4" />
              Reset
            </Button>
            <Button
              variant="ghost"
              onClick={requestClose}
              className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card flex items-center gap-2"
            >
              <X className="h-4 w-4" />
              Close
            </Button>
            <Button
              onClick={handleRun}
              disabled={running || !canRun}
              className="bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default disabled:opacity-50 flex items-center gap-2"
            >
              {running ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Play className="h-4 w-4" />
              )}
              {running ? "Running..." : "Run Dry-Run"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>

      <Dialog open={confirmCloseOpen} onOpenChange={setConfirmCloseOpen}>
        <DialogContent className="!w-auto max-w-md" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle className="text-base font-semibold text-foreground-default">
              Close while running?
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-foreground-faint">
            A dry-run is currently in progress. Closing will not cancel the
            Hindsight request, but you will lose the in-progress results preview.
          </p>
          <div className="flex justify-end gap-3 mt-4">
            <Button
              variant="ghost"
              onClick={() => setConfirmCloseOpen(false)}
              className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card"
            >
              Keep running
            </Button>
            <Button
              onClick={() => {
                setConfirmCloseOpen(false);
                onOpenChange(false);
              }}
              className="bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default"
            >
              Close anyway
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}