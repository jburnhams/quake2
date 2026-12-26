import {
  SURF_FLOWING,
  SURF_NONE,
  SURF_SKY,
  SURF_TRANS33,
  SURF_TRANS66,
  SURF_WARP,
  type SurfaceFlag,
} from '@quake2ts/shared';
import { DEFAULT_STYLE_INDICES, DEFAULT_STYLE_LAYERS, deriveSurfaceRenderState, resolveLightStyles, type SurfaceRenderState } from './utils/surface.js';
export { deriveSurfaceRenderState, resolveLightStyles, type SurfaceRenderState };
import { ShaderProgram } from './shaderProgram.js';
import { DLight, MAX_DLIGHTS } from './dlight.js';
import { RenderModeConfig } from './frame.js';
import { BspSurfaceGeometry } from './bsp.js';
import { IndexBuffer, VertexArray } from './resources.js';
import { generateWireframeIndices } from './geometry.js';
import { CameraState } from './types/camera.js';
import { WebGLMatrixBuilder } from './matrix/webgl.js';
import { buildMatrices } from './matrix/builders.js';
import type { WorldFogConfig, WorldSunLight } from './enhancedEnv.js';

export interface BspSurfaceBindOptions {
  readonly cameraState: CameraState;
  readonly modelViewProjection?: Float32List; // Optional Override, prefer CameraState
  /** Model matrix for a brush model (a door at its entity's position); identity for the world. */
  readonly modelMatrix?: Float32List;
  readonly styleIndices?: readonly number[];
  readonly styleValues?: ReadonlyArray<number>;
  readonly styleLayers?: readonly number[];
  readonly diffuseSampler?: number;
  readonly lightmapSampler?: number;
  readonly refractionSampler?: number; // New: Refraction map sampler
  readonly emissiveSampler?: number;
  readonly enhancedLighting?: boolean;
  readonly fog?: WorldFogConfig;
  readonly sunLight?: WorldSunLight;
  readonly surfaceFlags?: SurfaceFlag;
  readonly timeSeconds?: number;
  readonly texScroll?: readonly [number, number];
  readonly alpha?: number;
  readonly warp?: boolean;
  readonly dlights?: readonly DLight[];
  readonly renderMode?: RenderModeConfig;
  readonly lightmapOnly?: boolean;
  // New lighting controls
  readonly brightness?: number;
  readonly gamma?: number;
  readonly fullbright?: boolean;
  readonly ambient?: number;
}

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

export const BSP_SURFACE_VERTEX_SOURCE = `#version 300 es
precision highp float;

layout(location = 0) in vec3 a_position;
layout(location = 1) in vec2 a_texCoord;
layout(location = 2) in vec2 a_lightmapCoord;
layout(location = 3) in float a_lightmapStep;

// The view-projection; u_model places a brush model (identity for the world), so v_position
// stays in world space for dlights.
uniform mat4 u_modelViewProjection;
uniform mat4 u_model;
uniform vec2 u_texScroll;
uniform vec2 u_lightmapScroll;
uniform float u_time;
uniform bool u_warp;

out vec2 v_texCoord;
out vec2 v_lightmapCoord;
out float v_lightmapStep;
out vec3 v_position;
out vec4 v_screenPos; // For refraction

// Match gl_warp.c TURBSCALE
const float TURBSCALE = (256.0 / (2.0 * 3.14159));

vec2 applyScroll(vec2 uv, vec2 scroll) {
  return uv + scroll;
}

void main() {
  vec3 pos = (u_model * vec4(a_position, 1.0)).xyz;
  vec2 tex = a_texCoord;
  vec2 lm = a_lightmapCoord;

  // Vertex Warping (match gl_warp.c)

  if (u_warp) {
    // Simple sine wave distortion
    float amp = 0.125;

    // Let's just use sin directly.
    float s = tex.x + sin((tex.y * 0.125 + u_time) * 1.0) * amp;
    float t = tex.y + sin((tex.x * 0.125 + u_time) * 1.0) * amp;

    tex = vec2(s, t);
  }

  v_texCoord = applyScroll(tex, u_texScroll);
  v_lightmapCoord = applyScroll(lm, u_lightmapScroll);
  v_lightmapStep = a_lightmapStep;
  v_position = pos;
  gl_Position = u_modelViewProjection * vec4(pos, 1.0);
  v_screenPos = gl_Position;
}`;

export const BSP_SURFACE_FRAGMENT_SOURCE = `#version 300 es
precision highp float;

struct DLight {
  vec3 position;
  vec3 color;
  float intensity;
};

const int MAX_DLIGHTS = ${MAX_DLIGHTS};

in vec2 v_texCoord;
in vec2 v_lightmapCoord;
in float v_lightmapStep;
in vec3 v_position;
in vec4 v_screenPos;

uniform sampler2D u_diffuseMap;
uniform sampler2D u_lightmapAtlas;
uniform sampler2D u_refractionMap; // New: Refraction map
uniform sampler2D u_emissiveMap;
uniform bool u_hasEmissive;
uniform vec3 u_cameraPosition;
uniform float u_enhancedDetail;
uniform vec4 u_fogColorDensity;
uniform vec2 u_fogRange;
uniform vec4 u_sunDirection;
uniform vec3 u_sunColor;
uniform vec4 u_lightStyleFactors;
uniform vec4 u_styleLayerMapping; // 0, 1, 2... or -1 if invalid
uniform float u_alpha;
uniform bool u_applyLightmap;
uniform bool u_warp;
uniform bool u_lightmapOnly;
uniform bool u_hasRefraction; // New: Flag to enable refraction
uniform float u_time;

uniform int u_renderMode; // 0: Textured, 1: Solid, 2: Solid Faceted
uniform vec4 u_solidColor;

uniform int u_numDlights;
uniform DLight u_dlights[MAX_DLIGHTS];

// Lighting controls
uniform float u_brightness;
uniform float u_gamma;
uniform bool u_fullbright;
uniform float u_ambient;

out vec4 o_color;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

void main() {
  vec4 finalColor;

  if (u_renderMode == 0) {
      // TEXTURED MODE
      vec4 base = vec4(1.0);
      if (!u_lightmapOnly) {
          base = texture(u_diffuseMap, v_texCoord);
      }

      // Refraction Logic
      if (u_warp && u_hasRefraction) {
          vec2 ndc = (v_screenPos.xy / v_screenPos.w) * 0.5 + 0.5;

          // Calculate distortion based on texture coordinates time
          // Simple turbulent distortion
          float distortionStrength = 0.05;
          vec2 distortion = vec2(
              sin(v_texCoord.y * 10.0 + u_time * 2.0),
              cos(v_texCoord.x * 10.0 + u_time * 2.0)
          ) * distortionStrength;

          vec3 refractColor = texture(u_refractionMap, ndc + distortion).rgb;

          // Blend base texture with refraction
          // Quake 2 water usually is quite opaque but let's try a blend
          // Or just tint the refraction

          // If it's water (warp), we usually want some transparency + refraction
          // Let's mix refraction into the base color
          base.rgb = mix(base.rgb, refractColor, 0.4);
          base.a = 0.7; // Ensure some alpha for water
      }

      vec3 totalLight = vec3(1.0);
      vec3 specLight = vec3(0.0);

      vec3 microN = vec3(0.0, 0.0, 1.0);
      vec3 faceN = vec3(0.0, 0.0, 1.0);
      float gloss = 0.0;
      float mipFade = 0.0;
      bool hasMicroN = false;
      vec3 viewDir = vec3(0.0, 0.0, 1.0);

      if (u_enhancedDetail > 0.0 && !u_lightmapOnly && !u_fullbright) {
        viewDir = normalize(u_cameraPosition - v_position);
        vec2 uvFw = fwidth(v_texCoord);
        mipFade = clamp(1.0 - max(uvFw.x, uvFw.y) * 14.0, 0.0, 1.0);

        if (!u_warp) {
          vec2 grainUv = v_texCoord * 24.0;
          float grain = valueNoise(grainUv) * 0.65 + valueNoise(grainUv * 2.13) * 0.35 - 0.5;
          base.rgb *= 1.0 + grain * (0.09 * mipFade * u_enhancedDetail);
        }

        float maxC = max(base.r, max(base.g, base.b));
        float minC = min(base.r, min(base.g, base.b));
        float sat = maxC > 1e-4 ? (maxC - minC) / maxC : 0.0;
        float baseLuma = dot(base.rgb, vec3(0.299, 0.587, 0.114));
        gloss = clamp((1.0 - sat * 0.65) * smoothstep(0.12, 0.75, baseLuma), 0.08, 0.85);

        vec3 dp1 = dFdx(v_position);
        vec3 dp2 = dFdy(v_position);
        vec2 duv1 = dFdx(v_texCoord);
        vec2 duv2 = dFdy(v_texCoord);
        vec2 texel = 1.0 / max(vec2(textureSize(u_diffuseMap, 0)), vec2(1.0));
        const vec3 lumaW = vec3(0.299, 0.587, 0.114);
        float lR = dot(texture(u_diffuseMap, v_texCoord + vec2(texel.x, 0.0)).rgb, lumaW);
        float lL = dot(texture(u_diffuseMap, v_texCoord - vec2(texel.x, 0.0)).rgb, lumaW);
        float lU = dot(texture(u_diffuseMap, v_texCoord + vec2(0.0, texel.y)).rgb, lumaW);
        float lD = dot(texture(u_diffuseMap, v_texCoord - vec2(0.0, texel.y)).rgb, lumaW);
        vec3 faceCross = cross(dp1, dp2);
        float nLen = length(faceCross);
        if (nLen > 1e-6 && mipFade > 0.01) {
          vec3 rawN = faceCross / nLen;
          faceN = dot(rawN, viewDir) < 0.0 ? -rawN : rawN;

          float dU = (lR - lL) * (2.6 * mipFade * u_enhancedDetail);
          float dV = (lU - lD) * (2.6 * mipFade * u_enhancedDetail);

          vec3 dp2perp = cross(dp2, rawN);
          vec3 dp1perp = cross(rawN, dp1);
          vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
          vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
          float invMax = inversesqrt(max(dot(T, T), dot(B, B)) + 1e-12);
          microN = normalize(faceN - (T * dU + B * dV) * invMax);
          hasMicroN = true;
        }
      }

      if (u_applyLightmap && !u_fullbright) {
        // Multi-style lightmap accumulation
        vec3 light = vec3(0.0);
        bool hasLight = false;

        // Loop unrolled-ish
        for (int i = 0; i < 4; i++) {
             float layer = u_styleLayerMapping[i];
             float factor = u_lightStyleFactors[i];

             if (layer >= -0.5) { // Valid layer (check >= 0 approx)
                  // Offset V by layer * step
                  // Since we packed vertically
                  vec2 offset = vec2(0.0, layer * v_lightmapStep);
                  light += texture(u_lightmapAtlas, v_lightmapCoord + offset).rgb * factor;
                  hasLight = true;
             }
        }

        // Overbright: Quake 2 lightmaps store half intensity, and both original renderers
        // double them (ref_soft's light shift, ref_gl's gl_modulate/intensity). Surfaces
        // without a lightmap keep full-bright 1.0.
        if (!hasLight) light = vec3(0.5);

        totalLight = light * 2.0;

        if (hasMicroN) {
          vec3 sunDir = u_sunDirection.w > 0.0 ? normalize(u_sunDirection.xyz) : normalize(vec3(0.18, 0.12, 0.70));
          vec3 sunCol = u_sunDirection.w > 0.0 ? u_sunColor : vec3(1.0);
          vec3 staticLightDir = normalize(faceN * 0.55 + sunDir * 0.85);
          float reliefNdotL = max(dot(microN, staticLightDir), 0.15);
          float baseNdotL = max(dot(faceN, staticLightDir), 0.15);
          float relief = clamp(reliefNdotL / baseNdotL, 0.78, 1.24);
          totalLight *= relief;
          vec3 staticH = normalize(staticLightDir + viewDir);
          float staticSpec = pow(max(dot(microN, staticH), 0.0), 20.0 + gloss * 36.0) * (0.22 * gloss * mipFade * u_enhancedDetail);
          specLight += totalLight * staticSpec * sunCol;
        }

        // Add dynamic lights
        for (int i = 0; i < MAX_DLIGHTS; i++) {
          if (i >= u_numDlights) break;
          DLight dlight = u_dlights[i];

          float dist = distance(v_position, dlight.position);
          // Quake 2 dlight formula
          if (dist < dlight.intensity) {
             float contribution = (dlight.intensity - dist) * (1.0 / 255.0);
             if (hasMicroN) {
               vec3 dDir = normalize(dlight.position - v_position);
               float ndotl = clamp(0.45 + 0.75 * max(dot(microN, dDir), 0.0), 0.45, 1.2);
               totalLight += dlight.color * (contribution * ndotl);
               vec3 dHalf = normalize(dDir + viewDir);
               float dSpec = pow(max(dot(microN, dHalf), 0.0), 24.0 + gloss * 40.0) * (gloss * 0.75 * mipFade * u_enhancedDetail);
               specLight += dlight.color * (contribution * dSpec);
             } else {
               totalLight += dlight.color * contribution;
             }
          }
        }
      } else if (u_fullbright) {
        totalLight = vec3(1.0);
      }

      // Apply ambient minimum
      totalLight = max(totalLight, vec3(u_ambient));

      // Apply brightness
      totalLight *= u_brightness;

      base.rgb = base.rgb * totalLight + specLight * u_brightness;

      if (u_enhancedDetail > 0.0 && u_warp && !u_lightmapOnly && !u_fullbright) {
        float w1 = sin(v_position.x * 0.055 + u_time * 1.9 + sin(v_position.y * 0.04 - u_time * 1.3));
        float w2 = cos(v_position.y * 0.062 - u_time * 2.2 + cos(v_position.x * 0.038 + u_time * 1.5));
        vec3 waterN = normalize(vec3(w1 * 0.22, w2 * 0.22, 1.0));
        if (dot(waterN, viewDir) < 0.0) waterN = -waterN;
        float caustic = 0.92 + 0.16 * (0.5 + 0.5 * w1 * w2);
        base.rgb *= caustic;
        float fresnel = pow(1.0 - max(dot(waterN, viewDir), 0.0), 3.0) * 0.42 * u_enhancedDetail;
        vec3 skyTint = u_fogColorDensity.w > 0.0 ? u_fogColorDensity.rgb : vec3(0.28, 0.36, 0.46);
        vec3 sunDir = u_sunDirection.w > 0.0 ? normalize(u_sunDirection.xyz) : normalize(vec3(0.32, 0.22, 0.92));
        vec3 sunCol = u_sunDirection.w > 0.0 ? u_sunColor : vec3(1.0, 0.97, 0.90);
        vec3 sunH = normalize(sunDir + viewDir);
        float sunSpec = pow(max(dot(waterN, sunH), 0.0), 64.0) * 0.55 * u_enhancedDetail;
        base.rgb = mix(base.rgb, max(skyTint * 1.35, vec3(0.18)), fresnel) + sunCol * sunSpec;
      }

      if (u_enhancedDetail > 0.0 && u_hasEmissive) {
         base.rgb += texture(u_emissiveMap, v_texCoord).rgb * (1.25 * u_enhancedDetail);
      }

      if (u_enhancedDetail > 0.0 && u_fogColorDensity.w > 0.0 && !u_fullbright && !u_lightmapOnly) {
        float fogDist = distance(u_cameraPosition, v_position);
        float fogT = clamp((fogDist - u_fogRange.x) / max(u_fogRange.y - u_fogRange.x, 1.0), 0.0, 1.0);
        float fogFactor = fogT * fogT * (3.0 - 2.0 * fogT) * u_fogColorDensity.w;
        base.rgb = mix(base.rgb, u_fogColorDensity.rgb, fogFactor);
      }

      // Gamma correction
      if (u_gamma != 1.0) {
         base.rgb = pow(base.rgb, vec3(1.0 / u_gamma));
      }

      finalColor = vec4(base.rgb, base.a * u_alpha);
  } else {
      // SOLID / WIREFRAME / FACETED
      vec3 color = u_solidColor.rgb;
      if (u_renderMode == 2) {
          // FACETED: simple lighting based on face normal
          vec3 fdx = dFdx(v_position);
          vec3 fdy = dFdy(v_position);
          vec3 faceNormal = normalize(cross(fdx, fdy));

          // Simple directional light from "camera" or fixed
          vec3 lightDir = normalize(vec3(0.5, 0.5, 1.0));
          float diff = max(dot(faceNormal, lightDir), 0.2); // Ambient 0.2
          color *= diff;
      }
      finalColor = vec4(color, u_solidColor.a * u_alpha);
  }

  o_color = finalColor;
}`;


// Extend BspSurfaceGeometry to include wireframe index buffer
declare module './bsp.js' {
    interface BspSurfaceGeometry {
        wireframeIndexBuffer?: IndexBuffer;
        wireframeIndexCount?: number;
    }
}

export class BspSurfacePipeline {
  readonly gl: WebGL2RenderingContext;
  readonly program: ShaderProgram;
  private matrixBuilder = new WebGLMatrixBuilder();

  private readonly uniformMvp: WebGLUniformLocation | null;
  private readonly uniformModel: WebGLUniformLocation | null;
  private readonly uniformTexScroll: WebGLUniformLocation | null;
  private readonly uniformLmScroll: WebGLUniformLocation | null;
  private readonly uniformLightStyles: WebGLUniformLocation | null;
  private readonly uniformStyleLayerMapping: WebGLUniformLocation | null;
  private readonly uniformAlpha: WebGLUniformLocation | null;
  private readonly uniformApplyLightmap: WebGLUniformLocation | null;
  private readonly uniformWarp: WebGLUniformLocation | null;
  private readonly uniformLightmapOnly: WebGLUniformLocation | null;
  private readonly uniformDiffuse: WebGLUniformLocation | null;
  private readonly uniformLightmap: WebGLUniformLocation | null;
  private readonly uniformRefraction: WebGLUniformLocation | null; // New
  private readonly uniformHasRefraction: WebGLUniformLocation | null; // New
  private readonly uniformEmissive: WebGLUniformLocation | null;
  private readonly uniformHasEmissive: WebGLUniformLocation | null;
  private readonly uniformCameraPosition: WebGLUniformLocation | null;
  private readonly uniformEnhancedDetail: WebGLUniformLocation | null;
  private readonly uniformFogColorDensity: WebGLUniformLocation | null;
  private readonly uniformFogRange: WebGLUniformLocation | null;
  private readonly uniformSunDirection: WebGLUniformLocation | null;
  private readonly uniformSunColor: WebGLUniformLocation | null;
  private readonly uniformTime: WebGLUniformLocation | null;

  private readonly uniformRenderMode: WebGLUniformLocation | null;
  private readonly uniformSolidColor: WebGLUniformLocation | null;

  private readonly uniformNumDlights: WebGLUniformLocation | null;
  private readonly uniformDlights: { pos: WebGLUniformLocation | null, color: WebGLUniformLocation | null, intensity: WebGLUniformLocation | null }[] = [];

  // Lighting controls uniforms
  private readonly uniformBrightness: WebGLUniformLocation | null;
  private readonly uniformGamma: WebGLUniformLocation | null;
  private readonly uniformFullbright: WebGLUniformLocation | null;
  private readonly uniformAmbient: WebGLUniformLocation | null;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.program = ShaderProgram.create(
      gl,
      { vertex: BSP_SURFACE_VERTEX_SOURCE, fragment: BSP_SURFACE_FRAGMENT_SOURCE },
      { a_position: 0, a_texCoord: 1, a_lightmapCoord: 2, a_lightmapStep: 3 }
    );

    this.uniformMvp = this.program.getUniformLocation('u_modelViewProjection');
    this.uniformModel = this.program.getUniformLocation('u_model');
    this.uniformTexScroll = this.program.getUniformLocation('u_texScroll');
    this.uniformLmScroll = this.program.getUniformLocation('u_lightmapScroll');
    this.uniformLightStyles = this.program.getUniformLocation('u_lightStyleFactors');
    this.uniformStyleLayerMapping = this.program.getUniformLocation('u_styleLayerMapping');
    this.uniformAlpha = this.program.getUniformLocation('u_alpha');
    this.uniformApplyLightmap = this.program.getUniformLocation('u_applyLightmap');
    this.uniformWarp = this.program.getUniformLocation('u_warp');
    this.uniformLightmapOnly = this.program.getUniformLocation('u_lightmapOnly');
    this.uniformDiffuse = this.program.getUniformLocation('u_diffuseMap');
    this.uniformLightmap = this.program.getUniformLocation('u_lightmapAtlas');
    this.uniformRefraction = this.program.getUniformLocation('u_refractionMap');
    this.uniformHasRefraction = this.program.getUniformLocation('u_hasRefraction');
    this.uniformEmissive = this.program.getUniformLocation('u_emissiveMap');
    this.uniformHasEmissive = this.program.getUniformLocation('u_hasEmissive');
    this.uniformCameraPosition = this.program.getUniformLocation('u_cameraPosition');
    this.uniformEnhancedDetail = this.program.getUniformLocation('u_enhancedDetail');
    this.uniformFogColorDensity = this.program.getUniformLocation('u_fogColorDensity');
    this.uniformFogRange = this.program.getUniformLocation('u_fogRange');
    this.uniformSunDirection = this.program.getUniformLocation('u_sunDirection');
    this.uniformSunColor = this.program.getUniformLocation('u_sunColor');
    this.uniformTime = this.program.getUniformLocation('u_time');

    this.uniformRenderMode = this.program.getUniformLocation('u_renderMode');
    this.uniformSolidColor = this.program.getUniformLocation('u_solidColor');

    this.uniformNumDlights = this.program.getUniformLocation('u_numDlights');
    for (let i = 0; i < MAX_DLIGHTS; i++) {
      this.uniformDlights.push({
        pos: this.program.getUniformLocation(`u_dlights[${i}].position`),
        color: this.program.getUniformLocation(`u_dlights[${i}].color`),
        intensity: this.program.getUniformLocation(`u_dlights[${i}].intensity`),
      });
    }

    this.uniformBrightness = this.program.getUniformLocation('u_brightness');
    this.uniformGamma = this.program.getUniformLocation('u_gamma');
    this.uniformFullbright = this.program.getUniformLocation('u_fullbright');
    this.uniformAmbient = this.program.getUniformLocation('u_ambient');
  }

  get shaderSize(): number {
    return this.program.sourceSize;
  }

  bind(options: BspSurfaceBindOptions): SurfaceRenderState {
    const {
      cameraState,
      modelViewProjection: overrideMvp,
      modelMatrix = IDENTITY,
      styleIndices = DEFAULT_STYLE_INDICES,
      styleLayers = DEFAULT_STYLE_LAYERS,
      styleValues = [],
      diffuseSampler = 0,
      lightmapSampler,
      refractionSampler,
      emissiveSampler,
      enhancedLighting = false,
      fog,
      sunLight,
      surfaceFlags = SURF_NONE,
      timeSeconds = 0,
      texScroll,
      alpha,
      warp,
      dlights = [],
      renderMode,
      lightmapOnly,
      brightness = 1.0,
      gamma = 1.0,
      fullbright = false,
      ambient = 0.0
    } = options;

    let mvp: Float32List;
    if (overrideMvp) {
      mvp = overrideMvp;
    } else {
      const matrices = buildMatrices(this.matrixBuilder, cameraState);
      mvp = matrices.viewProjection as Float32Array; // Explicit cast to satisfy TS Float32List requirements
    }

    const state = deriveSurfaceRenderState(surfaceFlags, timeSeconds);
    const styles = resolveLightStyles(styleIndices, styleValues);

    const finalScrollX = texScroll ? texScroll[0] : state.flowOffset[0];
    const finalScrollY = texScroll ? texScroll[1] : state.flowOffset[1];
    const finalAlpha = alpha !== undefined ? alpha : state.alpha;
    const finalWarp = warp !== undefined ? warp : state.warp;

    this.program.use();
    this.gl.uniformMatrix4fv(this.uniformMvp, false, mvp);
    this.gl.uniformMatrix4fv(this.uniformModel, false, modelMatrix);
    this.gl.uniform2f(this.uniformTexScroll, finalScrollX, finalScrollY);
    this.gl.uniform2f(this.uniformLmScroll, state.flowOffset[0], state.flowOffset[1]);
    this.gl.uniform4fv(this.uniformLightStyles, styles);
    this.gl.uniform4fv(this.uniformStyleLayerMapping, styleLayers as number[]);
    this.gl.uniform1f(this.uniformAlpha, finalAlpha);
    const applyLightmap = !state.sky && lightmapSampler !== undefined && !finalWarp; // Warp surfaces have no lightmaps
    this.gl.uniform1i(this.uniformApplyLightmap, applyLightmap ? 1 : 0);
    this.gl.uniform1i(this.uniformWarp, finalWarp ? 1 : 0);
    this.gl.uniform1i(this.uniformLightmapOnly, lightmapOnly ? 1 : 0);
    this.gl.uniform1f(this.uniformTime, timeSeconds);
    this.gl.uniform1i(this.uniformDiffuse, diffuseSampler);
    this.gl.uniform1i(this.uniformLightmap, lightmapSampler ?? 0);

    // Bind Refraction
    if (refractionSampler !== undefined && finalWarp) {
        this.gl.uniform1i(this.uniformRefraction, refractionSampler);
        this.gl.uniform1i(this.uniformHasRefraction, 1);
    } else {
        this.gl.uniform1i(this.uniformHasRefraction, 0);
    }

    // Bind Enhanced Detail, Fog & Emissive
    const camPos = cameraState?.position;
    this.gl.uniform3f(this.uniformCameraPosition, camPos?.[0] ?? 0, camPos?.[1] ?? 0, camPos?.[2] ?? 0);
    this.gl.uniform1f(this.uniformEnhancedDetail, enhancedLighting ? 1.0 : 0.0);
    this.gl.uniform4f(
      this.uniformFogColorDensity,
      fog?.color[0] ?? 0,
      fog?.color[1] ?? 0,
      fog?.color[2] ?? 0,
      fog?.maxDensity ?? 0,
    );
    this.gl.uniform2f(this.uniformFogRange, fog?.start ?? 0, fog?.end ?? 1);
    this.gl.uniform4f(
      this.uniformSunDirection,
      sunLight?.direction[0] ?? 0,
      sunLight?.direction[1] ?? 0,
      sunLight?.direction[2] ?? 1,
      sunLight ? 1.0 : 0.0,
    );
    this.gl.uniform3f(
      this.uniformSunColor,
      sunLight?.color[0] ?? 1,
      sunLight?.color[1] ?? 1,
      sunLight?.color[2] ?? 1,
    );
    this.gl.uniform1i(this.uniformEmissive, emissiveSampler ?? 0);
    this.gl.uniform1i(this.uniformHasEmissive, emissiveSampler !== undefined ? 1 : 0);

    // Render Mode Logic
    let modeInt = 0; // Textured
    let color = [1, 1, 1, 1];

    if (renderMode) {
      if (renderMode.mode === 'solid' || renderMode.mode === 'wireframe') {
          modeInt = 1; // Solid
      } else if (renderMode.mode === 'solid-faceted') {
          modeInt = 2; // Faceted
      }

      if (renderMode.color) {
          color = [...renderMode.color];
      } else if (renderMode.generateRandomColor) {
         color = [1, 1, 1, 1];
      }
    }

    this.gl.uniform1i(this.uniformRenderMode, modeInt);
    this.gl.uniform4f(this.uniformSolidColor, color[0], color[1], color[2], color[3]);

    // Bind Dlights
    const numDlights = Math.min(dlights.length, MAX_DLIGHTS);
    this.gl.uniform1i(this.uniformNumDlights, numDlights);
    for (let i = 0; i < numDlights; i++) {
        const light = dlights[i];
        this.gl.uniform3f(this.uniformDlights[i].pos, light.origin.x, light.origin.y, light.origin.z);
        this.gl.uniform3f(this.uniformDlights[i].color, light.color.x, light.color.y, light.color.z);
        this.gl.uniform1f(this.uniformDlights[i].intensity, light.intensity);
    }

    // Bind Lighting controls
    this.gl.uniform1f(this.uniformBrightness, brightness);
    this.gl.uniform1f(this.uniformGamma, gamma);
    this.gl.uniform1i(this.uniformFullbright, fullbright ? 1 : 0);
    this.gl.uniform1f(this.uniformAmbient, ambient);

    return state;
  }

  draw(geometry: BspSurfaceGeometry, renderMode?: RenderModeConfig): void {
      geometry.vao.bind();

      if (renderMode && renderMode.mode === 'wireframe') {
          // Lazy init wireframe buffer
          if (!geometry.wireframeIndexBuffer) {
              // We need to cast back to mutable because we are augmenting the object at runtime
              const mutableGeometry = geometry as any;
              mutableGeometry.wireframeIndexBuffer = new IndexBuffer(this.gl, this.gl.STATIC_DRAW);
              const wireIndices = generateWireframeIndices(geometry.indexData);
              mutableGeometry.wireframeIndexBuffer.upload(wireIndices as unknown as BufferSource);
              mutableGeometry.wireframeIndexCount = wireIndices.length;
          }

          geometry.wireframeIndexBuffer!.bind();
          this.gl.drawElements(this.gl.LINES, geometry.wireframeIndexCount!, this.gl.UNSIGNED_SHORT, 0);
      } else {
          geometry.indexBuffer.bind();
          this.gl.drawElements(this.gl.TRIANGLES, geometry.indexCount, this.gl.UNSIGNED_SHORT, 0);
      }
  }

  /**
   * Draws a batch: `count` indices from `firstIndex` of the frame's world index buffer (32-bit
   * indices into the world vertex array).
   */
  drawRange(worldVao: VertexArray, indices: IndexBuffer, firstIndex: number, count: number): void {
    worldVao.bind();
    indices.bind();
    this.gl.drawElements(this.gl.TRIANGLES, count, this.gl.UNSIGNED_INT, firstIndex * 4);
  }

  dispose(): void {
    this.program.dispose();
  }
}

export function applySurfaceState(gl: WebGL2RenderingContext, state: SurfaceRenderState): void {
  gl.depthMask(state.depthWrite);
  if (state.blend) {
    gl.enable(gl.BLEND);
    // Blend colour only and keep the framebuffer's alpha at 1: a canvas with an alpha channel
    // would otherwise show the page through glass and water.
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
  } else {
    gl.disable(gl.BLEND);
  }
}
