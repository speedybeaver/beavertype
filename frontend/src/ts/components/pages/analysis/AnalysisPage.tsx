import type { Language } from "@monkeytype/schemas/languages";

import {
  attribute,
  buildEmpiricalFingerGraph,
  buildPersonalFingerModel,
  collapseWindowedStats,
  computeSumOfBest,
  createEmptyStats,
  DEFAULT_CUTSCENE_MAX_LOGS,
  exhibitsRollover,
  extractCutsceneClip,
  resolveKeyLabels,
  type CutsceneClip,
  type EmpiricalFingerGraph,
  type OverallDiagnostics,
  type PersonalFingerModel,
  type RawLogV1_1,
  type SumOfBestResult,
  type WindowedStats,
} from "@monkeytype/analysis";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  JSXElement,
  onMount,
  Show,
} from "solid-js";

import { goalKeyOf } from "../../../analysis/adaptive";
import {
  ensureGoalsInitialized,
  getActiveGoal,
  getActiveGoalId,
  getGoals,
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
import { getTrainingState } from "../../../analysis/trainingState";
import { isAuthenticated } from "../../../auth/state";
import { getConfig } from "../../../config/store";
import { navigate } from "../../../router/navigate";
import { showNoticeNotification } from "../../../states/notifications";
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
import { HandMapBlock } from "./HandMapBlock";
import { HeroBlock } from "./HeroBlock";
import { KeycapCutsceneModal } from "./KeycapCutsceneModal";
import { LocalDataBar } from "./LocalDataBar";
import {
  rankUpNext,
  startTraining,
  summarizeTestSpeed,
  type TestSpeed,
  toSkillCandidates,
  treatedSkills,
} from "./skillMap";
import { SkillTrackBlock } from "./SkillTrackBlock";
import { SummaryStrip } from "./SummaryStrip";
import { TraceInspector } from "./TraceInspector";

const LOGS_PAGE_SIZE = 20;
/** Same window as the result page's sum of best, so both show one number. */
const MAX_LOGS_FOR_SPEED = 500;

const EMPTY_SUMMARY: StorageSummary = {
  totalLogs: 0,
  completedLogs: 0,
  abortedLogs: 0,
  totalBytes: 0,
  countsByGoal: {},
};

const EMPTY_SPEED: TestSpeed = { median: null, p90: null, runs: 0, days: [] };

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
  const [isTelemetryOpen, setTelemetryOpen] = createSignal(false);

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

  // Fingers don't change with the goal, so the hand map learns from every log.
  const [allStats] = createResource<WindowedStats, { rev: number }>(
    refreshKey,
    async () => analysisStorage.getCachedStats(null),
    { initialValue: createEmptyStats() },
  );

  const [testSpeed] = createResource<
    TestSpeed,
    { rev: number; tick: number; goalId: string | null }
  >(
    refreshKey,
    async ({ goalId }) => {
      const { logs } = await analysisStorage.listLogs({
        goalId,
        filter: "completed",
        limit: MAX_LOGS_FOR_SPEED,
      });
      return summarizeTestSpeed(logs);
    },
    { initialValue: EMPTY_SPEED },
  );

  const [sumOfBest] = createResource<
    SumOfBestResult | null,
    { rev: number; tick: number; words: string[] | undefined }
  >(
    () => ({
      rev: getAnalysisStorageRevision(),
      tick: manualTick(),
      words: goalWordlist(),
    }),
    async ({ words }) => {
      const { logs } = await analysisStorage.listLogs({
        limit: MAX_LOGS_FOR_SPEED,
      });
      return computeSumOfBest(logs, words);
    },
    { initialValue: null },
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

  const keyLabels = createMemo(() => resolveKeyLabels(allStats()));

  const fingerModel = createMemo<PersonalFingerModel>(() => {
    const { codePairs } = collapseWindowedStats(allStats());
    return buildPersonalFingerModel({
      codePairs,
      userExhibitsRollover: exhibitsRollover(codePairs),
      userOverrides: getTrainingState().fingerOverrides,
    });
  });

  const skills = createMemo(() =>
    treatedSkills(getTrainingState(), activeGoal()),
  );
  // Unlike the table's top 50, every measured junction: queueSkill compares
  // against the average one.
  const allDiagnostics = createMemo<OverallDiagnostics>(() => {
    const goal = activeGoal();
    return attribute(
      cachedStats(),
      goal !== null ? toGoalSpec(goal) : undefined,
      { wordlist: goalWordlist(), limit: Number.POSITIVE_INFINITY },
    );
  });
  const candidates = createMemo(() =>
    toSkillCandidates(allDiagnostics().bottlenecks, goalWordlist() ?? []),
  );
  const upNext = createMemo(() => {
    const goal = activeGoal();
    if (goal === null) return [];
    return rankUpNext({
      diagnostics: allDiagnostics(),
      candidates: candidates(),
      // controls too: training one would spoil the comparison
      tracked:
        getTrainingState().byGoal[goalKeyOf(toGoalSpec(goal))]?.skills ?? [],
      model: fingerModel(),
      keyLabels: keyLabels(),
    });
  });

  const handleTrain = (feature: string): void => {
    const goal = activeGoal();
    if (goal === null) return;
    const candidate = upNext().find((s) => s.feature === feature);
    const started = startTraining(
      goal,
      feature,
      candidate === undefined ? null : { candidate, measured: candidates() },
    );
    if (started) void navigate({ to: "/" });
    else showNoticeNotification(`Not enough clean reps of "${feature}" yet`);
  };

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
      <header class="flex flex-wrap items-center justify-between gap-3">
        <h1 class="text-2xl font-semibold text-text">Skill map</h1>
        <label class="flex items-center gap-2 text-xs text-sub">
          Goal
          <select
            class="rounded bg-sub-alt px-2.5 py-1.5 text-text outline-none focus:ring-1 focus:ring-main"
            onChange={(e) => setActiveGoalId(e.currentTarget.value || null)}
          >
            <For each={getGoals()}>
              {(goal) => (
                <option
                  value={goal.id}
                  selected={getActiveGoalId() === goal.id}
                >
                  {goal.label}
                </option>
              )}
            </For>
            <option value="" selected={getActiveGoalId() === null}>
              All goals
            </option>
          </select>
        </label>
      </header>

      <CloudSyncConsentBanner onResolved={triggerReload} />

      <HeroBlock
        speed={testSpeed()}
        sumOfBest={sumOfBest()}
        skills={skills()}
      />

      <SkillTrackBlock
        skills={skills()}
        upNext={upNext()}
        canTrain={activeGoal() !== null}
        onTrain={handleTrain}
      />

      <HandMapBlock model={fingerModel()} keyLabels={keyLabels()} />

      <details
        open={isTelemetryOpen()}
        data-ui-element="rawTelemetry"
        class="group min-w-0"
      >
        <summary
          class="cursor-pointer rounded bg-sub-alt px-5 py-3 text-sm text-sub transition-colors hover:text-text"
          onClick={(e) => {
            e.preventDefault();
            setTelemetryOpen((open) => !open);
          }}
        >
          Raw telemetry: bottlenecks, adaptive X-ray, traces, goals and your
          data
        </summary>
        <Show when={isTelemetryOpen()}>
          <div class="flex min-w-0 flex-col gap-5 pt-5">
            <GoalBar
              totalLogs={summary().totalLogs}
              countsByGoal={summary().countsByGoal}
            />

            <SummaryStrip
              diagnostics={diagnostics()}
              activeGoal={activeGoal()}
            />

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
          </div>
        </Show>
      </details>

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
