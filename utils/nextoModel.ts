import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export const NEXTO_MODEL_URL = '/nexto-final.glb';

export interface RiggedNextoRobot {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  headGroup: THREE.Group;
  leftArmGroup: THREE.Group;
  rightArmGroup: THREE.Group;
  leftAntennaGroup: THREE.Group;
  rightAntennaGroup: THREE.Group;
  leftEyeGroup: THREE.Group;
  rightEyeGroup: THREE.Group;
  mouthGroup: THREE.Group;
  cheekMaterials: THREE.MeshStandardMaterial[];
  screenMaterials: THREE.MeshStandardMaterial[];
  allMaterials: THREE.MeshStandardMaterial[];
  baseCheekEmissive: THREE.Color;
  baseScreenEmissiveIntensity: number;
}

export interface StudioLightsRig {
  hemiLight: THREE.HemisphereLight;
  keyLight: THREE.DirectionalLight;
  fillLight: THREE.DirectionalLight;
  rimLight: THREE.DirectionalLight;
}

let cachedSoftwareGl: boolean | null = null;
export function detectSoftwareGl(): boolean {
  if (cachedSoftwareGl !== null) return cachedSoftwareGl;
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) {
      cachedSoftwareGl = true;
      return true;
    }
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    cachedSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    cachedSoftwareGl = false;
  }
  return cachedSoftwareGl;
}

let cachedGltfPromise: Promise<GLTF> | null = null;

export function loadNextoGltf(): Promise<GLTF> {
  if (!cachedGltfPromise) {
    const loader = new GLTFLoader();
    cachedGltfPromise = new Promise<GLTF>((resolve, reject) => {
      loader.load(
        NEXTO_MODEL_URL,
        (gltf) => resolve(gltf),
        undefined,
        (err) => {
          cachedGltfPromise = null;
          reject(err);
        },
      );
    });
  }
  return cachedGltfPromise;
}

function addWithOffset(
  targetGroup: THREE.Group,
  obj: THREE.Object3D,
  worldPivotX: number,
  worldPivotY: number,
  worldPivotZ: number,
) {
  obj.position.set(-worldPivotX, -worldPivotY, -worldPivotZ);
  targetGroup.add(obj);
}

export function buildRiggedNextoRobot(sourceScene: THREE.Group): RiggedNextoRobot {
  const cloned = sourceScene.clone(true);

  const cheekMaterials: THREE.MeshStandardMaterial[] = [];
  const screenMaterials: THREE.MeshStandardMaterial[] = [];
  const allMaterials: THREE.MeshStandardMaterial[] = [];

  // Clone materials per instance and configure shadows + PBR properties
  cloned.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const mesh = child as THREE.Mesh;
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      if (Array.isArray(mesh.material)) {
        mesh.material = mesh.material.map((m) => m.clone());
      } else if (mesh.material) {
        mesh.material = mesh.material.clone();
      }

      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      mats.forEach((mat) => {
        if (mat && (mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
          const stdMat = mat as THREE.MeshStandardMaterial;
          allMaterials.push(stdMat);
          if (stdMat.name.includes('Cheek')) {
            cheekMaterials.push(stdMat);
          }
          if (stdMat.name.includes('Screen')) {
            screenMaterials.push(stdMat);
          }
        }
      });
    }
  });

  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const headPivot = new THREE.Vector3(0, 1.35, 0);
  const headGroup = new THREE.Group();
  headGroup.position.copy(headPivot);
  bodyGroup.add(headGroup);

  const leftArmPivot = new THREE.Vector3(-0.78, 1.22, 0);
  const leftArmGroup = new THREE.Group();
  leftArmGroup.position.copy(leftArmPivot);
  bodyGroup.add(leftArmGroup);

  const rightArmPivot = new THREE.Vector3(0.78, 1.22, 0);
  const rightArmGroup = new THREE.Group();
  rightArmGroup.position.copy(rightArmPivot);
  bodyGroup.add(rightArmGroup);

  const leftAntennaPivot = new THREE.Vector3(-0.67, 2.28, 0);
  const leftAntennaGroup = new THREE.Group();
  leftAntennaGroup.position.set(
    leftAntennaPivot.x - headPivot.x,
    leftAntennaPivot.y - headPivot.y,
    leftAntennaPivot.z - headPivot.z,
  );
  headGroup.add(leftAntennaGroup);

  const rightAntennaPivot = new THREE.Vector3(0.67, 2.28, 0);
  const rightAntennaGroup = new THREE.Group();
  rightAntennaGroup.position.set(
    rightAntennaPivot.x - headPivot.x,
    rightAntennaPivot.y - headPivot.y,
    rightAntennaPivot.z - headPivot.z,
  );
  headGroup.add(rightAntennaGroup);

  const leftEyePivot = new THREE.Vector3(-0.37, 1.92, 0.53);
  const leftEyeGroup = new THREE.Group();
  leftEyeGroup.position.set(
    leftEyePivot.x - headPivot.x,
    leftEyePivot.y - headPivot.y,
    leftEyePivot.z - headPivot.z,
  );
  headGroup.add(leftEyeGroup);

  const rightEyePivot = new THREE.Vector3(0.37, 1.92, 0.53);
  const rightEyeGroup = new THREE.Group();
  rightEyeGroup.position.set(
    rightEyePivot.x - headPivot.x,
    rightEyePivot.y - headPivot.y,
    rightEyePivot.z - headPivot.z,
  );
  headGroup.add(rightEyeGroup);

  const mouthPivot = new THREE.Vector3(0, 1.7, 0.51);
  const mouthGroup = new THREE.Group();
  mouthGroup.position.set(
    mouthPivot.x - headPivot.x,
    mouthPivot.y - headPivot.y,
    mouthPivot.z - headPivot.z,
  );
  headGroup.add(mouthGroup);

  // Collect direct mesh children from cloned world node
  const parts: THREE.Object3D[] = [];
  cloned.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      parts.push(obj);
    }
  });

  for (const part of parts) {
    const name = part.name;
    if (name.startsWith('04_')) {
      addWithOffset(leftArmGroup, part, leftArmPivot.x, leftArmPivot.y, leftArmPivot.z);
    } else if (name.startsWith('05_')) {
      addWithOffset(rightArmGroup, part, rightArmPivot.x, rightArmPivot.y, rightArmPivot.z);
    } else if (name.startsWith('06_') || name.startsWith('07_') || name.startsWith('08_')) {
      addWithOffset(
        leftAntennaGroup,
        part,
        leftAntennaPivot.x,
        leftAntennaPivot.y,
        leftAntennaPivot.z,
      );
    } else if (name.startsWith('09_') || name.startsWith('10_') || name.startsWith('11_')) {
      addWithOffset(
        rightAntennaGroup,
        part,
        rightAntennaPivot.x,
        rightAntennaPivot.y,
        rightAntennaPivot.z,
      );
    } else if (name.startsWith('12_')) {
      addWithOffset(leftEyeGroup, part, leftEyePivot.x, leftEyePivot.y, leftEyePivot.z);
    } else if (name.startsWith('14_')) {
      addWithOffset(rightEyeGroup, part, rightEyePivot.x, rightEyePivot.y, rightEyePivot.z);
    } else if (name.startsWith('16_') || name.startsWith('17_')) {
      addWithOffset(mouthGroup, part, mouthPivot.x, mouthPivot.y, mouthPivot.z);
    } else if (name.startsWith('01_') || name.startsWith('13_') || name.startsWith('15_')) {
      addWithOffset(headGroup, part, headPivot.x, headPivot.y, headPivot.z);
    } else {
      // Torso, neck collar, collar highlight, chest screen bezel, chest display
      bodyGroup.add(part);
    }
  }

  return {
    root,
    bodyGroup,
    headGroup,
    leftArmGroup,
    rightArmGroup,
    leftAntennaGroup,
    rightAntennaGroup,
    leftEyeGroup,
    rightEyeGroup,
    mouthGroup,
    cheekMaterials,
    screenMaterials,
    allMaterials,
    baseCheekEmissive: new THREE.Color(0xff5f96),
    baseScreenEmissiveIntensity: 1.0,
  };
}

export function createStudioLighting(scene: THREE.Scene): StudioLightsRig {
  const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x94a3b8, 0.45);
  hemiLight.position.set(0, 8, 0);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xfff7ed, 1.1);
  keyLight.position.set(3.5, 5.5, 4.5);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.near = 0.5;
  keyLight.shadow.camera.far = 16;
  const d = 2.6;
  keyLight.shadow.camera.left = -d;
  keyLight.shadow.camera.right = d;
  keyLight.shadow.camera.top = d;
  keyLight.shadow.camera.bottom = -d;
  keyLight.shadow.bias = -0.0005;
  keyLight.shadow.normalBias = 0.02;
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0xe0f2fe, 0.48);
  fillLight.position.set(-4.0, 2.5, 3.5);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight(0xffffff, 0.65);
  rimLight.position.set(0, 3.8, -4.5);
  scene.add(rimLight);

  return { hemiLight, keyLight, fillLight, rimLight };
}

export function applyBrightnessSettings(
  brightnessPercent: number,
  renderer: THREE.WebGLRenderer,
  lights: StudioLightsRig,
  rig: RiggedNextoRobot | null,
) {
  const factor = Math.max(0.35, Math.min(2.0, brightnessPercent / 100));
  renderer.toneMappingExposure = 0.52 + factor * 0.4;

  lights.hemiLight.intensity = 0.45 * factor;
  lights.keyLight.intensity = 1.1 * factor;
  lights.fillLight.intensity = 0.48 * factor;
  lights.rimLight.intensity = 0.65 * factor;

  if (rig) {
    rig.allMaterials.forEach((mat) => {
      mat.envMapIntensity = 0.48 * factor;
    });
    rig.baseScreenEmissiveIntensity = 0.45 + factor * 0.35;
  }
}

export function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 60);
    grad.addColorStop(0, 'rgba(15, 23, 42, 0.42)');
    grad.addColorStop(0.55, 'rgba(15, 23, 42, 0.16)');
    grad.addColorStop(1, 'rgba(15, 23, 42, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Singleton offscreen thumbnail renderer so chat avatars all show full Nexto Final.glb
const thumbnailCache = new Map<number, string>();
const thumbnailPending = new Map<number, Promise<string>>();

let offscreenRenderer: THREE.WebGLRenderer | null = null;
let offscreenScene: THREE.Scene | null = null;
let offscreenCamera: THREE.PerspectiveCamera | null = null;
let offscreenLights: StudioLightsRig | null = null;
let offscreenRig: RiggedNextoRobot | null = null;

export async function getNextoThumbnail(brightnessPercent: number): Promise<string> {
  const bucket = Math.round(brightnessPercent / 10) * 10;
  const cached = thumbnailCache.get(bucket);
  if (cached) return cached;

  const existing = thumbnailPending.get(bucket);
  if (existing) return existing;

  const promise = (async () => {
    const gltf = await loadNextoGltf();

    if (!offscreenRenderer) {
      const size = 180;
      const isSw = detectSoftwareGl();
      offscreenRenderer = new THREE.WebGLRenderer({
        antialias: !isSw,
        alpha: true,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      });
      offscreenRenderer.setSize(size, size);
      offscreenRenderer.setPixelRatio(isSw ? 1 : 2);
      offscreenRenderer.outputColorSpace = THREE.SRGBColorSpace;
      offscreenRenderer.toneMapping = THREE.ACESFilmicToneMapping;

      offscreenScene = new THREE.Scene();
      const pmrem = new THREE.PMREMGenerator(offscreenRenderer);
      offscreenScene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      pmrem.dispose();

      offscreenLights = createStudioLighting(offscreenScene);

      offscreenCamera = new THREE.PerspectiveCamera(34, 1, 0.1, 20);
      offscreenCamera.position.set(0.32, 1.48, 5.15);
      offscreenCamera.lookAt(0, 1.38, 0);

      offscreenRig = buildRiggedNextoRobot(gltf.scene);
      offscreenRig.headGroup.rotation.y = 0.08;
      offscreenRig.rightArmGroup.rotation.z = 0.18;
      offscreenRig.leftArmGroup.rotation.z = -0.1;
      offscreenScene.add(offscreenRig.root);
    }

    applyBrightnessSettings(bucket, offscreenRenderer, offscreenLights!, offscreenRig);
    if (offscreenRig) {
      offscreenRig.screenMaterials.forEach((m) => {
        m.emissiveIntensity = offscreenRig!.baseScreenEmissiveIntensity;
      });
    }
    offscreenRenderer.render(offscreenScene!, offscreenCamera!);
    const dataUrl = offscreenRenderer.domElement.toDataURL('image/png');
    thumbnailCache.set(bucket, dataUrl);
    thumbnailPending.delete(bucket);
    return dataUrl;
  })();

  thumbnailPending.set(bucket, promise);
  return promise;
}
