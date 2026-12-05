import type { CutsceneClip, FingerClique } from "@monkeytype/analysis";

import { fireEvent, render, screen } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";

import { KeycapCutsceneModal } from "../../../../src/ts/components/pages/analysis/KeycapCutsceneModal";

function makeClip(withComparison = true): CutsceneClip {
  return {
    feature: "ce",
    word: "center",
    sourceLogId: "01JDM9Z6N3K8Q7M4W2P9V1X001",
    startMs: 100,
    endMs: 360,
    events: [
      {
        code: "KeyC",
        key: "c",
        tRelMs: 0,
        dMs: 50,
        cliqueId: "KeyC+KeyE",
        flightFromPrevMs: null,
        isError: false,
      },
      {
        code: "KeyE",
        key: "e",
        tRelMs: 128,
        dMs: 52,
        cliqueId: "KeyC+KeyE",
        flightFromPrevMs: 78,
        isError: true,
      },
      {
        code: "KeyN",
        key: "n",
        tRelMs: 156,
        dMs: 48,
        cliqueId: null,
        flightFromPrevMs: -24,
        isError: false,
      },
    ],
    bestComparison: withComparison
      ? {
          label: "Your cleanest roll",
          word: "recent",
          sourceLogId: "01JDM9Z6N3K8Q7M4W2P9V1X002",
          events: [
            {
              code: "KeyE",
              key: "e",
              tRelMs: 0,
              dMs: 55,
              cliqueId: "KeyC+KeyE",
              flightFromPrevMs: null,
              isError: false,
            },
            {
              code: "KeyN",
              key: "n",
              tRelMs: 35,
              dMs: 50,
              cliqueId: null,
              flightFromPrevMs: -20,
              isError: false,
            },
          ],
        }
      : null,
  };
}

const CLIQUES: FingerClique[] = [
  {
    id: "KeyC+KeyE",
    codes: ["KeyC", "KeyE"],
    confidence: "high",
    meanFlightMs: 65,
  },
];

describe("KeycapCutsceneModal", () => {
  it("renders nothing when clip is null", () => {
    const { container } = render(() => (
      <KeycapCutsceneModal
        clip={null}
        keyLabels={{ KeyC: "c", KeyE: "e", KeyN: "n" }}
        onClose={vi.fn()}
      />
    ));
    expect(
      container.querySelector('[data-ui-element="keycapCutsceneModal"]'),
    ).toBeNull();
  });

  it("renders resolved key labels, clique coloring, 0.3x/1x speed toggle, timing strip, and compare toggle", () => {
    const clip = makeClip(true);
    const { container } = render(() => (
      <KeycapCutsceneModal
        clip={clip}
        keyLabels={{ KeyC: "c", KeyE: "f", KeyN: "k" }}
        keyToClique={{ KeyC: "KeyC+KeyE", KeyE: "KeyC+KeyE" }}
        cliques={CLIQUES}
        onClose={vi.fn()}
      />
    ));

    // Observed non-QWERTY legend on KeyE ("F").
    const keyE = container.querySelector('[data-key-code="KeyE"]');
    expect(keyE).not.toBeNull();
    expect(keyE?.getAttribute("data-clique-id")).toBe("KeyC+KeyE");
    expect(keyE?.textContent).toContain("F");

    // Default speed is 0.3x, toggle to 1x and back.
    const speed03 = screen.getByRole("button", { name: "0.3x" });
    const speed1 = screen.getByRole("button", { name: "1x" });
    expect(speed03.getAttribute("aria-pressed")).toBe("true");
    expect(speed1.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(speed1);
    expect(speed1.getAttribute("aria-pressed")).toBe("true");
    expect(speed03.getAttribute("aria-pressed")).toBe("false");

    // Loop toggle defaults to ON and toggles to OFF.
    const loopBtn = screen.getByText("Loop: ON");
    fireEvent.click(loopBtn);
    expect(screen.getByText("Loop: OFF")).toBeInTheDocument();

    // Overlap vs. Hop Timing Strip distinguishes hop (+78ms) and rollover (-24ms).
    const hopPill = container.querySelector('[data-flight-kind="hop"]');
    const overlapPill = container.querySelector('[data-flight-kind="overlap"]');
    expect(hopPill).not.toBeNull();
    expect(hopPill?.textContent).toContain("+78ms");
    expect(overlapPill).not.toBeNull();
    expect(overlapPill?.textContent).toContain("-24ms");

    // Scrubbing to the error event (tRelMs=128) highlights KeyE as active error.
    const slider = screen.getByLabelText("Cutscene timeline");
    fireEvent.input(slider, { target: { value: "135" } });
    expect(keyE?.getAttribute("data-key-active")).toBe("true");
    expect(keyE?.getAttribute("data-key-error")).toBe("true");

    // 1-click "Compare with your best" toggle mounts synchronized comparison pane.
    expect(screen.queryByText("Your cleanest roll")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Compare with your best"));
    expect(screen.getByText("Your cleanest roll")).toBeInTheDocument();
    expect(screen.getByText("recent")).toBeInTheDocument();

    // Toggling off hides comparison pane again.
    fireEvent.click(screen.getByText("Compare with your best"));
    expect(screen.queryByText("Your cleanest roll")).not.toBeInTheDocument();
  });

  it("hides Compare with your best toggle when bestComparison is null", () => {
    render(() => (
      <KeycapCutsceneModal
        clip={makeClip(false)}
        keyLabels={{ KeyC: "c", KeyE: "e", KeyN: "n" }}
        onClose={vi.fn()}
      />
    ));
    expect(
      screen.queryByText("Compare with your best"),
    ).not.toBeInTheDocument();
  });

  it("dismisses immediately on Escape, Tab, close button, and backdrop click", () => {
    const onClose = vi.fn();
    const { container } = render(() => (
      <KeycapCutsceneModal
        clip={makeClip(false)}
        keyLabels={{ KeyC: "c", KeyE: "e", KeyN: "n" }}
        onClose={onClose}
      />
    ));

    const escEvent = new KeyboardEvent("keydown", {
      key: "Escape",
      cancelable: true,
    });
    window.dispatchEvent(escEvent);
    expect(escEvent.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);

    const tabEvent = new KeyboardEvent("keydown", {
      key: "Tab",
      cancelable: true,
    });
    window.dispatchEvent(tabEvent);
    expect(tabEvent.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByLabelText("Close cutscene"));
    expect(onClose).toHaveBeenCalledTimes(3);

    const backdrop = container.querySelector(
      '[data-ui-element="keycapCutsceneModal"]',
    );
    expect(backdrop).not.toBeNull();
    fireEvent.mouseDown(backdrop as Element);
    expect(onClose).toHaveBeenCalledTimes(4);
  });
});
