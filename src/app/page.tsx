"use client";
import { useEffect, useRef, useState } from "react";
import * as Meyda from "meyda";

const MIN_SHAPE_INTERVAL = 180;

// ------- Color palettes and helpers -------------
function lerp(a: number, b: number, t: number) { return a + (b - a) * t; }
function clamp(v: number, mn: number, mx: number) { return Math.max(mn, Math.min(mx, v)); }
const palettes = [
  ["#ffee91", "#ffec64", "#faf3dd", "#f3d250", "#ffb400", "#88ffd3", "#00cfc1"],
  ["#cdb4db", "#a3a1a8", "#6a4c93", "#48466d", "#7d5440", "#b1bad3", "#bbc9e2"],
  ["#fc7575", "#ff6f61", "#d7263d", "#e9446a", "#b91c1c", "#f78ca2", "#f97b78"],
  ["#2196f3", "#00bcd4", "#64b5f6", "#3366cc", "#2948ff", "#4b9ed6", "#82eefd"],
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

function chromaChordRoots(chroma: number[]) {
  let maxVal = Math.max(...chroma);
  let threshold = clamp(maxVal * 0.65, 0.08, 0.25);
  let roots: number[] = [];
  for (let i = 0; i < chroma.length; ++i)
    if (chroma[i] >= threshold) roots.push(i);
  return roots;
}

export default function Home() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const audioContextRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const meydaRef = useRef<any>(null);
  const [paletteIdx, setPaletteIdx] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  
  // Audio state tracking
  const lastVisualShapeTimeRef = useRef<number>(0);
  const playbackStartTimeRef = useRef<number>(0);
  const lastRMSRef = useRef<number>(0);
  const rmsHistoryRef = useRef<number[]>([]);
  
  // Pulse tracking
  const bgFlashRef = useRef<number>(0);
  const lastPulseTimeRef = useRef<number>(0);
  
  // --- NEW: Color crossfade tracking ---
  const currentPulseColorRef = useRef<{r: number, g: number, b: number}>({ r: 30, g: 30, b: 30 });
  const targetPulseColorRef = useRef<{r: number, g: number, b: number}>({ r: 30, g: 30, b: 30 });
  
  // Live BPM Tracking
  const [bpm, setBpm] = useState<number | null>(null);
  const currentBpmRef = useRef<number>(120);
  const minPulseIntervalRef = useRef<number>(8000); 
  const lastBeatTimeRef = useRef<number>(0);
  const beatIntervalsRef = useRef<number[]>([]);
  
  // Bass sustain tracking
  const bassFramesRef = useRef<number>(0);

  type Shape = {
    ts: number, duration: number, x: number, y: number,
    fromSize: number, toSize: number, color: string, root: number,
    radii: number[], morphSeed: number, rotationSeed: number, rotationSpeed: number,
    drawOutline: boolean, outlineWidth: number, fadeStyle: 'opacity' | 'outline',
    outlineBase: string, chordId?: number
  };

  const shapesRef = useRef<Shape[]>([]);
  const lastRootsRef = useRef<number[]>([]);
  const lastNoteTimeRef = useRef<number | null>(null);
  const fadeRateRef = useRef(0.018);
  const lastMFCCRef = useRef<number | null>(null);
  const [availableTracks] = useState([
    { name: "Boop 🎸", file: "Dont-Go-Looking-construction" },
    { name: "Joseph 🎹", file: "joseph" },
    { name: "Middle C 🎷", file: "asdfasdf" },
    { name: "Bass 🎹", file: "Tremblay-AaS-AcBassGuit-Melo-M" },
    { name: "Rock 🎸", file: "rock" }
  ]);
  const [loading, setLoading] = useState(false);

  const handleFullscreen = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!document.fullscreenElement) {
      canvas.requestFullscreen();
    } else {
      document.exitFullscreen();
    }
  };

  useEffect(() => {
    const listener = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", listener);
    return () => document.removeEventListener("fullscreenchange", listener);
  }, []);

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
      
      const flash = bgFlashRef.current;
      bgFlashRef.current = flash * 0.995; 
      
      // --- NEW: Smoothly lerp the current color towards the target color ---
      // 0.02 at 60fps = a very smooth 1.5s - 2s crossfade (roughly 1 bar)
      currentPulseColorRef.current.r = lerp(currentPulseColorRef.current.r, targetPulseColorRef.current.r, 0.02);
      currentPulseColorRef.current.g = lerp(currentPulseColorRef.current.g, targetPulseColorRef.current.g, 0.02);
      currentPulseColorRef.current.b = lerp(currentPulseColorRef.current.b, targetPulseColorRef.current.b, 0.02);
      
      // Use the newly interpolated current color to draw the background
      const r = Math.floor(flash * currentPulseColorRef.current.r);
      const g = Math.floor(flash * currentPulseColorRef.current.g);
      const b = Math.floor(flash * currentPulseColorRef.current.b);
      
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.25)`;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const now = performance.now();

      const shapes = shapesRef.current;
      for (const shape of shapes) {
        const t = (now - shape.ts) / shape.duration;
        if (t < 1) {
          const growT = t <= 0.22 ? t / 0.22 : 1;
          const shrinkT = t > 0.74 ? (t - 0.74) / 0.26 : 0;
          const size = lerp(shape.fromSize, shape.toSize, growT) * lerp(1, 0.8, shrinkT);
          const morphedRadii = morphRadii(shape.radii, t, shape.morphSeed);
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
            color: baseCol, rotation: theta,
            opacity: lerp(1, 0.2, t),
            outline: shape.drawOutline, outlineColor, outlineWidth
          });
        }
      }
      shapesRef.current = shapes.filter(shape => (now - shape.ts) < shape.duration);
      
      reqID = requestAnimationFrame(animate);
    }
    animate();
    return () => cancelAnimationFrame(reqID);
  }, []);

  async function loadTrackBuffer(url: string) {
    setLoading(true);
    setIsPlaying(false);
    setBpm(null);
    currentBpmRef.current = 120;
    minPulseIntervalRef.current = 8000;
    beatIntervalsRef.current = [];
    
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
    } catch (e) {
        console.error("Audio Load Error:", e);
    } finally {
        setLoading(false);
    }
  }

  function stopAudio() {
    setIsPlaying(false);
    if (sourceNodeRef.current) sourceNodeRef.current.stop();
    if (meydaRef.current) meydaRef.current.stop();
    sourceNodeRef.current = null;
    rmsHistoryRef.current = [];
  }

  function playBuffer() {
    if (!audioBuffer || !audioContextRef.current) return;
    setIsPlaying(true);
    if (sourceNodeRef.current) sourceNodeRef.current.disconnect();

    const source = audioContextRef.current.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(audioContextRef.current.destination);
    sourceNodeRef.current = source;
    
    playbackStartTimeRef.current = performance.now();
    rmsHistoryRef.current = [];
    beatIntervalsRef.current = [];

    if (meydaRef.current) meydaRef.current.stop();
    meydaRef.current = Meyda.createMeydaAnalyzer({
      audioContext: audioContextRef.current,
      source: source,
      bufferSize: 256,
      featureExtractors: ["chroma", "rms", "spectralCentroid", "energy", "mfcc", "spectralFlatness", "zcr"],
      callback: (features: any) => {
        const now = performance.now();
        const w = canvasRef.current?.width ?? 800;
        const h = canvasRef.current?.height ?? 600;
        const currPalette = getPalette(paletteIdx);
        
        const centroid = features.spectralCentroid || 0;
        const zcr = features.zcr || 0;
        const currentRMS = features.rms ?? 0;
        
        rmsHistoryRef.current.push(currentRMS);
        if (rmsHistoryRef.current.length > 30) {
            rmsHistoryRef.current.shift();
        }
        const avgRms = rmsHistoryRef.current.reduce((a, b) => a + b, 0) / rmsHistoryRef.current.length;

        const attack = currentRMS - lastRMSRef.current;
        lastRMSRef.current = currentRMS;
        
        const isPastStartup = (now - playbackStartTimeRef.current) > 1000;

        const isMassiveSpike = currentRMS > (avgRms + 0.16);
        const isSuddenDrop = (avgRms > 0.1) && (currentRMS < 0.02);

        // --- SUSTAINED BASS TRACKING ---
        const brightnessFactor = Math.min(1, centroid / 4000);
        const bassiness = currentRMS * (1 - brightnessFactor);

        if (bassiness > 0.095) {
          bassFramesRef.current += 1;
        } else {
          bassFramesRef.current -= 2;
        }
        bassFramesRef.current = Math.max(Math.min(bassFramesRef.current, 20), 0);
        
        const isSustainedBassStart = bassFramesRef.current === 15; 
        const isHoldingBass = bassFramesRef.current > 15;
        
        // --- REAL-TIME LIVE BPM DETECTION ---
        if (isPastStartup && (isSustainedBassStart)) {
             if (now - lastBeatTimeRef.current > 330) {
                 const interval = now - lastBeatTimeRef.current;
                 lastBeatTimeRef.current = now;
                 
                 if (interval < 3000) {
                     beatIntervalsRef.current.push(interval);
                     if (beatIntervalsRef.current.length > 10) {
                         beatIntervalsRef.current.shift();
                     }
                     
                     if (beatIntervalsRef.current.length >= 4) {
                         const sorted = [...beatIntervalsRef.current].sort((a,b) => a - b);
                         const medianInterval = sorted[Math.floor(sorted.length / 2)];
                         
                         let calcBpm = Math.round(60000 / medianInterval);
                         while (calcBpm < 80) calcBpm *= 2;
                         while (calcBpm > 160) calcBpm /= 2;
                         
                         if (Math.abs(calcBpm - currentBpmRef.current) > 2) {
                             currentBpmRef.current = calcBpm;
                             minPulseIntervalRef.current = (60000 / calcBpm) * 16;
                             setBpm(calcBpm); 
                         }
                     }
                 }
             }
        }

        const timeSinceLastPulse = now - lastPulseTimeRef.current;
        const dynamicInterval = minPulseIntervalRef.current;

        // --- NEW: Update the TARGET color instead of the current color ---
        const assignNewPulseColor = (isBass: boolean) => {
            if (centroid < 1200 || isBass) {
                targetPulseColorRef.current = { 
                    r: Math.floor(lerp(28, 65, Math.random())), 
                    g: Math.floor(lerp(8, 25, Math.random())), 
                    b: Math.floor(lerp(8, 25, Math.random())) 
                };
            } else if (centroid < 3000 || isMassiveSpike) {
                targetPulseColorRef.current = { 
                    r: Math.floor(lerp(8, 25, Math.random())), 
                    g: Math.floor(lerp(15, 30, Math.random())), 
                    b: Math.floor(lerp(50, 90, Math.random())) 
                };
            } else {
                targetPulseColorRef.current = { 
                    r: Math.floor(lerp(10, 20, Math.random())), 
                    g: Math.floor(lerp(50, 80, Math.random())), 
                    b: Math.floor(lerp(40, 70, Math.random())) 
                };
            }
        };

        // --- BACKGROUND PULSE TRIGGERS ---
        if (isPastStartup && !isHoldingBass && (isMassiveSpike || isSuddenDrop || isSustainedBassStart) && (timeSinceLastPulse > dynamicInterval)) {
            bgFlashRef.current = 1.0; 
            lastPulseTimeRef.current = now;
            assignNewPulseColor(isSustainedBassStart);
        }

        // --- THE MAGIC HOLD & LIVE 4-BAR SHIFT ---
        if (isHoldingBass) {
            bgFlashRef.current = 1.0; 
            if (timeSinceLastPulse > dynamicInterval) {
                lastPulseTimeRef.current = now; 
                assignNewPulseColor(true); 
            }
        }

        // --- MAIN BLOB LOGIC ---
        const chroma = features.chroma || [];
        if (!chroma.length) return;
        const roots = chromaChordRoots(chroma);
        if (!roots.length) return;
        
        const mfcc0 = features.mfcc?.[0] ?? 0;
        if (lastMFCCRef.current !== null && Math.abs(mfcc0 - lastMFCCRef.current) > 90) {
          setPaletteIdx((i) => (i + 1) % palettes.length);
        }
        lastMFCCRef.current = mfcc0;

        const isDifferentChord =
          roots.length !== lastRootsRef.current.length ||
          roots.some((r, idx) => r !== lastRootsRef.current[idx]);
          
        if (isDifferentChord || attack > 0.08) {
          if (!lastVisualShapeTimeRef.current || now - lastVisualShapeTimeRef.current > 180) {
              lastVisualShapeTimeRef.current = now;
              lastRootsRef.current = roots;
              if (lastNoteTimeRef.current !== null) {
                let dt = now - lastNoteTimeRef.current;
                fadeRateRef.current = lerp(0.027, 0.005, Math.min(dt / 900, 1));
              }
              lastNoteTimeRef.current = now;

              const cx = lerp(w * 0.2, w * 0.8, Math.random());
              const cy = lerp(h * 0.2, h * 0.8, Math.random());
              const clusterSpreadAngle = Math.PI * 1.8 / roots.length;
              let chordId = Math.floor(now / 100);

              roots.forEach((root, i) => {
                const minor = [0, 5, 9, 2].includes(root);
                const mfcc = features.mfcc ?? [];
                const intensity = Math.min(1, (features.energy || currentRMS || 0.1) * 4.2);
                const brightness = Math.min(1, centroid / 3800);
                
                const flatness = features.spectralFlatness || 0;
                const noisiness = Math.min(1, (flatness * 2) + (zcr / 150));
                
                const shapeBassiness = intensity * (1 - brightness);
                const roughness = Math.min(1, noisiness + shapeBassiness * 0.8);
                
                const dynamicPointCountBase = roughness > 0.5 ? 26 : 10; 
                const pointCount = dynamicPointCountBase + Math.floor(roughness * 12) + ((mfcc[2] ? Math.abs(mfcc[2]) / 24 : 0) | 0);
                
                const shapeSeed = 1357 * root + (mfcc[1] ? 7 * Math.abs(mfcc[1]) : 0);
                const baseRadius = lerp(42, 126, intensity) * lerp(1, 1.17, Math.abs(i - roots.length / 2) / roots.length);
                const jaggedness = lerp(0.02, 1.8, roughness + 0.1 * Math.random());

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
                  fromSize, toSize, color, root, radii, morphSeed: shapeSeed,
                  rotationSeed, rotationSpeed,
                  drawOutline: minor || roots.length > 1,
                  outlineWidth,
                  fadeStyle: minor || roots.length > 1 ? 'outline' : 'opacity',
                  outlineBase: color, chordId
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
        <button disabled={!audioBuffer || isPlaying} onClick={playBuffer}>▶️ Play</button>
        <button disabled={!isPlaying} onClick={stopAudio}>⏹ Stop</button>
        {loading && <span style={{ marginLeft: 20 }}>Loading...</span>}
      </div>
      <div>
        <small>
          <b>
            Mood shapes: color, morph, outline by key/chord/attack<br />
            New: Background colors now smoothly crossfade over 1 bar!
            {bpm && <span style={{color: '#3ccc7b'}}> (Live BPM: ~{bpm})</span>}
          </b>
        </small>
      </div>
    </div>
  );
}