'use client';
import { useEffect, useRef, useState } from 'react';

const SHADER_WIDTH = 720;
const SHADER_HEIGHT = 320;
const DRIFT_DURATION = 1600;
const DESKTOP_MIN_WIDTH = 768;

const VERTEX_SHADER = `
attribute vec2 a_position;
varying vec2 v_uv;
void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision mediump float;
varying vec2 v_uv;
uniform float u_time;
uniform vec3 u_base;
uniform vec3 u_mid;
uniform vec3 u_warm;

void main() {
  vec2 p = v_uv - vec2(0.5, 0.52);
  float t = u_time;
  vec2 c1 = vec2(-0.18 + 0.09 * sin(t * 1.1), 0.04 + 0.05 * cos(t * 0.9));
  vec2 c2 = vec2(0.20 - 0.08 * cos(t * 0.8), -0.04 + 0.06 * sin(t * 1.2));

  float d1 = length((p - c1) * vec2(1.0, 1.8));
  float d2 = length((p - c2) * vec2(1.1, 1.9));

  float glow1 = exp(-d1 * d1 * 6.5);
  float glow2 = exp(-d2 * d2 * 7.2);

  vec3 col = mix(u_base, u_mid, clamp(glow1 * 0.85 + glow2 * 0.45, 0.0, 1.0));
  col = mix(col, u_warm, clamp(glow2 * 0.72 + glow1 * 0.25, 0.0, 1.0));

  float edge = smoothstep(0.50, 0.08, length(p * vec2(1.05, 1.65)));
  gl_FragColor = vec4(col * edge, edge);
}
`;

function parseCssHexColor(value: string, fallback: [number, number, number]): [number, number, number] {
  const clean = value.trim().replace(/^#/, '');
  if (clean.length !== 6) return fallback;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if ([r, g, b].some((n) => Number.isNaN(n))) return fallback;
  return [r / 255, g / 255, b / 255];
}

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export function IntroShader({ active }: { active: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    const isMobile = window.innerWidth < DESKTOP_MIN_WIDTH;
    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const triggerFallback = () => {
      requestAnimationFrame(() => setFallback(true));
    };

    if (isMobile || reducedMotion) {
      triggerFallback();
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) {
      triggerFallback();
      return;
    }

    let gl: WebGLRenderingContext | null = null;
    try {
      gl = canvas.getContext('webgl', { alpha: true, antialias: true, powerPreference: 'low-power' });
    } catch {
      gl = null;
    }
    if (!gl) {
      triggerFallback();
      return;
    }

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vs || !fs) {
      triggerFallback();
      return;
    }

    const program = gl.createProgram();
    if (!program) {
      triggerFallback();
      return;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      triggerFallback();
      return;
    }

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const posLoc = gl.getAttribLocation(program, 'a_position');
    const timeLoc = gl.getUniformLocation(program, 'u_time');
    const baseLoc = gl.getUniformLocation(program, 'u_base');
    const midLoc = gl.getUniformLocation(program, 'u_mid');
    const warmLoc = gl.getUniformLocation(program, 'u_warm');

    const styles = getComputedStyle(document.documentElement);
    const baseCol = parseCssHexColor(styles.getPropertyValue('--kv-shader-base'), [0.067, 0.067, 0.063]);
    const midCol = parseCssHexColor(styles.getPropertyValue('--kv-shader-mid'), [0.157, 0.145, 0.122]);
    const warmCol = parseCssHexColor(styles.getPropertyValue('--kv-shader-warm'), [0.29, 0.239, 0.18]);

    gl.useProgram(program);
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    gl.uniform3fv(baseLoc, baseCol);
    gl.uniform3fv(midLoc, midCol);
    gl.uniform3fv(warmLoc, warmCol);
    gl.viewport(0, 0, canvas.width, canvas.height);

    let rafId: number | null = null;
    const start = performance.now();

    const drawFrame = (now: number) => {
      if (!gl) return;
      const elapsed = Math.min(now - start, DRIFT_DURATION);
      const progress = elapsed / 1000;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(timeLoc, progress);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      if (elapsed < DRIFT_DURATION) {
        rafId = requestAnimationFrame(drawFrame);
      } else {
        rafId = null;
      }
    };

    rafId = requestAnimationFrame(drawFrame);

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      gl?.deleteBuffer(buffer);
      gl?.deleteProgram(program);
      gl?.deleteShader(vs);
      gl?.deleteShader(fs);
    };
  }, [active]);

  if (!active) return null;

  return (
    <div
      className={`kv-intro-shader ${fallback ? 'kv-intro-shader-fallback' : ''}`}
      data-testid="intro-shader"
      aria-hidden="true"
    >
      {!fallback && (
        <canvas
          ref={canvasRef}
          width={SHADER_WIDTH}
          height={SHADER_HEIGHT}
          className="kv-intro-shader-canvas"
        />
      )}
    </div>
  );
}
