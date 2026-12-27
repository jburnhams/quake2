struct Uniforms {
  viewProjection: mat4x4<f32>,
};

@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) uv: vec2<f32>,
  @location(2) params: vec4<f32>, // kind, alpha, heat, seed
};

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) params: vec4<f32>,
};

fn hash21(p_in: vec2<f32>) -> f32 {
  var p = fract(p_in * vec2<f32>(123.34, 456.21));
  p = p + dot(p, p + 45.32);
  return fract(p.x * p.y);
}

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
  var output: VertexOutput;
  output.position = uniforms.viewProjection * vec4<f32>(input.position, 1.0);
  output.uv = input.uv;
  output.params = input.params;
  return output;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
  let uv = input.uv;
  let r = length(uv);
  if (r >= 1.0) {
    discard;
  }

  let kind = input.params.x;
  let alpha = input.params.y;
  let heat = input.params.z;
  let seed = input.params.w;
  let ang = atan2(uv.y, uv.x) + seed * 6.2831853;
  let n1 = sin(ang * 5.0 + seed * 19.0) * 0.5 + 0.5;
  let n2 = cos(ang * 11.0 - seed * 31.0) * 0.5 + 0.5;
  let grain = hash21(floor(uv * 22.0) + seed * 73.0);

  var rgb = vec3<f32>(0.0, 0.0, 0.0);
  var a = 0.0;

  if (kind < 0.5) {
    // 0: Bullet hole (jagged dark core + chipped inner rim + faint dust)
    let jag = r + (n1 * 0.14 + n2 * 0.08 - 0.11);
    let core = 1.0 - smoothstep(0.18, 0.34, jag);
    let rim = smoothstep(0.18, 0.32, jag) * (1.0 - smoothstep(0.32, 0.56, jag));
    let dust = (1.0 - smoothstep(0.45, 0.92, jag)) * (0.55 + 0.45 * grain);
    let rimCol = vec3<f32>(0.36, 0.35, 0.33);
    let coreCol = vec3<f32>(0.04, 0.04, 0.04);
    rgb = mix(vec3<f32>(0.20, 0.19, 0.18), rimCol, rim);
    rgb = mix(rgb, coreCol, core);
    a = clamp(core * 0.95 + rim * 0.48 + dust * 0.28, 0.0, 1.0);
  } else if (kind < 1.5) {
    // 1: Energy scorch (charred soot + cooling molten amber ember center)
    let warp = r + (n1 * 0.18 + n2 * 0.10 - 0.14);
    let soot = (1.0 - smoothstep(0.18, 0.95, warp)) * (0.72 + 0.28 * grain);
    let ember = (1.0 - smoothstep(0.05, 0.42, warp)) * heat;
    rgb = vec3<f32>(0.05, 0.04, 0.03) + vec3<f32>(1.15, 0.52, 0.12) * ember;
    a = clamp(soot * 0.85 + ember * 0.6, 0.0, 1.0);
  } else if (kind < 2.5) {
    // 2: Explosion blast mark (radial soot rays + hot cooling embers)
    let ray = pow(max(0.0, abs(sin(ang * 7.0 + seed * 13.0))), 2.2) * 0.22;
    let warp = r - ray + (n2 * 0.12 - 0.06);
    let soot = (1.0 - smoothstep(0.22, 0.98, warp)) * (0.75 + 0.25 * grain);
    let ring = smoothstep(0.24, 0.45, warp) * (1.0 - smoothstep(0.45, 0.82, warp));
    let ember = (1.0 - smoothstep(0.05, 0.48, warp)) * (0.65 + 0.35 * grain) * heat;
    rgb = vec3<f32>(0.04, 0.035, 0.03) * (0.85 + 0.25 * ring) + vec3<f32>(1.2, 0.42, 0.08) * ember;
    a = clamp(soot * 0.82 + ring * 0.22 + ember * 0.55, 0.0, 1.0);
  } else {
    // 3: Blood / 4: Green Strogg blood (organic multi-lobe splatter + satellite droplets)
    let lobes = n1 * 0.26 + n2 * 0.16 - 0.21;
    let pool = 1.0 - smoothstep(0.28, 0.64, r + lobes);
    let dA = length(uv - vec2<f32>(cos(seed * 6.283) * 0.68, sin(seed * 6.283) * 0.68));
    let dB = length(uv - vec2<f32>(cos(seed * 6.283 + 2.3) * 0.72, sin(seed * 6.283 + 2.3) * 0.72));
    let dC = length(uv - vec2<f32>(cos(seed * 6.283 + 4.4) * 0.62, sin(seed * 6.283 + 4.4) * 0.62));
    let drops = max(
      1.0 - smoothstep(0.06, 0.14, dA),
      max(1.0 - smoothstep(0.05, 0.12, dB), 1.0 - smoothstep(0.04, 0.11, dC))
    );
    let shape = max(pool, drops);
    var bloodCol = vec3<f32>(0.14, 0.30, 0.04);
    if (kind < 3.5) {
      bloodCol = vec3<f32>(0.32, 0.025, 0.025);
    }
    let shade = 0.65 + 0.35 * (1.0 - r);
    rgb = bloodCol * shade;
    a = clamp(shape * (0.82 + 0.14 * grain), 0.0, 1.0);
  }

  let finalAlpha = a * alpha;
  if (finalAlpha <= 0.005) {
    discard;
  }
  return vec4<f32>(rgb, finalAlpha);
}
