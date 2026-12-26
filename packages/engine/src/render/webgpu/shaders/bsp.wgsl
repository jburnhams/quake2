struct DLight {
    position: vec3<f32>,
    intensity: f32,
    color: vec3<f32>,
    padding: f32,
}

struct FrameUniforms {
    viewProjection: mat4x4<f32>,    // 0-64
    cameraPosition: vec3<f32>,      // 64-76
    fogEnd: f32,                    // 76-80 (reuses pad0)
    time: f32,                      // 80-84
    brightness: f32,                // 84-88
    gamma: f32,                     // 88-92
    ambient: f32,                   // 92-96
    numDlights: u32,                // 96-100
    fullbright: u32,                // 100-104
    enhancedDetail: f32,            // 104-108
    fogStart: f32,                  // 108-112 (reuses pad1)
    fogColorDensity: vec4<f32>,     // 112-128 (reuses pad2)
    dlights: array<DLight, 32>,     // Starts at 128, ends at 1152
    sunDirection: vec4<f32>,        // 1152-1168 (xyz, w = enabled)
    sunColor: vec4<f32>,            // 1168-1184 (rgb, pad)
}

struct SurfaceUniforms {
    texScroll: vec2<f32>,
    lightmapScroll: vec2<f32>,
    lightStyleFactors: vec4<f32>,
    styleLayerMapping: vec4<f32>,
    solidColor: vec4<f32>,
    alpha: f32,
    applyLightmap: u32,
    warp: u32,
    lightmapOnly: u32,
    renderMode: u32, // 0: Texture, 1: Solid, 2: Faceted, 3: WorldPos Debug, 4: Distance Debug
    hasEmissive: u32,
    padA: u32,
    padB: u32,
    pad0: vec4<f32>,
    // Places a brush model (a door at its entity's position); identity for the world.
    model: mat4x4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> surface: SurfaceUniforms;
@group(2) @binding(0) var diffuseMap: texture_2d<f32>;
@group(2) @binding(1) var diffuseSampler: sampler;
@group(2) @binding(2) var lightmapAtlas: texture_2d<f32>;
@group(2) @binding(3) var lightmapSampler: sampler;
@group(2) @binding(4) var emissiveMap: texture_2d<f32>;

struct VertexInput {
    @location(0) position: vec3<f32>,
    @location(1) texCoord: vec2<f32>,
    @location(2) lightmapCoord: vec2<f32>,
    @location(3) lightmapStep: f32,
}

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) texCoord: vec2<f32>,
    @location(1) lightmapCoord: vec2<f32>,
    @location(2) lightmapStep: f32,
    @location(3) worldPos: vec3<f32>,
    @location(4) screenPos: vec4<f32>,
}

const OVERBRIGHT: f32 = 2.0;

fn hash21(p_in: vec2<f32>) -> f32 {
    var p = fract(p_in * vec2<f32>(123.34, 456.21));
    p += vec2<f32>(dot(p, p + vec2<f32>(45.32, 45.32)));
    return fract(p.x * p.y);
}

fn valueNoise(p: vec2<f32>) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let u = f * f * (3.0 - 2.0 * f);
    let a = hash21(i);
    let b = hash21(i + vec2<f32>(1.0, 0.0));
    let c = hash21(i + vec2<f32>(0.0, 1.0));
    let d = hash21(i + vec2<f32>(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;

    var pos = (surface.model * vec4<f32>(input.position, 1.0)).xyz;
    var tex = input.texCoord;
    var lm = input.lightmapCoord;

    // Vertex Warping
    if (surface.warp != 0u) {
        let amp = 0.125;
        let s = tex.x + sin((tex.y * 0.125 + frame.time) * 1.0) * amp;
        let t = tex.y + sin((tex.x * 0.125 + frame.time) * 1.0) * amp;
        tex = vec2<f32>(s, t);
    }

    output.texCoord = tex + surface.texScroll;
    output.lightmapCoord = lm + surface.lightmapScroll;
    output.lightmapStep = input.lightmapStep;
    output.worldPos = pos;
    output.position = frame.viewProjection * vec4<f32>(pos, 1.0);
    output.screenPos = output.position;

    return output;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    var finalColor: vec4<f32>;

    if (surface.renderMode == 0u) {
        // TEXTURED MODE
        var base = vec4<f32>(1.0, 1.0, 1.0, 1.0);
        if (surface.lightmapOnly == 0u) {
            base = textureSample(diffuseMap, diffuseSampler, input.texCoord);
        }

        // A surface without a lightmap (translucent glass, water) shows its texture at full
        // light, as both original renderers draw it and as the WebGL backend does.
        var totalLight = vec3<f32>(1.0, 1.0, 1.0);
        var specLight = vec3<f32>(0.0, 0.0, 0.0);

        var microN = vec3<f32>(0.0, 0.0, 1.0);
        var faceN = vec3<f32>(0.0, 0.0, 1.0);
        var gloss: f32 = 0.0;
        var mipFade: f32 = 0.0;
        var hasMicroN: bool = false;
        var viewDir = vec3<f32>(0.0, 0.0, 1.0);

        if (frame.enhancedDetail > 0.0 && surface.lightmapOnly == 0u && frame.fullbright == 0u) {
            // Keep all derivatives and textureSample calls in uniform control flow for WGSL validation.
            viewDir = normalize(frame.cameraPosition - input.worldPos);
            let uvFw = fwidth(input.texCoord);
            mipFade = clamp(1.0 - max(uvFw.x, uvFw.y) * 14.0, 0.0, 1.0);

            if (surface.warp == 0u) {
                let grainUv = input.texCoord * 24.0;
                let grain = valueNoise(grainUv) * 0.65 + valueNoise(grainUv * 2.13) * 0.35 - 0.5;
                base = vec4<f32>(base.rgb * (1.0 + grain * (0.09 * mipFade * frame.enhancedDetail)), base.a);
            }

            let maxC = max(base.r, max(base.g, base.b));
            let minC = min(base.r, min(base.g, base.b));
            let sat = select(0.0, (maxC - minC) / maxC, maxC > 1e-4);
            let lumaW = vec3<f32>(0.299, 0.587, 0.114);
            let baseLuma = dot(base.rgb, lumaW);
            gloss = clamp((1.0 - sat * 0.65) * smoothstep(0.12, 0.75, baseLuma), 0.08, 0.85);

            let dp1 = dpdx(input.worldPos);
            let dp2 = dpdy(input.worldPos);
            let duv1 = dpdx(input.texCoord);
            let duv2 = dpdy(input.texCoord);
            let texel = vec2<f32>(1.0, 1.0) / max(vec2<f32>(textureDimensions(diffuseMap, 0)), vec2<f32>(1.0, 1.0));
            let lR = dot(textureSample(diffuseMap, diffuseSampler, input.texCoord + vec2<f32>(texel.x, 0.0)).rgb, lumaW);
            let lL = dot(textureSample(diffuseMap, diffuseSampler, input.texCoord - vec2<f32>(texel.x, 0.0)).rgb, lumaW);
            let lU = dot(textureSample(diffuseMap, diffuseSampler, input.texCoord + vec2<f32>(0.0, texel.y)).rgb, lumaW);
            let lD = dot(textureSample(diffuseMap, diffuseSampler, input.texCoord - vec2<f32>(0.0, texel.y)).rgb, lumaW);

            let faceCross = cross(dp1, dp2);
            let nLen = length(faceCross);
            if (nLen > 1e-6 && mipFade > 0.01) {
                let rawN = faceCross / nLen;
                faceN = select(rawN, -rawN, dot(rawN, viewDir) < 0.0);
                let dU = (lR - lL) * (2.6 * mipFade * frame.enhancedDetail);
                let dV = (lU - lD) * (2.6 * mipFade * frame.enhancedDetail);
                let dp2perp = cross(dp2, rawN);
                let dp1perp = cross(rawN, dp1);
                let T = dp2perp * duv1.x + dp1perp * duv2.x;
                let B = dp2perp * duv1.y + dp1perp * duv2.y;
                let invMax = inverseSqrt(max(dot(T, T), dot(B, B)) + 1e-12);
                microN = normalize(faceN - (T * dU + B * dV) * invMax);
                hasMicroN = true;
            }
        }

        if (frame.fullbright != 0u) {
            totalLight = vec3<f32>(1.0, 1.0, 1.0);
        } else {
            // Apply Lightmaps
            if (surface.applyLightmap != 0u) {
                totalLight = vec3<f32>(0.0, 0.0, 0.0);
                var hasLight = false;
                for (var i = 0; i < 4; i++) {
                    let layer = surface.styleLayerMapping[i];
                    let factor = surface.lightStyleFactors[i];

                    if (layer >= -0.5) {
                        let offset = vec2<f32>(0.0, layer * input.lightmapStep);
                        // Overbright: Quake 2 lightmaps store half intensity, and both original
                        // renderers double them (ref_soft's light shift, ref_gl's gl_modulate).
                        totalLight += textureSample(lightmapAtlas, lightmapSampler, input.lightmapCoord + offset).rgb * factor * OVERBRIGHT;
                        hasLight = true;
                    }
                }

                // If lightmap enabled but no active layers, fallback to white?
                // Quake 2 logic usually implies at least one style is active if surfaced has SURF_LIGHT
                // But if we have no lightmap data, we start black.
                if (!hasLight) {
                    totalLight = vec3<f32>(1.0, 1.0, 1.0);
                }

                if (hasMicroN) {
                    let sunDir = select(normalize(vec3<f32>(0.18, 0.12, 0.70)), normalize(frame.sunDirection.xyz), frame.sunDirection.w > 0.0);
                    let sunCol = select(vec3<f32>(1.0, 1.0, 1.0), frame.sunColor.rgb, frame.sunDirection.w > 0.0);
                    let staticLightDir = normalize(faceN * 0.55 + sunDir * 0.85);
                    let reliefNdotL = max(dot(microN, staticLightDir), 0.15);
                    let baseNdotL = max(dot(faceN, staticLightDir), 0.15);
                    let relief = clamp(reliefNdotL / baseNdotL, 0.78, 1.24);
                    totalLight *= relief;
                    let staticH = normalize(staticLightDir + viewDir);
                    let staticSpec = pow(max(dot(microN, staticH), 0.0), 20.0 + gloss * 36.0) * (0.22 * gloss * mipFade * frame.enhancedDetail);
                    specLight += totalLight * staticSpec * sunCol;
                }

                // Dynamic lights add to the lightmap, as R_AddDynamicLights does, so a surface
                // without one (glass, water) is not lit by them, as in the WebGL backend.
                for (var i = 0u; i < 32u; i++) {
                    if (i >= frame.numDlights) {
                        break;
                    }
                    let dlight = frame.dlights[i];
                    let dist = distance(input.worldPos, dlight.position);

                    if (dist < dlight.intensity) {
                        let contribution = (dlight.intensity - dist) * (1.0 / 255.0);
                        if (hasMicroN) {
                            let dDir = normalize(dlight.position - input.worldPos);
                            let ndotl = clamp(0.45 + 0.75 * max(dot(microN, dDir), 0.0), 0.45, 1.2);
                            totalLight += dlight.color * (contribution * ndotl);
                            let dHalf = normalize(dDir + viewDir);
                            let dSpec = pow(max(dot(microN, dHalf), 0.0), 24.0 + gloss * 40.0) * (gloss * 0.75 * mipFade * frame.enhancedDetail);
                            specLight += dlight.color * (contribution * dSpec);
                        } else {
                            totalLight += dlight.color * contribution;
                        }
                    }
                }
            }
        }

        totalLight = max(totalLight, vec3<f32>(frame.ambient));
        totalLight *= frame.brightness;
        var litRgb = base.rgb * totalLight + specLight * frame.brightness;

        if (frame.enhancedDetail > 0.0 && surface.warp != 0u && surface.lightmapOnly == 0u && frame.fullbright == 0u) {
            let w1 = sin(input.worldPos.x * 0.055 + frame.time * 1.9 + sin(input.worldPos.y * 0.04 - frame.time * 1.3));
            let w2 = cos(input.worldPos.y * 0.062 - frame.time * 2.2 + cos(input.worldPos.x * 0.038 + frame.time * 1.5));
            var waterN = normalize(vec3<f32>(w1 * 0.22, w2 * 0.22, 1.0));
            if (dot(waterN, viewDir) < 0.0) {
                waterN = -waterN;
            }
            let caustic = 0.92 + 0.16 * (0.5 + 0.5 * w1 * w2);
            litRgb *= caustic;
            let fresnel = pow(1.0 - max(dot(waterN, viewDir), 0.0), 3.0) * 0.42 * frame.enhancedDetail;
            let skyTint = select(vec3<f32>(0.28, 0.36, 0.46), frame.fogColorDensity.rgb, frame.fogColorDensity.w > 0.0);
            let sunDir = select(normalize(vec3<f32>(0.32, 0.22, 0.92)), normalize(frame.sunDirection.xyz), frame.sunDirection.w > 0.0);
            let sunCol = select(vec3<f32>(1.0, 0.97, 0.90), frame.sunColor.rgb, frame.sunDirection.w > 0.0);
            let sunH = normalize(sunDir + viewDir);
            let sunSpec = pow(max(dot(waterN, sunH), 0.0), 64.0) * 0.55 * frame.enhancedDetail;
            litRgb = mix(litRgb, max(skyTint * 1.35, vec3<f32>(0.18)), fresnel) + sunCol * sunSpec;
        }

        if (frame.enhancedDetail > 0.0 && surface.hasEmissive != 0u) {
            litRgb += textureSample(emissiveMap, diffuseSampler, input.texCoord).rgb * (1.25 * frame.enhancedDetail);
        }

        if (frame.enhancedDetail > 0.0 && frame.fogColorDensity.w > 0.0 && frame.fullbright == 0u && surface.lightmapOnly == 0u) {
            let fogDist = distance(frame.cameraPosition, input.worldPos);
            let fogT = clamp((fogDist - frame.fogStart) / max(frame.fogEnd - frame.fogStart, 1.0), 0.0, 1.0);
            let fogFactor = fogT * fogT * (3.0 - 2.0 * fogT) * frame.fogColorDensity.w;
            litRgb = mix(litRgb, frame.fogColorDensity.rgb, fogFactor);
        }

        base = vec4<f32>(litRgb, base.a);

        // Gamma correction
        if (frame.gamma != 1.0) {
            base = vec4<f32>(pow(base.rgb, vec3<f32>(1.0 / frame.gamma)), base.a);
        }

        finalColor = vec4<f32>(base.rgb, base.a * surface.alpha);

    } else if (surface.renderMode == 3u) {
        // DEBUG: Output corrected worldPos as color (scaled to 0-1 range)
        // Map worldPos components: divide by 256 and take fract to visualize
        // Values 0-255 map to 0-1, values 256-511 wrap back to 0-1, etc.

        let debugWorldPos = input.worldPos;
        let posScaled = abs(debugWorldPos) / 256.0;
        finalColor = vec4<f32>(fract(posScaled.x), fract(posScaled.y), fract(posScaled.z), 1.0);
    } else if (surface.renderMode == 4u) {
        // DEBUG: Output distance to first dlight as grayscale
        // Brighter = closer to light. Scale: 0-500 units maps to 1.0-0.0

        let debugWorldPos = input.worldPos;
        var dist = 500.0;
        if (frame.numDlights > 0u) {
            dist = distance(debugWorldPos, frame.dlights[0].position);
        }
        let brightness = clamp(1.0 - dist / 500.0, 0.0, 1.0);
        finalColor = vec4<f32>(brightness, brightness, brightness, 1.0);
    } else {
        // SOLID / WIREFRAME / FACETED
        var color = surface.solidColor.rgb;
        if (surface.renderMode == 2u) {
            // FACETED
            let fdx = dpdx(input.worldPos);
            let fdy = dpdy(input.worldPos);
            let faceNormal = normalize(cross(fdx, fdy));
            let lightDir = normalize(vec3<f32>(0.5, 0.5, 1.0));
            let diff = max(dot(faceNormal, lightDir), 0.2);
            color *= diff;
        }
        finalColor = vec4<f32>(color, surface.solidColor.a * surface.alpha);
    }

    // Alpha Test (Simple discard for fence textures if alpha is very low)
    if (finalColor.a < 0.01) {
        discard;
    }

    return finalColor;
}
