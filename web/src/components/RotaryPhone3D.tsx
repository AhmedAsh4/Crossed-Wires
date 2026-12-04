import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import type { GamePhase } from "@crossed-wires/game-core";
import { RING_PERIOD_S, RING_STRIKES } from "../audio/sfxPlayer";

export interface RotaryPhone3DProps {
  phase: GamePhase;
  attemptsUsed: number;
  maxGuesses: number;
  dialSpinCount: number;
  onStartCall?: () => void;
  onPickUp?: () => void;
}

const DIAL_ANGLES_DEG = [-65, -25, 15, 55, 95, 135];

// Wide screens: shift the phone left so the paper slip on the right never covers it
const SHIFT_MIN_WIDTH = 900;
const SCENE_SHIFT = 0.26;
// Camera sits back so the table and the dark around the phone read as a room;
// narrow or portrait screens pull back further so the lifted handset stays in frame
const BASE_PULLBACK = 1.4;
const PORTRAIT_ASPECT = 1.35;
const MAX_PULLBACK = 2.2;
const MAX_PIXEL_RATIO = 1.5;

// Pendant lamp over the desk, drifting a little on its cord
const LAMP_PIVOT = new THREE.Vector3(0.45, 6.6, 0.25);
const LAMP_LENGTH = 4.1;
const LAMP_SWING_RAD = 0.02;
const SPOT_BASE = 17;
const BULB_EMISSIVE = 5;
// The warm dark of the room past the lamp; matches --color-room
const ROOM_COLOR = 0x21160f;
const DEAD_LINE_POWER = 0.4;
// Seconds for the handset to come off the hooks and up to the held pose
const LIFT_S = 0.9;
// Where the player's ear is, relative to the camera: depth in front, and how far
// past the left edge of the view (1 = exactly on the edge)
const EAR_DEPTH = 1.3;
const EAR_SIDE = 2.4;
// Where the camera rests during the call
const CALL_CAM_X = -0.18;
const CALL_CAM_Z = 4.65;
const CALL_LOOK = new THREE.Vector3(-0.22, 0.78, 0.12);
const callCamY = (pullback: number): number => 0.78 + (2.94 - 0.78) * pullback;

function frameCamera(camera: THREE.PerspectiveCamera, w: number, h: number): number {
  const aspect = w / h;
  const shift = w >= SHIFT_MIN_WIDTH && aspect > 1.1 ? SCENE_SHIFT : 0;
  const fullW = w * (1 + shift);
  camera.aspect = fullW / h;
  if (shift > 0) {
    camera.setViewOffset(fullW, h, w * shift, 0, w, h);
  } else {
    camera.clearViewOffset();
  }
  camera.updateProjectionMatrix();
  const portrait = aspect < PORTRAIT_ASPECT ? PORTRAIT_ASPECT / aspect : 1;
  return Math.min(MAX_PULLBACK, BASE_PULLBACK * portrait);
}

function buildLamp(): {
  lamp: THREE.Group;
  bulb: THREE.Mesh;
  bulbMat: THREE.MeshStandardMaterial;
  halo: THREE.Sprite;
} {
  const lamp = new THREE.Group();
  lamp.position.copy(LAMP_PIVOT);

  const cordMat = new THREE.MeshStandardMaterial({ color: 0x0d0b0a, roughness: 0.9 });
  const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, LAMP_LENGTH - 0.2, 6), cordMat);
  cord.position.y = -(LAMP_LENGTH - 0.2) / 2;
  lamp.add(cord);

  // Brass socket
  const socket = new THREE.Mesh(
    new THREE.CylinderGeometry(0.045, 0.055, 0.16, 16),
    new THREE.MeshStandardMaterial({ color: 0x8a6a3a, roughness: 0.45, metalness: 0.7 })
  );
  socket.position.y = -(LAMP_LENGTH - 0.2) - 0.06;
  lamp.add(socket);

  // Linen shade, open at the bottom, glowing from the bulb inside
  const shade = new THREE.Mesh(
    new THREE.CylinderGeometry(0.11, 0.36, 0.34, 32, 1, true),
    new THREE.MeshStandardMaterial({
      color: 0xe9d3a8,
      emissive: 0xffa95a,
      emissiveIntensity: 0.55,
      roughness: 0.95,
      side: THREE.DoubleSide,
    })
  );
  shade.position.y = -LAMP_LENGTH + 0.04;
  lamp.add(shade);

  const bulbMat = new THREE.MeshStandardMaterial({
    color: 0xffe2a8,
    emissive: 0xffb54d,
    emissiveIntensity: BULB_EMISSIVE,
  });
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.09, 20, 16), bulbMat);
  bulb.scale.set(1, 1.25, 1);
  bulb.position.y = -LAMP_LENGTH - 0.06;
  lamp.add(bulb);

  // Halo the eye sees around a hot filament
  const halo = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: createHaloTexture(),
      color: 0xffc070,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    })
  );
  halo.scale.setScalar(1.1);
  bulb.add(halo);

  return { lamp, bulb, bulbMat, halo };
}

function createHaloTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, "rgba(255,255,255,0.9)");
  grad.addColorStop(0.18, "rgba(255,255,255,0.35)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
}

function canCreateWebGLContext(): boolean {
  if (typeof document === "undefined" || typeof window === "undefined") return false;
  if (/jsdom/i.test(window.navigator.userAgent)) return false;
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return Boolean(window.matchMedia("(prefers-reduced-motion: reduce)")?.matches);
}

function createWoodTextures(): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const w = 512;
  const h = 512;
  const colorCanvas = document.createElement("canvas");
  colorCanvas.width = w;
  colorCanvas.height = h;
  const cCtx = colorCanvas.getContext("2d")!;

  const bumpCanvas = document.createElement("canvas");
  bumpCanvas.width = w;
  bumpCanvas.height = h;
  const bCtx = bumpCanvas.getContext("2d")!;

  // Warm walnut desk
  cCtx.fillStyle = "#4a2d1a";
  cCtx.fillRect(0, 0, w, h);
  bCtx.fillStyle = "#808080";
  bCtx.fillRect(0, 0, w, h);

  // Subtle plank seams & aged wood grain
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < 420; i += 1) {
    const y = rand() * h;
    const thickness = 1 + rand() * 3.5;
    const shade = Math.floor(40 + rand() * 36);
    cCtx.fillStyle = `rgba(${shade + 34}, ${shade + 12}, ${shade - 8}, 0.4)`;
    cCtx.fillRect(0, y, w, thickness);

    const bShade = Math.floor(110 + rand() * 45);
    bCtx.fillStyle = `rgba(${bShade}, ${bShade}, ${bShade}, 0.5)`;
    bCtx.fillRect(0, y, w, thickness);
  }

  // Plank grooves
  for (const py of [128, 256, 384]) {
    cCtx.fillStyle = "rgba(34, 20, 11, 0.6)";
    cCtx.fillRect(0, py - 2, w, 4);
    bCtx.fillStyle = "rgba(25, 25, 25, 0.9)";
    bCtx.fillRect(0, py - 2, w, 4);
  }

  // Subtle desk scuffs
  for (let i = 0; i < 90; i += 1) {
    const x = rand() * w;
    const y = rand() * h;
    const len = 10 + rand() * 55;
    const ang = (rand() - 0.5) * 0.6;
    cCtx.save();
    cCtx.translate(x, y);
    cCtx.rotate(ang);
    cCtx.fillStyle = "rgba(122, 82, 50, 0.2)";
    cCtx.fillRect(0, 0, len, 1.2);
    cCtx.restore();
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(2.5, 2.5);
  map.colorSpace = THREE.SRGBColorSpace;

  const bump = new THREE.CanvasTexture(bumpCanvas);
  bump.wrapS = THREE.RepeatWrapping;
  bump.wrapT = THREE.RepeatWrapping;
  bump.repeat.set(2.5, 2.5);

  return { map, bump };
}

function createBakeliteBumpTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#808080";
  ctx.fillRect(0, 0, size, size);

  let seed = 4099;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < 2400; i += 1) {
    const x = rand() * size;
    const y = rand() * size;
    const v = Math.floor(116 + rand() * 24);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(x, y, 1.5, 1.5);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  return tex;
}

function paintDialCanvas(
  canvas: HTMLCanvasElement,
  phase: GamePhase,
  attemptsUsed: number,
  maxGuesses: number
): void {
  const size = canvas.width;
  const cx = size / 2;
  const cy = size / 2;
  const ctx = canvas.getContext("2d")!;

  const isDone = phase === "won" || phase === "lost";
  const currentNum = Math.min(attemptsUsed + 1, maxGuesses);

  // Aged parchment paper base
  const grad = ctx.createRadialGradient(cx, cy, 40, cx, cy, size * 0.52);
  grad.addColorStop(0, "#ede2c9");
  grad.addColorStop(0.75, "#ddd0b2");
  grad.addColorStop(1, "#baa986");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle paper grain & vignette ring
  ctx.strokeStyle = "rgba(38, 28, 20, 0.28)";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.455, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = "rgba(38, 28, 20, 0.18)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.24, 0, Math.PI * 2);
  ctx.stroke();

  // 6 finger hole target wells on the face plate
  const ringRadius = size * 0.345;
  DIAL_ANGLES_DEG.forEach((deg, idx) => {
    const holeNum = idx + 1;
    const rad = (deg * Math.PI) / 180;
    const hx = cx + ringRadius * Math.cos(rad);
    const hy = cy + ringRadius * Math.sin(rad);
    const isUsed = holeNum <= attemptsUsed;
    const isCurrent = holeNum === currentNum && !isDone;

    ctx.beginPath();
    ctx.arc(hx, hy, 42, 0, Math.PI * 2);
    if (isUsed) {
      ctx.fillStyle = "#1c1816";
      ctx.fill();
      ctx.strokeStyle = "#4a3f34";
      ctx.lineWidth = 3;
      ctx.stroke();
    } else if (isCurrent) {
      ctx.fillStyle = "#e8a838";
      ctx.fill();
      ctx.strokeStyle = "#1c1816";
      ctx.lineWidth = 5;
      ctx.stroke();
    } else {
      ctx.fillStyle = "#cfc2a4";
      ctx.fill();
      ctx.strokeStyle = "rgba(30, 24, 18, 0.45)";
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    ctx.fillStyle = isUsed ? "#7e7467" : "#181412";
    ctx.font = "700 38px 'Courier Prime', monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(holeNum), hx, hy + 2);
  });

  // Vintage center number card
  ctx.beginPath();
  ctx.arc(cx, cy, 92, 0, Math.PI * 2);
  ctx.fillStyle = "#191513";
  ctx.fill();
  ctx.strokeStyle = "#b58b47";
  ctx.lineWidth = 6;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, 78, 0, Math.PI * 2);
  ctx.fillStyle = "#eee4ce";
  ctx.fill();

  const labelNum = isDone ? String(attemptsUsed) : String(currentNum);
  ctx.fillStyle = "#171311";
  ctx.font = "700 76px 'Courier Prime', monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(labelNum, cx, cy + 4);
}

function buildCoiledCordGeometry(
  start: THREE.Vector3,
  end: THREE.Vector3,
  turns = 16
): THREE.TubeGeometry {
  const pts: THREE.Vector3[] = [];
  const totalSamples = turns * 10;
  const dir = new THREE.Vector3().subVectors(end, start);
  const len = Math.max(0.4, dir.length());
  const sag = Math.max(0.18, 0.52 - len * 0.08);
  const coilRadius = Math.max(0.036, 0.068 - len * 0.008);

  const up = new THREE.Vector3(0, 1, 0);
  const tangent = dir.clone().normalize();
  const sideA = new THREE.Vector3().crossVectors(tangent, up);
  if (sideA.lengthSq() < 1e-4) sideA.set(1, 0, 0);
  sideA.normalize();
  const sideB = new THREE.Vector3().crossVectors(tangent, sideA).normalize();

  for (let i = 0; i <= totalSamples; i += 1) {
    const t = i / totalSamples;
    const base = new THREE.Vector3().lerpVectors(start, end, t);
    // Natural gravity catenary sag onto tabletop
    base.y = Math.max(0.08, base.y - Math.sin(t * Math.PI) * sag);

    const taper = Math.sin(Math.min(1, t * 7) * (Math.PI / 2)) *
      Math.sin(Math.min(1, (1 - t) * 7) * (Math.PI / 2));
    const angle = t * turns * Math.PI * 2;
    const r = coilRadius * taper;
    base.addScaledVector(sideA, Math.cos(angle) * r);
    base.addScaledVector(sideB, Math.sin(angle) * r);
    pts.push(base);
  }

  const curve = new THREE.CatmullRomCurve3(pts);
  return new THREE.TubeGeometry(curve, totalSamples, 0.024, 7, false);
}

function buildHandsetGroup(bakeliteMat: THREE.Material, darkMat: THREE.Material, brassMat: THREE.Material): THREE.Group {
  const handset = new THREE.Group();

  // Contoured arch bar spanning earpiece (-1.02) to mouthpiece (+1.02)
  const handleCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-1.02, -0.02, 0),
    new THREE.Vector3(-0.55, 0.22, 0.02),
    new THREE.Vector3(0, 0.28, 0.03),
    new THREE.Vector3(0.55, 0.22, 0.02),
    new THREE.Vector3(1.02, -0.02, 0),
  ]);
  const barGeo = new THREE.TubeGeometry(handleCurve, 36, 0.115, 16, false);
  const barMesh = new THREE.Mesh(barGeo, bakeliteMat);
  barMesh.scale.set(1, 0.85, 1.15);
  barMesh.castShadow = true;
  barMesh.receiveShadow = true;
  handset.add(barMesh);

  // Bell cup profile via LatheGeometry (authentic flared G1 handset)
  const makeCup = (xPos: number, tiltZ: number) => {
    const cupGroup = new THREE.Group();
    const pts = [
      new THREE.Vector2(0.01, 0.20),
      new THREE.Vector2(0.14, 0.20),
      new THREE.Vector2(0.22, 0.14),
      new THREE.Vector2(0.32, 0.02),
      new THREE.Vector2(0.34, -0.06),
      new THREE.Vector2(0.30, -0.10),
      new THREE.Vector2(0.24, -0.08),
      new THREE.Vector2(0.01, -0.08),
    ];
    const cupGeo = new THREE.LatheGeometry(pts, 32);
    const cupMesh = new THREE.Mesh(cupGeo, bakeliteMat);
    cupMesh.castShadow = true;
    cupMesh.receiveShadow = true;
    cupGroup.add(cupMesh);

    const grillMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.22, 0.22, 0.03, 24),
      darkMat
    );
    grillMesh.position.y = -0.085;
    cupGroup.add(grillMesh);

    const ringAccent = new THREE.Mesh(
      new THREE.TorusGeometry(0.23, 0.012, 8, 28),
      brassMat
    );
    ringAccent.rotation.x = Math.PI / 2;
    ringAccent.position.y = -0.092;
    cupGroup.add(ringAccent);

    cupGroup.position.set(xPos, -0.04, 0.02);
    cupGroup.rotation.z = tiltZ;
    return cupGroup;
  };

  handset.add(makeCup(-1.02, -0.26));
  handset.add(makeCup(1.02, 0.26));

  return handset;
}

function buildPhoneBodyGroup(
  bakeliteMat: THREE.Material,
  darkMat: THREE.Material,
  brassMat: THREE.Material
): {
  body: THREE.Group;
  plungers: [THREE.Mesh, THREE.Mesh];
  dialGroup: THREE.Group;
  fingerWheel: THREE.Mesh;
} {
  const body = new THREE.Group();

  // Heavy lower base plate + 4 rubber feet
  const baseShape = new THREE.Shape();
  const bw = 0.96;
  const bd = 1.12;
  const br = 0.20;
  baseShape.moveTo(-bw + br, -bd);
  baseShape.lineTo(bw - br, -bd);
  baseShape.quadraticCurveTo(bw, -bd, bw, -bd + br);
  baseShape.lineTo(bw, bd - br);
  baseShape.quadraticCurveTo(bw, bd, bw - br, bd);
  baseShape.lineTo(-bw + br, bd);
  baseShape.quadraticCurveTo(-bw, bd, -bw, bd - br);
  baseShape.lineTo(-bw, -bd + br);
  baseShape.quadraticCurveTo(-bw, -bd, -bw + br, -bd);

  const baseGeo = new THREE.ExtrudeGeometry(baseShape, {
    depth: 0.22,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.05,
    bevelSegments: 4,
  });
  baseGeo.rotateX(Math.PI / 2);
  const baseMesh = new THREE.Mesh(baseGeo, bakeliteMat);
  baseMesh.position.y = 0.29;
  baseMesh.castShadow = true;
  baseMesh.receiveShadow = true;
  body.add(baseMesh);

  for (const [fx, fz] of [
    [-0.78, -0.92],
    [0.78, -0.92],
    [-0.78, 0.92],
    [0.78, 0.92],
  ] as Array<[number, number]>) {
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.05, 16), darkMat);
    foot.position.set(fx, 0.025, fz);
    foot.castShadow = true;
    body.add(foot);
  }

  // Sculpted sloped main shell (side profile extruded along X)
  const sideProfile = new THREE.Shape();
  sideProfile.moveTo(-1.05, 0.24);
  sideProfile.lineTo(1.05, 0.24);
  sideProfile.lineTo(0.98, 0.40);
  sideProfile.lineTo(0.02, 0.82);
  sideProfile.lineTo(-0.26, 0.98);
  sideProfile.lineTo(-0.78, 0.98);
  sideProfile.lineTo(-0.98, 0.68);
  sideProfile.closePath();

  const shellGeo = new THREE.ExtrudeGeometry(sideProfile, {
    depth: 1.54,
    bevelEnabled: true,
    bevelThickness: 0.14,
    bevelSize: 0.08,
    bevelSegments: 6,
  });
  shellGeo.center();
  shellGeo.rotateY(-Math.PI / 2);
  const shellMesh = new THREE.Mesh(shellGeo, bakeliteMat);
  shellMesh.position.set(0, 0.63, -0.02);
  shellMesh.castShadow = true;
  shellMesh.receiveShadow = true;
  body.add(shellMesh);

  // Twin cradle horns (left & right front/back supports)
  const hornGeo = new THREE.CylinderGeometry(0.055, 0.085, 0.30, 14);
  for (const hx of [-0.58, 0.58]) {
    for (const hz of [-0.60, -0.32]) {
      const horn = new THREE.Mesh(hornGeo, bakeliteMat);
      horn.position.set(hx, 1.22, hz);
      horn.rotation.z = hx < 0 ? 0.10 : -0.10;
      horn.castShadow = true;
      body.add(horn);
    }
  }

  // Twin brass switchhook plungers
  const plungerGeo = new THREE.CylinderGeometry(0.052, 0.052, 0.26, 14);
  const plungerLeft = new THREE.Mesh(plungerGeo, brassMat);
  const plungerRight = new THREE.Mesh(plungerGeo, brassMat);
  plungerLeft.position.set(-0.34, 0.99, -0.45);
  plungerRight.position.set(0.34, 0.99, -0.45);
  plungerLeft.castShadow = true;
  plungerRight.castShadow = true;
  body.add(plungerLeft, plungerRight);

  // Brass cord grommet on left skirt
  const grommet = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.08, 16), brassMat);
  grommet.rotation.z = Math.PI / 2;
  grommet.position.set(-1.02, 0.24, 0.08);
  body.add(grommet);

  // Sloped Dial Assembly Group (proudly seated on the front slope)
  const dialGroup = new THREE.Group();
  dialGroup.position.set(0, 0.78, 0.49);
  dialGroup.rotation.x = -Math.PI / 2 + 0.42;
  body.add(dialGroup);

  // Recessed bakelite dial collar housing lifting the bezel cleanly out of the slope
  const collar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.60, 0.64, 0.14, 48),
    bakeliteMat
  );
  collar.rotation.x = Math.PI / 2;
  collar.position.z = -0.05;
  collar.castShadow = true;
  collar.receiveShadow = true;
  dialGroup.add(collar);

  // Brushed brass outer dial bezel
  const bezel = new THREE.Mesh(new THREE.TorusGeometry(0.57, 0.038, 16, 48), brassMat);
  bezel.position.z = 0.025;
  bezel.castShadow = true;
  dialGroup.add(bezel);

  // Finger wheel (extruded disc with 6 circular finger holes)
  const wheelShape = new THREE.Shape();
  wheelShape.absarc(0, 0, 0.535, 0, Math.PI * 2, false);
  for (const deg of DIAL_ANGLES_DEG) {
    const rad = (deg * Math.PI) / 180;
    const hx = 0.345 * Math.cos(rad);
    const hy = -0.345 * Math.sin(rad); // canvas Y down -> local +Y up
    const hole = new THREE.Path();
    hole.absarc(hx, hy, 0.084, 0, Math.PI * 2, true);
    wheelShape.holes.push(hole);
  }
  // Center cutout for vintage brass number hub
  const centerHole = new THREE.Path();
  centerHole.absarc(0, 0, 0.19, 0, Math.PI * 2, true);
  wheelShape.holes.push(centerHole);

  const wheelGeo = new THREE.ExtrudeGeometry(wheelShape, {
    depth: 0.044,
    bevelEnabled: true,
    bevelThickness: 0.01,
    bevelSize: 0.01,
    bevelSegments: 3,
  });
  const wheelMat = new THREE.MeshPhysicalMaterial({
    color: 0xe8ddc2,
    transparent: true,
    opacity: 0.48,
    roughness: 0.14,
    metalness: 0.08,
    clearcoat: 0.92,
  });
  const fingerWheel = new THREE.Mesh(wheelGeo, wheelMat);
  fingerWheel.position.z = 0.032;
  fingerWheel.castShadow = true;
  dialGroup.add(fingerWheel);

  // Center brushed brass retaining ring around the guess number card
  const centerRing = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.016, 12, 36), brassMat);
  centerRing.position.z = 0.042;
  dialGroup.add(centerRing);

  // Brass finger stop mounted at ~4 o'clock
  const stopCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.48, -0.33, 0.025),
    new THREE.Vector3(0.47, -0.31, 0.115),
    new THREE.Vector3(0.32, -0.21, 0.105),
  ]);
  const stopMesh = new THREE.Mesh(
    new THREE.TubeGeometry(stopCurve, 12, 0.019, 8, false),
    brassMat
  );
  stopMesh.castShadow = true;
  dialGroup.add(stopMesh);

  return {
    body,
    plungers: [plungerLeft, plungerRight],
    dialGroup,
    fingerWheel,
  };
}

export function RotaryPhone3D({
  phase,
  attemptsUsed,
  maxGuesses,
  dialSpinCount,
  onStartCall,
  onPickUp,
}: RotaryPhone3DProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [webglReady] = useState<boolean>(() => canCreateWebGLContext());

  const phaseRef = useRef(phase);
  const attemptsRef = useRef(attemptsUsed);
  const maxGuessesRef = useRef(maxGuesses);
  const dialSpinCountRef = useRef(dialSpinCount);
  const onStartCallRef = useRef(onStartCall);
  const onPickUpRef = useRef(onPickUp);

  phaseRef.current = phase;
  attemptsRef.current = attemptsUsed;
  maxGuessesRef.current = maxGuesses;
  dialSpinCountRef.current = dialSpinCount;
  onStartCallRef.current = onStartCall;
  onPickUpRef.current = onPickUp;

  const dialTextureRef = useRef<{
    canvas: HTMLCanvasElement;
    tex: THREE.CanvasTexture;
  } | null>(null);
  const spinTriggeredRef = useRef<number>(dialSpinCount);
  const spinAnimRef = useRef<{ active: boolean; elapsed: number }>({
    active: false,
    elapsed: 0,
  });

  useEffect(() => {
    if (dialSpinCount > spinTriggeredRef.current) {
      spinTriggeredRef.current = dialSpinCount;
      spinAnimRef.current = { active: true, elapsed: 0 };
    }
  }, [dialSpinCount]);

  useEffect(() => {
    const dt = dialTextureRef.current;
    if (!dt) return;
    paintDialCanvas(dt.canvas, phase, attemptsUsed, maxGuesses);
    dt.tex.needsUpdate = true;
  }, [phase, attemptsUsed, maxGuesses]);

  useEffect(() => {
    if (!webglReady) return;
    const host = hostRef.current;
    if (!host) return;

    const width = Math.max(240, host.clientWidth || 560);
    const height = Math.max(220, host.clientHeight || 480);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.25;

    const canvas = renderer.domElement;
    canvas.className = "phone-canvas";
    canvas.setAttribute("aria-hidden", "true");
    host.appendChild(canvas);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(ROOM_COLOR);
    scene.fog = new THREE.FogExp2(ROOM_COLOR, 0.055);

    const camera = new THREE.PerspectiveCamera(35, width / height, 0.1, 40);
    let pullback = frameCamera(camera, width, height);
    camera.position.set(0.18, 2.75, 4.15 * pullback);
    camera.lookAt(0, 0.68, 0.06);

    // Lamp-lit study after dark: warm ambient bounce off wood and paper
    const hemi = new THREE.HemisphereLight(0x8a5f3c, 0x1c120b, 0.8);
    scene.add(hemi);

    // A shaded pendant lamp over the desk: the main light in the room
    const { lamp, bulb, bulbMat, halo } = buildLamp();
    scene.add(lamp);
    const bulbWorld = new THREE.Vector3();

    const spot = new THREE.SpotLight(0xffbf7a, SPOT_BASE, 18, 0.95, 0.9, 1.5);
    spot.position.set(LAMP_PIVOT.x, LAMP_PIVOT.y - LAMP_LENGTH, LAMP_PIVOT.z);
    spot.target.position.set(0, 0.55, 0.1);
    spot.castShadow = true;
    spot.shadow.mapSize.set(1024, 1024);
    spot.shadow.bias = -0.0005;
    scene.add(spot, spot.target);

    // Soft warm fill from off to the back, like a second lamp across the room
    const rim = new THREE.DirectionalLight(0xc0804a, 0.5);
    rim.position.set(-3.4, 2.4, -2.8);
    scene.add(rim);

    const dialGlow = new THREE.PointLight(0xf0ad42, 0.45, 2.2);
    dialGlow.position.set(0, 1.22, 0.78);
    scene.add(dialGlow);

    // Weathered tabletop
    const wood = createWoodTextures();
    const tableMat = new THREE.MeshStandardMaterial({
      map: wood.map,
      bumpMap: wood.bump,
      bumpScale: 0.028,
      roughness: 0.84,
      metalness: 0.04,
    });
    const table = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), tableMat);
    table.rotation.x = -Math.PI / 2;
    table.receiveShadow = true;
    scene.add(table);

    // Phone Materials
    const bakeliteBump = createBakeliteBumpTexture();
    const bakeliteMat = new THREE.MeshPhysicalMaterial({
      color: 0x721614,
      roughness: 0.24,
      metalness: 0.05,
      clearcoat: 0.78,
      clearcoatRoughness: 0.16,
      bumpMap: bakeliteBump,
      bumpScale: 0.004,
    });
    const darkMat = new THREE.MeshStandardMaterial({
      color: 0x161312,
      roughness: 0.72,
      metalness: 0.1,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xc29848,
      roughness: 0.34,
      metalness: 0.82,
    });

    const phoneRoot = new THREE.Group();
    scene.add(phoneRoot);

    const { body, plungers, dialGroup, fingerWheel } = buildPhoneBodyGroup(
      bakeliteMat,
      darkMat,
      brassMat
    );
    phoneRoot.add(body);

    // Aged live-updated dial face texture
    const dialCanvas = document.createElement("canvas");
    dialCanvas.width = 512;
    dialCanvas.height = 512;
    paintDialCanvas(dialCanvas, phaseRef.current, attemptsRef.current, maxGuessesRef.current);
    const dialTex = new THREE.CanvasTexture(dialCanvas);
    dialTex.colorSpace = THREE.SRGBColorSpace;
    dialTextureRef.current = { canvas: dialCanvas, tex: dialTex };
    // Canvas text paints with fallback faces until the webfonts land
    let disposed = false;
    void document.fonts?.ready.then(() => {
      if (disposed) return;
      paintDialCanvas(dialCanvas, phaseRef.current, attemptsRef.current, maxGuessesRef.current);
      dialTex.needsUpdate = true;
    });

    const dialFace = new THREE.Mesh(
      new THREE.CircleGeometry(0.545, 48),
      new THREE.MeshStandardMaterial({
        map: dialTex,
        roughness: 0.56,
        metalness: 0.04,
      })
    );
    dialFace.position.z = 0.022;
    dialFace.receiveShadow = true;
    dialGroup.add(dialFace);

    // Handset
    const handset = buildHandsetGroup(bakeliteMat, darkMat, brassMat);
    const cradlePos = new THREE.Vector3(0, 1.38, -0.44);
    const cradleRot = new THREE.Euler(0.18, 0, 0);
    // At the player's ear: stood upright and carried out of frame beside the camera
    const earPos = new THREE.Vector3();
    const earRig = new THREE.PerspectiveCamera();
    const liftedRot = new THREE.Euler(0.1, 0.7, 1.35);
    handset.position.copy(cradlePos);
    handset.rotation.copy(cradleRot);
    phoneRoot.add(handset);

    // Helical coiled cord attached from base grommet to handset earpiece
    const cordStart = new THREE.Vector3(-1.05, 0.24, 0.08);
    const cordMat = new THREE.MeshPhysicalMaterial({
      color: 0x5c110f,
      roughness: 0.32,
      clearcoat: 0.5,
    });
    const cordEnd = new THREE.Vector3(-1.02, 1.24, -0.42);
    let cordMesh = new THREE.Mesh(buildCoiledCordGeometry(cordStart, cordEnd), cordMat);
    cordMesh.castShadow = true;
    phoneRoot.add(cordMesh);
    const lastCordEnd = cordEnd.clone();

    // Pointer hover & click raycasting
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2(0, 0);
    let hoverParallaxX = 0;
    let hoverParallaxY = 0;

    const updatePointer = (ev: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -(((ev.clientY - rect.top) / rect.height) * 2 - 1);
      pointerNdc.set(nx, ny);
      hoverParallaxX = nx * 0.11;
      hoverParallaxY = ny * 0.07;

      const curPhase = phaseRef.current;
      if (curPhase === "idle" || curPhase === "ringing") {
        raycaster.setFromCamera(pointerNdc, camera);
        const hits = raycaster.intersectObjects([handset, body], true);
        canvas.style.cursor = hits.length > 0 ? "pointer" : "default";
      } else {
        canvas.style.cursor = "default";
      }
    };

    const handleCanvasClick = (ev: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -(((ev.clientY - rect.top) / rect.height) * 2 - 1);
      raycaster.setFromCamera(new THREE.Vector2(nx, ny), camera);
      const hits = raycaster.intersectObjects([handset, body], true);
      if (hits.length === 0) return;

      if (phaseRef.current === "idle") {
        onStartCallRef.current?.();
      } else if (phaseRef.current === "ringing") {
        onPickUpRef.current?.();
      }
    };

    canvas.addEventListener("pointermove", updatePointer);
    canvas.addEventListener("click", handleCanvasClick);

    const resizeObserver = new ResizeObserver(() => {
      const w = Math.max(240, host.clientWidth);
      const h = Math.max(220, host.clientHeight);
      pullback = frameCamera(camera, w, h);
      renderer.setSize(w, h);
    });
    resizeObserver.observe(host);

    // Animation state
    let liftBlend = phaseRef.current === "call" ? 1 : 0;
    let prevTime = performance.now();
    let rafId = 0;
    const reduced = prefersReducedMotion();
    // Lamp power: full, or dimmed once the line goes dead
    let power = phaseRef.current === "lost" ? DEAD_LINE_POWER : 1;
    let ringStartSec: number | null = null;

    const animate = (now: number) => {
      rafId = window.requestAnimationFrame(animate);
      const dt = Math.min(0.05, (now - prevTime) / 1000);
      prevTime = now;
      const tSec = now / 1000;

      const curPhase = phaseRef.current;
      const targetLift = curPhase === "call" ? 1 : 0;
      liftBlend = reduced
        ? targetLift
        : THREE.MathUtils.clamp(liftBlend + Math.sign(targetLift - liftBlend) * (dt / LIFT_S), 0, 1);

      // The ear sits just left of the call camera's resting view (no mouse parallax,
      // so the cord is not rebuilt on every pointer move)
      earRig.position.set(CALL_CAM_X, callCamY(pullback), CALL_CAM_Z * pullback);
      earRig.lookAt(CALL_LOOK);
      earRig.updateMatrixWorld();
      const earHalfH = EAR_DEPTH * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      earPos
        .set(-earHalfH * camera.aspect * EAR_SIDE, -earHalfH * 0.3, -EAR_DEPTH)
        .applyMatrix4(earRig.matrixWorld);
      phoneRoot.worldToLocal(earPos);

      // Up off the hooks first, then up to the ear; hanging up runs it backwards
      const rise = THREE.MathUtils.smoothstep(liftBlend, 0, 0.3);
      const swing = THREE.MathUtils.smoothstep(liftBlend, 0.15, 1);
      const liftY = cradlePos.y + 0.45 * rise;
      const basePos = new THREE.Vector3(
        THREE.MathUtils.lerp(cradlePos.x, earPos.x, swing),
        THREE.MathUtils.lerp(liftY, earPos.y, swing),
        THREE.MathUtils.lerp(cradlePos.z, earPos.z, swing)
      );
      const baseEuler = new THREE.Euler(
        THREE.MathUtils.lerp(cradleRot.x, liftedRot.x, swing),
        THREE.MathUtils.lerp(cradleRot.y, liftedRot.y, swing),
        THREE.MathUtils.lerp(cradleRot.z, liftedRot.z, swing)
      );

      // Pendulum sway of the bulb; the light and its shadows follow it
      if (!reduced) {
        lamp.rotation.z = Math.sin(tSec * 0.55) * LAMP_SWING_RAD;
        lamp.rotation.x = Math.sin(tSec * 0.41 + 1.3) * LAMP_SWING_RAD * 0.6;
      }
      bulb.getWorldPosition(bulbWorld);
      spot.position.set(bulbWorld.x, bulbWorld.y + 0.05, bulbWorld.z);

      // A steady lamp; when the line goes dead, the light dims with it
      let flicker = 1;
      const targetPower = curPhase === "lost" ? DEAD_LINE_POWER : 1;
      power += (targetPower - power) * (reduced ? 1 : Math.min(1, dt * 1.5));
      flicker *= power;
      bulbMat.emissiveIntensity = BULB_EMISSIVE * flicker;
      halo.material.opacity = flicker;

      // The ring clock starts with the ringing phase, as the bell sound does
      if (curPhase !== "ringing") {
        ringStartSec = null;
      } else if (ringStartSec === null) {
        ringStartSec = tSec;
      }

      if (curPhase === "ringing" && !reduced && ringStartSec !== null) {
        const cycle = (tSec - ringStartSec) % RING_PERIOD_S;
        const burst = RING_STRIKES.some(([start, end]) => cycle >= start && cycle <= end);
        if (burst) {
          basePos.y += Math.abs(Math.sin(tSec * 64)) * 0.028;
          baseEuler.z += Math.sin(tSec * 72) * 0.042;
          phoneRoot.rotation.z = Math.sin(tSec * 52) * 0.012;
          spot.intensity = (SPOT_BASE + Math.sin(tSec * 48) * 2) * flicker;
        } else {
          phoneRoot.rotation.z *= 0.85;
          spot.intensity = SPOT_BASE * flicker;
        }
      } else {
        phoneRoot.rotation.z *= 0.85;
        spot.intensity = (curPhase === "call" ? SPOT_BASE * 1.12 : SPOT_BASE) * flicker;
      }

      handset.position.copy(basePos);
      handset.rotation.copy(baseEuler);

      // Rising twin switchhook plungers when handset lifts
      const plungerY = THREE.MathUtils.lerp(1.01, 1.22, liftBlend);
      plungers[0].position.y = plungerY;
      plungers[1].position.y = plungerY;

      // Mechanical finger wheel wind-and-return on wrong guesses
      if (spinAnimRef.current.active) {
        if (reduced) {
          spinAnimRef.current.active = false;
          fingerWheel.rotation.z = 0;
        } else {
          spinAnimRef.current.elapsed += dt;
          const dur = 0.62;
          const p = Math.min(1, spinAnimRef.current.elapsed / dur);
          if (p < 0.35) {
            const wind = p / 0.35;
            fingerWheel.rotation.z = -1.65 * Math.sin((wind * Math.PI) / 2);
          } else {
            const ret = (p - 0.35) / 0.65;
            fingerWheel.rotation.z = -1.65 * (1 - ret);
          }
          if (p >= 1) {
            spinAnimRef.current.active = false;
            fingerWheel.rotation.z = 0;
          }
        }
      }

      // Dynamic coiled cord follow when handset moves
      const localEarOffset = new THREE.Vector3(-1.02, -0.14, 0.02).applyEuler(handset.rotation);
      const currentCordEnd = handset.position.clone().add(localEarOffset);
      if (currentCordEnd.distanceToSquared(lastCordEnd) > 0.0004) {
        lastCordEnd.copy(currentCordEnd);
        const nextGeo = buildCoiledCordGeometry(cordStart, currentCordEnd);
        cordMesh.geometry.dispose();
        cordMesh.geometry = nextGeo;
      }

      // Subtle camera focus & mouse parallax
      const inCall = curPhase === "call";
      const targetCamZ = (inCall ? CALL_CAM_Z : 4.38) * pullback;
      const targetCamY = inCall ? callCamY(pullback) : 0.78 + (2.8 - 0.78) * pullback;
      const desiredX = (inCall ? CALL_CAM_X : 0.08) + (reduced ? 0 : hoverParallaxX);
      const desiredY = targetCamY + (reduced ? 0 : hoverParallaxY);
      camera.position.x += (desiredX - camera.position.x) * Math.min(1, dt * 4);
      camera.position.y += (desiredY - camera.position.y) * Math.min(1, dt * 4);
      camera.position.z += (targetCamZ - camera.position.z) * Math.min(1, dt * 4);
      if (inCall) {
        camera.lookAt(CALL_LOOK);
      } else {
        camera.lookAt(-0.05, 0.78, 0.12);
      }

      renderer.render(scene, camera);
    };

    rafId = window.requestAnimationFrame(animate);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      canvas.removeEventListener("pointermove", updatePointer);
      canvas.removeEventListener("click", handleCanvasClick);
      dialTextureRef.current = null;
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        if (mesh.material) {
          if (Array.isArray(mesh.material)) {
            mesh.material.forEach((m) => m.dispose());
          } else {
            mesh.material.dispose();
          }
        }
      });
      halo.material.map?.dispose();
      wood.map.dispose();
      wood.bump.dispose();
      bakeliteBump.dispose();
      dialTex.dispose();
      renderer.dispose();
      if (canvas.parentElement === host) {
        host.removeChild(canvas);
      }
    };
  }, [webglReady]);

  const isDone = phase === "won" || phase === "lost";
  const guessNum = Math.min(attemptsUsed + 1, maxGuesses);
  const dialLabel = isDone
    ? `${attemptsUsed} of ${maxGuesses} guesses used`
    : `Guess ${guessNum} of ${maxGuesses}`;

  return (
    <div className="phone-3d-frame">
      <div
        ref={hostRef}
        className={`phone-3d-host${phase === "ringing" ? " is-ringing" : ""}`}
      >
        {!webglReady ? (
          <div className="phone-fallback">
            {phase === "idle" && onStartCall ? (
              <button
                type="button"
                className="phone-fallback-btn"
                onClick={onStartCall}
                aria-label="Start call from telephone"
              >
                Start call
              </button>
            ) : phase === "ringing" && onPickUp ? (
              <button
                type="button"
                className="phone-fallback-btn"
                onClick={onPickUp}
                aria-label="Pick up handset"
              >
                Pick up handset
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="sr-only" role="img" aria-label={dialLabel} />
    </div>
  );
}
