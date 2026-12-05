import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { RobotEmote, RobotState } from '../types';
import { DEFAULT_ROBOT_BRIGHTNESS } from '../constants';
import NextoLogo from './NextoLogo';
import {
  applyBrightnessSettings,
  buildRiggedNextoRobot,
  createContactShadowTexture,
  createStudioLighting,
  detectSoftwareGl,
  loadNextoGltf,
  type RiggedNextoRobot,
  type StudioLightsRig,
} from '../utils/nextoModel';

interface NextoRobot3DProps {
  state?: RobotState;
  audioLevel?: number;
  brightness?: number;
  activeEmote?: RobotEmote | null;
  emoteTriggerId?: number;
  loopEmote?: boolean;
  onEmoteComplete?: () => void;
  enableOrbit?: boolean;
  cameraDistance?: number;
  cameraY?: number;
  targetY?: number;
  className?: string;
}

const _color = new THREE.Color();

const NextoRobot3D: React.FC<NextoRobot3DProps> = ({
  state = 'idle',
  audioLevel = 0,
  brightness = DEFAULT_ROBOT_BRIGHTNESS,
  activeEmote = null,
  emoteTriggerId = 0,
  loopEmote = false,
  onEmoteComplete,
  enableOrbit = true,
  cameraDistance = 4.6,
  cameraY = 1.55,
  targetY = 1.32,
  className = '',
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isLoaded, setIsLoaded] = useState(false);
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  const stateRef = useRef<RobotState>(state);
  const audioLevelRef = useRef<number>(audioLevel);
  const brightnessRef = useRef<number>(brightness);
  const activeEmoteRef = useRef<RobotEmote | null>(activeEmote);
  const loopEmoteRef = useRef<boolean>(loopEmote);
  const onEmoteCompleteRef = useRef(onEmoteComplete);
  const emoteStartTimeRef = useRef<number | null>(null);

  const rigRef = useRef<RiggedNextoRobot | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const lightsRef = useRef<StudioLightsRig | null>(null);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    audioLevelRef.current = audioLevel;
  }, [audioLevel]);

  useEffect(() => {
    brightnessRef.current = brightness;
    if (rendererRef.current && lightsRef.current) {
      applyBrightnessSettings(brightness, rendererRef.current, lightsRef.current, rigRef.current);
    }
  }, [brightness]);

  useEffect(() => {
    activeEmoteRef.current = activeEmote;
    if (activeEmote) {
      emoteStartTimeRef.current = performance.now() / 1000;
    } else {
      emoteStartTimeRef.current = null;
    }
  }, [activeEmote, emoteTriggerId]);

  useEffect(() => {
    loopEmoteRef.current = loopEmote;
  }, [loopEmote]);

  useEffect(() => {
    onEmoteCompleteRef.current = onEmoteComplete;
  }, [onEmoteComplete]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    let frameId = 0;

    const isSoftwareGl = detectSoftwareGl();
    const width = Math.max(container.clientWidth, 120);
    const height = Math.max(container.clientHeight, 120);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch (err) {
      console.warn('WebGL unavailable, falling back to 2D logo:', err);
      setWebglUnavailable(true);
      return;
    }
    renderer.setSize(width, height);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const scene = new THREE.Scene();

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    pmremGenerator.dispose();

    const lights = createStudioLighting(scene);
    lightsRef.current = lights;
    applyBrightnessSettings(brightnessRef.current, renderer, lights, null);

    // Contact shadow plane directly underneath Nexto
    const shadowTex = createContactShadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(2.2, 2.2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.55,
    });
    const shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = -0.02;
    scene.add(shadowPlane);

    const camera = new THREE.PerspectiveCamera(36, width / height, 0.1, 30);
    camera.position.set(0, cameraY, cameraDistance);
    camera.lookAt(0, targetY, 0);

    let controls: OrbitControls | null = null;
    if (enableOrbit) {
      controls = new OrbitControls(camera, renderer.domElement);
      controls.target.set(0, targetY, 0);
      controls.enablePan = false;
      controls.enableZoom = false;
      controls.minPolarAngle = Math.PI / 3;
      controls.maxPolarAngle = Math.PI / 1.75;
      controls.enableDamping = !isSoftwareGl;
      controls.dampingFactor = 0.07;
      controls.update();
    }

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(entry.contentRect.width, 64);
        const h = Math.max(entry.contentRect.height, 64);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    resizeObserver.observe(container);

    // Load Nexto Final.glb
    loadNextoGltf()
      .then((gltf) => {
        if (disposed) return;
        const rig = buildRiggedNextoRobot(gltf.scene);
        rigRef.current = rig;
        scene.add(rig.root);
        applyBrightnessSettings(brightnessRef.current, renderer, lights, rig);
        if (!isSoftwareGl) {
          renderer.compile(scene, camera);
        }
        setIsLoaded(true);
      })
      .catch((err) => {
        console.error('Failed to load Nexto Final.glb:', err);
      });

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const syncState = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (syncState === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    let lastTime = performance.now() / 1000;

    function tick() {
      if (disposed) return;

      const now = performance.now() / 1000;
      const delta = Math.min(now - lastTime, 0.08);
      lastTime = now;

      const rig = rigRef.current;
      if (rig) {
        const currentState = stateRef.current;
        const voiceNorm = Math.min(1, Math.max(0, audioLevelRef.current / 100));

        // Default neutral targets
        let targetRootY = Math.sin(now * 2.0) * 0.04;
        let targetRootRotY = 0;
        let targetBodyRotZ = 0;
        let targetHeadRotX = 0;
        let targetHeadRotY = Math.sin(now * 0.7) * 0.05;
        let targetHeadRotZ = Math.sin(now * 1.1) * 0.03;

        let targetLeftArmZ = -0.1 - Math.sin(now * 1.8) * 0.04;
        let targetLeftArmX = 0;
        let targetRightArmZ = 0.1 + Math.sin(now * 1.8) * 0.04;
        let targetRightArmX = 0;

        let targetLeftAntZ = Math.sin(now * 2.4) * 0.05;
        let targetRightAntZ = -Math.sin(now * 2.4) * 0.05;

        let targetMouthScaleY = 1.0;
        let targetMouthScaleX = 1.0;
        let targetLeftEyeScaleY = 1.0;
        let targetLeftEyeScaleX = 1.0;
        let targetRightEyeScaleY = 1.0;
        let targetRightEyeScaleX = 1.0;
        let targetCheekGlow = 0.05;
        let targetScreenBoost = 0;

        // Natural blink every ~3.4s
        const blinkCycle = now % 3.4;
        if (blinkCycle > 3.24) {
          targetLeftEyeScaleY = 0.1;
          targetRightEyeScaleY = 0.1;
        }

        // Apply state kinematics
        if (currentState === 'connecting') {
          targetHeadRotY = Math.sin(now * 3.0) * 0.25;
          targetHeadRotZ = Math.cos(now * 2.0) * 0.1;
          targetLeftAntZ = Math.sin(now * 6) * 0.2;
          targetRightAntZ = -Math.sin(now * 6) * 0.2;
          targetScreenBoost = 0.3 + Math.sin(now * 5) * 0.25;
        } else if (currentState === 'listening') {
          // "শোনার সময় কান পেতে দিবে" -> Tilt head to lean right ear forward & cup hand near ear
          targetRootY = Math.sin(now * 2.2) * 0.03;
          targetHeadRotZ = -0.32 + Math.sin(now * 2.4) * 0.03;
          targetHeadRotY = 0.42 + voiceNorm * 0.08;
          targetHeadRotX = 0.06;

          // Cup right arm toward the right ear/antenna pod
          targetRightArmZ = 1.24 + voiceNorm * 0.12;
          targetRightArmX = -0.82;
          targetLeftArmZ = -0.14;
          targetLeftArmX = 0.06;

          // Perk up listening ear antenna
          targetRightAntZ = -0.22 - Math.sin(now * 5.0) * (0.06 + voiceNorm * 0.18);
          targetLeftAntZ = 0.08;

          // Attentive wide eyes
          if (blinkCycle <= 3.24) {
            targetLeftEyeScaleX = 1.07;
            targetLeftEyeScaleY = 1.07;
            targetRightEyeScaleX = 1.07;
            targetRightEyeScaleY = 1.07;
          }
          targetCheekGlow = 0.18 + voiceNorm * 0.25;
          targetScreenBoost = 0.2 + voiceNorm * 0.35;
        } else if (currentState === 'speaking') {
          // "বলার সময় রোবট কথা বলবে" -> Mouth animates with voice, expressive head & arm gestures
          const cadence = Math.abs(Math.sin(now * 13.5)) * 0.45 + Math.abs(Math.sin(now * 7.2)) * 0.3;
          const speakAmt = Math.min(1, voiceNorm * 1.15 + cadence * (0.35 + voiceNorm * 0.65));

          targetRootY = Math.sin(now * 3.2) * 0.05;
          targetHeadRotX = Math.sin(now * 4.8) * (0.04 + voiceNorm * 0.09);
          targetHeadRotY = Math.sin(now * 2.1) * 0.12;
          targetHeadRotZ = Math.sin(now * 2.9) * 0.08;

          // Dynamic mouth movement
          targetMouthScaleY = 0.72 + speakAmt * 0.95;
          targetMouthScaleX = 0.96 + speakAmt * 0.14;

          // Expressive talking arms
          targetLeftArmZ = -0.26 - Math.abs(Math.sin(now * 3.6)) * (0.24 + voiceNorm * 0.35);
          targetLeftArmX = -0.32 - Math.sin(now * 4.1) * 0.22;
          targetRightArmZ = 0.26 + Math.abs(Math.cos(now * 3.4)) * (0.24 + voiceNorm * 0.35);
          targetRightArmX = -0.32 - Math.cos(now * 3.9) * 0.22;

          targetLeftAntZ = Math.sin(now * 6.0) * 0.12;
          targetRightAntZ = -Math.sin(now * 6.0) * 0.12;
          targetCheekGlow = 0.2 + voiceNorm * 0.3;
          targetScreenBoost = 0.35 + voiceNorm * 0.6;
        } else if (currentState === 'thinking') {
          targetHeadRotZ = 0.18;
          targetHeadRotX = -0.1;
          targetHeadRotY = -0.22 + Math.sin(now * 1.4) * 0.08;
          targetRightArmZ = 0.92;
          targetRightArmX = -0.74;
          targetLeftArmZ = -0.15;
          targetLeftAntZ = Math.sin(now * 4.5) * 0.18;
          targetRightAntZ = Math.cos(now * 4.5) * 0.18;
          targetScreenBoost = 0.25 + Math.sin(now * 4) * 0.15;
        }

        // Overlay active Emote if playing
        const emote = activeEmoteRef.current;
        if (emote && emoteStartTimeRef.current !== null) {
          const duration = Math.max(0.8, emote.duration / Math.max(0.4, emote.speed));
          const rawElapsed = now - emoteStartTimeRef.current;

          if (!loopEmoteRef.current && rawElapsed >= duration) {
            emoteStartTimeRef.current = null;
            activeEmoteRef.current = null;
            onEmoteCompleteRef.current?.();
          } else {
            const elapsed = loopEmoteRef.current ? rawElapsed % duration : rawElapsed;
            const progress = elapsed / duration;
            // Smooth envelope: ease in & ease out
            const blend = loopEmoteRef.current
              ? 1
              : Math.min(1, Math.sin(Math.PI * Math.min(1, progress)) * 1.45);
            const et = elapsed * emote.speed * 4.2;

            const eHeadZ = emote.headTiltZ + (emote.bounceStyle === 'energetic' ? Math.sin(et) * 0.12 : 0);
            const eHeadX =
              emote.headTiltX +
              (Math.abs(emote.headTiltX) > 0.15 ? Math.sin(et * 1.4) * 0.18 : 0);
            const eHeadY = emote.headTurnY;

            const eLeftArmZ =
              -emote.leftArmRaise - (emote.leftArmWave ? Math.sin(et * 2.2) * 0.35 : 0);
            const eLeftArmX = emote.leftArmWave ? -0.35 : -0.15 * emote.leftArmRaise;

            const eRightArmZ =
              emote.rightArmRaise + (emote.rightArmWave ? Math.sin(et * 2.2) * 0.35 : 0);
            const eRightArmX = emote.rightArmWave ? -0.35 : -0.15 * emote.rightArmRaise;

            targetHeadRotZ = THREE.MathUtils.lerp(targetHeadRotZ, eHeadZ, blend);
            targetHeadRotX = THREE.MathUtils.lerp(targetHeadRotX, eHeadX, blend);
            targetHeadRotY = THREE.MathUtils.lerp(targetHeadRotY, eHeadY, blend);

            targetLeftArmZ = THREE.MathUtils.lerp(targetLeftArmZ, eLeftArmZ, blend);
            targetLeftArmX = THREE.MathUtils.lerp(targetLeftArmX, eLeftArmX, blend);
            targetRightArmZ = THREE.MathUtils.lerp(targetRightArmZ, eRightArmZ, blend);
            targetRightArmX = THREE.MathUtils.lerp(targetRightArmX, eRightArmX, blend);

            if (emote.bounceStyle === 'gentle') {
              targetRootY += Math.abs(Math.sin(et * 0.9)) * 0.12 * blend;
            } else if (emote.bounceStyle === 'energetic') {
              targetRootY += Math.abs(Math.sin(et * 1.5)) * 0.24 * blend;
              targetBodyRotZ = Math.sin(et * 0.75) * 0.12 * blend;
            } else if (emote.bounceStyle === 'spin') {
              targetRootY += Math.abs(Math.sin(et * 1.2)) * 0.18 * blend;
              targetRootRotY = progress * Math.PI * 2;
            }

            if (emote.antennaWiggle > 0) {
              const wig = Math.sin(et * 2.5) * 0.35 * emote.antennaWiggle * blend;
              targetLeftAntZ += wig;
              targetRightAntZ -= wig;
            }

            if (emote.eyeExpression === 'happy') {
              targetLeftEyeScaleX = 1.18;
              targetLeftEyeScaleY = 0.55;
              targetRightEyeScaleX = 1.18;
              targetRightEyeScaleY = 0.55;
            } else if (emote.eyeExpression === 'wink') {
              targetRightEyeScaleY = 0.12;
              targetRightEyeScaleX = 1.2;
              targetLeftEyeScaleX = 1.08;
              targetLeftEyeScaleY = 1.08;
            } else if (emote.eyeExpression === 'wide') {
              targetLeftEyeScaleX = 1.2;
              targetLeftEyeScaleY = 1.2;
              targetRightEyeScaleX = 1.2;
              targetRightEyeScaleY = 1.2;
            }

            targetCheekGlow = THREE.MathUtils.lerp(targetCheekGlow, emote.cheekGlow, blend);
            targetScreenBoost = Math.max(targetScreenBoost, 0.35 * blend);
          }
        }

        // Smooth frame-rate independent damping
        const k = 11;
        rig.root.position.y = THREE.MathUtils.damp(rig.root.position.y, targetRootY, k, delta);
        rig.root.rotation.y = THREE.MathUtils.damp(rig.root.rotation.y, targetRootRotY, 8, delta);
        rig.bodyGroup.rotation.z = THREE.MathUtils.damp(
          rig.bodyGroup.rotation.z,
          targetBodyRotZ,
          k,
          delta,
        );

        rig.headGroup.rotation.x = THREE.MathUtils.damp(
          rig.headGroup.rotation.x,
          targetHeadRotX,
          k,
          delta,
        );
        rig.headGroup.rotation.y = THREE.MathUtils.damp(
          rig.headGroup.rotation.y,
          targetHeadRotY,
          k,
          delta,
        );
        rig.headGroup.rotation.z = THREE.MathUtils.damp(
          rig.headGroup.rotation.z,
          targetHeadRotZ,
          k,
          delta,
        );

        rig.leftArmGroup.rotation.z = THREE.MathUtils.damp(
          rig.leftArmGroup.rotation.z,
          targetLeftArmZ,
          k,
          delta,
        );
        rig.leftArmGroup.rotation.x = THREE.MathUtils.damp(
          rig.leftArmGroup.rotation.x,
          targetLeftArmX,
          k,
          delta,
        );
        rig.rightArmGroup.rotation.z = THREE.MathUtils.damp(
          rig.rightArmGroup.rotation.z,
          targetRightArmZ,
          k,
          delta,
        );
        rig.rightArmGroup.rotation.x = THREE.MathUtils.damp(
          rig.rightArmGroup.rotation.x,
          targetRightArmX,
          k,
          delta,
        );

        rig.leftAntennaGroup.rotation.z = THREE.MathUtils.damp(
          rig.leftAntennaGroup.rotation.z,
          targetLeftAntZ,
          14,
          delta,
        );
        rig.rightAntennaGroup.rotation.z = THREE.MathUtils.damp(
          rig.rightAntennaGroup.rotation.z,
          targetRightAntZ,
          14,
          delta,
        );

        rig.mouthGroup.scale.y = THREE.MathUtils.damp(
          rig.mouthGroup.scale.y,
          targetMouthScaleY,
          22,
          delta,
        );
        rig.mouthGroup.scale.x = THREE.MathUtils.damp(
          rig.mouthGroup.scale.x,
          targetMouthScaleX,
          22,
          delta,
        );

        rig.leftEyeGroup.scale.x = THREE.MathUtils.damp(
          rig.leftEyeGroup.scale.x,
          targetLeftEyeScaleX,
          16,
          delta,
        );
        rig.leftEyeGroup.scale.y = THREE.MathUtils.damp(
          rig.leftEyeGroup.scale.y,
          targetLeftEyeScaleY,
          20,
          delta,
        );
        rig.rightEyeGroup.scale.x = THREE.MathUtils.damp(
          rig.rightEyeGroup.scale.x,
          targetRightEyeScaleX,
          16,
          delta,
        );
        rig.rightEyeGroup.scale.y = THREE.MathUtils.damp(
          rig.rightEyeGroup.scale.y,
          targetRightEyeScaleY,
          20,
          delta,
        );

        // Cheek blush glow & chest screen brightness
        rig.cheekMaterials.forEach((mat) => {
          _color.copy(rig.baseCheekEmissive);
          mat.emissive.copy(_color);
          mat.emissiveIntensity = THREE.MathUtils.damp(
            mat.emissiveIntensity,
            targetCheekGlow * 0.75,
            8,
            delta,
          );
        });
        rig.screenMaterials.forEach((mat) => {
          mat.emissiveIntensity = THREE.MathUtils.damp(
            mat.emissiveIntensity,
            rig.baseScreenEmissiveIntensity + targetScreenBoost,
            10,
            delta,
          );
        });

        // Subtle contact shadow scale synced with hop height
        const shadowScale = Math.max(0.7, 1 - rig.root.position.y * 0.65);
        shadowPlane.scale.setScalar(shadowScale);
        shadowMat.opacity = Math.max(0.22, 0.52 - rig.root.position.y * 0.55);
      }

      if (controls) controls.update();
      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    if (isSoftwareGl) {
      afterDraw(tick);
    } else {
      frameId = requestAnimationFrame(tick);
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      if (controls) controls.dispose();

      shadowGeo.dispose();
      shadowMat.dispose();
      shadowTex.dispose();

      if (rigRef.current) {
        rigRef.current.root.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            const m = obj as THREE.Mesh;
            m.geometry.dispose();
            const mats = Array.isArray(m.material) ? m.material : [m.material];
            mats.forEach((mat) => mat?.dispose());
          }
        });
        rigRef.current = null;
      }

      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
      rendererRef.current = null;
      lightsRef.current = null;
    };
  }, [enableOrbit, cameraDistance, cameraY, targetY]);

  if (webglUnavailable) {
    return (
      <div className={`relative w-full h-full flex items-center justify-center select-none ${className}`}>
        <NextoLogo className="w-12 h-12" brightness={brightness} />
      </div>
    );
  }

  return (
    <div className={`relative w-full h-full select-none ${className}`}>
      <div ref={containerRef} className="w-full h-full" />
      {!isLoaded && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div className="w-10 h-10 rounded-full border-3 border-blue-200 border-t-blue-500 animate-spin" />
        </div>
      )}
    </div>
  );
};

export default NextoRobot3D;
