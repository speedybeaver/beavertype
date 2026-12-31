import { render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

const inner = vi.hoisted(() => vi.fn());
vi.mock("../../../src/ts/components/hands/QuestHandCanvasInner", () => {
  inner();
  return { default: () => <div>3d</div> };
});

/** A fresh copy each time: WebGL2 support is checked once per page load. */
async function renderCanvas(): Promise<void> {
  vi.resetModules();
  const { QuestHandCanvas } =
    await import("../../../src/ts/components/hands/QuestHandCanvas");
  render(() => (
    <QuestHandCanvas
      didPresses={[]}
      shouldPresses={[]}
      fingerModel={null}
      active={true}
      fallback={<p>flat view</p>}
    />
  ));
}

function stubBrowser(options: { reducedMotion: boolean }): void {
  vi.stubGlobal("WebGL2RenderingContext", vi.fn());
  vi.stubGlobal("matchMedia", () => ({ matches: options.reducedMotion }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    getExtension: () => null,
  } as never);
}

describe("QuestHandCanvas", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders the fallback without WebGL2 and never loads three.js", async () => {
    const error = vi.spyOn(console, "error");
    await renderCanvas();
    expect(screen.getByText("flat view")).toBeInTheDocument();
    expect(inner).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("renders the fallback with reduced motion", async () => {
    stubBrowser({ reducedMotion: true });
    await renderCanvas();
    expect(screen.getByText("flat view")).toBeInTheDocument();
    expect(inner).not.toHaveBeenCalled();
  });

  it("loads the 3D view otherwise", async () => {
    stubBrowser({ reducedMotion: false });
    await renderCanvas();
    expect(await screen.findByText("3d")).toBeInTheDocument();
    expect(screen.queryByText("flat view")).not.toBeInTheDocument();
  });
});
