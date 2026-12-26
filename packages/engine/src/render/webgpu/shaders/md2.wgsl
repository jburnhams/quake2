struct VertexInput {
  @location(0) positionFrame1: vec3<f32>,
  @location(1) normalFrame1: vec3<f32>,
  @location(2) positionFrame2: vec3<f32>,
  @location(3) normalFrame2: vec3<f32>,
  @location(4) texcoord: vec2<f32>,
}

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) texcoord: vec2<f32>,
  @location(1) lightColor: vec3<f32>,
  @location(2) worldPosition: vec3<f32>, // For faceted shading
  @location(3) worldNormal: vec3<f32>,
}

struct DLight {
  position: vec3<f32>,
  pad1: f32, // align to 16 bytes
  color: vec3<f32>,
  intensity: f32,
}

// Keep in sync with MAX_DLIGHTS
const MAX_DLIGHTS: u32 = 32;

struct GlobalUniforms {
  modelViewProjection: mat4x4<f32>,
  modelMatrix: mat4x4<f32>,
  lightDir: vec3<f32>,
  ambient: f32,
  tint: vec4<f32>,

  // Render mode controls
  renderMode: u32, // 0: Textured, 1: Solid, 2: Solid Faceted
  enhancedDetail: f32,
  hasEmissive: u32,
  fogStart: f32,
  solidColor: vec4<f32>,

  // Lighting controls
  numDlights: u32,
  brightness: f32,
  gamma: f32,
  globalAmbient: f32,
  fullbright: u32, // boolean as u32
  shellEnabled: u32, // boolean as u32
  shellScale: f32,
  fogEnd: f32,
  shellColor: vec4<f32>,
  cameraPosition: vec4<f32>,
  fogColorDensity: vec4<f32>,

  dlights: array<DLight, 32>,
}

struct FrameUniforms {
    frameBlend: f32,
}

@group(0) @binding(0) var<uniform> global: GlobalUniforms;
@group(0) @binding(1) var<uniform> frame: FrameUniforms;
@group(0) @binding(2) var t_diffuse: texture_2d<f32>;
@group(0) @binding(3) var s_diffuse: sampler;
@group(0) @binding(4) var t_emissive: texture_2d<f32>;

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
  var output: VertexOutput;

  // Interpolate position and normal
  let rawPosition = mix(input.positionFrame1, input.positionFrame2, frame.frameBlend);
  let normal = normalize(mix(input.normalFrame1, input.normalFrame2, frame.frameBlend));
  let position = select(rawPosition, rawPosition + normal * global.shellScale, global.shellEnabled != 0u);

  // Directional Light (Lambert)
  let dotL = max(dot(normal, normalize(global.lightDir)), 0.0);
  var lightAcc = vec3<f32>(min(1.0, global.ambient + dotL));

  // World position for dynamic lights and faceted shading
  let worldPos = global.modelMatrix * vec4<f32>(position, 1.0);

  // Dynamic Lights
  for (var i = 0u; i < MAX_DLIGHTS; i++) {
    if (i >= global.numDlights) {
      break;
    }
    let dlight = global.dlights[i];
    let dist = distance(worldPos.xyz, dlight.position);
    if (dist < dlight.intensity) {
      let intensity = (dlight.intensity - dist) / dlight.intensity;
      lightAcc += dlight.color * intensity;
    }
  }

  output.lightColor = lightAcc;
  output.texcoord = input.texcoord;
  output.worldPosition = worldPos.xyz;
  output.worldNormal = normalize((global.modelMatrix * vec4<f32>(normal, 0.0)).xyz);
  output.position = global.modelViewProjection * vec4<f32>(position, 1.0);

  return output;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
  if (global.shellEnabled != 0u) {
    return vec4<f32>(global.shellColor.rgb, global.tint.a);
  }

  var finalColor: vec4<f32>;

  if (global.renderMode == 0u) {
    // Textured
    let albedo = textureSample(t_diffuse, s_diffuse, input.texcoord) * global.tint;
    var light = input.lightColor;

    if (global.fullbright != 0u) {
      light = vec3<f32>(1.0);
    }

    // Global ambient minimum
    light = max(light, vec3<f32>(global.globalAmbient));
    light *= global.brightness;

    var rgb = albedo.rgb * light;

    if (global.enhancedDetail > 0.0) {
      // Keep derivatives and textureSample calls in uniform control flow for WGSL validation.
      var N = normalize(input.worldNormal);
      let viewDir = normalize(global.cameraPosition.xyz - input.worldPosition);
      if (dot(N, viewDir) < 0.0) {
        N = -N;
      }

      let uvFw = fwidth(input.texcoord);
      let mipFade = clamp(1.0 - max(uvFw.x, uvFw.y) * 16.0, 0.0, 1.0);
      let dp1 = dpdx(input.worldPosition);
      let dp2 = dpdy(input.worldPosition);
      let duv1 = dpdx(input.texcoord);
      let duv2 = dpdy(input.texcoord);
      let texel = vec2<f32>(1.0, 1.0) / max(vec2<f32>(textureDimensions(t_diffuse, 0)), vec2<f32>(1.0, 1.0));
      let lumaW = vec3<f32>(0.299, 0.587, 0.114);
      let lR = dot(textureSample(t_diffuse, s_diffuse, input.texcoord + vec2<f32>(texel.x, 0.0)).rgb, lumaW);
      let lL = dot(textureSample(t_diffuse, s_diffuse, input.texcoord - vec2<f32>(texel.x, 0.0)).rgb, lumaW);
      let lU = dot(textureSample(t_diffuse, s_diffuse, input.texcoord + vec2<f32>(0.0, texel.y)).rgb, lumaW);
      let lD = dot(textureSample(t_diffuse, s_diffuse, input.texcoord - vec2<f32>(0.0, texel.y)).rgb, lumaW);

      var microN = N;
      if (mipFade > 0.01) {
        let dU = (lR - lL) * (2.2 * mipFade * global.enhancedDetail);
        let dV = (lU - lD) * (2.2 * mipFade * global.enhancedDetail);
        let tbnN = select(N, -N, dot(cross(dp1, dp2), N) < 0.0);
        let dp2perp = cross(dp2, tbnN);
        let dp1perp = cross(tbnN, dp1);
        let T = dp2perp * duv1.x + dp1perp * duv2.x;
        let B = dp2perp * duv1.y + dp1perp * duv2.y;
        let invMax = inverseSqrt(max(dot(T, T), dot(B, B)) + 1e-12);
        microN = normalize(N - (T * dU + B * dV) * invMax);
      }

      let maxC = max(albedo.r, max(albedo.g, albedo.b));
      let minC = min(albedo.r, min(albedo.g, albedo.b));
      let sat = select(0.0, (maxC - minC) / maxC, maxC > 1e-4);
      let baseLuma = dot(albedo.rgb, lumaW);
      let gloss = clamp((1.0 - sat * 0.6) * smoothstep(0.10, 0.72, baseLuma), 0.10, 0.85);

      let lDir = normalize(global.lightDir);
      let halfVec = normalize(lDir + viewDir);
      let spec = pow(max(dot(microN, halfVec), 0.0), 20.0 + gloss * 40.0) * (0.45 * gloss * mipFade * global.enhancedDetail);
      let rim = pow(1.0 - max(dot(microN, viewDir), 0.0), 3.0) * (0.18 * global.enhancedDetail);
      let microDiff = clamp(0.88 + 0.24 * dot(microN, lDir), 0.78, 1.18);
      rgb = rgb * microDiff + light * (spec + rim);

      if (global.hasEmissive != 0u) {
        rgb += textureSample(t_emissive, s_diffuse, input.texcoord).rgb * (1.25 * global.enhancedDetail);
      }

      if (global.fogColorDensity.w > 0.0 && global.fullbright == 0u) {
        let fogDist = distance(global.cameraPosition.xyz, input.worldPosition);
        let fogT = clamp((fogDist - global.fogStart) / max(global.fogEnd - global.fogStart, 1.0), 0.0, 1.0);
        let fogFactor = fogT * fogT * (3.0 - 2.0 * fogT) * global.fogColorDensity.w;
        rgb = mix(rgb, global.fogColorDensity.rgb, fogFactor);
      }
    }

    if (global.gamma != 1.0) {
      rgb = pow(rgb, vec3<f32>(1.0 / global.gamma));
    }

    finalColor = vec4<f32>(rgb, albedo.a);
  } else {
    // Solid / Faceted
    var color = global.solidColor.rgb;
    if (global.renderMode == 2u) {
      // Faceted
      let fdx = dpdx(input.worldPosition);
      let fdy = dpdy(input.worldPosition);
      let faceNormal = normalize(cross(fdx, fdy));
      let lightDir = normalize(vec3<f32>(0.5, 0.5, 1.0));
      let diff = max(dot(faceNormal, lightDir), 0.2);
      color *= diff;
    }
    finalColor = vec4<f32>(color, global.solidColor.a * global.tint.a);
  }

  return finalColor;
}
