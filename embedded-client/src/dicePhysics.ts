import * as CANNON from "cannon-es";

export const STANDARD_DIE_SIDES = [4, 6, 8, 10, 12, 20] as const;
export type StandardDieSides = (typeof STANDARD_DIE_SIDES)[number];

export type Vec3Tuple = readonly [number, number, number];
export type QuatTuple = readonly [number, number, number, number];

export type PolyhedronSpec = {
  readonly sides: StandardDieSides;
  readonly radius: number;
  readonly vertices: readonly Vec3Tuple[];
  readonly faces: readonly (readonly number[])[];
  readonly faceNormals: readonly Vec3Tuple[];
  readonly vertexNormals: readonly Vec3Tuple[];
  /** d4 is read by its top apex vertex rather than an upward-facing polygon. */
  readonly readsTopVertex: boolean;
};

export type DieKeyframe = {
  readonly position: Vec3Tuple;
  readonly quaternion: QuatTuple;
};

export type DieRollSimulation = {
  readonly sides: StandardDieSides;
  readonly frames: readonly DieKeyframe[];
  readonly landedFaceIndex: number;
  readonly settled: boolean;
  readonly stepSeconds: number;
  readonly durationSeconds: number;
};

const PHYSICS_STEP_SECONDS = 1 / 60;
const DEFAULT_MAX_STEPS = 300;
const DAMPING_RAMP_START_STEP = 120;
const DEFAULT_TRAY_HALF_WIDTH = 5.4;
const DEFAULT_TRAY_HALF_DEPTH = 3.1;

function vecSub(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function vecCross(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function vecDot(a: Vec3Tuple, b: Vec3Tuple): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vecNormalize(v: Vec3Tuple): Vec3Tuple {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function vecScale(v: Vec3Tuple, s: number): Vec3Tuple {
  return [v[0] * s, v[1] * s, v[2] * s];
}

function faceCentroid(vertices: readonly Vec3Tuple[], face: readonly number[]): Vec3Tuple {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const idx of face) {
    const v = vertices[idx];
    x += v[0];
    y += v[1];
    z += v[2];
  }
  const inv = 1 / face.length;
  return [x * inv, y * inv, z * inv];
}

function orientOutwardFace(
  vertices: readonly Vec3Tuple[],
  face: readonly number[]
): number[] {
  const v0 = vertices[face[0]];
  const v1 = vertices[face[1]];
  const v2 = vertices[face[2]];
  const normal = vecCross(vecSub(v1, v0), vecSub(v2, v0));
  const center = faceCentroid(vertices, face);
  if (vecDot(normal, center) < 0) {
    return [...face].reverse();
  }
  return [...face];
}

function computeFaceNormal(
  vertices: readonly Vec3Tuple[],
  face: readonly number[]
): Vec3Tuple {
  const v0 = vertices[face[0]];
  const v1 = vertices[face[1]];
  const v2 = vertices[face[2]];
  return vecNormalize(vecCross(vecSub(v1, v0), vecSub(v2, v0)));
}

function finalizeSpec(
  sides: StandardDieSides,
  radius: number,
  vertices: Vec3Tuple[],
  rawFaces: number[][],
  readsTopVertex = false
): PolyhedronSpec {
  const faces = rawFaces.map((face) => orientOutwardFace(vertices, face));
  const faceNormals = faces.map((face) => computeFaceNormal(vertices, face));
  const vertexNormals = vertices.map((v) => vecNormalize(v));
  return {
    sides,
    radius,
    vertices,
    faces,
    faceNormals,
    vertexNormals,
    readsTopVertex,
  };
}

function buildD4Spec(): PolyhedronSpec {
  const radius = 1.25;
  const raw: Vec3Tuple[] = [
    [1, 1, 1],
    [-1, -1, 1],
    [-1, 1, -1],
    [1, -1, -1],
  ];
  const vertices = raw.map((v) => vecScale(vecNormalize(v), radius));
  const faces = [
    [1, 3, 2],
    [0, 2, 3],
    [0, 3, 1],
    [0, 1, 2],
  ];
  return finalizeSpec(4, radius, vertices, faces, true);
}

function buildD6Spec(): PolyhedronSpec {
  const half = 0.82;
  const radius = Math.hypot(half, half, half);
  const vertices: Vec3Tuple[] = [
    [-half, -half, -half],
    [half, -half, -half],
    [half, half, -half],
    [-half, half, -half],
    [-half, -half, half],
    [half, -half, half],
    [half, half, half],
    [-half, half, half],
  ];
  const faces = [
    [1, 5, 6, 2], // +X
    [4, 0, 3, 7], // -X
    [3, 2, 6, 7], // +Y
    [4, 5, 1, 0], // -Y
    [4, 7, 6, 5], // +Z
    [0, 1, 2, 3], // -Z
  ];
  return finalizeSpec(6, radius, vertices, faces);
}

function buildD8Spec(): PolyhedronSpec {
  const radius = 1.15;
  const vertices: Vec3Tuple[] = [
    [radius, 0, 0],
    [-radius, 0, 0],
    [0, radius, 0],
    [0, -radius, 0],
    [0, 0, radius],
    [0, 0, -radius],
  ];
  const faces = [
    [2, 4, 0],
    [2, 0, 5],
    [2, 5, 1],
    [2, 1, 4],
    [3, 0, 4],
    [3, 5, 0],
    [3, 1, 5],
    [3, 4, 1],
  ];
  return finalizeSpec(8, radius, vertices, faces);
}

function buildD10Spec(): PolyhedronSpec {
  const r = 1.05;
  const h = 1.05;
  const cosPi5 = Math.cos(Math.PI / 5);
  // Exact coplanarity ratio for pentagonal trapezohedron kite faces.
  const d = (h * (1 - cosPi5)) / (1 + cosPi5);
  const vertices: Vec3Tuple[] = [
    [0, h, 0],
    [0, -h, 0],
  ];
  for (let k = 0; k < 10; k += 1) {
    const angle = (k * Math.PI) / 5;
    const y = k % 2 === 0 ? d : -d;
    vertices.push([r * Math.cos(angle), y, r * Math.sin(angle)]);
  }
  const faces: number[][] = [];
  // 5 upper kites
  for (let i = 0; i < 5; i += 1) {
    const k0 = 2 + ((2 * i) % 10);
    const k1 = 2 + ((2 * i + 1) % 10);
    const k2 = 2 + ((2 * i + 2) % 10);
    faces.push([0, k2, k1, k0]);
  }
  // 5 lower kites
  for (let i = 0; i < 5; i += 1) {
    const k0 = 2 + ((2 * i + 1) % 10);
    const k1 = 2 + ((2 * i + 2) % 10);
    const k2 = 2 + ((2 * i + 3) % 10);
    faces.push([1, k0, k1, k2]);
  }
  return finalizeSpec(10, Math.hypot(r, d), vertices, faces);
}

function buildD12Spec(): PolyhedronSpec {
  const radius = 1.12;
  const phi = (1 + Math.sqrt(5)) / 2;
  const invPhi = 1 / phi;
  const rawVertices: Vec3Tuple[] = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        rawVertices.push([sx, sy, sz]);
      }
    }
  }
  for (const sy of [-1, 1]) {
    for (const sz of [-1, 1]) {
      rawVertices.push([0, sy * invPhi, sz * phi]);
    }
  }
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      rawVertices.push([sx * invPhi, sy * phi, 0]);
    }
  }
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      rawVertices.push([sx * phi, 0, sz * invPhi]);
    }
  }
  const vertices = rawVertices.map((v) => vecScale(vecNormalize(v), radius));

  // Dual icosahedron vertices give the exact 12 outward face normals.
  const faceDirections: Vec3Tuple[] = [];
  for (const s1 of [-1, 1]) {
    for (const s2 of [-1, 1]) {
      faceDirections.push(vecNormalize([0, s1 * phi, s2]));
      faceDirections.push(vecNormalize([s1 * phi, s2, 0]));
      faceDirections.push(vecNormalize([s1, 0, s2 * phi]));
    }
  }

  const faces: number[][] = faceDirections.map((normal) => {
    const scored = vertices.map((v, idx) => ({ idx, dot: vecDot(v, normal) }));
    scored.sort((a, b) => b.dot - a.dot);
    const topFive = scored.slice(0, 5).map((entry) => entry.idx);
    const center = faceCentroid(vertices, topFive);
    const ref: Vec3Tuple = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const uAxis = vecNormalize(vecCross(ref, normal));
    const vAxis = vecCross(normal, uAxis);
    topFive.sort((a, b) => {
      const da = vecSub(vertices[a], center);
      const db = vecSub(vertices[b], center);
      const angA = Math.atan2(vecDot(da, vAxis), vecDot(da, uAxis));
      const angB = Math.atan2(vecDot(db, vAxis), vecDot(db, uAxis));
      return angA - angB;
    });
    return topFive;
  });

  return finalizeSpec(12, radius, vertices, faces);
}

function buildD20Spec(): PolyhedronSpec {
  const radius = 1.15;
  const phi = (1 + Math.sqrt(5)) / 2;
  const raw: Vec3Tuple[] = [
    [-1, phi, 0],
    [1, phi, 0],
    [-1, -phi, 0],
    [1, -phi, 0],
    [0, -1, phi],
    [0, 1, phi],
    [0, -1, -phi],
    [0, 1, -phi],
    [phi, 0, -1],
    [phi, 0, 1],
    [-phi, 0, -1],
    [-phi, 0, 1],
  ];
  const vertices = raw.map((v) => vecScale(vecNormalize(v), radius));
  const faces = [
    [0, 11, 5],
    [0, 5, 1],
    [0, 1, 7],
    [0, 7, 10],
    [0, 10, 11],
    [1, 5, 9],
    [5, 11, 4],
    [11, 10, 2],
    [10, 7, 6],
    [7, 1, 8],
    [3, 9, 4],
    [3, 4, 2],
    [3, 2, 6],
    [3, 6, 8],
    [3, 8, 9],
    [4, 9, 5],
    [2, 4, 11],
    [6, 2, 10],
    [8, 6, 7],
    [9, 8, 1],
  ];
  return finalizeSpec(20, radius, vertices, faces);
}

const POLYHEDRON_SPECS: Record<StandardDieSides, PolyhedronSpec> = {
  4: buildD4Spec(),
  6: buildD6Spec(),
  8: buildD8Spec(),
  10: buildD10Spec(),
  12: buildD12Spec(),
  20: buildD20Spec(),
};

export function isStandardDieSides(value: number): value is StandardDieSides {
  return Object.prototype.hasOwnProperty.call(POLYHEDRON_SPECS, value);
}

export function getPolyhedronSpec(sides: StandardDieSides): PolyhedronSpec {
  return POLYHEDRON_SPECS[sides];
}

export function rotateVectorByQuaternion(
  v: Vec3Tuple,
  q: QuatTuple
): Vec3Tuple {
  const [vx, vy, vz] = v;
  const [qx, qy, qz, qw] = q;
  const ix = qw * vx + qy * vz - qz * vy;
  const iy = qw * vy + qz * vx - qx * vz;
  const iz = qw * vz + qx * vy - qy * vx;
  const iw = -qx * vx - qy * vy - qz * vz;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ];
}

export function findLandedFaceIndex(
  spec: PolyhedronSpec,
  quaternion: QuatTuple
): number {
  const vectors = spec.readsTopVertex ? spec.vertexNormals : spec.faceNormals;
  let bestIndex = 0;
  let bestY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < vectors.length; i += 1) {
    const worldDir = rotateVectorByQuaternion(vectors[i], quaternion);
    if (worldDir[1] > bestY) {
      bestY = worldDir[1];
      bestIndex = i;
    }
  }
  return bestIndex;
}

/**
 * Permutes `faces` so that `result[landedFaceIndex] === faces[targetFaceIndex]`
 * while preserving every face label as a bijection. Works for both standard
 * numeric dice and arbitrary custom text/emoji face arrays.
 */
export function buildMappedFaceLabels(
  faces: readonly string[],
  targetFaceIndex: number,
  landedFaceIndex: number
): string[] {
  const mapped = faces.map((label) => String(label));
  if (mapped.length === 0) return mapped;
  const safeTarget =
    ((targetFaceIndex % mapped.length) + mapped.length) % mapped.length;
  const safeLanded =
    ((landedFaceIndex % mapped.length) + mapped.length) % mapped.length;
  if (safeTarget !== safeLanded) {
    const temp = mapped[safeLanded];
    mapped[safeLanded] = mapped[safeTarget];
    mapped[safeTarget] = temp;
  }
  return mapped;
}

/**
 * Whether a polygon die face label needs an orientation underline so that a
 * rotated `6` or `9` stays unambiguous on the table (applies to d6–d20; d4
 * reads its top apex).
 */
export function shouldUnderlineFaceLabel(
  sides: StandardDieSides,
  label: string
): boolean {
  if (sides < 6) return false;
  const text = String(label ?? "").trim();
  return text === "6" || text === "9";
}

function createCannonShape(spec: PolyhedronSpec): CANNON.Shape {
  if (spec.sides === 6) {
    const half = Math.abs(spec.vertices[0][0]);
    return new CANNON.Box(new CANNON.Vec3(half, half, half));
  }
  const vertices = spec.vertices.map((v) => new CANNON.Vec3(v[0], v[1], v[2]));
  const faces = spec.faces.map((face) => [...face]);
  return new CANNON.ConvexPolyhedron({ vertices, faces });
}

function addWallPlane(
  world: CANNON.World,
  material: CANNON.Material,
  position: Vec3Tuple,
  eulerX: number,
  eulerY: number,
  eulerZ: number
): void {
  const body = new CANNON.Body({ mass: 0, material });
  body.addShape(new CANNON.Plane());
  body.position.set(position[0], position[1], position[2]);
  body.quaternion.setFromEuler(eulerX, eulerY, eulerZ);
  world.addBody(body);
}

function randomUnitQuaternion(rng: () => number): CANNON.Quaternion {
  const u1 = rng();
  const u2 = rng() * Math.PI * 2;
  const u3 = rng() * Math.PI * 2;
  const sqrt1MinusU1 = Math.sqrt(1 - u1);
  const sqrtU1 = Math.sqrt(u1);
  const q = new CANNON.Quaternion(
    sqrt1MinusU1 * Math.sin(u2),
    sqrt1MinusU1 * Math.cos(u2),
    sqrtU1 * Math.sin(u3),
    sqrtU1 * Math.cos(u3)
  );
  q.normalize();
  return q;
}

export function preSimulateDieRoll(
  sides: StandardDieSides,
  options: {
    rng?: () => number;
    trayHalfWidth?: number;
    trayHalfDepth?: number;
    maxSteps?: number;
  } = {}
): DieRollSimulation {
  const rng = typeof options.rng === "function" ? options.rng : Math.random;
  const trayHalfWidth = options.trayHalfWidth ?? DEFAULT_TRAY_HALF_WIDTH;
  const trayHalfDepth = options.trayHalfDepth ?? DEFAULT_TRAY_HALF_DEPTH;
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  const spec = getPolyhedronSpec(sides);

  const world = new CANNON.World();
  world.gravity.set(0, -34, 0);
  world.broadphase = new CANNON.NaiveBroadphase();

  const floorMaterial = new CANNON.Material("floor");
  const dieMaterial = new CANNON.Material("die");
  world.addContactMaterial(
    new CANNON.ContactMaterial(floorMaterial, dieMaterial, {
      friction: 0.36,
      restitution: 0.34,
    })
  );

  // Floor at y = 0 (normal +Y)
  addWallPlane(world, floorMaterial, [0, 0, 0], -Math.PI / 2, 0, 0);
  // Left / right walls (normals +X and -X)
  addWallPlane(world, floorMaterial, [-trayHalfWidth, 0, 0], 0, Math.PI / 2, 0);
  addWallPlane(world, floorMaterial, [trayHalfWidth, 0, 0], 0, -Math.PI / 2, 0);
  // Back / front walls (normals +Z and -Z)
  addWallPlane(world, floorMaterial, [0, 0, -trayHalfDepth], 0, 0, 0);
  addWallPlane(world, floorMaterial, [0, 0, trayHalfDepth], 0, Math.PI, 0);

  const body = new CANNON.Body({
    mass: 1,
    material: dieMaterial,
    linearDamping: 0.14,
    angularDamping: 0.18,
  });
  body.addShape(createCannonShape(spec));

  // Toss from top-right of the felt table toward the center-left
  const startX = trayHalfWidth * (0.52 + rng() * 0.2);
  const startY = 2.9 + rng() * 0.9;
  const startZ = -trayHalfDepth * (0.28 + rng() * 0.32);
  body.position.set(startX, startY, startZ);
  body.quaternion.copy(randomUnitQuaternion(rng));
  body.velocity.set(
    -(5.2 + rng() * 3.8),
    -0.8 + rng() * 1.4,
    1.4 + rng() * 2.8
  );
  body.angularVelocity.set(
    (rng() - 0.5) * 24,
    (rng() - 0.5) * 24,
    (rng() - 0.5) * 24
  );
  world.addBody(body);

  const frames: DieKeyframe[] = [
    {
      position: [body.position.x, body.position.y, body.position.z],
      quaternion: [
        body.quaternion.x,
        body.quaternion.y,
        body.quaternion.z,
        body.quaternion.w,
      ],
    },
  ];

  let settledStreak = 0;
  let settled = false;

  for (let step = 0; step < maxSteps; step += 1) {
    if (step >= DAMPING_RAMP_START_STEP) {
      body.linearDamping = Math.min(0.65, body.linearDamping + 0.015);
      body.angularDamping = Math.min(0.65, body.angularDamping + 0.015);
    }
    world.step(PHYSICS_STEP_SECONDS);
    frames.push({
      position: [body.position.x, body.position.y, body.position.z],
      quaternion: [
        body.quaternion.x,
        body.quaternion.y,
        body.quaternion.z,
        body.quaternion.w,
      ],
    });
    const speed = body.velocity.length();
    const spin = body.angularVelocity.length();
    if (step >= 20 && speed < 0.08 && spin < 0.08 && body.position.y < spec.radius * 1.45) {
      settledStreak += 1;
      if (settledStreak >= 6) {
        settled = true;
        break;
      }
    } else {
      settledStreak = 0;
    }
  }

  const finalFrame = frames[frames.length - 1];
  const landedFaceIndex = findLandedFaceIndex(spec, finalFrame.quaternion);
  return {
    sides,
    frames,
    landedFaceIndex,
    settled,
    stepSeconds: PHYSICS_STEP_SECONDS,
    durationSeconds: (frames.length - 1) * PHYSICS_STEP_SECONDS,
  };
}
