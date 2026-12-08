import type {
  CutsceneClip,
  FingerClique,
  MotorInsightCandidate,
} from "@monkeytype/analysis";

import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getInsightGateState,
  INSIGHT_GATE_STORAGE_KEY,
  resetInsightStateForTesting,
} from "../../../../../src/ts/analysis/insight";
import { MotorInsightModal } from "../../../../../src/ts/components/pages/test/result/MotorInsightModal";
import { setConfigStore } from "../../../../../src/ts/config/store";

function makeCandidate(
  overrides: Partial<MotorInsightCandidate> = {},
): MotorInsightCandidate {
  return {
    kind: "session_repeat_error",
    feature: "ul",
    headline: `"should" — 'l' fired early on u→l`,
    detail:
      '3 slips on "should" this session. Slow the first pass through it; speed comes back once the order is clean.',
    word: "should",
    sourceLogId: "01JDM9Z6N3K8Q7M4W2P9V1X001",
    ...overrides,
  };
}

function makeClip(): CutsceneClip {
  return {
    feature: "should",
    word: "should",
    sourceLogId: "01JDM9Z6N3K8Q7M4W2P9V1X001",
    startMs: 0,
    endMs: 280,
    events: [
      {
        code: "KeyO",
        key: "o",
        tRelMs: 0,
        dMs: 50,
        cliqueId: null,
        flightFromPrevMs: null,
        isError: false,
      },
      {
        code: "KeyL",
        key: "l",
        tRelMs: 36,
        dMs: 45,
        cliqueId: "KeyU+KeyL",
        flightFromPrevMs: -14,
        isError: true,
      },
      {
        code: "KeyU",
        key: "u",
        tRelMs: 115,
        dMs: 45,
        cliqueId: "KeyU+KeyL",
        flightFromPrevMs: 34,
        isError: true,
      },
    ],
    bestComparison: null,
  };
}

const CLIQUES: FingerClique[] = [
  {
    id: "KeyU+KeyL",
    codes: ["KeyU", "KeyL"],
    confidence: "high",
    meanFlightMs: 58,
  },
];

describe("MotorInsightModal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetInsightStateForTesting();
    setConfigStore("quickRestart", "tab");
  });

  afterEach(() => {
    vi.useRealTimers();
    resetInsightStateForTesting();
    setConfigStore("quickRestart", "tab");
    vi.restoreAllMocks();
  });

  it("renders nothing when candidate is null", () => {
    const { container } = render(() => (
      <MotorInsightModal
        candidate={null}
        clip={null}
        keyLabels={{}}
        onClose={vi.fn()}
      />
    ));
    expect(
      container.querySelector('[data-ui-element="motorInsightModal"]'),
    ).toBeNull();
  });

  it("blocks Tab in capture phase during 3.0s countdown, triggers tactile shake, ignores e.repeat at 0.0s, and proceeds on fresh Tab", () => {
    const onClose = vi.fn();
    const onNextTest = vi.fn();

    // Simulate Monkeytype's bubble-phase window restart listener that must NEVER
    // receive any leaked Tab event while the modal is open.
    const leakedRestartListener = vi.fn();
    window.addEventListener("keydown", leakedRestartListener);

    try {
      const { container } = render(() => (
        <MotorInsightModal
          candidate={makeCandidate()}
          clip={makeClip()}
          keyLabels={{ KeyO: "o", KeyU: "u", KeyL: "l" }}
          keyToClique={{ KeyU: "KeyU+KeyL", KeyL: "KeyU+KeyL" }}
          cliques={CLIQUES}
          onClose={onClose}
          onNextTest={onNextTest}
        />
      ));

      expect(
        container.querySelector('[data-ui-element="motorInsightHeadline"]')
          ?.textContent,
      ).toContain(`"should" — 'l' fired early on u→l`);
      expect(
        container.querySelector('[data-ui-element="insightTimingStrip"]'),
      ).not.toBeNull();

      const ring = container.querySelector(
        '[data-ui-element="insightCountdownRing"]',
      );
      const nextBtn = container.querySelector<HTMLButtonElement>(
        '[data-ui-element="insightNextTestButton"]',
      );
      expect(ring?.getAttribute("data-unlocked")).toBe("false");
      expect(nextBtn?.disabled).toBe(true);

      // Press Tab early (at t=500ms): must preventDefault, stopImmediatePropagation,
      // trigger tactile shake class, and NOT close or leak to window restart listener.
      vi.advanceTimersByTime(500);
      const earlyTab = new KeyboardEvent("keydown", {
        key: "Tab",
        cancelable: true,
        bubbles: true,
      });
      const stopImmSpy = vi.spyOn(earlyTab, "stopImmediatePropagation");
      window.dispatchEvent(earlyTab);

      expect(earlyTab.defaultPrevented).toBe(true);
      expect(stopImmSpy).toHaveBeenCalledTimes(1);
      expect(leakedRestartListener).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(onNextTest).not.toHaveBeenCalled();
      expect(ring?.getAttribute("data-shaking")).toBe("true");
      expect(ring?.className).toContain("animate-shake");

      // Shake clears after brief pulse.
      vi.advanceTimersByTime(350);
      expect(ring?.getAttribute("data-shaking")).toBe("false");

      // Advance to 3.0s completion (remainingMs === 0).
      vi.advanceTimersByTime(2200);
      expect(ring?.getAttribute("data-unlocked")).toBe("true");
      expect(nextBtn?.disabled).toBe(false);

      // Held Tab (e.repeat === true) at 0.0s MUST NOT auto-skip!
      const repeatTab = new KeyboardEvent("keydown", {
        key: "Tab",
        repeat: true,
        cancelable: true,
        bubbles: true,
      });
      window.dispatchEvent(repeatTab);
      expect(repeatTab.defaultPrevented).toBe(true);
      expect(leakedRestartListener).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(onNextTest).not.toHaveBeenCalled();

      // Fresh Tab press at 0.0s dismisses cleanly and starts next test.
      const freshTab = new KeyboardEvent("keydown", {
        key: "Tab",
        repeat: false,
        cancelable: true,
        bubbles: true,
      });
      window.dispatchEvent(freshTab);
      expect(freshTab.defaultPrevented).toBe(true);
      expect(leakedRestartListener).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onNextTest).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("keydown", leakedRestartListener);
    }
  });

  it("also blocks Enter during 3.0s countdown when quickRestart is enter", () => {
    setConfigStore("quickRestart", "enter");
    const onClose = vi.fn();
    const onNextTest = vi.fn();

    render(() => (
      <MotorInsightModal
        candidate={makeCandidate()}
        clip={makeClip()}
        keyLabels={{ KeyO: "o", KeyU: "u", KeyL: "l" }}
        onClose={onClose}
        onNextTest={onNextTest}
      />
    ));

    const earlyEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      cancelable: true,
    });
    const stopImmSpy = vi.spyOn(earlyEnter, "stopImmediatePropagation");
    window.dispatchEvent(earlyEnter);
    expect(earlyEnter.defaultPrevented).toBe(true);
    expect(stopImmSpy).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    vi.advanceTimersByTime(3000);
    const freshEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      cancelable: true,
    });
    window.dispatchEvent(freshEnter);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onNextTest).toHaveBeenCalledTimes(1);
  });

  it("persists dismissal in localStorage and closes immediately when clicking Don't show for this pattern", () => {
    const onClose = vi.fn();
    const onDismissPattern = vi.fn();

    render(() => (
      <MotorInsightModal
        candidate={makeCandidate({
          kind: "directional_collision",
          feature: "KeyD->KeyE",
          headline: "D→E jams, but E→D rolls 51%",
          detail: "D→E rolls 0% with a 72ms gap.",
        })}
        clip={null}
        keyLabels={{ KeyD: "d", KeyE: "e" }}
        edges={[{ fromCode: "KeyD", toCode: "KeyE" }]}
        onClose={onClose}
        onDismissPattern={onDismissPattern}
      />
    ));

    // Even at t=0 (during the 3s guard), "Don't show for this pattern" closes immediately.
    const dismissBtn = screen.getByText("Don't show for this pattern");
    fireEvent.click(dismissBtn);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onDismissPattern).toHaveBeenCalledWith("KeyD->KeyE");
    expect(getInsightGateState().dismissedFeatures["KeyD->KeyE"]).toEqual(
      expect.any(Number),
    );

    const stored = JSON.parse(
      window.localStorage.getItem(INSIGHT_GATE_STORAGE_KEY) ?? "{}",
    ) as { dismissedFeatures?: Record<string, number> };
    expect(stored.dismissedFeatures?.["KeyD->KeyE"]).toEqual(
      expect.any(Number),
    );
  });

  it("allows Esc and close × button only after the 3.0s guard expires (without restarting)", () => {
    const onClose = vi.fn();
    const onNextTest = vi.fn();

    render(() => (
      <MotorInsightModal
        candidate={makeCandidate()}
        clip={makeClip()}
        keyLabels={{ KeyO: "o", KeyU: "u", KeyL: "l" }}
        onClose={onClose}
        onNextTest={onNextTest}
      />
    ));

    const closeBtn = screen.getByLabelText<HTMLButtonElement>(
      "Close motor insight",
    );
    expect(closeBtn.disabled).toBe(true);

    // Esc during countdown is blocked.
    const earlyEsc = new KeyboardEvent("keydown", {
      key: "Escape",
      cancelable: true,
    });
    window.dispatchEvent(earlyEsc);
    expect(earlyEsc.defaultPrevented).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    // After 3.0s, Esc closes without calling onNextTest.
    vi.advanceTimersByTime(3000);
    expect(closeBtn.disabled).toBe(false);
    const escAfter = new KeyboardEvent("keydown", {
      key: "Escape",
      cancelable: true,
    });
    window.dispatchEvent(escAfter);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onNextTest).not.toHaveBeenCalled();

    // Clicking × button also closes cleanly.
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onNextTest).not.toHaveBeenCalled();
  });
});
