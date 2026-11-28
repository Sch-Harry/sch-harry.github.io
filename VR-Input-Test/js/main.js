import * as THREE from 'three';

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------
const enterBtn  = document.getElementById('enter-vr');
const exportBtn = document.getElementById('export-csv');
const clearBtn  = document.getElementById('clear-data');
const statsEl   = document.getElementById('stats');
const csvBox    = document.getElementById('csv-out');

// ---------------------------------------------------------------------------
// Renderer / scene
// ---------------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x101014);

const camera = new THREE.PerspectiveCamera(
  70, window.innerWidth / window.innerHeight, 0.01, 20
);
camera.position.set(0, 1.5, 0);

// -- Stimulus target --------------------------------------------------------
const COLOR_IDLE = 0x2b6cff; // blue
const COLOR_HIT  = 0x2ecc71; // green

const targetMat = new THREE.MeshBasicMaterial({
  color: COLOR_IDLE,
  side: THREE.DoubleSide,
});
const target = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.4), targetMat);
target.position.set(0, 1.5, -1.2);
scene.add(target);

// -- 3D stats panel (visible inside VR, since the page UI is not) ----------
const panelCanvas = document.createElement('canvas');
panelCanvas.width  = 512;
panelCanvas.height = 256;
const panelCtx = panelCanvas.getContext('2d');

const panelTex = new THREE.CanvasTexture(panelCanvas);
panelTex.colorSpace = THREE.SRGBColorSpace;

const panel = new THREE.Mesh(
  new THREE.PlaneGeometry(0.8, 0.4),
  new THREE.MeshBasicMaterial({ map: panelTex, transparent: true })
);
panel.position.set(0, 1.0, -1.2);
scene.add(panel);

function drawPanel(lines) {
  panelCtx.clearRect(0, 0, panelCanvas.width, panelCanvas.height);
  panelCtx.fillStyle = 'rgba(0, 0, 0, 0.55)';
  panelCtx.fillRect(0, 0, panelCanvas.width, panelCanvas.height);
  panelCtx.fillStyle = '#e8e8e8';
  panelCtx.font = '24px monospace';
  panelCtx.textBaseline = 'top';
  lines.forEach((line, i) => panelCtx.fillText(line, 16, 16 + i * 30));
  panelTex.needsUpdate = true;
}
drawPanel(['No samples yet.']);

// ---------------------------------------------------------------------------
// Persistence
//
// `samples` is an array of objects:
//   { latency: number(ms), handedness: string, rayMode: string, refreshHz: number|null }
//
// Saved to this origin's localStorage so a reload (or a dropped session)
// doesn't lose data. Scoped to the origin, NOT to the participant — hit
// "Clear data" between participants.
// ---------------------------------------------------------------------------
const STORAGE_KEY = 'webxr-latency-samples-v1';

function loadSamples() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveSamples() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(samples));
  } catch {
    // Quota or private-mode failure. Data is still in memory; export still works.
  }
}

const samples = loadSamples();

// ---------------------------------------------------------------------------
// Latency collection
//
// `pending` holds the timestamp of an input event that has been applied to
// the scene but not yet rendered. The first frame rendered after the event
// is the first frame the change appears in, and that frame's
// `predictedDisplayTime` is our best proxy for "when the pixels light up".
// ---------------------------------------------------------------------------
let pending = null;   // { tInput, handedness, rayMode }
let isHit = false;

function latencies() {
  return samples.map((s) => s.latency);
}

function computeStats() {
  const vals = latencies();
  if (vals.length === 0) return null;

  const sorted = [...vals].sort((a, b) => a - b);
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  return {
    n: vals.length,
    mean,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    p95: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))],
  };
}

function refreshStats() {
  const s = computeStats();
  if (!s) {
    statsEl.textContent = 'No samples yet.';
    drawPanel(['No samples yet.']);
    exportBtn.disabled = true;
    return;
  }

  statsEl.textContent =
    `Samples : ${s.n}\n` +
    `Mean    : ${s.mean.toFixed(2)} ms\n` +
    `Min     : ${s.min.toFixed(2)} ms\n` +
    `p95     : ${s.p95.toFixed(2)} ms\n` +
    `Max     : ${s.max.toFixed(2)} ms`;

  drawPanel([
    `n    ${s.n}`,
    `mean ${s.mean.toFixed(1)} ms`,
    `min  ${s.min.toFixed(1)} ms`,
    `p95  ${s.p95.toFixed(1)} ms`,
    `max  ${s.max.toFixed(1)} ms`,
  ]);

  exportBtn.disabled = false;
}

function onSelectStart(event) {
  // XRInputSourceEvent.timeStamp is a DOMHighResTimeStamp in the same time
  // base as XRFrame.predictedDisplayTime. Fall back if it is ever 0.
  const tInput = event.timeStamp > 0 ? event.timeStamp : performance.now();
  const src = event.inputSource;

  // Toggle the visual synchronously so the change is in the next render.
  isHit = !isHit;
  targetMat.color.setHex(isHit ? COLOR_HIT : COLOR_IDLE);

  pending = {
    tInput,
    handedness: src?.handedness ?? 'none',
    // 'tracked-pointer' | 'gaze' | 'screen' | 'transient-pointer'
    rayMode: src?.targetRayMode ?? 'unknown',
  };
}

// ---------------------------------------------------------------------------
// Render loop
// ---------------------------------------------------------------------------
let targetPlaced = false;

function placeTargetInFrontOfViewer() {
  const xrCam = renderer.xr.getCamera();
  const headPos = new THREE.Vector3();
  xrCam.getWorldPosition(headPos);

  const forward = new THREE.Vector3(0, 0, -1)
    .applyQuaternion(xrCam.getWorldQuaternion(new THREE.Quaternion()));
  forward.y = 0;
  forward.normalize();

  target.position.copy(headPos).addScaledVector(forward, 1.2);
  target.position.y = headPos.y;
  target.lookAt(headPos);

  panel.position.copy(target.position);
  panel.position.y = headPos.y - 0.35;
  panel.lookAt(headPos.x, panel.position.y, headPos.z);
}

renderer.setAnimationLoop((time, frame) => {
  if (frame) {
    if (!targetPlaced) {
      placeTargetInFrontOfViewer();
      targetPlaced = true;
    }

    if (pending) {
      // predictedDisplayTime is when this frame is expected to be shown.
      const latency = frame.predictedDisplayTime - pending.tInput;
      const session = renderer.xr.getSession();

      samples.push({
        latency,
        handedness: pending.handedness,
        rayMode: pending.rayMode,
        refreshHz: session?.frameRate ?? null,
      });
      pending = null;

      saveSamples();
      refreshStats();
    }
  }

  renderer.render(scene, camera);
});

// ---------------------------------------------------------------------------
// Session lifecycle
// ---------------------------------------------------------------------------
enterBtn.addEventListener('click', async () => {
  if (!navigator.xr) {
    alert('WebXR is not available in this browser (needs HTTPS or localhost).');
    return;
  }

  const supported = await navigator.xr.isSessionSupported('immersive-vr');
  if (!supported) {
    alert('immersive-vr is not supported on this device.');
    return;
  }

  let session;
  try {
    session = await navigator.xr.requestSession('immersive-vr', {
      optionalFeatures: ['local-floor', 'hand-tracking'],
    });
  } catch (err) {
    alert(`Could not start VR session: ${err.message}`);
    return;
  }

  await renderer.xr.setSession(session);

  targetPlaced = false;
  session.addEventListener('selectstart', onSelectStart);
  session.addEventListener('end', () => {
    enterBtn.disabled = false;
    exportBtn.disabled = samples.length === 0;
  });

  enterBtn.disabled = true;
});

// ---------------------------------------------------------------------------
// CSV export + clear
//
// No blob download: it's unreliable in the Quest Browser and the file is
// awkward to retrieve from the headset. Instead copy to the clipboard and
// also dump the CSV into a visible textarea as a guaranteed fallback.
// ---------------------------------------------------------------------------
function toCSV() {
  const header = 'index,latency_ms,handedness,target_ray_mode,refresh_hz';
  const rows = samples.map((s, i) =>
    [
      i,
      s.latency.toFixed(3),
      s.handedness,
      s.rayMode,
      s.refreshHz ?? '',
    ].join(',')
  );
  return [header, ...rows].join('\n');
}

exportBtn.addEventListener('click', async () => {
  if (samples.length === 0) return;

  const csv = toCSV();
  csvBox.value = csv;
  csvBox.hidden = false;

  try {
    await navigator.clipboard.writeText(csv);
    exportBtn.textContent = 'Copied to clipboard';
  } catch {
    exportBtn.textContent = 'Select text below';
  }

  setTimeout(() => {
    exportBtn.textContent = 'Export CSV';
  }, 2000);
});

clearBtn.addEventListener('click', () => {
  samples.length = 0;
  try { localStorage.removeItem(STORAGE_KEY); } catch {}
  csvBox.value = '';
  csvBox.hidden = true;
  refreshStats();
});

// ---------------------------------------------------------------------------
// Resize
// ---------------------------------------------------------------------------
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---------------------------------------------------------------------------
// Initial state: pick up anything restored from localStorage
// ---------------------------------------------------------------------------
refreshStats();