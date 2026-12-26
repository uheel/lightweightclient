import * as THREE from "three";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import type { GaitPose } from "./kinematics";

export interface HoloUniforms {
  uTime: { value: number };
  uScanOn: { value: number };
  uInnerColor: { value: THREE.Color };
  uMidColor: { value: THREE.Color };
  uRimColor: { value: THREE.Color };
  uAlpha: { value: number };
  [key: string]: THREE.IUniform<unknown>;
}

export interface AvatarController {
  root: THREE.Group;
  triCount: number;
  isRigged: boolean;
  hasEmbeddedAnim: boolean;
  setLayers: (opts: { fresnel: boolean; wire: boolean; nodes: boolean; wireOpacity: number }) => void;
  applyPose: (pose: GaitPose, dt: number) => void;
  getAnchors: () => Record<"shL" | "shR" | "hipL" | "knR" | "ankL" | "ankR", THREE.Vector3>;
  dispose: () => void;
}

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

export function createRadialGlowTexture(inner: string, mid: string, outer: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const rad = g.createRadialGradient(64, 64, 2, 64, 64, 64);
  rad.addColorStop(0, inner);
  rad.addColorStop(0.35, mid);
  rad.addColorStop(1, outer);
  g.fillStyle = rad;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

/** 解剖三点雕塑明暗 + 冰蓝 Fresnel 边缘辉光着色器（原生兼容 SkinnedMesh 骨骼变形） */
export function createFresnelHoloMaterial(uniforms: HoloUniforms, isSkinned: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: true,
    side: THREE.FrontSide,
    blending: THREE.NormalBlending,
    vertexShader: `
      #include <common>
      ${isSkinned ? "#include <skinning_pars_vertex>" : ""}
      varying vec3 vWorldPos;
      varying vec3 vWorldNorm;
      void main() {
        vec3 objectNormal = vec3(normal);
        vec3 transformed = vec3(position);
        ${
          isSkinned
            ? `
          #include <skinbase_vertex>
          #include <skinnormal_vertex>
          #include <skinning_vertex>
        `
            : ""
        }
        vec4 wp = modelMatrix * vec4(transformed, 1.0);
        vWorldPos = wp.xyz;
        vWorldNorm = normalize(mat3(modelMatrix) * objectNormal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uScanOn;
      uniform vec3 uInnerColor;
      uniform vec3 uMidColor;
      uniform vec3 uRimColor;
      uniform float uAlpha;
      varying vec3 vWorldPos;
      varying vec3 vWorldNorm;
      void main() {
        vec3 N = normalize(vWorldNorm);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = pow(1.0 - ndv, 2.35);
        float key = max(0.0, dot(N, normalize(vec3(0.45, 0.72, 0.55))));
        float fill = max(0.0, dot(N, normalize(vec3(-0.6, 0.2, 0.45)))) * 0.45;
        float sculpt = clamp(0.18 + key * 0.62 + fill, 0.0, 1.0);

        float fineLines = 0.92 + 0.08 * sin(vWorldPos.y * 185.0 - uTime * 3.8);
        float scanY = 0.12 + mod(uTime * 0.36, 1.85);
        float beam = uScanOn * exp(-pow((vWorldPos.y - scanY) * 18.0, 2.0));
        float footGlow = exp(-max(0.0, vWorldPos.y - 0.11) * 4.5) * 0.28;

        vec3 baseCol = mix(uInnerColor, uMidColor, sculpt);
        vec3 col = mix(baseCol, uRimColor * 1.35, fresnel) * fineLines + vec3(0.55, 0.94, 1.0) * (beam * 0.42 + footGlow);
        float a = (0.34 + fresnel * 0.58 + beam * 0.22) * uAlpha;
        gl_FragColor = vec4(col, clamp(a, 0.0, 0.94));
      }
    `,
  });
}

function createWireHoloMaterial(opacity: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color: 0x62d8ff,
    wireframe: true,
    transparent: true,
    opacity,
    side: THREE.FrontSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
}

interface ProceduralRig {
  pelvis: THREE.Bone;
  spine: THREE.Bone;
  head: THREE.Bone;
  thighL: THREE.Bone;
  shinL: THREE.Bone;
  footL: THREE.Bone;
  thighR: THREE.Bone;
  shinR: THREE.Bone;
  footR: THREE.Bone;
  upperArmL: THREE.Bone;
  forearmL: THREE.Bone;
  upperArmR: THREE.Bone;
  forearmR: THREE.Bone;
  skeleton: THREE.Skeleton;
}

/**
 * 为标准站姿/A-Pose 静态人体网格自动绑定 13 根平滑过渡的人体骨骼：
 * 0 pelvis, 1 spine, 2 head,
 * 3 thighL, 4 shinL, 5 footL (+X 侧为人体左侧),
 * 6 thighR, 7 shinR, 8 footR (-X 侧为人体右侧),
 * 9 upperArmL, 10 forearmL, 11 upperArmR, 12 forearmR
 */
function buildProceduralRig(geo: THREE.BufferGeometry, H: number): ProceduralRig {
  const b = (name: string, x: number, y: number, z: number, parent?: THREE.Bone) => {
    const bone = new THREE.Bone();
    bone.name = name;
    bone.position.set(x, y, z);
    if (parent) parent.add(bone);
    return bone;
  };

  // 基于 athletic_male_cc0.glb 实测解剖高度百分比
  const yPel = 0.50 * H;
  const yHip = 0.475 * H;
  const yKnee = 0.275 * H;
  const yAnk = 0.056 * H;
  const ySpine = 0.62 * H;
  const yHead = 0.85 * H;
  const ySh = 0.805 * H;
  const yElb = 0.635 * H;

  const pelvis = b("pelvis", 0, yPel, 0);
  const spine = b("spine", 0, ySpine - yPel, 0, pelvis);
  const head = b("head", 0, yHead - ySpine, 0, spine);

  const thighL = b("thighL", 0.062 * H, yHip - yPel, 0, pelvis);
  const shinL = b("shinL", 0.012 * H, yKnee - yHip, 0, thighL);
  const footL = b("footL", 0.015 * H, yAnk - yKnee, 0, shinL);

  const thighR = b("thighR", -0.062 * H, yHip - yPel, 0, pelvis);
  const shinR = b("shinR", -0.012 * H, yKnee - yHip, 0, thighR);
  const footR = b("footR", -0.015 * H, yAnk - yKnee, 0, shinR);

  const upperArmL = b("upperArmL", 0.112 * H, ySh - ySpine, 0, spine);
  const forearmL = b("forearmL", 0.082 * H, yElb - ySh, 0, upperArmL);

  const upperArmR = b("upperArmR", -0.112 * H, ySh - ySpine, 0, spine);
  const forearmR = b("forearmR", -0.082 * H, yElb - ySh, 0, upperArmR);

  const bones = [pelvis, spine, head, thighL, shinL, footL, thighR, shinR, footR, upperArmL, forearmL, upperArmR, forearmR];

  // 计算每顶点的平滑 4 骨骼蒙皮权重
  const posAttr = geo.attributes.position!;
  const count = posAttr.count;
  const skinIndices = new Uint16Array(count * 4);
  const skinWeights = new Float32Array(count * 4);

  const assign = (i: number, entries: [number, number][]) => {
    const filtered = entries.filter(([, w]) => w > 1e-4).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = filtered.reduce((s, [, w]) => s + w, 0) || 1;
    for (let k = 0; k < 4; k++) {
      skinIndices[i * 4 + k] = filtered[k]?.[0] ?? 0;
      skinWeights[i * 4 + k] = (filtered[k]?.[1] ?? 0) / sum;
    }
  };

  for (let i = 0; i < count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const yn = y / H;
    const xn = x / H;
    const ax = Math.abs(xn);
    const isL = xn >= 0;

    // 1) 手臂区域判定（A-Pose：躯干侧边线以外且高度在 0.40..0.85）
    const torsoEdge = yn > 0.72 ? 0.112 : yn > 0.56 ? 0.105 + (yn - 0.56) * 0.04 : 0.132;
    if (yn >= 0.40 && yn <= 0.85 && ax > torsoEdge) {
      const armBlend = smoothstep(torsoEdge, torsoEdge + 0.032, ax);
      const foreBlend = smoothstep(0.67, 0.60, yn);
      const uBone = isL ? 9 : 11;
      const fBone = isL ? 10 : 12;
      assign(i, [
        [1, 1 - armBlend],
        [uBone, armBlend * (1 - foreBlend)],
        [fBone, armBlend * foreBlend],
      ]);
      continue;
    }

    // 2) 下肢区域（y < 0.51H）
    if (yn < 0.51) {
      const legBlend = smoothstep(0.51, 0.44, yn);
      // 大腿→小腿平滑过渡（膝盖 0.275）
      const shinBlend = smoothstep(0.31, 0.24, yn);
      // 小腿→足部平滑过渡（踝 0.056）
      const footBlend = smoothstep(0.085, 0.042, yn);
      const thB = isL ? 3 : 6;
      const shB = isL ? 4 : 7;
      const ftB = isL ? 5 : 8;
      // 中线附近平滑向骨盆过渡，防止胯部撕裂
      const sideConfidence = smoothstep(0.002, 0.024, ax);
      const effLeg = legBlend * (yn < 0.43 ? 1 : sideConfidence);
      assign(i, [
        [0, 1 - effLeg],
        [thB, effLeg * (1 - shinBlend)],
        [shB, effLeg * shinBlend * (1 - footBlend)],
        [ftB, effLeg * shinBlend * footBlend],
      ]);
      continue;
    }

    // 3) 躯干 + 头部（y >= 0.51H）
    const spineBlend = smoothstep(0.51, 0.60, yn);
    const headBlend = smoothstep(0.83, 0.88, yn);
    assign(i, [
      [0, 1 - spineBlend],
      [1, spineBlend * (1 - headBlend)],
      [2, spineBlend * headBlend],
    ]);
  }

  geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndices, 4));
  geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWeights, 4));
  pelvis.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  return { pelvis, spine, head, thighL, shinL, footL, thighR, shinR, footR, upperArmL, forearmL, upperArmR, forearmR, skeleton };
}

/**
 * 将加载的 GLTF 归一化至 1.78m、脚底对齐 y = 0.115（底座顶面），
 * 若为静态写实素模则自动注入 13 骨平滑蒙皮；统一套上三层全息材质并返回控制器。
 */
export function buildHologramAvatar(
  gltf: GLTF,
  uniforms: HoloUniforms,
  opts: { fresnel: boolean; wire: boolean; nodes: boolean; wireOpacity: number; pedestalTopY?: number },
): AvatarController {
  const topY = opts.pedestalTopY ?? 0.115;
  const root = new THREE.Group();
  const model = gltf.scene;
  const disposables: { dispose: () => void }[] = [];
  const fresnelMeshes: THREE.Object3D[] = [];
  const wireMeshes: THREE.Mesh[] = [];
  const nodeClouds: THREE.Points[] = [];

  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const targetH = 1.78;
  const scale = size.y > 0.001 ? targetH / size.y : 1;

  const origMeshes: THREE.Mesh[] = [];
  model.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) origMeshes.push(o as THREE.Mesh);
  });

  const hasNativeRig = origMeshes.some((m) => (m as THREE.SkinnedMesh).isSkinnedMesh);
  let procRig: ProceduralRig | undefined;
  let mixer: THREE.AnimationMixer | undefined;
  let triCount = 0;

  const nodeTex = createRadialGlowTexture("rgba(240,254,255,1)", "rgba(105,232,255,0.85)", "rgba(0,0,0,0)");
  disposables.push(nodeTex);

  if (!hasNativeRig && origMeshes.length === 1) {
    // 静态写实素模（如内置 athletic_male_cc0.glb）：烘焙归一化矩阵并自动绑定 13 根平滑人体骨骼！
    const srcMesh = origMeshes[0]!;
    const geo = srcMesh.geometry.clone();
    srcMesh.updateMatrixWorld(true);
    const bake = new THREE.Matrix4()
      .makeTranslation(-center.x * scale, -box.min.y * scale, -center.z * scale)
      .multiply(new THREE.Matrix4().makeScale(scale, scale, scale))
      .multiply(srcMesh.matrixWorld);
    geo.applyMatrix4(bake);
    geo.computeVertexNormals();
    disposables.push(geo);

    if (geo.index) triCount = Math.round(geo.index.count / 3);
    else if (geo.attributes.position) triCount = Math.round(geo.attributes.position.count / 3);

    procRig = buildProceduralRig(geo, targetH);

    const holoMat = createFresnelHoloMaterial(uniforms, true);
    const wireMat = createWireHoloMaterial(opts.wireOpacity);
    disposables.push(holoMat, wireMat);

    const skinned = new THREE.SkinnedMesh(geo, holoMat);
    skinned.add(procRig.pelvis);
    skinned.bind(procRig.skeleton);
    skinned.frustumCulled = false;
    skinned.visible = opts.fresnel;
    fresnelMeshes.push(skinned);

    const wireSkinned = new THREE.SkinnedMesh(geo, wireMat);
    wireSkinned.bind(procRig.skeleton, skinned.bindMatrix);
    wireSkinned.frustumCulled = false;
    wireSkinned.visible = opts.wire;
    wireMeshes.push(wireSkinned);

    // 采样拓扑星尘微光节点（挂在骨盆上随身体移动）
    const posA = geo.attributes.position!;
    const stride = Math.max(1, Math.floor(posA.count / 520));
    const pts: number[] = [];
    for (let i = 0; i < posA.count; i += stride) {
      pts.push(posA.getX(i), posA.getY(i) - procRig.pelvis.position.y, posA.getZ(i));
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    const pMat = new THREE.PointsMaterial({
      size: 0.016,
      map: nodeTex,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    disposables.push(pGeo, pMat);
    const pc = new THREE.Points(pGeo, pMat);
    pc.visible = opts.nodes;
    procRig.pelvis.add(pc);
    nodeClouds.push(pc);

    const holder = new THREE.Group();
    holder.position.y = topY;
    holder.add(skinned, wireSkinned);
    root.add(holder);
  } else {
    // 外部拖入的自带骨骼或复杂多网格 .glb：直接原样绑定并套三层全息材质
    model.scale.setScalar(scale);
    model.position.set(-center.x * scale, -box.min.y * scale + topY, -center.z * scale);
    root.add(model);

    for (const m of origMeshes) {
      const geo = m.geometry;
      const isSkinned = !!(m as THREE.SkinnedMesh).isSkinnedMesh;
      if (geo.index) triCount += Math.round(geo.index.count / 3);
      else if (geo.attributes.position) triCount += Math.round(geo.attributes.position.count / 3);

      const holoMat = createFresnelHoloMaterial(uniforms, isSkinned);
      const wireMat = createWireHoloMaterial(opts.wireOpacity);
      disposables.push(holoMat, wireMat);

      m.material = holoMat;
      m.frustumCulled = false;
      m.visible = opts.fresnel;
      fresnelMeshes.push(m);

      let wMesh: THREE.Mesh;
      if (isSkinned) {
        const sm = m as THREE.SkinnedMesh;
        const wSk = new THREE.SkinnedMesh(geo, wireMat);
        wSk.bind(sm.skeleton, sm.bindMatrix);
        wMesh = wSk;
      } else {
        wMesh = new THREE.Mesh(geo, wireMat);
      }
      wMesh.position.copy(m.position);
      wMesh.quaternion.copy(m.quaternion);
      wMesh.scale.copy(m.scale);
      wMesh.frustumCulled = false;
      wMesh.visible = opts.wire;
      m.parent?.add(wMesh);
      wireMeshes.push(wMesh);
    }

    if (gltf.animations?.length) {
      mixer = new THREE.AnimationMixer(model);
      const walk = gltf.animations.find((a) => /walk/i.test(a.name)) ?? gltf.animations[0]!;
      mixer.clipAction(walk).play();
    }
  }

  let curBodyZ = 0;

  return {
    root,
    triCount,
    isRigged: !!procRig || hasNativeRig,
    hasEmbeddedAnim: !!mixer,
    setLayers(next) {
      for (const m of fresnelMeshes) m.visible = next.fresnel;
      for (const w of wireMeshes) {
        w.visible = next.wire;
        (w.material as THREE.MeshBasicMaterial).opacity = next.wireOpacity;
      }
      for (const p of nodeClouds) p.visible = next.nodes;
    },
    applyPose(pose, dt) {
      curBodyZ = pose.bodyZ;
      root.position.z = pose.bodyZ;
      if (mixer) {
        mixer.update(dt);
        return;
      }
      if (!procRig) return;
      const H = targetH;
      const basePelY = 0.5 * H;
      procRig.pelvis.position.set(pose.pelvisSway, basePelY + pose.pelvisBob, 0);
      procRig.pelvis.rotation.set(0, pose.pelvisYaw, 0);
      procRig.spine.rotation.set(0, pose.torsoYaw, 0);

      // Three.js 右手系（人面朝 +Z）：大腿向前抬为绕 X 轴负旋转，膝盖向后弯为绕 X 轴正旋转
      procRig.thighL.rotation.set(-pose.left.hipPitch, pose.left.yawRad * 0.25, 0);
      procRig.shinL.rotation.set(pose.left.kneeBend, 0, 0);
      procRig.footL.rotation.set(-pose.left.pitchRad, pose.left.yawRad * 0.75, 0);

      procRig.thighR.rotation.set(-pose.right.hipPitch, pose.right.yawRad * 0.25, 0);
      procRig.shinR.rotation.set(pose.right.kneeBend, 0, 0);
      procRig.footR.rotation.set(-pose.right.pitchRad, pose.right.yawRad * 0.75, 0);

      // A-Pose 手臂自然下垂约 22° 并叠加对侧步态摆臂
      const relaxZ = pose.phaseLabel === "静态全息体态扫描" ? 0.08 : 0.36;
      procRig.upperArmL.rotation.set(-pose.armSwingL, 0, -relaxZ);
      procRig.forearmL.rotation.set(-Math.max(0.08, pose.armSwingL * 0.55 + 0.14), 0, 0);

      procRig.upperArmR.rotation.set(-pose.armSwingR, 0, relaxZ);
      procRig.forearmR.rotation.set(-Math.max(0.08, pose.armSwingR * 0.55 + 0.14), 0, 0);
    },
    getAnchors() {
      const z = curBodyZ;
      return {
        shL: new THREE.Vector3(0.20, 1.54, z + 0.04),
        shR: new THREE.Vector3(-0.20, 1.54, z + 0.04),
        hipL: new THREE.Vector3(0.22, 0.94, z + 0.04),
        knR: new THREE.Vector3(-0.16, 0.62, z + 0.06),
        ankL: new THREE.Vector3(0.15, 0.38, z + 0.06),
        ankR: new THREE.Vector3(-0.15, 0.38, z + 0.06),
      };
    },
    dispose() {
      mixer?.stopAllAction();
      for (const d of disposables) d.dispose();
    },
  };
}
