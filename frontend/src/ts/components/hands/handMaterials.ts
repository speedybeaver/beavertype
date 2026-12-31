import {
  CanvasTexture,
  Color,
  DoubleSide,
  InstancedBufferAttribute,
  InstancedMesh,
  LinearSRGBColorSpace,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  ShaderMaterial,
  SRGBColorSpace,
  Vector2,
  Vector3,
} from "three";
import { ANSI_KEY_GEOMETRY } from "@monkeytype/analysis";

import { KEY_TRAVEL, KEY_UNIT, keyPosition } from "./handIk";

// ---------------------------------------------------------------- theme ---

/** Shared uniforms, so a theme change recolours every material at once. */
export type ThemeUniforms = Record<
  "uMain" | "uError" | "uSub" | "uBg",
  { value: Color }
>;

export function createThemeUniforms(): ThemeUniforms {
  return {
    uMain: { value: new Color() },
    uError: { value: new Color() },
    uSub: { value: new Color() },
    uBg: { value: new Color() },
  };
}

/** Copies the live theme's CSS variables in. */
export function readTheme(theme: ThemeUniforms): void {
  const style = getComputedStyle(document.documentElement);
  for (const [uniform, variable] of [
    ["uMain", "--main-color"],
    ["uError", "--error-color"],
    ["uSub", "--sub-color"],
    ["uBg", "--bg-color"],
  ] as const) {
    const value = style.getPropertyValue(variable).trim();
    // the shaders write these to the screen as is, so skip the linear conversion
    if (value !== "") {
      theme[uniform].value.setStyle(value, LinearSRGBColorSpace);
    }
  }
}

// ---------------------------------------------------------------- hands ---

const HAND_VERTEX = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
attribute vec2 aDigit; // finger (0 = palm) and how much of the vertex it owns
uniform float uGlow[6];
uniform float uReveal[6];
varying vec3 vToCamera;
varying vec3 vSurface;
varying float vGlow;
varying float vAlpha;

void main() {
  #include <beginnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>
  vec4 viewPosition = modelViewMatrix * vec4(transformed, 1.0);
  vToCamera = -viewPosition.xyz;
  vSurface = normalMatrix * objectNormal;
  int digit = int(aDigit.x + 0.5);
  vGlow = uGlow[digit] * aDigit.y;
  // the bind pose points the fingers down -y, so +y runs up the forearm
  float wrist = 1.0 - smoothstep(0.005, 0.055, position.y);
  vAlpha = mix(uReveal[0], uReveal[digit], aDigit.y) * wrist;
  gl_Position = projectionMatrix * viewPosition;
}`;

const HAND_FRAGMENT = /* glsl */ `
uniform vec3 uBase;
uniform vec3 uActive;
uniform vec3 uBg;
varying vec3 vToCamera;
varying vec3 vSurface;
varying float vGlow;
varying float vAlpha;

void main() {
  if (vAlpha < 0.01) discard;
  float facing = abs(dot(normalize(vSurface), normalize(vToCamera)));
  float fresnel = pow(1.0 - facing, 1.6);
  float rim = smoothstep(0.36, 0.64, fresnel);
  vec3 line = mix(uBase, uActive, vGlow);
  vec3 smoke = mix(uBg, line, 0.17 + 0.3 * vGlow + 0.45 * fresnel);
  float alpha = mix(0.5 + 0.15 * vGlow, 1.0, rim);
  gl_FragColor = vec4(mix(smoke, line, rim), alpha * vAlpha);
}`;

export type HandMaterial = {
  color: ShaderMaterial;
  /** Writes depth only, so a hand never shows its own far side through itself. */
  depth: ShaderMaterial;
  /** Per digit, 0 = palm. */
  glow: number[];
  reveal: number[];
};

export function createHandMaterial(
  theme: ThemeUniforms,
  role: "hands" | "ghost",
): HandMaterial {
  const glow = [0, 0, 0, 0, 0, 0];
  const reveal = [1, 1, 1, 1, 1, 1];
  const shader = {
    vertexShader: HAND_VERTEX,
    fragmentShader: HAND_FRAGMENT,
    uniforms: {
      uBase: role === "ghost" ? theme.uError : theme.uSub,
      uActive: role === "ghost" ? theme.uError : theme.uMain,
      uBg: theme.uBg,
      uGlow: { value: glow },
      uReveal: { value: reveal },
    },
  };
  return {
    color: new ShaderMaterial({
      ...shader,
      transparent: true,
      depthWrite: false,
    }),
    depth: new ShaderMaterial({
      ...shader,
      transparent: true,
      colorWrite: false,
    }),
    glow,
    reveal,
  };
}

// ------------------------------------------------------------- keyboard ---

const KEY_VERTEX = /* glsl */ `
attribute vec2 aSize;
attribute vec2 aState; // pressed as it should be, pressed by mistake
varying vec2 vPoint;
varying vec2 vSize;
varying vec2 vState;
void main() {
  vPoint = position.xy * aSize;
  vSize = aSize;
  vState = aState;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix *
    vec4(position.xy * aSize, 0.0, 1.0);
}`;

const KEY_FRAGMENT = /* glsl */ `
uniform vec3 uMain;
uniform vec3 uError;
uniform vec3 uSub;
varying vec2 vPoint;
varying vec2 vSize;
varying vec2 vState;
void main() {
  // rounded box, in key units
  vec2 q = abs(vPoint) - vSize * 0.5 + 0.2;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 0.14;
  float aa = fwidth(d);
  float inside = 1.0 - smoothstep(-aa, aa, d);
  float outline = inside * smoothstep(-0.045 - aa, -0.045 + aa, d);
  float lit = max(vState.x, vState.y);
  vec3 tint = mix(uMain, uError, step(vState.x, vState.y));
  vec3 color = mix(uSub, tint, lit);
  float alpha = inside * mix(0.07, 0.4, lit) + outline * mix(0.28, 0.6, lit);
  if (alpha < 0.005) discard;
  gl_FragColor = vec4(color, alpha);
}`;

const CODES = Object.keys(ANSI_KEY_GEOMETRY);
const LEGEND_PX_PER_KEY = 96;

export type Keyboard = {
  keys: InstancedMesh;
  legends: Mesh<PlaneGeometry, MeshBasicMaterial>;
  /** Lights and lowers keys: code -> [as it should be, by mistake], 0..1. */
  setPressed: (pressed: ReadonlyMap<string, readonly [number, number]>) => void;
  dispose: () => void;
};

export function createKeyboard(theme: ThemeUniforms): Keyboard {
  const plane = new PlaneGeometry(1, 1);
  const size = new Float32Array(CODES.length * 2);
  const state = new InstancedBufferAttribute(
    new Float32Array(CODES.length * 2),
    2,
  );
  for (const [i, code] of CODES.entries()) {
    size.set([ANSI_KEY_GEOMETRY[code]?.width ?? 1, 1], i * 2);
  }
  plane.setAttribute("aSize", new InstancedBufferAttribute(size, 2));
  plane.setAttribute("aState", state);
  const material = new ShaderMaterial({
    vertexShader: KEY_VERTEX,
    fragmentShader: KEY_FRAGMENT,
    uniforms: theme,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
  });
  const keys = new InstancedMesh(plane, material, CODES.length);
  keys.frustumCulled = false;

  const flat = new Matrix4()
    .makeRotationX(-Math.PI / 2)
    .scale(new Vector3(KEY_UNIT, KEY_UNIT, KEY_UNIT));
  const placed = new Matrix4();
  const setPressed: Keyboard["setPressed"] = (pressed) => {
    for (const [i, code] of CODES.entries()) {
      const [right, wrong] = pressed.get(code) ?? [0, 0];
      const at = keyPosition(code);
      if (at === null) continue;
      at.y = -KEY_TRAVEL * Math.max(right, wrong);
      keys.setMatrixAt(i, placed.copy(flat).setPosition(at));
      state.setXY(i, right, wrong);
    }
    keys.instanceMatrix.needsUpdate = true;
    state.needsUpdate = true;
  };
  setPressed(new Map());

  const legends = createLegends();
  return {
    keys,
    legends,
    setPressed,
    dispose: () => {
      plane.dispose();
      material.dispose();
      keys.dispose();
      legends.geometry.dispose();
      legends.material.map?.dispose();
      legends.material.dispose();
    },
  };
}

/** All legends on one texture over the board: white, tinted by the material. */
function createLegends(): Keyboard["legends"] {
  const board = new Vector2(15, 5);
  const canvas = document.createElement("canvas");
  canvas.width = board.x * LEGEND_PX_PER_KEY;
  canvas.height = board.y * LEGEND_PX_PER_KEY;
  const context = canvas.getContext("2d");
  if (context !== null) {
    context.fillStyle = "white";
    context.font = `500 ${LEGEND_PX_PER_KEY * 0.3}px monospace`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    for (const [code, key] of Object.entries(ANSI_KEY_GEOMETRY)) {
      if (code === "Space") continue;
      context.fillText(
        key.defaultLabel.toUpperCase(),
        (key.col + key.width / 2) * LEGEND_PX_PER_KEY,
        (key.row - 0.5) * LEGEND_PX_PER_KEY,
      );
    }
  }
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 4;
  const mesh = new Mesh(
    new PlaneGeometry(board.x * KEY_UNIT, board.y * KEY_UNIT),
    new MeshBasicMaterial({
      map,
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
    }),
  );
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}
