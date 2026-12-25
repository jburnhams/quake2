// World sprites (R_DrawSpriteModel): camera-facing quads from spriteQuad, alpha-tested at 0.666
// when opaque (alpha === 1) or alpha-blended when translucent (alpha < 1).

struct Uniforms {
  viewProjection: mat4x4<f32>,
  alpha: f32,
  alphaTest: u32,
  pad0: f32,
  pad1: f32,
};

@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(1) @binding(0) var t_diffuse: texture_2d<f32>;
@group(1) @binding(1) var s_diffuse: sampler;

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) texCoord: vec2<f32>,
};

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) texCoord: vec2<f32>,
};

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
  var output: VertexOutput;
  output.position = uniforms.viewProjection * vec4<f32>(input.position, 1.0);
  output.texCoord = input.texCoord;
  return output;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
  let c = textureSample(t_diffuse, s_diffuse, input.texCoord);
  if (uniforms.alphaTest != 0u && c.a <= 0.666) {
    discard;
  }
  return vec4<f32>(c.rgb, c.a * uniforms.alpha);
}
