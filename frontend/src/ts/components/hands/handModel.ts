import {
  BufferAttribute,
  type Bone,
  type BufferGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
  SkinnedMesh,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

import {
  createHandRig,
  DIGITS,
  FINGER_JOINTS,
  type HandPose,
  type HandRig,
  type HandSide,
} from "./handIk";
import type { HandMaterial } from "./handMaterials";

const MODEL_URL: Readonly<Record<HandSide, string>> = {
  L: "/assets/hands/left.glb",
  R: "/assets/hands/right.glb",
};
const downloads = new Map<HandSide, Promise<ArrayBuffer>>();

/** Downloaded once per page load; a failed download may be retried. */
async function downloadModel(side: HandSide): Promise<ArrayBuffer> {
  const cached = downloads.get(side);
  if (cached !== undefined) return cached;
  const download = fetch(MODEL_URL[side]).then(async (response) => {
    if (!response.ok) {
      throw new Error(`Hand model ${side} failed: ${response.status}`);
    }
    return response.arrayBuffer();
  });
  downloads.set(side, download);
  try {
    return await download;
  } catch (e) {
    downloads.delete(side);
    throw e;
  }
}

/** Per vertex: the finger it mostly belongs to (0 = palm), and by how much. */
function digitAttribute(mesh: SkinnedMesh): BufferAttribute {
  const digitByBone = mesh.skeleton.bones.map(
    (bone) =>
      DIGITS.find((digit) => FINGER_JOINTS[digit].includes(bone.name)) ?? 0,
  );
  const index = mesh.geometry.getAttribute("skinIndex");
  const weight = mesh.geometry.getAttribute("skinWeight");
  const out = new Float32Array(index.count * 2);
  for (let v = 0; v < index.count; v += 1) {
    const share = [0, 0, 0, 0, 0, 0];
    for (let k = 0; k < 4; k += 1) {
      const digit = digitByBone[index.getComponent(v, k)] ?? 0;
      share[digit] = (share[digit] ?? 0) + weight.getComponent(v, k);
    }
    const best = Math.max(...share.slice(1));
    out.set([best > 0 ? share.indexOf(best, 1) : 0, best], v * 2);
  }
  return new BufferAttribute(out, 2);
}

export type HandModel = {
  root: Object3D;
  rig: HandRig;
  apply: (pose: HandPose) => void;
  dispose: () => void;
};

/**
 * One posable hand. `layer` orders overlapping hands: each layer draws over
 * the ones before it instead of intersecting them.
 */
export async function loadHand(
  side: HandSide,
  material: HandMaterial,
  layer: number,
): Promise<HandModel> {
  const { scene } = await new GLTFLoader().parseAsync(
    await downloadModel(side),
    "",
  );
  scene.updateMatrixWorld(true);

  let skinned: SkinnedMesh | undefined;
  scene.traverse((node) => {
    if (node instanceof SkinnedMesh) skinned = node;
  });
  if (skinned === undefined) throw new Error(`Hand model ${side} has no skin`);
  const mesh = skinned;
  const bones = new Map<string, Bone>(
    mesh.skeleton.bones.map((bone) => [bone.name, bone]),
  );
  const rig = createHandRig(side, (joint) => {
    const bone = bones.get(joint);
    if (bone === undefined) {
      throw new Error(`Hand model ${side} is missing ${joint}`);
    }
    return bone.matrixWorld;
  });

  const geometry: BufferGeometry = mesh.geometry;
  geometry.setAttribute("aDigit", digitAttribute(mesh));
  mesh.material = material.color;
  mesh.frustumCulled = false;
  mesh.renderOrder = layer * 10 + 2;

  const depth = new SkinnedMesh(geometry, material.depth);
  depth.bind(mesh.skeleton, mesh.bindMatrix);
  depth.frustumCulled = false;
  depth.renderOrder = layer * 10 + 1;

  const root = new Group().add(scene, depth);
  // bones all hang off one untransformed root, so world poses go straight in
  for (const bone of bones.values()) bone.matrixAutoUpdate = false;

  return {
    root,
    rig,
    apply: ({ joints }) => {
      for (const [joint, matrix] of joints) {
        const bone = bones.get(joint);
        if (bone === undefined) continue;
        bone.matrix.copy(matrix);
        bone.matrixWorldNeedsUpdate = true;
      }
    },
    dispose: () => {
      geometry.dispose();
      mesh.skeleton.dispose();
    },
  };
}

/** Draws nothing, but lets everything after it ignore the depth so far. */
export function createDepthReset(layer: number): Mesh {
  // transparent, or it would be drawn before every layer instead of between them
  const reset = new Mesh(
    undefined,
    new MeshBasicMaterial({ transparent: true }),
  );
  reset.frustumCulled = false;
  reset.renderOrder = layer * 10;
  reset.onBeforeRender = (renderer) => renderer.clearDepth();
  return reset;
}
