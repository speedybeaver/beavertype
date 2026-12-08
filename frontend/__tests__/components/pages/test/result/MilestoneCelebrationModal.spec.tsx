import { render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  adaptiveEngine,
  type ResultMilestoneBanner,
} from "../../../../../src/ts/analysis/adaptive";
import {
  CELEBRATION_CHIME_STORAGE_KEY,
  CELEBRATION_GUARD_MS,
  MilestoneCelebrationModal,
} from "../../../../../src/ts/components/pages/test/result/MilestoneCelebrationModal";

const banner: ResultMilestoneBanner = {
  goalKey: "g",
  logId: "log1",
  milestone: {
    transition: "er",
    previousCostMs: 110,
    currentCostMs: 74,
    costDropRatio: 0.327,
    wpmGain: 0.55,
    sinceMs: 8 * 60 * 60 * 1000,
    previousErrorRate: 0.093,
    currentErrorRate: 0.035,
  },
};

function tab(init: KeyboardEventInit = {}): KeyboardEvent {
  const e = new KeyboardEvent("keydown", {
    key: "Tab",
    bubbles: true,
    cancelable: true,
    ...init,
  });
  document.body.dispatchEvent(e);
  return e;
}

describe("MilestoneCelebrationModal", () => {
  // oxlint-disable-next-line prefer-arrow-callback -- must be newable
  const audioCtor = vi.fn(function () {
    return {};
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(adaptiveEngine, "getActiveMilestone").mockReturnValue(banner);
    vi.spyOn(adaptiveEngine, "getSpeedBankedHistory").mockReturnValue({
      totalWpmBanked: 3.4,
      history: [],
    });
    audioCtor.mockReset();
    vi.stubGlobal("AudioContext", audioCtor);
    window.localStorage.removeItem(CELEBRATION_CHIME_STORAGE_KEY);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.removeItem(CELEBRATION_CHIME_STORAGE_KEY);
  });

  it("renders keycap, before→after speed/errors, rolling WPM and Speed Banked meter", () => {
    const { container } = render(() => <MilestoneCelebrationModal />);
    const text = (ui: string): string | undefined =>
      container.querySelector(`[data-ui-element="${ui}"]`)?.textContent;
    expect(screen.getByText("E → R")).toBeInTheDocument();
    expect(text("milestoneSpeed")).toBe("110ms → 74ms · -33%");
    expect(text("milestoneErrors")).toBe("errors 9.3% → 3.5%");

    vi.advanceTimersByTime(1000);
    expect(text("milestoneWpmGain")).toBe("+0.55 WPM");
    expect(text("milestoneBanked")).toBe("Speed Banked +3.40 WPM unlocked");
  });

  it("swallows Tab for 2.5s in capture phase, ignores repeats, then dismisses", () => {
    const clear = vi
      .spyOn(adaptiveEngine, "clearActiveMilestone")
      .mockImplementation(() => undefined);
    const onClose = vi.fn();
    const restartHandler = vi.fn();
    window.addEventListener("keydown", restartHandler);
    render(() => <MilestoneCelebrationModal onClose={onClose} />);

    const early = tab();
    expect(early.defaultPrevented).toBe(true);
    expect(restartHandler).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(screen.getByText(/Continue in 2\.5s/)).toBeInTheDocument();

    vi.advanceTimersByTime(CELEBRATION_GUARD_MS);
    expect(screen.getByText("Continue [Tab]")).toBeInTheDocument();

    // a held Tab from before must not skip the card
    expect(tab({ repeat: true }).defaultPrevented).toBe(true);
    expect(clear).not.toHaveBeenCalled();

    expect(tab().defaultPrevented).toBe(true);
    expect(restartHandler).not.toHaveBeenCalled();
    expect(clear).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", restartHandler);
  });

  it("never touches AudioContext unless the chime is turned on", () => {
    const first = render(() => <MilestoneCelebrationModal />);
    expect(audioCtor).not.toHaveBeenCalled();
    first.unmount();

    window.localStorage.setItem(CELEBRATION_CHIME_STORAGE_KEY, "true");
    render(() => <MilestoneCelebrationModal />);
    expect(audioCtor).toHaveBeenCalledTimes(1);
  });
});
