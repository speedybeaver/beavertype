import { beforeEach, describe, expect, it, vi } from "vitest";

const created = vi.hoisted(() => [] as FakeRenderer[]);
type FakeRenderer = {
  domElement: HTMLCanvasElement;
  loop: ((now: number) => void) | null;
  dispose: ReturnType<typeof vi.fn>;
};
vi.mock("three", () => ({
  WebGLRenderer: class {
    domElement = document.createElement("canvas");
    loop: ((now: number) => void) | null = null;
    dispose = vi.fn();
    forceContextLoss = vi.fn();
    setClearAlpha = vi.fn();
    setPixelRatio = vi.fn();
    setSize = vi.fn();
    setAnimationLoop = (loop: ((now: number) => void) | null): void => {
      this.loop = loop;
    };
    constructor() {
      created.push(this);
    }
  },
}));

import {
  acquireRenderer,
  type HandView,
  pause,
  play,
  releaseRenderer,
} from "../../../src/ts/components/hands/rendererPool";

const makeView = (): HandView => ({
  container: document.createElement("div"),
  frame: vi.fn(() => true),
  resize: vi.fn(),
});

describe("rendererPool", () => {
  beforeEach(() => {
    created.length = 0;
  });

  it("keeps one renderer across collapses and views, until the last unmounts", () => {
    const a = makeView();
    const b = makeView();
    acquireRenderer(a);
    acquireRenderer(b);
    const [renderer] = created as [FakeRenderer];

    for (let i = 0; i < 20; i += 1) {
      play(a);
      expect(renderer.loop).not.toBeNull();
      pause(a);
      expect(renderer.loop).toBeNull();
    }
    expect(created).toHaveLength(1);
    expect(renderer.dispose).not.toHaveBeenCalled();
    // the last frame stays up while collapsed
    expect(renderer.domElement.parentElement).toBe(a.container);

    play(b);
    expect(renderer.domElement.parentElement).toBe(b.container);
    releaseRenderer(a);
    expect(renderer.dispose).not.toHaveBeenCalled();
    expect(renderer.loop).not.toBeNull();
    releaseRenderer(b);
    expect(renderer.dispose).toHaveBeenCalledOnce();
  });

  it("stops the loop once a view has nothing left to animate", () => {
    const view = makeView();
    view.frame = vi.fn(() => false);
    acquireRenderer(view);
    play(view);
    const [renderer] = created as [FakeRenderer];
    renderer.loop?.(16);
    expect(renderer.loop).toBeNull();
    releaseRenderer(view);
  });
});
