/**
 * Beams, as ref_gl's R_DrawBeam draws them: a laser (target_laser, the BFG's laser, a parasite's
 * tongue) is a six-sided tube of flat colour from one point to another, `diameter` across,
 * blended at its alpha and not written to depth. `beamTriangles` is the geometry, GPU-free; the
 * WebGL `BeamRenderer` draws it.
 */
import type { Vec3 } from '@quake2ts/shared';
import { VertexArray, VertexBuffer } from './resources.js';
import { ShaderProgram } from './shaderProgram.js';

/** One beam: RF_BEAM's origin and oldorigin, its frame (diameter), colour and alpha. */
export interface Beam {
  readonly start: Vec3;
  readonly end: Vec3;
  /** The entity's frame: the tube's width in units. */
  readonly diameter: number;
  /** RGB, 0-1 (the palette colour of its skinnum). */
  readonly color: readonly [number, number, number];
  readonly alpha: number;
}

const NUM_BEAM_SEGS = 6;

type V = [number, number, number];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const normalize = (a: V): V => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};

/** PerpendicularVector (q_shared.c): the axis least along `n`, projected onto n's plane. */
function perpendicular(n: V): V {
  let pos = 0;
  let min = 1;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(n[i]!) < min) {
      pos = i;
      min = Math.abs(n[i]!);
    }
  }
  const t: V = [0, 0, 0];
  t[pos] = 1;
  const d = dot(t, n);
  return normalize([t[0] - d * n[0], t[1] - d * n[1], t[2] - d * n[2]]);
}

/** RotatePointAroundVector: `p` turned `degrees` about the unit axis `d` (Rodrigues). */
function rotate(d: V, p: V, degrees: number): V {
  const a = (degrees * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const k = dot(d, p) * (1 - c);
  return [
    p[0] * c + (d[1] * p[2] - d[2] * p[1]) * s + d[0] * k,
    p[1] * c + (d[2] * p[0] - d[0] * p[2]) * s + d[1] * k,
    p[2] * c + (d[0] * p[1] - d[1] * p[0]) * s + d[2] * k,
  ];
}

/**
 * R_DrawBeam's tube as triangles (x, y, z per vertex): six quads around the line, each from the
 * start (origin) to the end (oldorigin). A beam of no length draws nothing.
 */
export function beamTriangles(beam: Beam): Float32Array<ArrayBuffer> {
  const o: V = [beam.start.x, beam.start.y, beam.start.z];
  const direction: V = [beam.end.x - o[0], beam.end.y - o[1], beam.end.z - o[2]];
  const n = normalize(direction);
  if (!n[0] && !n[1] && !n[2]) return new Float32Array(0);
  const perp = perpendicular(n).map((x) => (x * beam.diameter) / 2) as V;
  const starts: V[] = [];
  const ends: V[] = [];
  for (let i = 0; i < NUM_BEAM_SEGS; i++) {
    const r = rotate(n, perp, (360 / NUM_BEAM_SEGS) * i);
    const s: V = [r[0] + o[0], r[1] + o[1], r[2] + o[2]];
    starts.push(s);
    ends.push([s[0] + direction[0], s[1] + direction[1], s[2] + direction[2]]);
  }
  const out: number[] = [];
  for (let i = 0; i < NUM_BEAM_SEGS; i++) {
    const j = (i + 1) % NUM_BEAM_SEGS;
    out.push(...starts[i]!, ...ends[i]!, ...starts[j]!, ...ends[i]!, ...ends[j]!, ...starts[j]!);
  }
  return new Float32Array(out);
}

const VS = `#version 300 es
layout(location = 0) in vec3 a_position;
uniform mat4 u_viewProjection;
void main() { gl_Position = u_viewProjection * vec4(a_position, 1.0); }`;

const FS = `#version 300 es
precision mediump float;
uniform vec4 u_color;
out vec4 o_color;
void main() { o_color = u_color; }`;

/** Draws beams in WebGL: flat colour, blended, both faces, depth tested but not written. */
export class BeamRenderer {
  private readonly program: ShaderProgram;
  private readonly vao: VertexArray;
  private readonly vbo: VertexBuffer;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = ShaderProgram.create(gl, { vertex: VS, fragment: FS });
    this.vao = new VertexArray(gl);
    this.vbo = new VertexBuffer(gl, gl.DYNAMIC_DRAW);
    this.vao.configureAttributes([{ index: 0, size: 3, type: gl.FLOAT, stride: 12, offset: 0 }], this.vbo);
  }

  render(viewProjection: Float32Array, beams: readonly Beam[]): void {
    if (!beams.length) return;
    const gl = this.gl;
    this.program.use();
    gl.uniformMatrix4fv(this.program.getUniformLocation('u_viewProjection'), false, viewProjection);
    const colour = this.program.getUniformLocation('u_color');
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); // keep the canvas opaque
    gl.depthMask(false);
    const culling = gl.isEnabled(gl.CULL_FACE);
    gl.disable(gl.CULL_FACE);
    this.vao.bind();
    for (const beam of beams) {
      const tris = beamTriangles(beam);
      if (!tris.length) continue;
      this.vbo.upload(tris, gl.DYNAMIC_DRAW);
      gl.uniform4f(colour, beam.color[0], beam.color[1], beam.color[2], beam.alpha);
      gl.drawArrays(gl.TRIANGLES, 0, tris.length / 3);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    if (culling) gl.enable(gl.CULL_FACE);
  }

  dispose(): void {
    this.vbo.dispose();
    this.vao.dispose();
    this.program.dispose();
  }
}
