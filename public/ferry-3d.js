import * as THREE from "https://esm.sh/three@0.170.0";

const startX = -4.8;
const dockX = 5.1;
const dockDuration = 410;

function createSky() {
  const sky = new THREE.Mesh(new THREE.SphereGeometry(220, 24, 12), new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      indigo: { value: new THREE.Color("#171b40") },
      violet: { value: new THREE.Color("#65507f") },
      horizon: { value: new THREE.Color("#e5a1ab") },
    },
    vertexShader: `
      varying vec3 vWorld;
      void main() {
        vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 indigo;
      uniform vec3 violet;
      uniform vec3 horizon;
      varying vec3 vWorld;
      void main() {
        vec3 ray = normalize(vWorld - cameraPosition);
        float height = max(0.0, ray.y);
        vec3 color = mix(horizon, violet, smoothstep(0.0, 0.15, height));
        color = mix(color, indigo, smoothstep(0.03, 0.22, height));
        color = mix(color, violet, 0.35 * smoothstep(0.0, 0.035, -ray.y));
        float ribbons = sin(ray.y * 154.0 + sin(ray.x * 8.0) * 1.7)
                      + 0.5 * sin(ray.y * 263.0 + ray.x * 21.0);
        float clouds = smoothstep(0.45, 1.3, ribbons) * smoothstep(0.03, 0.10, height)
                     * (1.0 - smoothstep(0.10, 0.24, height));
        color = mix(color, horizon, clouds * 0.14);
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }
    `,
  }));
  sky.renderOrder = -1;
  return sky;
}

function createRainier() {
  const vertices = [];
  const sides = 10;
  const rings = [
    [0, 14, 7, 0.0],
    [2.4, 10.1, 5.5, -0.8],
    [5.8, 5.7, 3.6, 0.5],
    [9.5, 2.0, 1.7, 1.4],
    [10.0, 0.6, 0.6, 1.7],
  ];
  const ridge = [1.04, 1.16, 0.94, 1.24, 0.88, 1.15, 0.93, 1.09, 0.86, 1.22];
  for (const [level, [y, width, depth, shift]] of rings.entries()) {
    for (let side = 0; side < sides; side++) {
      const a = 2 * Math.PI * side / sides;
      const edge = ridge[(side + level) % sides];
      vertices.push(shift + width * edge * Math.cos(a), y + (edge - 1) * Math.min(y, 4),
        depth * edge * Math.sin(a));
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  const indices = [];
  for (let level = 0; level < rings.length - 1; level++) {
    const start = indices.length;
    for (let side = 0; side < sides; side++) {
      const lower = level * sides + side;
      const next = level * sides + (side + 1) % sides;
      indices.push(lower, lower + sides, next, next, lower + sides, next + sides);
    }
    geometry.addGroup(start, indices.length - start, level < 2 ? 0 : 1);
  }
  const top = (rings.length - 1) * sides;
  for (let side = 1; side < sides - 1; side++) indices.push(top, top + side + 1, top + side);
  geometry.addGroup(indices.length - (sides - 2) * 3, (sides - 2) * 3, 1);
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mountain = new THREE.Mesh(geometry, [
    new THREE.MeshLambertMaterial({ color: "#514665", flatShading: true }),
    new THREE.MeshLambertMaterial({ color: "#e9bac5", emissive: "#563742", flatShading: true }),
  ]);
  mountain.position.set(-22, -0.6, -56);
  return mountain;
}

function createWater() {
  const geometry = new THREE.PlaneGeometry(340, 240, 100, 72);
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, 0, -74);
  const material = new THREE.ShaderMaterial({
    uniforms: {
      time: { value: 0 },
      ferryX: { value: startX },
      foamAmount: { value: 1 },
      deep: { value: new THREE.Color("#232c54") },
      swell: { value: new THREE.Color("#56527d") },
      reflection: { value: new THREE.Color("#c6819c") },
      haze: { value: new THREE.Color("#ae829d") },
      foam: { value: new THREE.Color("#ecdff4") },
    },
    vertexShader: `
      uniform float time;
      varying vec3 vWater;
      void main() {
        vWater = position;
        vWater.y += 0.060 * sin(position.x * 0.68 + position.z * 1.2 - time * 1.45);
        vWater.y += 0.033 * sin(position.x * -0.92 + position.z * 1.8 + time * 1.12);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(vWater, 1.0);
      }
    `,
    fragmentShader: `
      uniform float time;
      uniform float ferryX;
      uniform float foamAmount;
      uniform vec3 deep;
      uniform vec3 swell;
      uniform vec3 reflection;
      uniform vec3 haze;
      uniform vec3 foam;
      varying vec3 vWater;
      void main() {
        vec2 p = vWater.xz;
        vec3 toCamera = cameraPosition - vWater;
        float distanceToCamera = length(toCamera);
        float ripple = sin(dot(p, vec2(1.7, 4.4)) - time * 2.1);
        float chop = sin(dot(p, vec2(-2.8, 7.0)) + time * 1.7);
        float wave = cos(dot(p, vec2(0.68, 1.2)) - time * 1.45);
        vec3 normal = normalize(vec3(-0.06 * wave - 0.025 * chop, 1.0,
                                      -0.22 * wave - 0.067 * ripple - 0.033 * chop));
        float grazing = pow(1.0 - max(0.0, dot(normal, normalize(toCamera))), 3.0);
        float reflectionOffset = p.x + 3.0 + 0.26 * p.y;
        float glow = exp(-0.015 * reflectionOffset * reflectionOffset);
        float glint = pow(max(0.0, 0.47 * ripple + 0.28 * wave + 0.25 * chop), 5.0);
        glint *= 1.0 - smoothstep(28.0, 74.0, distanceToCamera);
        vec3 color = mix(deep, swell, 0.22 + 0.40 * grazing + 0.13 * wave);
        color = mix(color, reflection, glow * (0.24 * grazing + 0.60 * glint));

        // Two broken crests spread behind the stern as the wake dissipates.
        float aft = ferryX - 3.1 - p.x;
        float crest = abs(abs(p.y) - (0.66 + 0.19 * aft));
        float trail = 1.0 - smoothstep(0.06, 0.27 + max(aft, 0.0) * 0.035, crest);
        float froth = smoothstep(-0.9, 0.8, ripple * 0.66 + chop * 0.34 + 0.2 * wave);
        trail *= smoothstep(-0.2, 0.6, aft) * exp(-max(aft, 0.0) * 0.25) * froth;
        float wash = 0.19 * exp(-2.0 * abs(p.y)) * exp(-max(aft, 0.0) * 0.43)
                   * smoothstep(-0.4, 0.6, aft) * froth;
        color = mix(color, foam, clamp((0.85 * trail + wash) * foamAmount, 0.0, 1.0));

        // The lit cabin leaves a rippled amber reflection along the near side.
        vec2 cabinOffset = p - vec2(ferryX, 1.65);
        float cabin = exp(-dot(cabinOffset * cabinOffset, vec2(0.26, 0.7)));
        color += vec3(0.39, 0.17, 0.07) * cabin * glint;
        color = mix(color, haze, smoothstep(24.0, 140.0, distanceToCamera));
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
  return new THREE.Mesh(geometry, material);
}

function createFerry() {
  const ferry = new THREE.Group();
  const white = new THREE.MeshLambertMaterial({ color: "#e3e6e1" });
  const green = new THREE.MeshLambertMaterial({ color: "#234f47" });
  const dark = new THREE.MeshLambertMaterial({ color: "#25293a" });
  const glass = new THREE.MeshLambertMaterial({
    color: "#ab7948", emissive: "#ffb45a", emissiveIntensity: 0.85,
  });
  const cube = new THREE.BoxGeometry();
  function box(material, x, y, z, width, height, depth) {
    const part = new THREE.Mesh(cube, material);
    part.position.set(x, y, z);
    part.scale.set(width, height, depth);
    ferry.add(part);
  }

  const hull = new THREE.Shape();
  hull.moveTo(-3.5, 0);
  hull.lineTo(-2.92, -0.95);
  hull.lineTo(2.92, -0.95);
  hull.lineTo(3.5, 0);
  hull.lineTo(2.92, 0.95);
  hull.lineTo(-2.92, 0.95);
  hull.closePath();
  for (const [material, y, height, scale] of [[green, -0.22, 0.38, 0.99], [white, 0.16, 0.30, 1]]) {
    const geometry = new THREE.ExtrudeGeometry(hull, { depth: height, bevelEnabled: false });
    geometry.rotateX(-Math.PI / 2);
    const part = new THREE.Mesh(geometry, material);
    part.position.y = y;
    part.scale.set(scale, 1, scale);
    ferry.add(part);
  }

  box(dark, 0, 0.47, 0, 6.45, 0.05, 1.57);
  box(white, 0, 0.73, 0, 5.63, 0.55, 1.48);
  box(green, 0, 1.02, 0, 5.78, 0.10, 1.61);
  box(white, 0, 1.24, 0, 4.82, 0.39, 1.30);
  box(white, 0, 1.49, 0, 5.02, 0.10, 1.45);
  for (const end of [-1, 1]) {
    box(white, end * 1.83, 1.70, 0, 0.85, 0.38, 1.03);
    box(dark, end * 1.83, 1.91, 0, 1.00, 0.09, 1.13);
    box(glass, end * 2.26, 1.74, 0, 0.025, 0.15, 0.77);
    box(dark, end * 3.25, 0.60, 0, 0.07, 0.23, 0.54);
  }
  box(green, 0.20, 1.76, 0, 0.48, 0.45, 0.53);
  box(dark, 0.20, 2.01, 0, 0.50, 0.09, 0.55);
  box(white, -1.83, 2.07, 0, 0.03, 0.28, 0.03);

  const lamps = new THREE.InstancedMesh(cube, glass, 60);
  const lamp = new THREE.Object3D();
  let index = 0;
  function light(x, y, z, width, height) {
    lamp.position.set(x, y, z);
    lamp.scale.set(width, height, 0.022);
    lamp.updateMatrix();
    lamps.setMatrixAt(index++, lamp.matrix);
  }

  for (const side of [-1, 1]) {
    for (let i = -6; i <= 6; i++) light(i * 0.39, 0.79, side * 0.74, 0.25, 0.20);
    for (let i = -5; i <= 5; i++) light(i * 0.39, 1.28, side * 0.65, 0.23, 0.16);
    for (const end of [-1, 1]) {
      for (let i = -1; i <= 1; i++) light(end * 1.83 + i * 0.23, 1.74, side * 0.52, 0.17, 0.14);
    }
  }
  ferry.add(lamps);
  return ferry;
}

export function createFerryScene(container, motion) {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  const context = canvas.getContext("webgl2", { alpha: false, antialias: true, powerPreference: "low-power" });
  if (!context) return null;

  const renderer = new THREE.WebGLRenderer({ canvas, context });
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog("#b087a2", 30, 154);
  const camera = new THREE.PerspectiveCamera(34, 16 / 7, 0.1, 280);
  const water = createWater();
  const ferry = createFerry();
  const light = new THREE.DirectionalLight("#ffd2c8", 1.65);
  light.position.set(-5, 7, 3);
  scene.add(createSky(), createRainier(), water, ferry, light, new THREE.HemisphereLight("#a6abeb", "#505267", 1.15));

  let elapsed = 0;
  let previousFrame = null;
  let frame = 0;
  let width = 0;
  let height = 0;
  let pixelRatio = 0;
  let inView = true;
  let disposed = false;
  let needsFrame = true;
  let docking;

  function draw() {
    const angle = 0.20 + 0.087 * Math.sin(elapsed * 0.33);
    camera.position.set(18.5 * Math.sin(angle), 3.7, 18.5 * Math.cos(angle));
    camera.lookAt(0, 1.15, -1.6);

    const crossing = 1 - Math.exp(-elapsed / 16);
    const arrival = docking ? Math.min(1, (elapsed - docking.at) / (dockDuration / 1000)) : 0;
    const x = docking
      ? THREE.MathUtils.lerp(docking.from, dockX, 1 - (1 - arrival) ** 3)
      : THREE.MathUtils.lerp(startX, dockX - 1, crossing);
    ferry.position.set(motion.matches ? -0.8 : x, 0.044 * Math.sin(elapsed * 1.8), 0);
    ferry.rotation.z = 0.018 * Math.sin(elapsed * 1.35);
    ferry.rotation.x = 0.025 * Math.sin(elapsed * 1.18);
    water.material.uniforms.time.value = elapsed;
    water.material.uniforms.ferryX.value = ferry.position.x;
    water.material.uniforms.foamAmount.value = 1 - 0.82 * arrival;
    renderer.render(scene, camera);
    needsFrame = false;
    if (!canvas.parentNode) container.prepend(canvas);
  }

  function resize() {
    const nextWidth = container.clientWidth;
    const nextHeight = container.clientHeight;
    const nextRatio = Math.min(window.devicePixelRatio || 1, 2);
    if (!nextWidth || !nextHeight || (width === nextWidth && height === nextHeight && pixelRatio === nextRatio)) {
      return;
    }
    width = nextWidth;
    height = nextHeight;
    pixelRatio = nextRatio;
    renderer.setDrawingBufferSize(width, height, pixelRatio);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    needsFrame = true;
  }

  function animate(now) {
    if (previousFrame !== null) elapsed += Math.min((now - previousFrame) / 1000, 0.1);
    previousFrame = now;
    draw();
    frame = requestAnimationFrame(animate);
  }

  function sync() {
    cancelAnimationFrame(frame);
    previousFrame = null;
    if (document.hidden || !inView) return;
    resize();
    if (motion.matches) {
      if (needsFrame) draw();
    } else {
      frame = requestAnimationFrame(animate);
    }
  }

  function motionChanged() {
    needsFrame = true;
    sync();
  }

  const sizeObserver = new ResizeObserver(() => {
    if (document.hidden || !inView) return;
    resize();
    if (motion.matches && needsFrame) draw();
  });
  const viewObserver = new IntersectionObserver(([entry]) => {
    if (inView === entry.isIntersecting) return;
    inView = entry.isIntersecting;
    sync();
  });

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frame);
    sizeObserver.disconnect();
    viewObserver.disconnect();
    document.removeEventListener("visibilitychange", sync);
    motion.removeEventListener("change", motionChanged);
    canvas.removeEventListener("webglcontextlost", dispose);
    const resources = new Set();
    scene.traverse((node) => {
      if (node.isInstancedMesh) node.dispose();
      if (!node.isMesh) return;
      resources.add(node.geometry);
      for (const material of [node.material].flat()) resources.add(material);
    });
    for (const resource of resources) resource.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  }

  canvas.addEventListener("webglcontextlost", dispose);
  document.addEventListener("visibilitychange", sync);
  motion.addEventListener("change", motionChanged);
  sizeObserver.observe(container);
  viewObserver.observe(container);
  sync();

  return {
    dock() {
      if (disposed || motion.matches || document.hidden || !inView || !canvas.parentNode) return;
      docking = { from: ferry.position.x, at: elapsed };
      return new Promise((resolve) => setTimeout(resolve, dockDuration));
    },
    dispose,
  };
}
