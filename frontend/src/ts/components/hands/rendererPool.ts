// The one WebGLRenderer all hand canvases share. Browsers cap live WebGL
// contexts and creating one costs tens of ms, so collapsing a canvas only
// pauses its loop; the context goes away once the last canvas unmounts.
import { WebGLRenderer } from "three";

export type HandView = {
  /** Gets the shared canvas while this view plays (and keeps it when paused). */
  container: HTMLElement;
  /** Draws one frame. Return false to stop until the next play(). */
  frame: (renderer: WebGLRenderer, now: number) => boolean;
  resize: (width: number, height: number) => void;
};

const MAX_PIXEL_RATIO = 2;

let renderer: WebGLRenderer | null = null;
const views = new Set<HandView>();
let playing: HandView | null = null;

/** Registers a view, creating the renderer for the first one. Throws without WebGL2. */
export function acquireRenderer(view: HandView): void {
  if (renderer === null) {
    renderer = new WebGLRenderer({ alpha: true, antialias: true });
    renderer.setClearAlpha(0);
    renderer.domElement.className = "absolute inset-0 h-full w-full";
  }
  views.add(view);
}

/** Sizes the shared canvas to its view and redraws it, even while paused. */
export function resizeView(view: HandView): void {
  if (renderer?.domElement.parentElement !== view.container) return;
  const { clientWidth: width, clientHeight: height } = view.container;
  if (width === 0 || height === 0) return;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
  renderer.setSize(width, height, false);
  view.resize(width, height);
  view.frame(renderer, performance.now());
}

/**
 * Starts the loop for a view, taking the canvas from whichever one had it.
 * ponytail: one view plays at a time; two live canvases side by side would
 * need scissored rendering into one canvas.
 */
export function play(view: HandView): void {
  if (renderer === null || !views.has(view)) return;
  if (renderer.domElement.parentElement !== view.container) {
    view.container.append(renderer.domElement);
    resizeView(view);
  }
  playing = view;
  const current = renderer;
  current.setAnimationLoop((now) => {
    if (!view.frame(current, now)) pause(view);
  });
}

/** Stops the loop and keeps the context, the canvas and its last frame. */
export function pause(view: HandView): void {
  if (playing !== view) return;
  playing = null;
  renderer?.setAnimationLoop(null);
}

/** Unregisters an unmounted view; the last one takes the renderer with it. */
export function releaseRenderer(view: HandView): void {
  pause(view);
  views.delete(view);
  if (renderer === null) return;
  if (renderer.domElement.parentElement === view.container) {
    renderer.domElement.remove();
  }
  if (views.size > 0) return;
  renderer.dispose();
  // dispose() alone leaves the context to the garbage collector
  renderer.forceContextLoss();
  renderer = null;
}
