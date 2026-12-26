import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import type { GaitReport } from "../../api/gait";
import { buildHologramAvatar, createRadialGlowTexture, type AvatarController, type HoloUniforms } from "./autoRig";
import type { FootFilter, GaitPose, QualityTier, StageMode, TrajLayers, TrajectoryTimeline } from "./kinematics";

export interface HoloSceneCallbacks {
  onLoaded?: (info: { triCount: number; hasEmbeddedAnim: boolean }) => void;
  onError?: (msg: string) => void;
}

export interface HoloSceneConfig {
  quality: Exclude<QualityTier, "low2d">;
  stageMode: StageMode;
  footFilter: FootFilter;
  autoOrbit: boolean;
  followCam: boolean;
  layers: TrajLayers;
  bloomStrength: number;
  wireOpacity: number;
}

function makeFloorTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 512;
  const g = c.getContext("2d")!;
  g.fillStyle = "#060c14";
  g.fillRect(0, 0, 512, 512);
  g.strokeStyle = "rgba(72, 165, 220, 0.13)";
  g.lineWidth = 1;
  for (let i = 0; i <= 512; i += 64) {
    g.beginPath();
    g.moveTo(i, 0);
    g.lineTo(i, 512);
    g.stroke();
    g.beginPath();
    g.moveTo(0, i);
    g.lineTo(512, i);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(16, 16);
  return tex;
}

function makeCurvedHudTexture(variant: 0 | 1, titleText: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 192;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, c.width, c.height);

  g.strokeStyle = "rgba(110, 232, 255, 0.55)";
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(0, 14);
  g.lineTo(1024, 14);
  g.moveTo(0, 178);
  g.lineTo(1024, 178);
  g.stroke();

  for (let x = 0; x < 1024; x += 16) {
    const tall = x % 64 === 0 ? 12 : 5;
    g.strokeStyle = x % 64 === 0 ? "rgba(180,248,255,0.78)" : "rgba(90,210,255,0.34)";
    g.beginPath();
    g.moveTo(x, 14);
    g.lineTo(x, 14 + tall);
    g.moveTo(x, 178);
    g.lineTo(x, 178 - tall);
    g.stroke();
  }

  const panels = variant === 0 ? [[40, 320], [560, 360]] : [[140, 300], [640, 280]];
  for (const [px, pw] of panels) {
    g.fillStyle = "rgba(20, 120, 185, 0.14)";
    g.fillRect(px!, 32, pw!, 128);
    g.strokeStyle = "rgba(110, 230, 255, 0.45)";
    g.strokeRect(px!, 32, pw!, 128);

    g.strokeStyle = "rgba(90, 210, 255, 0.14)";
    for (let y = 58; y < 155; y += 26) {
      g.beginPath();
      g.moveTo(px!, y);
      g.lineTo(px! + pw!, y);
      g.stroke();
    }

    g.beginPath();
    g.moveTo(px! + 8, 146);
    for (let dx = 8; dx <= pw! - 8; dx += 4) {
      const t = dx / pw!;
      const y = 112 - Math.abs(Math.sin(t * Math.PI * 5) * 28 + Math.cos(t * Math.PI * 13) * 14);
      g.lineTo(px! + dx, y);
    }
    g.lineTo(px! + pw! - 8, 146);
    g.closePath();
    g.fillStyle = "rgba(92, 225, 255, 0.24)";
    g.fill();

    g.beginPath();
    for (let dx = 8; dx <= pw! - 8; dx += 4) {
      const t = dx / pw!;
      const y = 112 - Math.abs(Math.sin(t * Math.PI * 5) * 28 + Math.cos(t * Math.PI * 13) * 14);
      if (dx === 8) g.moveTo(px! + dx, y);
      else g.lineTo(px! + dx, y);
    }
    g.strokeStyle = "#9ef4ff";
    g.lineWidth = 2;
    g.stroke();

    g.fillStyle = "rgba(180, 245, 255, 0.82)";
    g.font = "600 13px Consolas, monospace";
    g.fillText(titleText, px! + 10, 50);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

/**
 * Three.js 电影级 3D 全息人影步态回放渲染引擎：
 * - 支持 flagship（UnrealBloom 光学泛光）与 standard（低 GPU 消耗无多遍后处理）热切换；
 * - 切走工作台标签或暂停静止时自动休眠，不空耗显卡；
 * - 退出时完整释放全部显存资源。
 */
export class HoloScene {
  private container: HTMLElement;
  private hudCanvas: HTMLCanvasElement;
  private hudCtx: CanvasRenderingContext2D;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private controls: OrbitControls;
  private composer: EffectComposer;
  private bloomPass: UnrealBloomPass;
  private loader: GLTFLoader;

  private holoUniforms: HoloUniforms;
  private coneUniforms = { uTime: { value: 0 } };
  private coreLight: THREE.PointLight;
  private pedestalGroup: THREE.Group;
  private orbitUiGroup: THREE.Group;
  private orbitalRings: { obj: THREE.Object3D; speed: number }[] = [];
  private gaitOverlayGroup: THREE.Group;
  private runwayGridGroup: THREE.Group;
  private forceGroup: THREE.Group;
  private airParticles: THREE.Points;
  private particlePos: Float32Array;
  private particleVel: Float32Array;

  private avatar: AvatarController | null = null;
  private timeline: TrajectoryTimeline | null = null;
  private report: GaitReport | null = null;
  private lastPose: GaitPose | null = null;
  private cfg: HoloSceneConfig;
  private callbacks: HoloSceneCallbacks;

  private disposables: { dispose: () => void }[] = [];
  private dynamicDisposables: { dispose: () => void }[] = [];
  private resizeObs: ResizeObserver;
  private active = true;
  private disposed = false;
  private needsRender = true;
  private elapsed = 0;

  // 实时力矢量箭头对象（复用，避免每帧分配内存）
  private impArrowL: THREE.ArrowHelper;
  private impArrowR: THREE.ArrowHelper;
  private pushArrowL: THREE.ArrowHelper;
  private pushArrowR: THREE.ArrowHelper;
  private footRingL: THREE.Mesh;
  private footRingR: THREE.Mesh;

  constructor(container: HTMLElement, hudCanvas: HTMLCanvasElement, cfg: HoloSceneConfig, callbacks: HoloSceneCallbacks = {}) {
    this.container = container;
    this.hudCanvas = hudCanvas;
    this.hudCtx = hudCanvas.getContext("2d")!;
    this.cfg = { ...cfg };
    this.callbacks = callbacks;

    const w = Math.max(320, container.clientWidth);
    const h = Math.max(240, container.clientHeight);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x030811);
    this.scene.fog = new THREE.FogExp2(0x030811, 0.082);

    this.camera = new THREE.PerspectiveCamera(35, w / h, 0.05, 60);
    this.camera.position.set(0.56, 1.24, 3.85);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance", preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, cfg.quality === "flagship" ? 1.5 : 1.25));
    this.renderer.setSize(w, h);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.96;
    container.appendChild(this.renderer.domElement);

    // 监听 WebGL 上下文丢失并自动恢复
    this.renderer.domElement.addEventListener("webglcontextlost", this.onContextLost);
    this.renderer.domElement.addEventListener("webglcontextrestored", this.onContextRestored);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.target.set(0, 1.02, 0);
    this.controls.minDistance = 1.4;
    this.controls.maxDistance = 8.5;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.autoRotate = cfg.autoOrbit;
    this.controls.autoRotateSpeed = 0.42;
    this.controls.addEventListener("change", () => {
      this.needsRender = true;
    });

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), cfg.bloomStrength, 0.45, 0.58);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    this.loader = new GLTFLoader();
    this.loader.setMeshoptDecoder(MeshoptDecoder);

    this.holoUniforms = {
      uTime: { value: 0 },
      uScanOn: { value: cfg.layers.scanBeam ? 1 : 0 },
      uInnerColor: { value: new THREE.Color(0x072d4d) },
      uMidColor: { value: new THREE.Color(0x1f7db8) },
      uRimColor: { value: new THREE.Color(0x9cf2ff) },
      uAlpha: { value: 0.88 },
    };

    // 灯光
    this.scene.add(new THREE.AmbientLight(0x1b3a54, 0.95));
    this.coreLight = new THREE.PointLight(0x5eeaff, 2.8, 5.5, 1.8);
    this.coreLight.position.set(0, 0.22, 0);
    this.scene.add(this.coreLight);

    const topSpot = new THREE.SpotLight(0x38bdf8, 3.2, 12, Math.PI * 0.28, 0.7, 1.2);
    topSpot.position.set(0, 4.8, 1.2);
    this.scene.add(topSpot);

    const rim1 = new THREE.DirectionalLight(0x88d8ff, 1.3);
    rim1.position.set(-2.5, 2.8, -2.5);
    this.scene.add(rim1);

    const rim2 = new THREE.DirectionalLight(0x1d4ed8, 0.85);
    rim2.position.set(2.5, 1.8, 2.2);
    this.scene.add(rim2);

    // 暗色实验室地板
    const floorTex = makeFloorTexture();
    const floorGeo = new THREE.CircleGeometry(16, 72);
    const floorMat = new THREE.MeshStandardMaterial({ map: floorTex, color: 0x0b1624, metalness: 0.72, roughness: 0.24 });
    this.track(floorTex, floorGeo, floorMat);
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.rotation.x = -Math.PI / 2;
    this.scene.add(floorMesh);

    const wallsGeo = new THREE.CylinderGeometry(8.5, 8.5, 5.4, 24, 1, true);
    const wallsMat = new THREE.MeshStandardMaterial({ color: 0x07101b, metalness: 0.5, roughness: 0.72, side: THREE.BackSide });
    this.track(wallsGeo, wallsMat);
    const walls = new THREE.Mesh(wallsGeo, wallsMat);
    walls.position.y = 2.7;
    this.scene.add(walls);

    this.pedestalGroup = this.buildPedestal();
    this.scene.add(this.pedestalGroup);

    this.orbitUiGroup = this.buildOrbitUi();
    this.scene.add(this.orbitUiGroup);

    this.runwayGridGroup = new THREE.Group();
    this.scene.add(this.runwayGridGroup);

    this.gaitOverlayGroup = new THREE.Group();
    this.scene.add(this.gaitOverlayGroup);

    // 实时双足力矢量箭头 + 着地光环
    this.forceGroup = new THREE.Group();
    this.impArrowL = new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(), 0.4, 0xfb7185, 0.08, 0.045);
    this.impArrowR = new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(), 0.4, 0xfb7185, 0.08, 0.045);
    this.pushArrowL = new THREE.ArrowHelper(new THREE.Vector3(0, 0.2, 1).normalize(), new THREE.Vector3(), 0.35, 0x34d399, 0.07, 0.04);
    this.pushArrowR = new THREE.ArrowHelper(new THREE.Vector3(0, 0.2, 1).normalize(), new THREE.Vector3(), 0.35, 0x34d399, 0.07, 0.04);
    const ringGeo = new THREE.RingGeometry(0.08, 0.11, 28);
    const ringMatL = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.75, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
    const ringMatR = new THREE.MeshBasicMaterial({ color: 0xc084fc, transparent: true, opacity: 0.75, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
    this.track(ringGeo, ringMatL, ringMatR);
    this.footRingL = new THREE.Mesh(ringGeo, ringMatL);
    this.footRingL.rotation.x = -Math.PI / 2;
    this.footRingR = new THREE.Mesh(ringGeo, ringMatR);
    this.footRingR.rotation.x = -Math.PI / 2;
    this.forceGroup.add(this.impArrowL, this.impArrowR, this.pushArrowL, this.pushArrowR, this.footRingL, this.footRingR);
    this.scene.add(this.forceGroup);

    // 上升全息微粒
    const maxP = 280;
    this.particlePos = new Float32Array(maxP * 3);
    this.particleVel = new Float32Array(maxP);
    for (let i = 0; i < maxP; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 0.24 + Math.random() * 0.92;
      this.particlePos[i * 3] = Math.cos(a) * r;
      this.particlePos[i * 3 + 1] = 0.12 + Math.random() * 2.05;
      this.particlePos[i * 3 + 2] = Math.sin(a) * r;
      this.particleVel[i] = 0.08 + Math.random() * 0.20;
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute("position", new THREE.BufferAttribute(this.particlePos, 3));
    const pTex = createRadialGlowTexture("rgba(230,254,255,1)", "rgba(100,228,255,0.75)", "rgba(0,0,0,0)");
    const pMat = new THREE.PointsMaterial({ size: 0.03, map: pTex, transparent: true, opacity: 0.82, blending: THREE.AdditiveBlending, depthWrite: false });
    this.track(pGeo, pTex, pMat);
    this.airParticles = new THREE.Points(pGeo, pMat);
    this.scene.add(this.airParticles);

    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);
    this.resize();
    this.applyConfig(cfg);
  }

  private track(...items: { dispose: () => void }[]) {
    this.disposables.push(...items);
  }

  private onContextLost = (e: Event) => {
    e.preventDefault();
    this.active = false;
  };

  private onContextRestored = () => {
    this.active = true;
    this.needsRender = true;
  };

  private buildPedestal(): THREE.Group {
    const g = new THREE.Group();
    const metalDark = new THREE.MeshStandardMaterial({ color: 0x1a2431, metalness: 0.86, roughness: 0.28 });
    const metalTrim = new THREE.MeshStandardMaterial({ color: 0x2c3b4d, metalness: 0.90, roughness: 0.22 });
    const cyanEmit = new THREE.MeshBasicMaterial({ color: 0x8beeff, transparent: true, opacity: 0.92 });
    const outerGeo = new THREE.CylinderGeometry(0.64, 0.74, 0.085, 48);
    const upperGeo = new THREE.CylinderGeometry(0.54, 0.60, 0.032, 48);
    const lugBoxGeo = new THREE.BoxGeometry(0.20, 0.068, 0.16);
    const slitGeo = new THREE.BoxGeometry(0.022, 0.014, 0.13);
    const ledGeo = new THREE.BoxGeometry(0.075, 0.01, 0.01);
    this.track(metalDark, metalTrim, cyanEmit, outerGeo, upperGeo, lugBoxGeo, slitGeo, ledGeo);

    const outer = new THREE.Mesh(outerGeo, metalDark);
    outer.position.y = 0.042;
    g.add(outer);

    const upper = new THREE.Mesh(upperGeo, metalTrim);
    upper.position.y = 0.095;
    g.add(upper);

    for (let i = 0; i < 8; i++) {
      const lug = new THREE.Group();
      lug.rotation.y = (i / 8) * Math.PI * 2;
      const block = new THREE.Mesh(lugBoxGeo, metalTrim);
      block.position.set(0, 0.068, 0.62);
      block.rotation.x = 0.22;
      const slit = new THREE.Mesh(slitGeo, cyanEmit);
      slit.position.set(0, 0.103, 0.61);
      slit.rotation.x = 0.22;
      const led = new THREE.Mesh(ledGeo, cyanEmit);
      led.position.set(0, 0.034, 0.71);
      lug.add(block, slit, led);
      g.add(lug);
    }

    const coreTex = createRadialGlowTexture("rgba(225,252,255,0.95)", "rgba(65,205,255,0.62)", "rgba(8,50,95,0.0)");
    const coreGeo = new THREE.CircleGeometry(0.46, 64);
    const coreMat = new THREE.MeshBasicMaterial({ map: coreTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    this.track(coreTex, coreGeo, coreMat);
    const coreDisc = new THREE.Mesh(coreGeo, coreMat);
    coreDisc.rotation.x = -Math.PI / 2;
    coreDisc.position.y = 0.114;
    g.add(coreDisc);

    const floorGlowTex = createRadialGlowTexture("rgba(64,205,255,0.30)", "rgba(20,115,195,0.12)", "rgba(0,0,0,0)");
    const floorGlowGeo = new THREE.CircleGeometry(1.55, 64);
    const floorGlowMat = new THREE.MeshBasicMaterial({ map: floorGlowTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    this.track(floorGlowTex, floorGlowGeo, floorGlowMat);
    const floorGlow = new THREE.Mesh(floorGlowGeo, floorGlowMat);
    floorGlow.rotation.x = -Math.PI / 2;
    floorGlow.position.y = 0.004;
    g.add(floorGlow);

    [0.24, 0.36, 0.48, 0.55, 1.18, 1.65].forEach((r, idx) => {
      const rGeo = new THREE.RingGeometry(r, r + (idx === 2 ? 0.011 : 0.006), 72);
      const rMat = new THREE.MeshBasicMaterial({
        color: idx === 0 ? 0xb8f4ff : 0x45c8ff,
        transparent: true,
        opacity: idx === 0 ? 0.80 : idx >= 4 ? 0.22 : 0.45,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      });
      this.track(rGeo, rMat);
      const ring = new THREE.Mesh(rGeo, rMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = idx >= 4 ? 0.003 : 0.115 + idx * 0.001;
      g.add(ring);
    });

    const coneGeo = new THREE.CylinderGeometry(1.18, 0.45, 2.35, 64, 1, true);
    const coneMat = new THREE.ShaderMaterial({
      uniforms: this.coneUniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vNorm;
        varying vec3 vView;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vNorm = normalize(mat3(modelMatrix) * normal);
          vView = normalize(cameraPosition - wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        varying vec2 vUv;
        varying vec3 vNorm;
        varying vec3 vView;
        void main() {
          float edge = pow(abs(dot(normalize(vNorm), normalize(vView))), 1.45);
          float vFade = pow(1.0 - vUv.y, 2.2) * smoothstep(0.0, 0.06, vUv.y);
          float rays = 0.72 + 0.28 * sin(vUv.x * 78.0 + uTime * 0.35) * cos(vUv.x * 32.0 - uTime * 0.25);
          float a = edge * vFade * rays * 0.11;
          gl_FragColor = vec4(vec3(0.24, 0.78, 1.0), a);
        }
      `,
    });
    this.track(coneGeo, coneMat);
    const cone = new THREE.Mesh(coneGeo, coneMat);
    cone.position.y = 1.28;
    g.add(cone);

    return g;
  }

  private buildOrbitUi(): THREE.Group {
    const g = new THREE.Group();
    const addRing = (y: number, radius: number, speed: number, opacity: number, dashed: boolean) => {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 112; i++) {
        const a = (i / 112) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius));
      }
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = dashed
        ? new THREE.LineDashedMaterial({ color: 0x7ae8ff, dashSize: 0.08, gapSize: 0.05, transparent: true, opacity })
        : new THREE.LineBasicMaterial({ color: 0x7ae8ff, transparent: true, opacity, blending: THREE.AdditiveBlending });
      this.track(geo, mat);
      const line = new THREE.Line(geo, mat);
      if (dashed) line.computeLineDistances();
      line.position.y = y;
      g.add(line);
      this.orbitalRings.push({ obj: line, speed });
    };

    addRing(1.44, 0.68, 0.22, 0.60, false);
    addRing(1.42, 0.74, -0.15, 0.32, true);
    addRing(1.06, 0.88, -0.18, 0.56, false);
    addRing(1.02, 0.96, 0.14, 0.34, true);
    addRing(0.38, 0.50, 0.28, 0.50, false);

    const tex1 = makeCurvedHudTexture(0, "GAIT_KINEMATICS // BILATERAL TELEMETRY");
    const geo1 = new THREE.CylinderGeometry(0.92, 0.92, 0.30, 72, 1, true);
    const mat1 = new THREE.MeshBasicMaterial({ map: tex1, transparent: true, opacity: 0.34, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    this.track(tex1, geo1, mat1);
    const arc1 = new THREE.Mesh(geo1, mat1);
    arc1.position.y = 1.02;
    g.add(arc1);
    this.orbitalRings.push({ obj: arc1, speed: 0.09 });

    const tex2 = makeCurvedHudTexture(1, "IMU_FORCE_SPECTRUM // REALTIME STREAM");
    const geo2 = new THREE.CylinderGeometry(0.71, 0.71, 0.20, 64, 1, true);
    const mat2 = new THREE.MeshBasicMaterial({ map: tex2, transparent: true, opacity: 0.26, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    this.track(tex2, geo2, mat2);
    const arc2 = new THREE.Mesh(geo2, mat2);
    arc2.position.y = 1.42;
    g.add(arc2);
    this.orbitalRings.push({ obj: arc2, speed: -0.12 });

    return g;
  }

  /** 根据真实单步时间线重建走廊轨迹弧、低步高警示标柱与地面热力压力垫 */
  setTimelineData(tl: TrajectoryTimeline, report?: GaitReport | null) {
    this.timeline = tl;
    this.report = report ?? null;
    this.rebuildGaitOverlays();
    this.needsRender = true;
  }

  private clearDynamicOverlays() {
    while (this.gaitOverlayGroup.children.length) this.gaitOverlayGroup.remove(this.gaitOverlayGroup.children[0]!);
    while (this.runwayGridGroup.children.length) this.runwayGridGroup.remove(this.runwayGridGroup.children[0]!);
    for (const d of this.dynamicDisposables) d.dispose();
    this.dynamicDisposables = [];
  }

  private rebuildGaitOverlays() {
    this.clearDynamicOverlays();
    const tl = this.timeline;
    if (!tl || !tl.steps.length) return;

    const maxZ = Math.max(2.5, tl.maxZ);
    // 走廊标尺线
    const gridPts: number[] = [];
    for (let z = 0; z <= maxZ; z += 0.5) {
      gridPts.push(-0.85, 0.008, z, 0.85, 0.008, z);
    }
    for (let x = -0.6; x <= 0.61; x += 0.3) {
      gridPts.push(x, 0.008, 0, x, 0.008, maxZ);
    }
    const gGeo = new THREE.BufferGeometry();
    gGeo.setAttribute("position", new THREE.Float32BufferAttribute(gridPts, 3));
    const gMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.24 });
    this.dynamicDisposables.push(gGeo, gMat);
    this.runwayGridGroup.add(new THREE.LineSegments(gGeo, gMat));

    const heatTexWarn = createRadialGlowTexture("rgba(239,68,68,0.85)", "rgba(245,158,11,0.45)", "rgba(34,197,94,0)");
    const heatTexNorm = createRadialGlowTexture("rgba(56,189,248,0.75)", "rgba(34,197,94,0.38)", "rgba(34,197,94,0)");
    const padGeo = new THREE.PlaneGeometry(0.18, 0.30);
    const pinGeo = new THREE.SphereGeometry(0.024, 12, 12);
    const pinMatWarn = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
    const pinMatL = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    const pinMatR = new THREE.MeshBasicMaterial({ color: 0xc084fc });
    this.dynamicDisposables.push(heatTexWarn, heatTexNorm, padGeo, pinGeo, pinMatWarn, pinMatL, pinMatR);

    for (const s of tl.steps) {
      if (this.cfg.footFilter !== "both" && String(s.foot) !== this.cfg.footFilter) continue;
      const isL = s.foot === 0;
      const color = isL ? 0x38bdf8 : 0xc084fc;
      const peakY = Math.min(0.28, Math.max(0.02, (s.heightCm / 100) * 1.9));

      // 1) 空间摆动抛物线
      if (this.cfg.layers.gaitArc) {
        const pts: THREE.Vector3[] = [];
        for (let k = 0; k <= 14; k++) {
          const u = k / 14;
          const ease = u * u * (3 - 2 * u);
          pts.push(new THREE.Vector3(s.prevX + (s.x - s.prevX) * ease, 0.12 + Math.sin(u * Math.PI) * peakY, s.prevZ + (s.z - s.prevZ) * ease));
        }
        const arcGeo = new THREE.BufferGeometry().setFromPoints(pts);
        const arcMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.78, blending: THREE.AdditiveBlending });
        this.dynamicDisposables.push(arcGeo, arcMat);
        this.gaitOverlayGroup.add(new THREE.Line(arcGeo, arcMat));
      }

      // 2) 步高垂直标尺与低步高警示点
      if (this.cfg.layers.heightPin) {
        const low = s.heightCm < 3.0;
        const px = (s.prevX + s.x) * 0.5;
        const pz = (s.prevZ + s.z) * 0.5;
        const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(px, 0.12, pz), new THREE.Vector3(px, 0.12 + peakY, pz)]);
        const lineMat = new THREE.LineBasicMaterial({ color: low ? 0xf59e0b : color, transparent: true, opacity: low ? 0.92 : 0.45 });
        this.dynamicDisposables.push(lineGeo, lineMat);
        this.gaitOverlayGroup.add(new THREE.Line(lineGeo, lineMat));
        const pin = new THREE.Mesh(pinGeo, low ? pinMatWarn : isL ? pinMatL : pinMatR);
        pin.position.set(px, 0.12 + peakY, pz);
        this.gaitOverlayGroup.add(pin);
      }

      // 3) 地面足底着地热力压力垫
      if (this.cfg.layers.heatmap) {
        const pMat = new THREE.MeshBasicMaterial({
          map: s.impactN > 1150 ? heatTexWarn : heatTexNorm,
          transparent: true,
          opacity: 0.78,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        this.dynamicDisposables.push(pMat);
        const pad = new THREE.Mesh(padGeo, pMat);
        pad.rotation.x = -Math.PI / 2;
        pad.rotation.z = -(s.angleDeg * Math.PI) / 180;
        pad.position.set(s.x, 0.118, s.z);
        this.gaitOverlayGroup.add(pad);
      }
    }
  }

  /** 加载默认或用户自定义拖入的 .glb 模型并套用三层全息材质 */
  loadModel(url: string) {
    this.loader.load(
      url,
      (gltf) => {
        if (this.disposed) return;
        if (this.avatar) {
          this.scene.remove(this.avatar.root);
          this.avatar.dispose();
          this.avatar = null;
        }
        this.avatar = buildHologramAvatar(gltf, this.holoUniforms, {
          fresnel: this.cfg.layers.fresnel,
          wire: this.cfg.layers.wire,
          nodes: this.cfg.layers.nodes,
          wireOpacity: this.cfg.wireOpacity,
          pedestalTopY: 0.115,
        });
        this.scene.add(this.avatar.root);
        this.needsRender = true;
        this.callbacks.onLoaded?.({ triCount: this.avatar.triCount, hasEmbeddedAnim: this.avatar.hasEmbeddedAnim });
      },
      undefined,
      (err) => {
        if (!this.disposed) this.callbacks.onError?.(err instanceof Error ? err.message : String(err));
      },
    );
  }

  applyConfig(next: HoloSceneConfig) {
    const needOverlayRebuild =
      next.footFilter !== this.cfg.footFilter ||
      next.layers.gaitArc !== this.cfg.layers.gaitArc ||
      next.layers.heightPin !== this.cfg.layers.heightPin ||
      next.layers.heatmap !== this.cfg.layers.heatmap;

    this.cfg = { ...next, layers: { ...next.layers } };

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, next.quality === "flagship" ? 1.5 : 1.25));
    this.bloomPass.strength = next.bloomStrength;
    this.controls.autoRotate = next.autoOrbit;
    this.holoUniforms.uScanOn.value = next.layers.scanBeam ? 1 : 0;
    this.pedestalGroup.visible = next.layers.pedestal;
    this.orbitUiGroup.visible = next.layers.orbitUi;
    this.airParticles.visible = next.layers.particles;
    this.runwayGridGroup.visible = next.stageMode === "runway";
    this.gaitOverlayGroup.visible = next.stageMode === "runway";
    this.forceGroup.visible = next.layers.forceVec && next.stageMode !== "scan";

    // 标准档减少一半粒子以节省顶点着色负载
    const drawCount = next.quality === "flagship" ? 280 : 140;
    this.airParticles.geometry.setDrawRange(0, drawCount);

    this.avatar?.setLayers({
      fresnel: next.layers.fresnel,
      wire: next.layers.wire,
      nodes: next.layers.nodes,
      wireOpacity: next.wireOpacity,
    });

    if (needOverlayRebuild) this.rebuildGaitOverlays();
    this.needsRender = true;
  }

  setCameraPreset(preset: "hero" | "front" | "side" | "top") {
    const z = this.lastPose?.bodyZ ?? 0;
    if (preset === "hero") {
      this.camera.position.set(0.56, 1.24, z + 3.85);
      this.controls.target.set(0, 1.02, z);
    } else if (preset === "front") {
      this.camera.position.set(0, 1.24, z + 3.85);
      this.controls.target.set(0, 1.02, z);
    } else if (preset === "side") {
      this.camera.position.set(3.85, 1.20, z + 0.12);
      this.controls.target.set(0, 1.02, z);
    } else {
      this.camera.position.set(0.01, 4.4, z + 0.05);
      this.controls.target.set(0, 0.12, z);
    }
    this.controls.update();
    this.needsRender = true;
  }

  setActive(active: boolean) {
    this.active = active;
    if (active) this.needsRender = true;
  }

  /** 按需推进一帧：当暂停且未自动环绕且无状态变更时跳过 WebGL 重绘，实现 0% 静置 GPU 占用 */
  stepFrame(pose: GaitPose, dt: number, isAnimating: boolean) {
    if (this.disposed || !this.active) return;
    const shouldAnimate = isAnimating || this.cfg.autoOrbit || this.cfg.layers.scanBeam || this.cfg.layers.orbitUi || this.cfg.layers.particles;
    if (!shouldAnimate && !this.needsRender && this.lastPose === pose) return;

    this.elapsed += dt;
    this.lastPose = pose;
    this.holoUniforms.uTime.value = this.elapsed;
    this.coneUniforms.uTime.value = this.elapsed;

    // 同步底座、轨道环、光源和粒子到当前人体中心 Z（走廊行进时全息光柱平滑跟随）
    const bz = pose.bodyZ;
    this.pedestalGroup.position.z = bz;
    this.orbitUiGroup.position.z = bz;
    this.airParticles.position.z = bz;
    this.coreLight.position.z = bz;
    this.coreLight.intensity = 2.6 + Math.sin(this.elapsed * 2.4) * 0.32;

    if (this.cfg.stageMode === "runway" && this.cfg.followCam) {
      const deltaZ = bz - this.controls.target.z;
      this.controls.target.z += deltaZ * 0.12;
      this.camera.position.z += deltaZ * 0.12;
    } else if (this.cfg.stageMode !== "runway" && Math.abs(this.controls.target.z) > 0.01) {
      const back = -this.controls.target.z * 0.15;
      this.controls.target.z += back;
      this.camera.position.z += back;
    }

    this.avatar?.applyPose(pose, isAnimating ? dt : 0);

    // 更新实时 3D 力学矢量箭头 & 双足地面光环
    if (this.cfg.layers.forceVec && this.cfg.stageMode !== "scan") {
      const updateFootVec = (
        fp: GaitPose["left"],
        show: boolean,
        imp: THREE.ArrowHelper,
        push: THREE.ArrowHelper,
        ring: THREE.Mesh,
      ) => {
        ring.visible = show;
        ring.position.set(fp.x, 0.118, fp.z);
        const onGround = show && fp.phase === "stance";
        imp.visible = onGround;
        push.visible = onGround;
        if (onGround) {
          imp.position.set(fp.x, 0.12, fp.z - 0.05);
          imp.setLength(Math.min(0.62, Math.max(0.18, (fp.step.impactN / 1300) * 0.55)), 0.08, 0.04);
          push.position.set(fp.x, 0.13, fp.z + 0.07);
          push.setLength(Math.min(0.48, Math.max(0.14, (fp.step.pushN / 170) * 0.44)), 0.07, 0.036);
        }
      };
      updateFootVec(pose.left, this.cfg.footFilter !== "1", this.impArrowL, this.pushArrowL, this.footRingL);
      updateFootVec(pose.right, this.cfg.footFilter !== "0", this.impArrowR, this.pushArrowR, this.footRingR);
    }

    if (this.cfg.layers.orbitUi) {
      for (const r of this.orbitalRings) r.obj.rotation.y += dt * r.speed;
    }

    if (this.cfg.layers.particles) {
      const count = this.cfg.quality === "flagship" ? 280 : 140;
      for (let i = 0; i < count; i++) {
        this.particlePos[i * 3 + 1] += this.particleVel[i]! * dt;
        if (this.particlePos[i * 3 + 1]! > 2.2) this.particlePos[i * 3 + 1] = 0.12;
      }
      this.airParticles.geometry.attributes.position!.needsUpdate = true;
    }

    this.controls.update();
    if (this.cfg.quality === "flagship") this.composer.render();
    else this.renderer.render(this.scene, this.camera);

    this.drawCallouts(pose);
    this.needsRender = false;
  }

  private drawCallouts(pose: GaitPose) {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.hudCtx.clearRect(0, 0, w, h);
    if (!this.cfg.layers.callouts || !this.avatar || !this.timeline) return;

    const tl = this.timeline;
    const score = this.report?.gaitAnalysisResponse?.score;
    const anchors = this.avatar.getAnchors();
    const cards = [
      {
        p: anchors.shL,
        side: -1,
        dx: -150,
        dy: -42,
        title: "GAIT SCORE",
        val: score != null ? `${score} 分` : `${tl.steps.length} 步`,
        kind: "ring" as const,
        pct: score != null ? score / 100 : 0.85,
      },
      {
        p: anchors.shR,
        side: 1,
        dx: 150,
        dy: -44,
        title: "CADENCE",
        val: `${tl.cadenceSpm} 步/分`,
        kind: "bars" as const,
        pct: 0.78,
      },
      {
        p: anchors.hipL,
        side: -1,
        dx: -172,
        dy: 10,
        title: "SYMMETRY",
        val: `${tl.symmetryPct.toFixed(1)}%`,
        kind: "ring" as const,
        pct: tl.symmetryPct / 100,
      },
      {
        p: anchors.knR,
        side: 1,
        dx: 168,
        dy: 14,
        title: "CLEARANCE",
        val: `${pose.activeStep.heightCm.toFixed(1)} cm`,
        kind: "wave" as const,
        pct: 0.7,
        warn: pose.activeStep.heightCm < 3.0,
      },
      {
        p: anchors.ankL,
        side: -1,
        dx: -158,
        dy: 48,
        title: "PROPULSION",
        val: `${pose.left.step.pushN} / ${pose.right.step.pushN} N`,
        kind: "bars" as const,
        pct: 0.68,
      },
      {
        p: anchors.ankR,
        side: 1,
        dx: 158,
        dy: 48,
        title: "IMPACT FORCE",
        val: `${pose.activeStep.impactN} N`,
        kind: "wave" as const,
        pct: 0.82,
        warn: pose.activeStep.impactN > 1180,
      },
    ];

    const ctx = this.hudCtx;
    ctx.save();
    for (const c of cards) {
      const v = c.p.clone().project(this.camera);
      if (v.z > 1) continue;
      const sx = (v.x * 0.5 + 0.5) * w;
      const sy = (0.5 - v.y * 0.5) * h;

      const cw = 132;
      const ch = 44;
      const elbowX = sx + c.side * 42;
      const elbowY = sy + c.dy * 0.65;
      const bx = Math.max(14, Math.min(w - cw - 14, sx + c.dx - (c.side < 0 ? cw : 0)));
      const by = Math.max(66, Math.min(h - ch - 72, sy + c.dy - ch * 0.5));
      const ax = c.side < 0 ? bx + cw : bx;
      const ay = by + ch * 0.5;
      const stroke = c.warn ? "#fbbf24" : "#7ceeff";

      ctx.beginPath();
      ctx.arc(sx, sy, 2.6, 0, Math.PI * 2);
      ctx.fillStyle = "#e8fdff";
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(elbowX, elbowY);
      ctx.lineTo(ax, ay);
      ctx.strokeStyle = c.warn ? "rgba(251,191,36,0.72)" : "rgba(126,232,255,0.58)";
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = "rgba(8, 34, 58, 0.38)";
      ctx.strokeStyle = c.warn ? "rgba(251,191,36,0.65)" : "rgba(118,232,255,0.46)";
      ctx.beginPath();
      ctx.roundRect(bx, by, cw, ch, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = stroke;
      ctx.fillRect(bx + 6, by, 26, 1.5);

      ctx.fillStyle = "rgba(155, 228, 255, 0.84)";
      ctx.font = '600 9px Consolas, "Segoe UI", sans-serif';
      ctx.fillText(c.title, bx + 8, by + 13);

      ctx.fillStyle = c.warn ? "#fde68a" : "#ebfcff";
      ctx.font = '700 11.5px "Segoe UI", sans-serif';
      ctx.fillText(c.val, bx + 8, by + 30);

      if (c.kind === "ring") {
        const rx = bx + cw - 19;
        const ry = by + 23;
        const rr = 11;
        ctx.beginPath();
        ctx.arc(rx, ry, rr, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(110, 230, 255, 0.22)";
        ctx.lineWidth = 2.2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(rx, ry, rr, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0, Math.min(1, c.pct)));
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2.2;
        ctx.stroke();
      } else if (c.kind === "wave") {
        ctx.beginPath();
        for (let x = 0; x <= 38; x += 2) {
          const wy = by + 34 - Math.abs(Math.sin(x * 0.22 + this.elapsed * 3.2)) * 15;
          if (x === 0) ctx.moveTo(bx + cw - 44 + x, wy);
          else ctx.lineTo(bx + cw - 44 + x, wy);
        }
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.3;
        ctx.stroke();
      } else {
        for (let i = 0; i < 5; i++) {
          const bh = 5 + ((Math.sin(this.elapsed * 2.4 + i * 1.2) + 1) * 0.5) * 15;
          ctx.fillStyle = i % 2 === 0 ? "rgba(124,238,255,0.85)" : "rgba(56,189,248,0.52)";
          ctx.fillRect(bx + cw - 40 + i * 6.5, by + 36 - bh, 3.8, bh);
        }
      }
    }
    ctx.restore();
  }

  capturePng(): string {
    if (this.cfg.quality === "flagship") this.composer.render();
    else this.renderer.render(this.scene, this.camera);
    const out = document.createElement("canvas");
    out.width = this.renderer.domElement.width;
    out.height = this.renderer.domElement.height;
    const g = out.getContext("2d")!;
    g.drawImage(this.renderer.domElement, 0, 0);
    g.drawImage(this.hudCanvas, 0, 0, out.width, out.height);
    return out.toDataURL("image/png");
  }

  resize() {
    if (this.disposed) return;
    const w = Math.max(320, this.container.clientWidth);
    const h = Math.max(240, this.container.clientHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, this.cfg.quality === "flagship" ? 1.5 : 1.25);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.hudCanvas.width = Math.round(w * dpr);
    this.hudCanvas.height = Math.round(h * dpr);
    this.hudCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.needsRender = true;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.resizeObs.disconnect();
    this.controls.dispose();
    this.renderer.domElement.removeEventListener("webglcontextlost", this.onContextLost);
    this.renderer.domElement.removeEventListener("webglcontextrestored", this.onContextRestored);
    this.clearDynamicOverlays();
    this.avatar?.dispose();
    for (const d of this.disposables) d.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
