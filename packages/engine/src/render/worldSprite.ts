/**
 * Sprites in the world, as ref_gl's R_DrawSpriteModel draws them: an `.sp2` frame is one picture
 * on a quad that always faces the viewer (the view's right and up), placed so the frame's origin
 * (origin_x, origin_y in its picture) sits on the entity's origin. The BFG's ball and explosions
 * are sprites. At alpha 1 the picture is alpha tested (ref_gl's GL_GREATER 0.666); otherwise it is
 * blended at the entity's alpha. `spriteQuad` is the geometry, GPU-free; the WebGL
 * `WorldSpriteRenderer` draws it.
 */
import type { Vec3 } from '@quake2ts/shared';
import { VertexArray, VertexBuffer, type Texture2D } from './resources.js';
import { ShaderProgram } from './shaderProgram.js';

/** One sprite entity: where it is, the frame's size and origin in its picture, the picture and the alpha. */
export interface WorldSprite {
  readonly origin: Vec3;
  readonly width: number;
  readonly height: number;
  /** dsprframe_t.origin_x and origin_y: the point of the picture that sits on `origin`. */
  readonly originX: number;
  readonly originY: number;
  /** The frame's picture, by the name the sprite gives it ("sprites/s_bfg1_0.pcx"). */
  readonly texture: string;
  /** e->alpha when RF_TRANSLUCENT, else 1. */
  readonly alpha: number;
}

type V = { readonly x: number; readonly y: number; readonly z: number };

/**
 * R_DrawSpriteModel's quad as two triangles of (x, y, z, s, t): the four corners in its order
 * (bottom left, top left, top right, bottom right), the picture's top at t 0.
 */
export function spriteQuad(sprite: WorldSprite, right: V, up: V): Float32Array<ArrayBuffer> {
  const o = sprite.origin;
  const corner = (u: number, r: number, s: number, t: number) => [
    o.x + u * up.x + r * right.x,
    o.y + u * up.y + r * right.y,
    o.z + u * up.z + r * right.z,
    s,
    t,
  ];
  const bottom = -sprite.originY;
  const top = sprite.height - sprite.originY;
  const left = -sprite.originX;
  const rightEdge = sprite.width - sprite.originX;
  const bl = corner(bottom, left, 0, 1);
  const tl = corner(top, left, 0, 0);
  const tr = corner(top, rightEdge, 1, 0);
  const br = corner(bottom, rightEdge, 1, 1);
  return new Float32Array([...bl, ...tl, ...tr, ...bl, ...tr, ...br]);
}

const VS = `#version 300 es
layout(location = 0) in vec3 a_position;
layout(location = 1) in vec2 a_texCoord;
uniform mat4 u_viewProjection;
out vec2 v_texCoord;
void main() {
  v_texCoord = a_texCoord;
  gl_Position = u_viewProjection * vec4(a_position, 1.0);
}`;

const FS = `#version 300 es
precision mediump float;
in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform float u_alpha;
uniform bool u_alphaTest;
out vec4 o_color;
void main() {
  vec4 c = texture(u_texture, v_texCoord);
  if (u_alphaTest && c.a <= 0.666) discard;
  o_color = vec4(c.rgb, c.a * u_alpha);
}`;

/** Draws world sprites in WebGL, after the opaque entities: depth tested, both faces. */
export class WorldSpriteRenderer {
  private readonly program: ShaderProgram;
  private readonly vao: VertexArray;
  private readonly vbo: VertexBuffer;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = ShaderProgram.create(gl, { vertex: VS, fragment: FS });
    this.vao = new VertexArray(gl);
    this.vbo = new VertexBuffer(gl, gl.DYNAMIC_DRAW);
    this.vao.configureAttributes(
      [
        { index: 0, size: 3, type: gl.FLOAT, stride: 20, offset: 0 },
        { index: 1, size: 2, type: gl.FLOAT, stride: 20, offset: 12 },
      ],
      this.vbo,
    );
  }

  /** `right` and `up` are the view's (vright, vup); a sprite whose picture is not uploaded is skipped. */
  render(
    viewProjection: Float32Array,
    sprites: readonly WorldSprite[],
    right: V,
    up: V,
    textures: ReadonlyMap<string, Texture2D> | undefined,
  ): void {
    if (!sprites.length || !textures) return;
    const gl = this.gl;
    this.program.use();
    gl.uniformMatrix4fv(this.program.getUniformLocation('u_viewProjection'), false, viewProjection);
    gl.uniform1i(this.program.getUniformLocation('u_texture'), 0);
    const alpha = this.program.getUniformLocation('u_alpha');
    const alphaTest = this.program.getUniformLocation('u_alphaTest');
    const culling = gl.isEnabled(gl.CULL_FACE);
    gl.disable(gl.CULL_FACE);
    this.vao.bind();
    for (const sprite of sprites) {
      const texture = textures.get(sprite.texture);
      if (!texture) continue;
      texture.bind(0);
      const blended = sprite.alpha !== 1;
      if (blended) {
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); // keep the canvas opaque
        gl.depthMask(false);
      }
      gl.uniform1f(alpha, sprite.alpha);
      gl.uniform1i(alphaTest, blended ? 0 : 1);
      this.vbo.upload(spriteQuad(sprite, right, up), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      if (blended) {
        gl.disable(gl.BLEND);
        gl.depthMask(true);
      }
    }
    if (culling) gl.enable(gl.CULL_FACE);
  }

  dispose(): void {
    this.vbo.dispose();
    this.vao.dispose();
    this.program.dispose();
  }
}
