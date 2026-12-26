// Beams (R_DrawBeam): six-sided flat-colored tube from beamTriangles, alpha-blended, depth tested.

struct Uniforms {
  viewProjection: mat4x4<f32>,
  color: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uniforms: Uniforms;

@vertex
fn vertexMain(@location(0) position: vec3<f32>) -> @builtin(position) vec4<f32> {
  return uniforms.viewProjection * vec4<f32>(position, 1.0);
}

@fragment
fn fragmentMain() -> @location(0) vec4<f32> {
  return uniforms.color;
}
