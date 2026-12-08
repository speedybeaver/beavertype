import type { Language } from "@monkeytype/schemas/languages";

import {
  attribute,
  buildEmpiricalFingerGraph,
  collapseWindowedStats,
  createEmptyStats,
  DEFAULT_CUTSCENE_MAX_LOGS,
  extractCutsceneClip,
  resolveKeyLabels,
  type CutsceneClip,
  type EmpiricalFingerGraph,
  type OverallDiagnostics,
  type RawLogV1_1,
  type WindowedStats,
} from "@monkeytype/analysis";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  JSXElement,
  onMount,
  Show,
} from "solid-js";

import { goalKeyOf } from "../../../analysis/adaptive";
import {
  ensureGoalsInitialized,
  getActiveGoal,
  getActiveGoalId,
  setActiveGoalId,
  toGoalSpec,
} from "../../../analysis/goals";
import {
  analysisStorage,
  getAnalysisStorageRevision,
  type LogFilter,
  type StorageSummary,
} from "../../../analysis/storage";
import { cloudSync } from "../../../analysis/sync";
import { isAuthenticated } from "../../../auth/state";
import { getConfig } from "../../../config/store";
import * as JSONData from "../../../utils/json-data";
import * as Misc from "../../../utils/misc";
import { AdaptiveXRayPanel } from "./AdaptiveXRayPanel";
import { BottlenecksTable } from "./BottlenecksTable";
import { CloudSyncBar } from "./CloudSyncBar";
import { CloudSyncConsentBanner } from "./CloudSyncConsentBanner";
import {
  EmpiricalHandMap,
  hasEnoughFingerGraphSamples,
} from "./EmpiricalHandMap";
import { GoalBar } from "./GoalBar";
import { KeycapCutsceneModal } from "./KeycapCutsceneModal";
import { LocalDataBar } from "./LocalDataBar";
import { SpeedBankedStrip } from "./SpeedBankedStrip";
import { SummaryStrip } from "./SummaryStrip";
import { TraceInspector } from "./TraceInspector";

const LOGS_PAGE_SIZE = 20;

const EMPTY_SUMMARY: StorageSummary = {
  totalLogs: 0,
  completedLogs: 0,
  abortedLogs: 0,
  totalBytes: 0,
  countsByGoal: {},
};

export function AnalysisPage(): JSXElement {
  ensureGoalsInitialized({
    mode: getConfig.mode,
    mode2: Misc.getMode2(getConfig, null),
    language: getConfig.language,
    punctuation: getConfig.punctuation,
    numbers: getConfig.numbers,
    layout: getConfig.layout,
  });

  const [logFilter, setLogFilter] = createSignal<LogFilter>("all");
  const [logPage, setLogPage] = createSignal(0);
  const [manualTick, setManualTick] = createSignal(0);
  const [activeCutscene, setActiveCutscene] = createSignal<CutsceneClip | null>(
    null,
  );
  const [replayingFeature, setReplayingFeature] = createSignal<string | null>(
    null,
  );
  const [replayNotice, setReplayNotice] = createSignal<string | null>(null);

  const refreshKey = createMemo(() => ({
    rev: getAnalysisStorageRevision(),
    tick: manualTick(),
    goalId: getActiveGoalId(),
  }));

  const [summary] = createResource(
    () => ({ rev: getAnalysisStorageRevision(), tick: manualTick() }),
    async () => analysisStorage.getSummary(),
    { initialValue: EMPTY_SUMMARY },
  );

  const [cachedStats] = createResource<
    WindowedStats,
    { rev: number; tick: number; goalId: string | null }
  >(refreshKey, async ({ goalId }) => analysisStorage.getCachedStats(goalId), {
    initialValue: createEmptyStats(),
  });

  const [goalWordlist] = createResource<string[] | undefined, string | null>(
    () => getActiveGoal()?.language ?? null,
    async (lang) => {
      if (lang === null || lang === "") return undefined;
      try {
        const loaded = await JSONData.getLanguage(lang as Language);
        return loaded.words;
      } catch {
        return undefined;
      }
    },
  );

  // Reset pagination when goal or filter changes.
  createEffect(() => {
    void getActiveGoalId();
    void logFilter();
    setLogPage(0);
  });

  const logsQueryKey = createMemo(() => ({
    rev: getAnalysisStorageRevision(),
    tick: manualTick(),
    goalId: getActiveGoalId(),
    filter: logFilter(),
    page: logPage(),
  }));

  const [logsPageData] = createResource<
    { logs: RawLogV1_1[]; total: number },
    {
      rev: number;
      tick: number;
      goalId: string | null;
      filter: LogFilter;
      page: number;
    }
  >(
    logsQueryKey,
    async ({ goalId, filter, page }) =>
      analysisStorage.listLogs({
        filter,
        goalId,
        offset: page * LOGS_PAGE_SIZE,
        limit: LOGS_PAGE_SIZE,
      }),
    { initialValue: { logs: [], total: 0 } },
  );

  const activeGoal = createMemo(() => getActiveGoal());

  const collapsedStats = createMemo(() => collapseWindowedStats(cachedStats()));

  const diagnostics = createMemo<OverallDiagnostics>(() => {
    const goal = activeGoal();
    const wordlist = goalWordlist();
    return attribute(
      cachedStats(),
      goal !== null ? toGoalSpec(goal) : undefined,
      {
        wordlist,
      },
    );
  });

  const keyLabels = createMemo(() => resolveKeyLabels(cachedStats()));

  const fingerGraph = createMemo<EmpiricalFingerGraph>(() =>
    buildEmpiricalFingerGraph(collapsedStats().codePairs, {
      diagnostics: diagnostics(),
    }),
  );

  const hasEnoughHandMapData = createMemo(() =>
    hasEnoughFingerGraphSamples(collapsedStats().codePairs),
  );

  // Lazy cutscene extraction on user click only (never on mount).
  const handleReplayFeature = async (feature: string): Promise<void> => {
    setReplayingFeature(feature);
    setReplayNotice(null);
    try {
      const { logs } = await analysisStorage.listLogs({
        goalId: getActiveGoalId(),
        offset: 0,
        limit: DEFAULT_CUTSCENE_MAX_LOGS,
      });
      const clip = extractCutsceneClip(logs, feature, fingerGraph(), {
        maxLogsToScan: DEFAULT_CUTSCENE_MAX_LOGS,
      });
      if (clip !== null) {
        setActiveCutscene(clip);
      } else {
        setReplayNotice(`No recent local clip found for "${feature}".`);
      }
    } finally {
      setReplayingFeature(null);
    }
  };

  const triggerReload = (): void => {
    setManualTick((n) => n + 1);
  };

  onMount(() => {
    void cloudSync.refreshCounts();
    if (isAuthenticated()) {
      void cloudSync.syncDown();
    }
  });

  return (
    <div class="content flex min-w-0 flex-col gap-5 py-2">
      <header class="flex flex-col gap-1">
        <h1 class="text-2xl font-semibold text-text">Overall Diagnostics</h1>
        <p class="text-xs text-sub">
          {isAuthenticated()
            ? "Local-first keystroke analysis across your captured tests. New logs sync automatically to your account and can be deleted anytime."
            : "Local-first keystroke analysis across your captured tests. Signed-out logs stay strictly in your browser IndexedDB until you sign in and agree."}
        </p>
      </header>

      <CloudSyncConsentBanner onResolved={triggerReload} />

      <GoalBar
        totalLogs={summary().totalLogs}
        countsByGoal={summary().countsByGoal}
      />

      <SpeedBankedStrip
        goalKey={(() => {
          const goal = activeGoal();
          return goal === null ? null : goalKeyOf(toGoalSpec(goal));
        })()}
      />

      <SummaryStrip diagnostics={diagnostics()} activeGoal={activeGoal()} />

      <AdaptiveXRayPanel
        diagnostics={diagnostics()}
        latestLog={logsPageData().logs[0] ?? null}
      />

      <EmpiricalHandMap
        graph={fingerGraph()}
        keyLabels={keyLabels()}
        hasEnoughData={hasEnoughHandMapData()}
        onReplayPair={(feature) => void handleReplayFeature(feature)}
      />

      <Show when={replayNotice()}>
        {(notice) => (
          <div
            role="status"
            class="flex items-center justify-between gap-2 rounded bg-sub-alt px-3 py-2 text-xs text-sub"
          >
            <span>{notice()}</span>
            <button
              type="button"
              class="cursor-pointer text-sub hover:text-text"
              onClick={() => setReplayNotice(null)}
            >
              Dismiss
            </button>
          </div>
        )}
      </Show>

      <BottlenecksTable
        bottlenecks={diagnostics().bottlenecks}
        collapsedTransitions={collapsedStats().transitions}
        usingGoalWordlist={
          activeGoal() !== null && (goalWordlist()?.length ?? 0) > 0
        }
        hasAnyLogsOverall={summary().totalLogs > 0}
        isGoalFiltered={getActiveGoalId() !== null}
        onShowAllLogs={() => setActiveGoalId(null)}
        onReplayFeature={(feature) => void handleReplayFeature(feature)}
        replayingFeature={replayingFeature()}
      />

      <TraceInspector
        logs={logsPageData().logs}
        totalLogs={logsPageData().total}
        page={logPage()}
        pageSize={LOGS_PAGE_SIZE}
        filter={logFilter()}
        onFilterChange={setLogFilter}
        onPageChange={setLogPage}
        fingerGraph={fingerGraph()}
        onReplayClip={(clip) => {
          setReplayNotice(null);
          setActiveCutscene(clip);
        }}
      />

      <CloudSyncBar onDataChanged={triggerReload} />

      <LocalDataBar summary={summary()} onDataChanged={triggerReload} />

      <KeycapCutsceneModal
        clip={activeCutscene()}
        keyLabels={keyLabels()}
        keyToClique={fingerGraph().keyToClique}
        cliques={fingerGraph().cliques}
        onClose={() => setActiveCutscene(null)}
      />
    </div>
  );
}
