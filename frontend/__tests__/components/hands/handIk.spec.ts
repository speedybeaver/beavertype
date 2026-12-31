import {
  ANSI_KEY_GEOMETRY,
  buildPersonalFingerModel,
} from "@monkeytype/analysis";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MathUtils, Matrix4, Quaternion, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import {
  buildTrack,
  byDigit,
  createHandRig,
  type Digit,
  DIGITS,
  DIP_PIP_COUPLING,
  FINGER_JOINTS,
  type HandRig,
  type HandSide,
  homePosition,
  KEY_TRAVEL,
  KEY_UNIT,
  keyPosition,
  MAX_PIP,
  resolveFinger,
  sampleFingertip,
  type FingertipSample,
  solveFinger,
  solveHand,
  sideOf,
  TYPING_REST,
  wristMatrix,
} from "../../../src/ts/components/hands/handIk";

type GltfNode = {
  name: string;
  translation?: [number, number, number];
  rotation?: [number, number, number, number];
};

/** The shipped model's joints. They all hang off one untransformed root. */
function loadRig(side: HandSide): HandRig {
  const file = readFileSync(
    resolve(
      import.meta.dirname,
      `../../../static/assets/hands/${side === "L" ? "left" : "right"}.glb`,
    ),
  );
  const json = file.subarray(20, 20 + file.readUInt32LE(12)).toString();
  const { nodes } = JSON.parse(json) as { nodes: GltfNode[] };
  const bind = new Map(
    nodes.map(({ name, translation = [0, 0, 0], rotation = [0, 0, 0, 1] }) => [
      name,
      new Matrix4().compose(
        new Vector3(...translation),
        new Quaternion(...rotation),
        new Vector3(1, 1, 1),
      ),
    ]),
  );
  return createHandRig(side, (joint) => bind.get(joint) as Matrix4);
}

const RIGS = { L: loadRig("L"), R: loadRig("R") };
const restPads = (side: HandSide): Record<Digit, Vector3> =>
  byDigit((digit) => homePosition(side, digit));
const degrees = MathUtils.radToDeg;

describe("keyPosition", () => {
  it("maps ANSI geometry to metres at a 19.05 mm pitch", () => {
    const f = keyPosition("KeyF") as Vector3;
    const j = keyPosition("KeyJ") as Vector3;
    const r = keyPosition("KeyR") as Vector3;
    expect(j.x - f.x).toBeCloseTo(3 * 0.01905, 6);
    expect(r.x - f.x).toBeCloseTo(-0.25 * KEY_UNIT, 6);
    // the number row is away from the user, so -z
    expect(r.z - f.z).toBeCloseTo(-KEY_UNIT, 6);
    expect(f.y).toBe(0);
    expect(keyPosition("F13")).toBeNull();
  });
});

describe("solveFinger", () => {
  const lengths = [0.042, 0.024, 0.012] as const;
  const up = new Vector3(0, 1, 0);

  it("reaches the target with the last joint tied to the middle one", () => {
    const base = new Vector3(0, 0.04, 0);
    const target = new Vector3(0.01, 0.005, -0.055);
    const { joints, pip, dip } = solveFinger(base, target, up, lengths);
    expect(joints[3].distanceTo(target)).toBeLessThan(1e-5);
    expect(pip).toBeGreaterThan(0);
    expect(dip / pip).toBeCloseTo(DIP_PIP_COUPLING, 6);
    // bones keep their length
    expect(joints[0].distanceTo(joints[1])).toBeCloseTo(lengths[0], 6);
    expect(joints[1].distanceTo(joints[2])).toBeCloseTo(lengths[1], 6);
    expect(joints[2].distanceTo(joints[3])).toBeCloseTo(lengths[2], 6);
  });

  it("straightens at a target out of reach and never bends backwards", () => {
    const { joints, pip } = solveFinger(
      new Vector3(),
      new Vector3(0, 0, -1),
      up,
      lengths,
    );
    expect(pip).toBeGreaterThanOrEqual(0);
    expect(degrees(pip)).toBeLessThan(0.1);
    expect(joints[3].z).toBeCloseTo(-0.078, 4);
  });

  it("stops curling at the joint limit when the target is on the knuckle", () => {
    const { pip } = solveFinger(
      new Vector3(),
      new Vector3(0, -0.001, -0.001),
      up,
      lengths,
    );
    expect(pip).toBeCloseTo(MAX_PIP, 4);
  });
});

describe("typing pose", () => {
  it.each(["L", "R"] as const)(
    "rests the %s hand naturally at home",
    (side) => {
      const { joints, fingers } = solveHand(RIGS[side], restPads(side));
      const toWrist = wristMatrix(side, TYPING_REST).invert();
      for (const digit of [2, 3, 4, 5] as const) {
        const { pip, joints: chain, directions } = fingers[digit];
        expect(degrees(pip)).toBeGreaterThan(10);
        expect(degrees(pip)).toBeLessThan(65);
        // knuckles over the keys, each joint lower than the one before
        expect(chain[0].y).toBeGreaterThan(0.015);
        expect(chain[3].y).toBeLessThan(chain[2].y);
        // no crab hands: fingers stay within 10° of straight out of the palm
        const local = directions[0].clone().transformDirection(toWrist);
        expect(Math.abs(degrees(Math.atan2(local.x, -local.z)))).toBeLessThan(
          10,
        );
      }
      expect(joints.size).toBe(25);
    },
  );

  it("keeps pinky to index in order from the outside in, mirrored", () => {
    const x = (side: HandSide, digit: Digit): number =>
      solveHand(RIGS[side], restPads(side)).fingers[digit].joints[3].x;
    expect(x("L", 5)).toBeLessThan(x("L", 4));
    expect(x("L", 3)).toBeLessThan(x("L", 2));
    expect(x("R", 2)).toBeLessThan(x("R", 3));
    expect(x("R", 4)).toBeLessThan(x("R", 5));
  });

  it.each(Object.keys(ANSI_KEY_GEOMETRY))("puts a finger on %s", (code) => {
    const finger = resolveFinger(code, undefined, null);
    if (finger === null) throw new Error(`no finger for ${code}`);
    const side = sideOf(finger);
    const digit = Number(finger[1]) as Digit;
    const pads = restPads(side);
    const key = keyPosition(code) as Vector3;
    if (code === "Space") key.x = homePosition(side, 1).x;
    pads[digit] = key.clone().setY(-KEY_TRAVEL);

    const { fingers } = solveHand(RIGS[side], pads);
    // the pad that touches the key sits 3 mm past the skeleton's last joint
    const { joints, directions } = fingers[digit];
    const pad = joints[3].clone().addScaledVector(directions[2], 0.003);
    const half = KEY_UNIT / 2;
    expect(Math.abs(pad.x - key.x)).toBeLessThan(half);
    expect(Math.abs(pad.z - key.z)).toBeLessThan(half);
    expect(pad.y).toBeLessThan(0.012);
    for (const d of DIGITS) {
      const { pip, dip } = fingers[d];
      expect(pip).toBeGreaterThanOrEqual(0);
      expect(pip).toBeLessThanOrEqual(MAX_PIP);
      expect(dip).toBeCloseTo(pip * DIP_PIP_COUPLING, 6);
    }
  });

  it("turns every finger joint to look down its bone", () => {
    const { joints } = solveHand(RIGS.L, restPads("L"));
    const [a, b] = FINGER_JOINTS[2];
    const at = (joint: string): Vector3 =>
      new Vector3().setFromMatrixPosition(joints.get(joint) as Matrix4);
    const forward = new Vector3(0, 0, -1).transformDirection(
      joints.get(a) as Matrix4,
    );
    expect(forward.dot(at(b).sub(at(a)).normalize())).toBeCloseTo(1, 5);
  });
});

describe("resolveFinger", () => {
  const model = buildPersonalFingerModel({
    codePairs: {},
    userExhibitsRollover: true,
    userOverrides: { KeyC: "L2" },
    contextUserOverrides: { "KeyD->KeyE": "L4" },
  });

  it("prefers the pair's finger, then the key's, then the textbook's", () => {
    expect(resolveFinger("KeyE", "KeyD", model)).toBe("L4");
    expect(resolveFinger("KeyE", "KeyS", model)).toBe("L3");
    expect(resolveFinger("KeyC", undefined, model)).toBe("L2");
    expect(resolveFinger("Digit1", undefined, model)).toBe("L5");
    expect(resolveFinger("F13", undefined, model)).toBeNull();
  });
});

describe("finger tracks", () => {
  const home = homePosition("L", 3);

  it("rests at home, presses on time and returns", () => {
    const strikes = buildTrack([{ code: "KeyE", t: 500, d: 80 }], null).L[3];
    const at = (t: number): FingertipSample =>
      sampleFingertip(strikes, home, t);
    const key = keyPosition("KeyE") as Vector3;

    expect(at(0).position.x).toBeCloseTo(home.x, 6);
    expect(at(0).engaged).toBe(0);
    // lifted on the way there
    expect(at(435).position.y).toBeGreaterThan(at(0).position.y);
    expect(at(500).press).toBeCloseTo(1, 6);
    expect(at(540).position.x).toBeCloseTo(key.x, 6);
    expect(at(540).position.y).toBeCloseTo(-KEY_TRAVEL, 6);
    expect(at(1000).position.x).toBeCloseTo(home.x, 6);
    expect(at(1000).press).toBe(0);
  });

  it("moves without jumps, even when one finger hops between keys", () => {
    const strikes = buildTrack(
      [
        { code: "KeyD", t: 200, d: 90, finger: "L3" },
        { code: "KeyE", t: 290, d: null, finger: "L3" },
      ],
      null,
    ).L[3];
    let previous = sampleFingertip(strikes, home, 0).position;
    for (let t = 1; t < 900; t += 1) {
      const { position } = sampleFingertip(strikes, home, t);
      // 10 ms between keys is the fastest a hop gets: ~3 mm per ms
      expect(position.distanceTo(previous)).toBeLessThan(0.004);
      previous = position;
    }
  });

  it("sends each press to the finger it names", () => {
    const track = buildTrack(
      [
        { code: "KeyE", t: 0, d: 50, finger: "L4" },
        { code: "KeyL", t: 90, d: 50 },
        { code: "Nope", t: 120, d: 50 },
      ],
      null,
    );
    expect(track.L[4].map((s) => s.code)).toEqual(["KeyE"]);
    expect(track.R[4].map((s) => s.code)).toEqual(["KeyL"]);
    expect(track.L[3]).toEqual([]);
  });
});
