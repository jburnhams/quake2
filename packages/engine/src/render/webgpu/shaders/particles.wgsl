// Particles: the shared camera-facing quads from ParticleSystem.buildMesh, the same vertices the
// WebGL backend draws, with the same soft round dot in the fragment shader.

struct Uniforms {
  viewProjection: mat4x4<f32>,
  params: vec4<f32>, // x: enhanced (0.0 or 1.0)
};

@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(1) @binding(0) var t_diffuse: texture_2d<f32>;
@group(1) @binding(1) var s_diffuse: sampler;

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) uv: vec2<f32>,
  @location(2) color: vec4<f32>,
};

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) color: vec4<f32>,
};

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
  var output: VertexOutput;
  output.position = uniforms.viewProjection * vec4<f32>(input.position, 1.0);
  output.uv = input.uv;
  output.color = input.color;
  return output;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
  // Keep textureSample in uniform control flow across both Classic and Enhanced branches.
  let textureColor = textureSample(t_diffuse, s_diffuse, input.uv);
  let dist = distance(input.uv, vec2<f32>(0.5, 0.5));
  if (uniforms.params.x > 0.5) {
    let softMask = clamp(1.0 - dist * 2.0, 0.0, 1.0);
    let halo = softMask * softMask;
    let core = exp(-dist * dist * 28.0) * smoothstep(0.5, 0.32, dist);
    let baseRgb = input.color.rgb * textureColor.rgb;
    let maxC = max(max(baseRgb.r, baseRgb.g), baseRgb.b);
    let rgb = baseRgb + vec3<f32>(0.35 * core * maxC);
    let alpha = input.color.a * textureColor.a * clamp(halo * 0.72 + core * 0.45, 0.0, 1.0);
    return vec4<f32>(rgb, alpha);
  }
  let alpha = input.color.a * textureColor.a * (1.0 - smoothstep(0.35, 0.5, dist));
  return vec4<f32>(input.color.rgb * textureColor.rgb, alpha);
}
