import * as THREE from "three";
import type { TravelMode } from "@video-editor/shared";

/**
 * Build sleek procedural 3D PBR vehicle meshes oriented along +Z (forward) with +Y (up).
 * Scaled to unit length ~1.0 so the globe renderer scales cleanly by camera altitude.
 */
export function createPlaneMesh(accentHex = 0x38bdf8): THREE.Group {
  const g = new THREE.Group();

  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    metalness: 0.22,
    roughness: 0.18,
    emissive: 0x3b4d6b,
    emissiveIntensity: 0.34,
  });
  const wingMat = new THREE.MeshStandardMaterial({
    color: 0xf1f5f9,
    metalness: 0.28,
    roughness: 0.2,
    emissive: 0x26354d,
    emissiveIntensity: 0.28,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    metalness: 0.25,
    roughness: 0.22,
    emissive: accentHex,
    emissiveIntensity: 0.55,
  });
  const darkMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    metalness: 0.65,
    roughness: 0.16,
  });

  // Sleek tapered 787 fuselage along +Z
  const fuselage = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.052, 0.86, 20), bodyMat);
  fuselage.rotation.x = Math.PI / 2;
  g.add(fuselage);

  // Aerodynamic nose cone (+Z forward)
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.056, 18, 14), bodyMat);
  nose.scale.set(1, 0.9, 2.45);
  nose.position.set(0, -0.003, 0.43);
  g.add(nose);

  // Sleek tail cone (-Z aft)
  const tailCone = new THREE.Mesh(new THREE.ConeGeometry(0.052, 0.34, 18), bodyMat);
  tailCone.rotation.x = -Math.PI / 2;
  tailCone.position.set(0, 0.006, -0.60);
  g.add(tailCone);

  // Cockpit wrap windshield
  const cockpit = new THREE.Mesh(new THREE.SphereGeometry(0.046, 14, 10), darkMat);
  cockpit.scale.set(0.95, 0.48, 1.3);
  cockpit.position.set(0, 0.032, 0.44);
  g.add(cockpit);

  // Gracefully swept-back Dreamliner wings (shape +Y -> world +Z forward via +PI/2 rotX)
  const makeWing = (side: 1 | -1) => {
    const shape = new THREE.Shape();
    shape.moveTo(0, 0.14);
    shape.lineTo(side * 0.66, -0.22);
    shape.lineTo(side * 0.63, -0.28);
    shape.lineTo(0, -0.06);
    shape.closePath();
    const geom = new THREE.ExtrudeGeometry(shape, { depth: 0.014, bevelEnabled: false });
    const mesh = new THREE.Mesh(geom, wingMat);
    mesh.rotation.x = Math.PI / 2;
    mesh.position.set(0, 0.004, 0.05);
    g.add(mesh);

    // Swept raked wingtip accent
    const wl = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.055, 0.06), accentMat);
    wl.position.set(side * 0.645, 0.022, -0.20);
    wl.rotation.z = -side * 0.32;
    g.add(wl);

    // Underwing turbofan nacelles (twin high-bypass engines)
    const eng = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.024, 0.15, 14), wingMat);
    eng.rotation.x = Math.PI / 2;
    eng.position.set(side * 0.21, -0.032, 0.02);
    g.add(eng);
    const intake = new THREE.Mesh(new THREE.CircleGeometry(0.024, 12), darkMat);
    intake.position.set(side * 0.21, -0.032, 0.096);
    g.add(intake);
  };
  makeWing(1);
  makeWing(-1);

  // Swept-back horizontal tailplanes (-Z aft)
  const makeTailplane = (side: 1 | -1) => {
    const shape = new THREE.Shape();
    shape.moveTo(0, 0.05);
    shape.lineTo(side * 0.22, -0.10);
    shape.lineTo(side * 0.20, -0.14);
    shape.lineTo(0, -0.05);
    shape.closePath();
    const mesh = new THREE.Mesh(
      new THREE.ExtrudeGeometry(shape, { depth: 0.01, bevelEnabled: false }),
      wingMat
    );
    mesh.rotation.x = Math.PI / 2;
    mesh.position.set(0, 0.016, -0.54);
    g.add(mesh);
  };
  makeTailplane(1);
  makeTailplane(-1);

  // Swept vertical tail fin (blue airline livery, cleanly at -Z tail!)
  const finShape = new THREE.Shape();
  finShape.moveTo(0, 0);
  finShape.lineTo(0.18, 0);
  finShape.lineTo(0.24, 0.20);
  finShape.lineTo(0.14, 0.20);
  finShape.closePath();
  const fin = new THREE.Mesh(
    new THREE.ExtrudeGeometry(finShape, { depth: 0.012, bevelEnabled: false }),
    accentMat
  );
  // With rotY = +PI/2, shape +X maps to world -Z (sweeping aft!)
  fin.rotation.y = Math.PI / 2;
  fin.position.set(-0.006, 0.016, -0.44);
  g.add(fin);

  return g;
}

export function createTrainMesh(accentHex = 0x10b981): THREE.Group {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0xeef6f2,
    metalness: 0.35,
    roughness: 0.25,
    emissive: 0x09241b,
    emissiveIntensity: 0.25,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    metalness: 0.25,
    roughness: 0.3,
    emissive: accentHex,
    emissiveIntensity: 0.55,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x0f1a24,
    metalness: 0.7,
    roughness: 0.15,
  });

  // Main bullet train body
  const car = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.16, 0.85), bodyMat);
  car.position.set(0, 0.09, -0.05);
  g.add(car);

  // Aerodynamic nose cone
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.28, 14), bodyMat);
  nose.rotation.x = Math.PI / 2;
  nose.scale.set(0.85, 1, 0.72);
  nose.position.set(0, 0.07, 0.5);
  g.add(nose);

  // Glowing emerald roof livery stripe
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.032, 0.88), accentMat);
  stripe.position.set(0, 0.175, -0.04);
  g.add(stripe);

  // Dark window band
  const win = new THREE.Mesh(new THREE.BoxGeometry(0.186, 0.05, 0.78), glassMat);
  win.position.set(0, 0.115, -0.02);
  g.add(win);

  return g;
}

export function createBusMesh(accentHex = 0xf59e0b): THREE.Group {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0xfff8eb,
    metalness: 0.25,
    roughness: 0.3,
    emissive: 0x2b1a04,
    emissiveIntensity: 0.2,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    metalness: 0.25,
    roughness: 0.3,
    emissive: accentHex,
    emissiveIntensity: 0.55,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x101826,
    metalness: 0.7,
    roughness: 0.18,
  });

  const body = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.19, 0.72), bodyMat);
  body.position.set(0, 0.11, 0);
  g.add(body);

  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.208, 0.055, 0.73), accentMat);
  stripe.position.set(0, 0.065, 0);
  g.add(stripe);

  const windows = new THREE.Mesh(new THREE.BoxGeometry(0.205, 0.075, 0.66), glassMat);
  windows.position.set(0, 0.14, 0.015);
  g.add(windows);

  return g;
}

export function createCarMesh(accentHex = 0xa78bfa): THREE.Group {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    metalness: 0.4,
    roughness: 0.22,
    emissive: accentHex,
    emissiveIntensity: 0.4,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x111726,
    metalness: 0.7,
    roughness: 0.16,
  });

  const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.095, 0.5), bodyMat);
  chassis.position.set(0, 0.06, 0);
  g.add(chassis);

  const cabin = new THREE.Mesh(new THREE.BoxGeometry(0.175, 0.08, 0.26), glassMat);
  cabin.position.set(0, 0.135, -0.02);
  g.add(cabin);

  return g;
}

export function createVehicleFleet(): Record<TravelMode, THREE.Group> {
  return {
    Flight: createPlaneMesh(0x38bdf8),
    Train: createTrainMesh(0x10b981),
    Bus: createBusMesh(0xf59e0b),
    Car: createCarMesh(0xa78bfa),
    Unknown: createPlaneMesh(0x94a3b8),
  };
}
