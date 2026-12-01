import * as THREE from "three";
import {
  buildMappedFaceLabels,
  getPolyhedronSpec,
  preSimulateDieRoll,
  shouldUnderlineFaceLabel,
  type DieRollSimulation,
  type PolyhedronSpec,
  type StandardDieSides,
  type Vec3Tuple,
} from "./dicePhysics";

export type DieStyleTheme = {
  readonly bodyColor: string;
  readonly edgeColor: string;
  readonly textColor: string;
};

export const DEFAULT_DIE_THEMES: Record<StandardDieSides, DieStyleTheme> = {
  4: { bodyColor: "#1f6f4a", edgeColor: "#d6b24c", textColor: "#fdf3cf" },
  6: { bodyColor: "#f4ecd8", edgeColor: "#b89643", textColor: "#1d140c" },
  8: { bodyColor: "#234c82", edgeColor: "#d6b24c", textColor: "#fdf3cf" },
  10: { bodyColor: "#5b2c6f", edgeColor: "#d6b24c", textColor: "#fdf3cf" },
  12: { bodyColor: "#8b1e24", edgeColor: "#e2be5a", textColor: "#fdf3cf" },
  20: { bodyColor: "#231d17", edgeColor: "#e6c35c", textColor: "#f8e296" },
};

export type DieRollVisualRequest = {
  readonly sides: StandardDieSides;
  readonly faces: readonly string[];
  readonly targetFaceIndex: number;
  readonly theme?: Partial<DieStyleTheme>;
};

const HOLD_AFTER_LAND_MS = 2200;
const FADE_OUT_MS = 450;
const TEXTURE_SIZE = 256;

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function projectFaceVerticesToUv(
  vertices: readonly Vec3Tuple[],
  face: readonly number[],
  normal: Vec3Tuple
): Array<[number, number]> {
  const n = new THREE.Vector3(normal[0], normal[1], normal[2]).normalize();
  const center = new THREE.Vector3();
  const pts = face.map((idx) => {
    const v = vertices[idx];
    const vec = new THREE.Vector3(v[0], v[1], v[2]);
    center.add(vec);
    return vec;
  });
  center.multiplyScalar(1 / pts.length);

  // Align face +V toward the first vertex (so triangles/kites/pentagons sit upright).
  const firstDir = pts[0].clone().sub(center);
  firstDir.addScaledVector(n, -firstDir.dot(n));
  const vAxis =
    firstDir.lengthSq() > 1e-6
      ? firstDir.normalize()
      : new THREE.Vector3(0, 1, 0);
  const uAxis = new THREE.Vector3().crossVectors(vAxis, n).normalize();

  let maxExtent = 0;
  const localCoords = pts.map((p) => {
    const rel = p.clone().sub(center);
    const u = rel.dot(uAxis);
    const v = rel.dot(vAxis);
    maxExtent = Math.max(maxExtent, Math.abs(u), Math.abs(v));
    return [u, v] as [number, number];
  });

  const scale = maxExtent > 1e-6 ? 0.44 / maxExtent : 0.44;
  return localCoords.map(([u, v]) => [0.5 + u * scale, 0.5 + v * scale]);
}

function createPolygonFaceTexture(
  label: string,
  uvPolygon: ReadonlyArray<[number, number]>,
  theme: DieStyleTheme,
  underline: boolean
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = TEXTURE_SIZE;
  canvas.height = TEXTURE_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return new THREE.CanvasTexture(canvas);
  }

  const grad = ctx.createRadialGradient(
    TEXTURE_SIZE * 0.42,
    TEXTURE_SIZE * 0.38,
    TEXTURE_SIZE * 0.08,
    TEXTURE_SIZE * 0.5,
    TEXTURE_SIZE * 0.5,
    TEXTURE_SIZE * 0.62
  );
  grad.addColorStop(0, theme.bodyColor);
  grad.addColorStop(1, shadeHex(theme.bodyColor, -22));
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, TEXTURE_SIZE, TEXTURE_SIZE);

  // Subtle polygon border inset along the actual face edges
  if (uvPolygon.length >= 3) {
    ctx.save();
    ctx.beginPath();
    uvPolygon.forEach(([u, v], idx) => {
      const px = u * TEXTURE_SIZE;
      const py = (1 - v) * TEXTURE_SIZE;
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.strokeStyle = theme.edgeColor;
    ctx.lineWidth = 6;
    ctx.globalAlpha = 0.7;
    ctx.stroke();
    ctx.restore();
  }

  const text = String(label ?? "").trim();
  const baseFontSize =
    text.length <= 1
      ? 86
      : text.length === 2
        ? 70
        : text.length <= 4
          ? 48
          : text.length <= 7
            ? 36
            : 28;
  let maxWidth = TEXTURE_SIZE * 0.68;
  if (uvPolygon.length >= 3) {
    let minU = Number.POSITIVE_INFINITY;
    let maxU = Number.NEGATIVE_INFINITY;
    for (const [u] of uvPolygon) {
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
    }
    const span = (maxU - minU) * TEXTURE_SIZE;
    if (Number.isFinite(span) && span > 0) {
      maxWidth = Math.max(48, Math.round(span * 0.68));
    }
  }
  ctx.fillStyle = theme.textColor;
  ctx.font = `700 ${baseFontSize}px "Trebuchet MS", "Segoe UI", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, TEXTURE_SIZE / 2, TEXTURE_SIZE / 2 + 2, maxWidth);

  if (underline) {
    ctx.fillRect(
      TEXTURE_SIZE / 2 - 20,
      TEXTURE_SIZE / 2 + baseFontSize * 0.44,
      40,
      6
    );
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

function createD4FaceTexture(
  cornerLabels: readonly [string, string, string],
  uvPolygon: ReadonlyArray<[number, number]>,
  theme: DieStyleTheme
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = TEXTURE_SIZE;
  canvas.height = TEXTURE_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return new THREE.CanvasTexture(canvas);
  }

  ctx.fillStyle = theme.bodyColor;
  ctx.fillRect(0, 0, TEXTURE_SIZE, TEXTURE_SIZE);

  const pts = uvPolygon.map(([u, v]) => [u * TEXTURE_SIZE, (1 - v) * TEXTURE_SIZE]);
  if (pts.length === 3) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    ctx.lineTo(pts[1][0], pts[1][1]);
    ctx.lineTo(pts[2][0], pts[2][1]);
    ctx.closePath();
    ctx.strokeStyle = theme.edgeColor;
    ctx.lineWidth = 6;
    ctx.globalAlpha = 0.75;
    ctx.stroke();
    ctx.restore();

    const cx = (pts[0][0] + pts[1][0] + pts[2][0]) / 3;
    const cy = (pts[0][1] + pts[1][1] + pts[2][1]) / 3;

    ctx.fillStyle = theme.textColor;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const cornerMaxWidth = Math.round(TEXTURE_SIZE * 0.34);

    for (let i = 0; i < 3; i += 1) {
      const vx = pts[i][0];
      const vy = pts[i][1];
      // Place each label partway from centroid toward its apex vertex
      const lx = cx + (vx - cx) * 0.56;
      const ly = cy + (vy - cy) * 0.56;
      // Rotate so the text upright vector points toward the corner vertex
      const angle = Math.atan2(vy - cy, vx - cx) + Math.PI / 2;
      const cornerText = String(cornerLabels[i] ?? "").trim();
      const cornerFontSize =
        cornerText.length <= 2 ? 44 : cornerText.length <= 5 ? 32 : 24;
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(angle);
      ctx.font = `700 ${cornerFontSize}px "Trebuchet MS", "Segoe UI", sans-serif`;
      ctx.fillText(cornerText, 0, 0, cornerMaxWidth);
      ctx.restore();
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

function shadeHex(hex: string, delta: number): string {
  const clean = hex.replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return hex;
  const r = Math.max(0, Math.min(255, Number.parseInt(clean.slice(0, 2), 16) + delta));
  const g = Math.max(0, Math.min(255, Number.parseInt(clean.slice(2, 4), 16) + delta));
  const b = Math.max(0, Math.min(255, Number.parseInt(clean.slice(4, 6), 16) + delta));
  return `rgb(${r}, ${g}, ${b})`;
}

function buildDieMesh(
  spec: PolyhedronSpec,
  mappedLabels: readonly string[],
  theme: DieStyleTheme
): {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  materials: THREE.MeshStandardMaterial[];
  textures: THREE.CanvasTexture[];
} {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const materials: THREE.MeshStandardMaterial[] = [];
  const textures: THREE.CanvasTexture[] = [];
  const geometry = new THREE.BufferGeometry();

  let vertexOffset = 0;

  for (let fIdx = 0; fIdx < spec.faces.length; fIdx += 1) {
    const face = spec.faces[fIdx];
    const normal = spec.faceNormals[fIdx];
    const uvPolygon = projectFaceVerticesToUv(spec.vertices, face, normal);
    const triCount = face.length - 2;
    const vertCount = triCount * 3;

    for (let t = 0; t < triCount; t += 1) {
      const triIndices = [0, t + 1, t + 2];
      for (const localIdx of triIndices) {
        const v = spec.vertices[face[localIdx]];
        positions.push(v[0], v[1], v[2]);
        normals.push(normal[0], normal[1], normal[2]);
        uvs.push(uvPolygon[localIdx][0], uvPolygon[localIdx][1]);
      }
    }

    geometry.addGroup(vertexOffset, vertCount, fIdx);
    vertexOffset += vertCount;

    const faceLabel = mappedLabels[fIdx] ?? "";
    const texture = spec.readsTopVertex
      ? createD4FaceTexture(
          [
            mappedLabels[face[0]] ?? "",
            mappedLabels[face[1]] ?? "",
            mappedLabels[face[2]] ?? "",
          ],
          uvPolygon,
          theme
        )
      : createPolygonFaceTexture(
          faceLabel,
          uvPolygon,
          theme,
          shouldUnderlineFaceLabel(spec.sides, faceLabel)
        );

    textures.push(texture);
    materials.push(
      new THREE.MeshStandardMaterial({
        map: texture,
        roughness: 0.34,
        metalness: 0.14,
        transparent: true,
        opacity: 1,
      })
    );
  }

  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));

  const mesh = new THREE.Mesh(geometry, materials);
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  return { mesh, geometry, materials, textures };
}

type ActiveDiePlayback = {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  materials: THREE.MeshStandardMaterial[];
  textures: THREE.CanvasTexture[];
  simulation: DieRollSimulation;
  startTimeMs: number;
  landedNotified: boolean;
  onLanded?: () => void;
};

export class DiceSceneController {
  private readonly container: HTMLElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private shadowPlane: THREE.Mesh | null = null;
  private activeDie: ActiveDiePlayback | null = null;
  private rafId: number | null = null;
  private webglFailed = false;

  constructor(container: HTMLElement) {
    this.container = container;
  }

  private ensureInitialized(): boolean {
    if (this.webglFailed) return false;
    if (this.renderer && this.scene && this.camera) return true;

    try {
      const renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: true,
        powerPreference: "high-performance",
      });
      renderer.setClearColor(0x000000, 0);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.domElement.className = "dice-canvas";
      renderer.domElement.setAttribute("aria-hidden", "true");

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(34, 16 / 9, 0.5, 60);
      camera.position.set(0, 14.5, 6.2);
      camera.lookAt(0, 0.2, 0);

      const ambient = new THREE.AmbientLight(0xfff6e5, 0.85);
      scene.add(ambient);

      const keyLight = new THREE.DirectionalLight(0xfff5de, 1.35);
      keyLight.position.set(5.5, 16, 6.5);
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.width = 512;
      keyLight.shadow.mapSize.height = 512;
      keyLight.shadow.camera.near = 2;
      keyLight.shadow.camera.far = 30;
      keyLight.shadow.camera.left = -8;
      keyLight.shadow.camera.right = 8;
      keyLight.shadow.camera.top = 6;
      keyLight.shadow.camera.bottom = -6;
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight(0xaad4ff, 0.45);
      rimLight.position.set(-7, 9, -6);
      scene.add(rimLight);

      const shadowPlane = new THREE.Mesh(
        new THREE.PlaneGeometry(24, 16),
        new THREE.ShadowMaterial({ opacity: 0.34 })
      );
      shadowPlane.rotation.x = -Math.PI / 2;
      shadowPlane.position.y = 0;
      shadowPlane.receiveShadow = true;
      scene.add(shadowPlane);

      this.container.appendChild(renderer.domElement);
      this.renderer = renderer;
      this.scene = scene;
      this.camera = camera;
      this.shadowPlane = shadowPlane;
      this.resize();
      return true;
    } catch {
      this.webglFailed = true;
      return false;
    }
  }

  public resize(): void {
    if (!this.renderer || !this.camera) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  public roll(
    request: DieRollVisualRequest,
    callbacks: { onLanded?: () => void } = {}
  ): void {
    if (prefersReducedMotion() || !this.ensureInitialized()) {
      callbacks.onLanded?.();
      return;
    }

    this.resize();
    this.clearActiveDie();

    const spec = getPolyhedronSpec(request.sides);
    const aspect = Math.max(
      0.8,
      Math.min(2.4, this.container.clientWidth / Math.max(1, this.container.clientHeight))
    );
    const trayHalfDepth = 3.0;
    const trayHalfWidth = Math.min(6.4, Math.max(3.2, trayHalfDepth * aspect * 0.92));

    const simulation = preSimulateDieRoll(request.sides, {
      trayHalfWidth,
      trayHalfDepth,
    });
    const mappedLabels = buildMappedFaceLabels(
      request.faces,
      request.targetFaceIndex,
      simulation.landedFaceIndex
    );
    const baseTheme = DEFAULT_DIE_THEMES[request.sides];
    const theme: DieStyleTheme = {
      bodyColor: request.theme?.bodyColor || baseTheme.bodyColor,
      edgeColor: request.theme?.edgeColor || baseTheme.edgeColor,
      textColor: request.theme?.textColor || baseTheme.textColor,
    };

    const built = buildDieMesh(spec, mappedLabels, theme);
    const first = simulation.frames[0];
    built.mesh.position.set(first.position[0], first.position[1], first.position[2]);
    built.mesh.quaternion.set(
      first.quaternion[0],
      first.quaternion[1],
      first.quaternion[2],
      first.quaternion[3]
    );
    this.scene?.add(built.mesh);
    if (this.shadowPlane) this.shadowPlane.visible = true;

    this.activeDie = {
      ...built,
      simulation,
      startTimeMs: performance.now(),
      landedNotified: false,
      onLanded: callbacks.onLanded,
    };

    this.startLoop();
  }

  private clearActiveDie(): void {
    if (!this.activeDie) return;
    this.scene?.remove(this.activeDie.mesh);
    this.activeDie.geometry.dispose();
    for (const mat of this.activeDie.materials) mat.dispose();
    for (const tex of this.activeDie.textures) tex.dispose();
    this.activeDie = null;
    if (this.shadowPlane) {
      this.shadowPlane.visible = false;
      if (this.shadowPlane.material instanceof THREE.ShadowMaterial) {
        this.shadowPlane.material.opacity = 0.34;
      }
    }
  }

  private startLoop(): void {
    if (this.rafId != null) return;
    const tick = (now: number) => {
      this.rafId = null;
      if (!this.activeDie || !this.renderer || !this.scene || !this.camera) {
        return;
      }

      const die = this.activeDie;
      const elapsedMs = Math.max(0, now - die.startTimeMs);
      const rollDurationMs = die.simulation.durationSeconds * 1000;
      const frames = die.simulation.frames;

      if (elapsedMs < rollDurationMs && frames.length > 1) {
        const floatIndex = elapsedMs / (die.simulation.stepSeconds * 1000);
        const i0 = Math.min(frames.length - 1, Math.floor(floatIndex));
        const i1 = Math.min(frames.length - 1, i0 + 1);
        const alpha = floatIndex - i0;
        const f0 = frames[i0];
        const f1 = frames[i1];

        die.mesh.position.set(
          f0.position[0] + (f1.position[0] - f0.position[0]) * alpha,
          f0.position[1] + (f1.position[1] - f0.position[1]) * alpha,
          f0.position[2] + (f1.position[2] - f0.position[2]) * alpha
        );
        const q0 = new THREE.Quaternion(
          f0.quaternion[0],
          f0.quaternion[1],
          f0.quaternion[2],
          f0.quaternion[3]
        );
        const q1 = new THREE.Quaternion(
          f1.quaternion[0],
          f1.quaternion[1],
          f1.quaternion[2],
          f1.quaternion[3]
        );
        q0.slerp(q1, alpha);
        die.mesh.quaternion.copy(q0);
      } else {
        const last = frames[frames.length - 1];
        die.mesh.position.set(last.position[0], last.position[1], last.position[2]);
        die.mesh.quaternion.set(
          last.quaternion[0],
          last.quaternion[1],
          last.quaternion[2],
          last.quaternion[3]
        );
        if (!die.landedNotified) {
          die.landedNotified = true;
          die.onLanded?.();
        }
        const postLandMs = elapsedMs - rollDurationMs;
        if (postLandMs >= HOLD_AFTER_LAND_MS) {
          const fadeProgress = Math.min(
            1,
            (postLandMs - HOLD_AFTER_LAND_MS) / FADE_OUT_MS
          );
          const opacity = 1 - fadeProgress;
          for (const mat of die.materials) mat.opacity = opacity;
          if (this.shadowPlane && this.shadowPlane.material instanceof THREE.ShadowMaterial) {
            this.shadowPlane.material.opacity = 0.34 * opacity;
          }
          if (fadeProgress >= 1) {
            this.clearActiveDie();
            this.renderer.render(this.scene, this.camera);
            return;
          }
        }
      }

      this.renderer.render(this.scene, this.camera);
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  public clear(): void {
    if (this.rafId != null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.clearActiveDie();
    if (this.renderer && this.scene && this.camera) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  public dispose(): void {
    if (this.rafId != null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.clearActiveDie();
    if (this.renderer) {
      this.renderer.domElement.remove();
      this.renderer.dispose();
      this.renderer = null;
    }
    this.scene = null;
    this.camera = null;
    this.shadowPlane = null;
  }
}
