"use client";
import { useEffect, useRef, useState } from "react";
import * as Meyda from "meyda";

const MIN_SHAPE_INTERVAL = 98;

// ------- Color palettes and helpers -------------
function lerp(a: number, b: number, t: number) { return a + (b - a) * t; }
function clamp(v: number, mn: number, mx: number) { return Math.max(mn, Math.min(mx, v)); }
const palettes = [
  // Major/bright
  ["#ffee91", "#ffec64", "#faf3dd", "#f3d250", "#ffb400", "#88ffd3", "#00cfc1"],
  // Minor/pastel
  ["#cdb4db", "#a3a1a8", "#6a4c93", "#48466d", "#7d5440", "#b1bad3", "#bbc9e2"],
  // Red cluster
  ["#fc7575", "#ff6f61", "#d7263d", "#e9446a", "#b91c1c", "#f78ca2", "#f97b78"],
  // Blues cluster
  ["#2196f3", "#00bcd4", "#64b5f6", "#3366cc", "#2948ff", "#4b9ed6", "#82eefd"],
  // Greens cluster
  ["#3ccc7b", "#a1e44d", "#49c072", "#5dc399", "#9affc1", "#468c5a", "#b4fcc3"]
];
function getPalette(paletteIdx: number) {
  return palettes[paletteIdx % palettes.length];
}
function getColor(root: number, palette: string[]) {
  return palette[root % palette.length];
}
function getOutlineColor(color: string, fade: number) {
  let m = color.match(/^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i);
  if (!m) return color;
  let r = parseInt(m[1], 16), g = parseInt(m[2], 16), b = parseInt(m[3], 16);
  let mx = Math.max(r, g, b), mn = Math.min(r, g, b), h, s, l;
  l = (mx + mn) / 2 / 255;
  if (mx === mn) { h = s = 0; }
  else {
    let d = mx - mn;
    s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
    switch (mx) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      case b: h = (r - g) / d + 4; break;
    }
    h *= 60;
  }
  return `hsl(${(h + 200 + (fade * 90)) % 360},${clamp(s * 120, 60, 98)}%,${clamp(50 + fade * 40, 40, 90)}%)`;
}
function seededRandom(seed: number) {
  return function () {
    let t = seed += 0x6D2B79F5;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  }
}
function generateShapePoints(pointCount: number, jaggedness: number, baseRadius: number, seed: number) {
  const rnd = seededRandom(seed);
  const base = [];
  for (let i = 0; i < pointCount; i++) {
    let v = lerp(0.8, 1.19, rnd()) * (1 + rnd() * jaggedness * 0.43);
    base.push(baseRadius * v);
  }
  return base;
}
function morphRadii(base: number[], morphT: number, morphSeed: number) {
  const rnd = seededRandom(morphSeed);
  return base.map((r, i) =>
    r * lerp(1, rnd() * (0.91 + 0.05 * Math.cos(i + morphT * 8)), morphT * 0.23));
}
function drawStableShape(ctx: CanvasRenderingContext2D, {
  x, y, radii, color, rotation, opacity, outline, outlineColor, outlineWidth
}: {
  x: number, y: number, radii: number[], color: string, rotation: number,
  opacity: number, outline?: boolean, outlineColor?: string, outlineWidth?: number
}) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotation);
  ctx.globalAlpha = opacity;
  ctx.beginPath();
  const points = radii.length;
  for (let i = 0; i < points; i++) {
    const theta = (i / points) * Math.PI * 2;
    const r = radii[i];
    const px = Math.cos(theta) * r;
    const py = Math.sin(theta) * r;
    i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
  }
  ctx.closePath();
  if (outline) {
    ctx.lineWidth = outlineWidth ?? 3;
    ctx.strokeStyle = outlineColor || color;
    ctx.stroke();
  } else {
    ctx.fillStyle = color;
    ctx.fill();
  }
  ctx.restore();
}

// -- Chord detection
function chromaChordRoots(chroma: number[]) {
  let maxVal = Math.max(...chroma);
  let threshold = clamp(maxVal * 0.65, 0.08, 0.25);
  let roots: number[] = [];
  for (let i = 0; i < chroma.length; ++i)
    if (chroma[i] >= threshold) roots.push(i);
  return roots;
}

export default function Home() {
  // ---------- AUDIO/STATE ----------
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const audioContextRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const meydaRef = useRef<any>(null);
  const [paletteIdx, setPaletteIdx] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const lastVisualShapeTimeRef = useRef<number>(0);

  // ---- VISUALS/SHAPES STATE
  type Shape = {
    ts: number,
    duration: number,
    x: number, y: number,
    fromSize: number, toSize: number,
    color: string,
    root: number,
    radii: number[],
    morphSeed: number,
    rotationSeed: number,
    rotationSpeed: number,
    drawOutline: boolean,
    outlineWidth: number,
    fadeStyle: 'opacity' | 'outline',
    outlineBase: string,
    chordId?: number
  };
  const shapesRef = useRef<Shape[]>([]);
  const lastRootsRef = useRef<number[]>([]);
  const lastNoteTimeRef = useRef<number | null>(null);
  const fadeRateRef = useRef(0.018);
  const lastMFCCRef = useRef<number | null>(null);
  const [availableTracks] = useState([
    { name: "Boop 🎸", file: "boop" },
    { name: "Joseph 🎹", file: "joseph" },
    { name: "Middle C 🎷", file: "asdfasdf" },
    { name: "Bass 🎹", file: "Tremblay-AaS-AcBassGuit-Melo-M" },
    { name: "Rock 🎸", file: "rock" }
  ]);
  const [loading, setLoading] = useState(false);
  // Handler to enter or exit fullscreen
  const handleFullscreen = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!document.fullscreenElement) {
      canvas.requestFullscreen();
    } else {
      document.exitFullscreen();
    }
  };

  // Sync UI state with fullscreenchange
  useEffect(() => {
    const listener = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener("fullscreenchange", listener);
    return () => document.removeEventListener("fullscreenchange", listener);
  }, []);

  // ---------- CANVAS SIZING
  useEffect(() => {
    const handleResize = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      if (document.fullscreenElement) {
        canvas.width = window.screen.width;
        canvas.height = window.screen.height;
      } else {
        canvas.width = window.innerWidth * 0.8;
        canvas.height = window.innerHeight * 0.6;
      }
    };
    window.addEventListener("resize", handleResize);
    document.addEventListener("fullscreenchange", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
      document.removeEventListener("fullscreenchange", handleResize);
    };
  }, []);

  // ----------- DRAW & ANIMATE -------
  useEffect(() => {
    let reqID: number;
    function animate() {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const now = performance.now();
      const shapes = shapesRef.current;
      for (const shape of shapes) {
        const t = (now - shape.ts) / shape.duration;
        if (t < 1) {
          const growT = t <= 0.22 ? t / 0.22 : 1;
          const shrinkT = t > 0.74 ? (t - 0.74) / 0.26 : 0;
          const morphT = t;
          const size = lerp(shape.fromSize, shape.toSize, growT) * lerp(1, 0.8, shrinkT);
          const morphedRadii = morphRadii(shape.radii, morphT, shape.morphSeed);
          const theta = (now - shape.ts) * shape.rotationSpeed / 1000 + shape.rotationSeed;
          let baseCol = shape.color;
          if (shape.fadeStyle === 'opacity') {
            baseCol = baseCol.replace(/#[0-9a-f]{6}/gi, c => {
              let h = (parseInt(c.slice(1, 3), 16) * (1 - t * 0.2) * 2 + t * 170) % 360;
              return `hsl(${h},92%,56%)`;
            });
          }
          let outlineColor = getOutlineColor(shape.outlineBase, t);
          let outlineWidth = lerp(shape.outlineWidth, 1, t);

          drawStableShape(ctx, {
            x: shape.x, y: shape.y,
            radii: morphedRadii.map(r => r * (size / shape.toSize)),
            color: baseCol,
            rotation: theta,
            opacity: lerp(1, 0.2, t),
            outline: shape.drawOutline,
            outlineColor,
            outlineWidth
          });
        }
      }
      shapesRef.current = shapes.filter(shape => (now - shape.ts) < shape.duration);
      reqID = requestAnimationFrame(animate);
    }
    animate();
    return () => cancelAnimationFrame(reqID);
  }, []);

  // ------------ AUDIO LOADING/PLAYBACK ----------
  async function loadTrackBuffer(url: string) {
    setLoading(true);
    setIsPlaying(false);
    if (audioContextRef.current) {
      try { audioContextRef.current.close(); } catch {}
    }
    audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
    if (sourceNodeRef.current) sourceNodeRef.current.disconnect();
    if (meydaRef.current) meydaRef.current.stop();
    setAudioBuffer(null);

    try {
      const response = await fetch(url);
      const arrayBuffer = await response.arrayBuffer();
      const buf = await audioContextRef.current.decodeAudioData(arrayBuffer);
      setAudioBuffer(buf);
    } finally {
      setLoading(false);
    }
  }
  function stopAudio() {
    setIsPlaying(false);
    if (sourceNodeRef.current) sourceNodeRef.current.stop();
    if (meydaRef.current) meydaRef.current.stop();
    sourceNodeRef.current = null;
  }
  function playBuffer() {
    if (!audioBuffer || !audioContextRef.current) return;
    setIsPlaying(true);
    if (sourceNodeRef.current) sourceNodeRef.current.disconnect();

    const source = audioContextRef.current.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(audioContextRef.current.destination);
    sourceNodeRef.current = source;

    if (meydaRef.current) meydaRef.current.stop();
    meydaRef.current = Meyda.createMeydaAnalyzer({
      audioContext: audioContextRef.current,
      source: source,
      bufferSize: 256,
      featureExtractors: ["chroma", "rms", "spectralCentroid", "energy", "mfcc"],
      callback: (features: any) => {
        // --- VISUAL LOGIC (same as last fully featured ver) ---
        const chroma = features.chroma || [];
        if (!chroma.length) return;
        const roots = chromaChordRoots(chroma);
        if (!roots.length) return;
        // --- Palette swap?
        const mfcc0 = features.mfcc?.[0] ?? 0;
        if (
          lastMFCCRef.current !== null &&
          Math.abs(mfcc0 - lastMFCCRef.current) > 90
        ) {
          setPaletteIdx((i) => (i + 1) % palettes.length);
        }
        lastMFCCRef.current = mfcc0;
        // --- Is a new chord/note event?
        const isDifferentChord =
          roots.length !== lastRootsRef.current.length ||
          roots.some((r, idx) => r !== lastRootsRef.current[idx]);
        // --- Or strong attack?
        const attack = (features.rms ?? 0) - (shapesRef.current.length ? shapesRef.current[shapesRef.current.length - 1].rms || 0 : 0);
        const now = performance.now();
        
        if (isDifferentChord || attack > 0.09) {
          if (!lastVisualShapeTimeRef.current || now - lastVisualShapeTimeRef.current > MIN_SHAPE_INTERVAL) {
              lastVisualShapeTimeRef.current = now;
              lastRootsRef.current = roots;
              if (lastNoteTimeRef.current !== null) {
                let dt = now - lastNoteTimeRef.current;
                fadeRateRef.current = lerp(0.027, 0.005, Math.min(dt / 900, 1));
              }
              lastNoteTimeRef.current = now;

              const currPalette = getPalette(paletteIdx);
              let pointCountBase = 13;
              const w = canvasRef.current?.width ?? 800;
              const h = canvasRef.current?.height ?? 600;
              const cx = lerp(w * 0.2, w * 0.8, Math.random());
              const cy = lerp(h * 0.2, h * 0.8, Math.random());
              const clusterSpreadAngle = Math.PI * 1.8 / roots.length;
              let chordId = Math.floor(now / 100);

              roots.forEach((root, i) => {
                const minor = [0, 5, 9, 2].includes(root);
                const mfcc = features.mfcc ?? [];
                const pointCount = pointCountBase + ((mfcc[2] ? Math.abs(mfcc[2]) / 24 : 0) | 0);
                const intensity = Math.min(1, (features.energy || features.rms || 0.1) * 4.2);
                const brightness = Math.min(1, (features.spectralCentroid || 0.1) / 3800);
                const shapeSeed = 1357 * root + (mfcc[1] ? 7 * Math.abs(mfcc[1]) : 0);
                const baseRadius = lerp(42, 126, intensity) * lerp(1, 1.17, Math.abs(i - roots.length / 2) / roots.length);
                const jaggedness = lerp(0.09, 0.84, brightness + 0.16 * Math.random());
                const radii = generateShapePoints(pointCount, jaggedness, baseRadius, shapeSeed);
                const fromSize = 0.18 * baseRadius, toSize = baseRadius * lerp(1, 1.3, minor ? 0.2 : 0) * lerp(1, 1.17, Math.abs(i - roots.length / 2) / roots.length);
                const color = getColor(root, currPalette);
                const outlineWidth = lerp(2.3, 7, attack);
                const rotationSeed = (root + 3.4 * (mfcc?.[3] ?? root + 1)) / 7.5;
                const rotationSpeed = (0.51 + Math.abs(mfcc?.[2] ?? 1) * 0.77) * (attack > 0.11 ? 2.19 : minor ? 0.37 : 0.65) * (mfcc?.[5] > 0 ? 1 : -1);

                shapesRef.current.push({
                  ts: now,
                  duration: lerp(300, 1300, intensity) * lerp(1, 1.17, minor ? 0.9 : 0.2),
                  x: cx + Math.cos(i * clusterSpreadAngle + now * 0.0009) * lerp(5, 62, intensity),
                  y: cy + Math.sin(i * clusterSpreadAngle + now * 0.0008) * lerp(5, 62, intensity),
                  fromSize,
                  toSize,
                  color,
                  root,
                  radii,
                  morphSeed: shapeSeed,
                  rotationSeed,
                  rotationSpeed,
                  drawOutline: minor || roots.length > 1,
                  outlineWidth,
                  fadeStyle: minor || roots.length > 1 ? 'outline' : 'opacity',
                  outlineBase: color,
                  chordId
                });
              });
            }
        }
      }
    });
    meydaRef.current.start();
    source.start(0);
    source.onended = () => stopAudio();
  }

  function handleTrackSelection(track: string) {
    shapesRef.current = [];
    lastRootsRef.current = [];
    lastNoteTimeRef.current = null;
    loadTrackBuffer(`/audio/${track}.mp3`);
  }

  // ------------- UI ----------
  return (
    <div style={{ textAlign: "center", padding: 12 }}>
      <button onClick={handleFullscreen} style={{ position: "absolute", top: 10, right: 10, zIndex: 10 }}>
        {isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
      </button>
      <canvas ref={canvasRef}
        style={{
          margin: "auto",
          display: "block",
          background: "#000000",
          width: isFullscreen ? "100vw" : undefined,
          height: isFullscreen ? "100vh" : undefined
        }} />
      <div style={{ margin: "16px auto", width: 420 }}>
        {availableTracks.map(trk =>
          <button key={trk.file} disabled={loading} onClick={() => handleTrackSelection(trk.file)}>{trk.name}</button>
        )}
      </div>
      <div style={{ margin: "16px auto", width: 300 }}>
        <button
          disabled={!audioBuffer || isPlaying}
          onClick={playBuffer}>
          ▶️ Play
        </button>
        <button
          disabled={!isPlaying}
          onClick={stopAudio}>
          ⏹ Stop
        </button>
        {loading && <span style={{ marginLeft: 20 }}>Loading...</span>}
      </div>
      <div>
        <small>
          <b>
            Mood shapes: color, morph, outline by key/chord/attack<br />
            Polyphonic clusters, palette palette on timbre change,
            synchronized visuals & audio
          </b>
        </small>
      </div>
    </div>
  );
}