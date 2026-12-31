// Pose maths for the 3D hands: which fingertip is where at time t, and the
// joint transforms that put it there. World space is metres with the keyboard
// centred on the origin: +x right, +y up out of the keys, +z towards the user.
import {
  ANSI_KEY_GEOMETRY,
  type FingerId,
  type PersonalFingerModel,
} from "@monkeytype/analysis";
import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from "three";

/** 1u key pitch in metres. */
export const KEY_UNIT = 0.01905;
export const KEY_TRAVEL = 0.003;
const BOARD_COLS = 15;
const BOARD_ROWS = 5;

/** The last joint of a finger bends with the middle one: they share a tendon. */
export const DIP_PIP_COUPLING = 0.67;
/** Past this the fingertip would fold into the palm. */
export const MAX_PIP = MathUtils.degToRad(105);

/** From the fingertip joint to the middle of the pad that touches the key. */
const PAD_FORWARD = 0.003;
const PAD_RADIUS = 0.0065;

/**
 * Where on a key each finger lands, towards the user in metres: long fingers
 * hit the far half and short ones the near half, or the long ones would claw.
 */
const PAD_BIAS: Readonly<Record<Digit, number>> = {
  1: 0.007,
  2: 0.002,
  3: -0.004,
  4: -0.003,
  5: 0.004,
};

export type HandSide = "L" | "R";
/** 1 = thumb … 5 = pinky. */
export type Digit = 1 | 2 | 3 | 4 | 5;
export const DIGITS: readonly Digit[] = [1, 2, 3, 4, 5];

export function byDigit<T>(make: (digit: Digit) => T): Record<Digit, T> {
  return { 1: make(1), 2: make(2), 3: make(3), 4: make(4), 5: make(5) };
}
const sum = ([a, b, c]: readonly [number, number, number]): number => a + b + c;

const digitOf = (finger: FingerId): Digit => Number(finger[1]) as Digit;
export const sideOf = (finger: FingerId): HandSide => finger[0] as HandSide;

/** WebXR joint names from the knuckle (thumb: its base) to the tip. */
export const FINGER_JOINTS: Readonly<
  Record<Digit, readonly [string, string, string, string]>
> = {
  1: [
    "thumb-metacarpal",
    "thumb-phalanx-proximal",
    "thumb-phalanx-distal",
    "thumb-tip",
  ],
  2: phalanges("index"),
  3: phalanges("middle"),
  4: phalanges("ring"),
  5: phalanges("pinky"),
};

function phalanges(name: string): [string, string, string, string] {
  const joint = (part: string): string => `${name}-finger-${part}`;
  return [
    joint("phalanx-proximal"),
    joint("phalanx-intermediate"),
    joint("phalanx-distal"),
    joint("tip"),
  ];
}

/** Joints that move with the palm as one rigid piece. */
export const PALM_JOINTS: readonly string[] = [
  "wrist",
  "index-finger-metacarpal",
  "middle-finger-metacarpal",
  "ring-finger-metacarpal",
  "pinky-finger-metacarpal",
];

// ------------------------------------------------------------- keyboard ---

/** Centre of a key's top face, or null for keys not on the ANSI board. */
export function keyPosition(code: string): Vector3 | null {
  const geo = ANSI_KEY_GEOMETRY[code];
  if (geo === undefined) return null;
  return new Vector3(
    (geo.col + geo.width / 2 - BOARD_COLS / 2) * KEY_UNIT,
    0,
    (geo.row - 0.5 - BOARD_ROWS / 2) * KEY_UNIT,
  );
}

/** Standard touch typing, for keys the finger model has no estimate for. */
const TEXTBOOK_KEYS: readonly (readonly [FingerId, string])[] = [
  ["L5", "`1qaz"],
  ["L4", "2wsx"],
  ["L3", "3edc"],
  ["L2", "45rtfgvb"],
  ["R1", "␣"],
  ["R2", "67yuhjnm"],
  ["R3", "8ik,"],
  ["R4", "9ol."],
  ["R5", "0-=p[]\\;'/"],
];

export function resolveFinger(
  code: string,
  previousCode: string | undefined,
  model: PersonalFingerModel | null,
): FingerId | null {
  const known =
    model?.contextOverrides[`${previousCode ?? ""}->${code}`]?.toFinger ??
    model?.keys[code]?.finger;
  if (known !== undefined) return known;
  const label = ANSI_KEY_GEOMETRY[code]?.defaultLabel;
  if (label === undefined) return null;
  return TEXTBOOK_KEYS.find(([, keys]) => keys.includes(label))?.[0] ?? null;
}

const HOME_KEYS: Readonly<Record<HandSide, Record<Digit, string>>> = {
  L: { 1: "Space", 2: "KeyF", 3: "KeyD", 4: "KeyS", 5: "KeyA" },
  R: { 1: "Space", 2: "KeyJ", 3: "KeyK", 4: "KeyL", 5: "Semicolon" },
};
/** Both thumbs rest on the space bar, this far either side of B/N. */
const THUMB_REST_X = 0.021;

/** Where a relaxed fingertip pad rests on the home row. */
export function homePosition(side: HandSide, digit: Digit): Vector3 {
  const home = keyPosition(HOME_KEYS[side][digit]) as Vector3;
  if (digit === 1) home.x += side === "L" ? -THUMB_REST_X : THUMB_REST_X;
  return home;
}

// ----------------------------------------------------------- finger track ---

export type HandPress = {
  code: string;
  /** Key down and hold time, ms. */
  t: number;
  d: number | null;
  finger?: FingerId;
};

type Strike = { at: Vector3; down: number; up: number; code: string };
export type HandTrack = Readonly<Record<HandSide, Record<Digit, Strike[]>>>;

const DEFAULT_HOLD_MS = 80;
/** How long a fingertip takes to reach the next key, and to drift home after. */
const REACH_MS = 130;
const RETURN_MS = 200;
const STRIKE_MS = 35;
const RELEASE_MS = 45;
const HOVER = 0.004;
const TRAVEL_LIFT = 0.007;

/** Splits a clip into one strike list per finger. Unmapped keys are dropped. */
export function buildTrack(
  presses: readonly HandPress[],
  model: PersonalFingerModel | null,
): HandTrack {
  const lane = (): Record<Digit, Strike[]> => byDigit(() => []);
  const track = { L: lane(), R: lane() };
  const ordered = [...presses].sort((a, b) => a.t - b.t);
  for (const [i, press] of ordered.entries()) {
    const at = keyPosition(press.code);
    const finger =
      press.finger ?? resolveFinger(press.code, ordered[i - 1]?.code, model);
    if (at === null || finger === null) continue;
    const digit = digitOf(finger);
    const side = sideOf(finger);
    if (press.code === "Space") at.x = homePosition(side, 1).x;
    const strikes = track[side][digit];
    const previous = strikes[strikes.length - 1];
    // one finger can't start a key before letting go of the last one
    if (previous !== undefined) {
      previous.up = Math.min(
        previous.up,
        Math.max(previous.down, press.t - 10),
      );
    }
    strikes.push({
      at,
      down: press.t,
      up: press.t + (press.d ?? DEFAULT_HOLD_MS),
      code: press.code,
    });
  }
  return track;
}

const ease = (x: number): number => MathUtils.smoothstep(x, 0, 1);
/** 1 while the key is held, easing in over the strike and out over the release. */
function pressAmount(s: Strike, t: number): number {
  return (
    ease((t - s.down + STRIKE_MS) / STRIKE_MS) *
    (1 - ease((t - s.up) / RELEASE_MS))
  );
}

export type FingertipSample = {
  /** Pad position. */
  position: Vector3;
  /** 0..1 how far the key under it is pressed. */
  press: number;
  /** 0..1 how busy the finger is: rises on the way to a key, fades on the way home. */
  engaged: number;
  code: string | null;
};

export function sampleFingertip(
  strikes: readonly Strike[],
  home: Vector3,
  t: number,
): FingertipSample {
  let last: Strike | undefined;
  let next: Strike | undefined;
  for (const s of strikes) {
    if (s.down > t) {
      next = s;
      break;
    }
    last = s;
  }

  // drift home after the last key, unless the next one comes first
  const position = home.clone();
  let travel = 0;
  let engaged = 0;
  if (last !== undefined) {
    const back = ease((t - last.up) / RETURN_MS);
    position.lerpVectors(last.at, home, back);
    travel = back * (1 - back) * 4;
    engaged = 1 - back;
  }
  if (next !== undefined) {
    const start = Math.max(last?.up ?? -Infinity, next.down - REACH_MS);
    const reach = ease((t - start) / Math.max(1, next.down - start));
    if (position.distanceTo(next.at) > 0.001) {
      travel = Math.max(travel * (1 - reach), reach * (1 - reach) * 4);
    }
    position.lerp(next.at, reach);
    engaged = Math.max(engaged, reach);
  }

  const lastPress = last === undefined ? 0 : pressAmount(last, t);
  const nextPress = next === undefined ? 0 : pressAmount(next, t);
  const press = Math.max(lastPress, nextPress);
  position.y =
    HOVER * (1 - press) +
    TRAVEL_LIFT * travel * (1 - press) -
    KEY_TRAVEL * press;
  return {
    position,
    press,
    engaged,
    code: (nextPress > lastPress ? next : last)?.code ?? null,
  };
}

// ------------------------------------------------------------------ rig ---

type FingerRig = {
  /** Knuckle in the wrist frame. */
  base: Vector3;
  /** Back-of-finger direction in the wrist frame: the way the knuckles bulge. */
  dorsal: Vector3;
  lengths: readonly [number, number, number];
};
export type HandRig = {
  side: HandSide;
  palm: ReadonlyMap<string, Matrix4>;
  fingers: Readonly<Record<Digit, FingerRig>>;
};

/**
 * Reads bone lengths and the palm out of the mesh's bind pose. The model ships
 * in a controller-grip pose, but WebXR defines the wrist joint as -z towards
 * the fingers and +y out of the back of the hand, so everything relative to
 * the wrist is already a flat hand facing down.
 */
export function createHandRig(
  side: HandSide,
  bindMatrix: (joint: string) => Matrix4,
): HandRig {
  const toWrist = bindMatrix("wrist").clone().invert();
  const local = (joint: string): Matrix4 =>
    toWrist.clone().multiply(bindMatrix(joint));
  const origin = (joint: string): Vector3 =>
    new Vector3().setFromMatrixPosition(local(joint));

  const finger = (digit: Digit): FingerRig => {
    const [a, b, c, tip] = FINGER_JOINTS[digit];
    return {
      base: origin(a),
      dorsal: new Vector3().setFromMatrixColumn(local(a), 1),
      lengths: [
        origin(a).distanceTo(origin(b)),
        origin(b).distanceTo(origin(c)),
        origin(c).distanceTo(origin(tip)),
      ],
    };
  };
  return {
    side,
    palm: new Map(PALM_JOINTS.map((joint) => [joint, local(joint)])),
    fingers: byDigit(finger),
  };
}

// ------------------------------------------------------------------- IK ---

export type FingerSolution = {
  /** Knuckle, middle joint, last joint, fingertip joint. */
  joints: [Vector3, Vector3, Vector3, Vector3];
  /** Unit direction of each phalanx. */
  directions: [Vector3, Vector3, Vector3];
  /** Flexion in radians, never negative: a finger can't bend backwards. */
  pip: number;
  dip: number;
};

/** End point of the chain in its own plane, first phalanx along x, curling to -y. */
function chainEnd(
  [a, b, c]: readonly [number, number, number],
  pip: number,
): { x: number; y: number } {
  const total = pip * (1 + DIP_PIP_COUPLING);
  return {
    x: a + b * Math.cos(pip) + c * Math.cos(total),
    y: -(b * Math.sin(pip) + c * Math.sin(total)),
  };
}

/**
 * Three-joint finger IK. With the last joint tied to the middle one, reach
 * depends on a single angle and only shrinks as it grows, so the middle joint
 * follows from the target's distance and the knuckle from its direction.
 */
export function solveFinger(
  base: Vector3,
  target: Vector3,
  dorsal: Vector3,
  lengths: readonly [number, number, number],
): FingerSolution {
  const forward = target.clone().sub(base);
  const distance = forward.length();
  forward.normalize();
  const up = dorsal
    .clone()
    .addScaledVector(forward, -dorsal.dot(forward))
    .normalize();

  // out of reach: straight or fully curled is as close as the finger gets
  let low = 0;
  let high = MAX_PIP;
  for (let i = 0; i < 24; i += 1) {
    const mid = (low + high) / 2;
    const { x, y } = chainEnd(lengths, mid);
    if (Math.hypot(x, y) > distance) low = mid;
    else high = mid;
  }
  const pip = (low + high) / 2;
  const dip = pip * DIP_PIP_COUPLING;
  const end = chainEnd(lengths, pip);
  const lift = -Math.atan2(end.y, end.x);

  const direction = (angle: number): Vector3 =>
    forward
      .clone()
      .multiplyScalar(Math.cos(angle))
      .addScaledVector(up, Math.sin(angle));
  const directions: FingerSolution["directions"] = [
    direction(lift),
    direction(lift - pip),
    direction(lift - pip - dip),
  ];
  const second = base.clone().addScaledVector(directions[0], lengths[0]);
  const third = second.clone().addScaledVector(directions[1], lengths[1]);
  const tip = third.clone().addScaledVector(directions[2], lengths[2]);
  return { joints: [base.clone(), second, third, tip], directions, pip, dip };
}

/** Halfway between F and J: the hands mirror each other around it. */
const HOME_CENTER_X = (homePosition("L", 2).x + homePosition("R", 2).x) / 2;

/** Wrist placement, the same for both hands but mirrored. */
export type RestPose = {
  /** Outwards from the middle of the home row, metres. */
  x: number;
  y: number;
  z: number;
  /** Degrees. Pitch lifts the knuckles, yaw turns inwards, roll lifts the thumb side. */
  pitch: number;
  yaw: number;
  roll: number;
};
export const TYPING_REST: RestPose = {
  x: 0.1,
  y: 0.026,
  z: 0.1455,
  pitch: 13,
  yaw: 16,
  roll: 9,
};

/** Share of a finger's full length it may use before the hand leans in to help. */
const COMFORTABLE_REACH = 0.97;
/** Share of a reach taken by moving the whole hand instead of the finger. */
const HAND_FOLLOW = 0.8;
/** Idle fingers trail the hand by this much of its shift. */
const IDLE_FOLLOW = 0.8;

export function wristMatrix(side: HandSide, rest: RestPose): Matrix4 {
  const mirror = side === "L" ? 1 : -1;
  return new Matrix4().compose(
    new Vector3(HOME_CENTER_X - rest.x * mirror, rest.y, rest.z),
    new Quaternion().setFromEuler(
      new Euler(
        MathUtils.degToRad(rest.pitch),
        MathUtils.degToRad(-rest.yaw * mirror),
        MathUtils.degToRad(rest.roll * mirror),
        "YXZ",
      ),
    ),
    new Vector3(1, 1, 1),
  );
}

export type HandPose = {
  /** World transform of every joint. */
  joints: Map<string, Matrix4>;
  fingers: Record<Digit, FingerSolution>;
};

/** Poses a whole hand so each pad reaches its target. */
export function solveHand(
  rig: HandRig,
  pads: Readonly<Record<Digit, Vector3>>,
  rest: RestPose = TYPING_REST,
): HandPose {
  // The hand follows whichever fingers left home, weighted by how far they
  // went, so it moves smoothly as fingers take turns.
  const homes = byDigit((digit) => homePosition(rig.side, digit));
  const shift = new Vector3();
  let weight = 0;
  for (const digit of DIGITS) {
    const away = pads[digit].clone().sub(homes[digit]).setY(0);
    const length = away.length();
    shift.addScaledVector(away, length);
    weight += length;
  }
  if (weight > 0) shift.multiplyScalar(HAND_FOLLOW / weight);

  const wrist = wristMatrix(rig.side, rest);
  const restOrigin = new Vector3().setFromMatrixPosition(wrist);
  wrist.setPosition(restOrigin.clone().add(shift));

  /** 1 on the home key, 0 once the finger is on its way elsewhere. */
  const idle = byDigit((digit) => {
    const { x, z } = pads[digit].clone().sub(homes[digit]);
    return 1 - MathUtils.smoothstep(Math.hypot(x, z), 0, KEY_UNIT / 2);
  });
  const target = (digit: Digit): Vector3 => {
    const pad = pads[digit].clone();
    // an idle finger drifts along instead of staying glued to its home key
    pad.addScaledVector(shift, IDLE_FOLLOW * idle[digit]);
    pad.y += PAD_RADIUS;
    pad.z += PAD_BIAS[digit];
    return pad;
  };

  // Still too far for a comfortably bent finger: lean the whole hand in.
  const lean = new Vector3();
  for (const digit of DIGITS) {
    const { base, lengths } = rig.fingers[digit];
    const gap = target(digit).sub(base.clone().applyMatrix4(wrist));
    const comfortable = COMFORTABLE_REACH * (sum(lengths) + PAD_FORWARD);
    const level = Math.hypot(gap.x, gap.z);
    const allowed = Math.sqrt(Math.max(0, comfortable ** 2 - gap.y ** 2));
    const missing = Math.max(0, level - allowed) * (1 - idle[digit]);
    if (missing > 0) lean.addScaledVector(gap.setY(0), missing / level);
  }
  shift.add(lean);
  wrist.setPosition(restOrigin.clone().add(shift));

  const joints = new Map<string, Matrix4>();
  for (const [joint, local] of rig.palm) {
    joints.set(joint, wrist.clone().multiply(local));
  }
  const fingers = byDigit((digit) => {
    const { base, dorsal, lengths } = rig.fingers[digit];
    const back = dorsal.clone().transformDirection(wrist);
    const solution = solveFinger(
      base.clone().applyMatrix4(wrist),
      target(digit),
      back,
      [lengths[0], lengths[1], lengths[2] + PAD_FORWARD],
    );
    // solved for the pad; the skeleton ends a little earlier, at the tip joint
    const [, , third, tip] = solution.joints;
    tip.copy(third).addScaledVector(solution.directions[2], lengths[2]);
    for (const [i, joint] of FINGER_JOINTS[digit].entries()) {
      const direction = solution.directions[Math.min(i, 2)] as Vector3;
      joints.set(
        joint,
        jointMatrix(solution.joints[i] as Vector3, direction, back),
      );
    }
    return solution;
  });
  return { joints, fingers };
}

/** WebXR joint frame: -z along the bone, +y out of the back of the finger. */
function jointMatrix(
  position: Vector3,
  direction: Vector3,
  back: Vector3,
): Matrix4 {
  const z = direction.clone().negate();
  const x = back.clone().cross(z).normalize();
  const y = z.clone().cross(x);
  return new Matrix4().makeBasis(x, y, z).setPosition(position);
}
