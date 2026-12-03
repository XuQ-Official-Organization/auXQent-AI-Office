import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.180.0/build/three.module.js";
import { OrbitControls } from "https://cdn.jsdelivr.net/npm/three@0.180.0/examples/jsm/controls/OrbitControls.js";

const host = document.getElementById("office-3d-host");
if (host) {
  try {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#111827");
    scene.fog = new THREE.Fog("#111827", 17, 31);

    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
    camera.position.set(11, 10, 13);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.7));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.domElement.setAttribute("aria-label", "Interactive 3D model of the XûQ Nexus AI office");
    host.appendChild(renderer.domElement);

    scene.add(new THREE.HemisphereLight("#dce8ff", "#22243b", 2.0));
    const key = new THREE.DirectionalLight("#fff0d2", 3.2);
    key.position.set(5, 12, 7);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    scene.add(key);
    const violet = new THREE.PointLight("#8e72ff", 18, 18);
    violet.position.set(0, 3.2, 0);
    scene.add(violet);

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(20, 15),
      new THREE.MeshStandardMaterial({ color: "#20283a", roughness: 0.78, metalness: 0.12 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.04;
    floor.receiveShadow = true;
    scene.add(floor);

    const grid = new THREE.GridHelper(20, 28, "#7867b5", "#39435a");
    grid.position.y = 0.005;
    grid.material.transparent = true;
    grid.material.opacity = 0.28;
    scene.add(grid);

    const wallMat = new THREE.MeshStandardMaterial({ color: "#29334a", roughness: 0.82 });
    function wall(w, h, d, x, y, z) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
      mesh.position.set(x, y, z);
      mesh.receiveShadow = true;
      scene.add(mesh);
    }
    wall(20, 4, 0.25, 0, 2, -7.5);
    wall(0.25, 4, 15, -10, 2, 0);
    wall(0.25, 4, 15, 10, 2, 0);

    const trim = new THREE.MeshStandardMaterial({ color: "#6e62a7", emissive: "#30245c", emissiveIntensity: 0.8 });
    for (let x = -8; x <= 8; x += 4) {
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.035, 3.2, 0.06), trim);
      strip.position.set(x, 2, -7.32);
      scene.add(strip);
    }

    const brainGroup = new THREE.Group();
    brainGroup.position.set(0, 1.95, -1.1);
    scene.add(brainGroup);
    const core = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.78, 2),
      new THREE.MeshStandardMaterial({ color: "#9c8bff", emissive: "#5d42d6", emissiveIntensity: 1.8, metalness: 0.35, roughness: 0.22 })
    );
    core.castShadow = true;
    brainGroup.add(core);
    for (let i = 0; i < 3; i++) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1.08 + i * 0.12, 0.018, 8, 100), new THREE.MeshStandardMaterial({ color: i === 1 ? "#73d9ff" : "#b6a7ff", emissive: "#5d42d6", emissiveIntensity: 0.8 }));
      ring.rotation.set(0.55 + i * 0.48, i * 0.7, 0.2);
      brainGroup.add(ring);
    }
    const brainLight = new THREE.PointLight("#9581ff", 28, 8);
    brainLight.position.set(0, 0, 0);
    brainGroup.add(brainLight);

    const deskMaterial = new THREE.MeshStandardMaterial({ color: "#35445f", roughness: 0.48, metalness: 0.24 });
    const topMaterial = new THREE.MeshStandardMaterial({ color: "#657493", roughness: 0.4, metalness: 0.18 });
    const screenMaterial = new THREE.MeshStandardMaterial({ color: "#5bcbef", emissive: "#1d83aa", emissiveIntensity: 1.1, roughness: 0.28 });
    const avatarMaterials = [
      new THREE.MeshStandardMaterial({ color: "#b8a7ff", emissive: "#45358d", emissiveIntensity: 0.7 }),
      new THREE.MeshStandardMaterial({ color: "#72d8d1", emissive: "#145b60", emissiveIntensity: 0.7 }),
      new THREE.MeshStandardMaterial({ color: "#f1bd78", emissive: "#74431b", emissiveIntensity: 0.6 }),
      new THREE.MeshStandardMaterial({ color: "#f18fae", emissive: "#6e2446", emissiveIntensity: 0.6 })
    ];
    const agentsGroup = new THREE.Group();
    scene.add(agentsGroup);

    function makeDesk(x, z, index, name) {
      const group = new THREE.Group();
      group.position.set(x, 0, z);
      const top = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.13, 0.86), topMaterial);
      top.position.y = 0.92;
      top.castShadow = true;
      top.receiveShadow = true;
      group.add(top);
      const legGeo = new THREE.BoxGeometry(0.09, 0.9, 0.09);
      for (const dx of [-0.65, 0.65]) for (const dz of [-0.32, 0.32]) {
        const leg = new THREE.Mesh(legGeo, deskMaterial);
        leg.position.set(dx, 0.45, dz);
        group.add(leg);
      }
      const monitor = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.38, 0.055), screenMaterial);
      monitor.position.set(0, 1.23, -0.2);
      group.add(monitor);
      const stand = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.18, 0.08), deskMaterial);
      stand.position.set(0, 1.04, -0.2);
      group.add(stand);
      const orb = new THREE.Mesh(new THREE.SphereGeometry(0.23, 20, 16), avatarMaterials[index % avatarMaterials.length]);
      orb.position.set(0, 1.72, 0.52);
      orb.castShadow = true;
      group.add(orb);
      const halo = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.018, 8, 32), new THREE.MeshBasicMaterial({ color: "#9b8aff" }));
      halo.position.copy(orb.position);
      halo.rotation.x = Math.PI / 2;
      group.add(halo);
      agentsGroup.add(group);
      return group;
    }

    function arrangeAgents(list = []) {
      while (agentsGroup.children.length) {
        const item = agentsGroup.children.pop();
        agentsGroup.remove(item);
      }
      const count = Math.max(4, Math.min(8, list.length || 4));
      const positions = [
        [-5.1, -3.7], [-1.8, -4.6], [1.8, -4.6], [5.1, -3.7],
        [-5.1, 2.2], [-1.8, 3.2], [1.8, 3.2], [5.1, 2.2]
      ];
      for (let i = 0; i < count; i++) makeDesk(...positions[i], i, list[i]?.name || "AI Agent");
    }
    arrangeAgents([]);

    // Meeting table and lounge seating complete the office floor.
    const table = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.25, 0.14, 48), topMaterial);
    table.position.set(0, 0.72, 4.95);
    table.castShadow = true;
    scene.add(table);
    const tableBase = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.28, 0.68, 20), deskMaterial);
    tableBase.position.set(0, 0.34, 4.95);
    scene.add(tableBase);
    for (let i = 0; i < 4; i++) {
      const angle = i * Math.PI / 2 + Math.PI / 4;
      const seat = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.58, 0.65), deskMaterial);
      seat.position.set(Math.cos(angle) * 2.0, 0.3, 4.95 + Math.sin(angle) * 2.0);
      seat.rotation.y = -angle;
      seat.castShadow = true;
      scene.add(seat);
    }

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.9, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.minDistance = 8;
    controls.maxDistance = 23;
    controls.maxPolarAngle = Math.PI * 0.48;
    controls.minPolarAngle = Math.PI * 0.18;
    controls.update();

    function resize() {
      const width = Math.max(1, host.clientWidth);
      const height = Math.max(1, host.clientHeight);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
    }
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    window.addEventListener("xuq:office-agents", (event) => {
      arrangeAgents(Array.isArray(event.detail?.agents) ? event.detail.agents : []);
    });

    const clock = new THREE.Clock();
    let frame = 0;
    function animate() {
      frame = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();
      brainGroup.rotation.y = t * 0.22;
      brainGroup.rotation.x = Math.sin(t * 0.28) * 0.08;
      core.scale.setScalar(1 + Math.sin(t * 1.6) * 0.035);
      agentsGroup.children.forEach((desk, index) => {
        const orb = desk.children[6];
        if (orb) orb.position.y = 1.72 + Math.sin(t * 1.4 + index) * 0.055;
      });
      controls.update();
      renderer.render(scene, camera);
    }
    animate();

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) cancelAnimationFrame(frame);
      else animate();
    });
  } catch (error) {
    console.error("3D office could not initialize:", error);
    host.innerHTML = '<div class="office-empty">3D view is unavailable in this browser. The workspace controls remain available.</div>';
  }
}
