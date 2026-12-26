struct VertexOutput {
    @builtin(position) position: vec4f,
    @location(0) texCoord: vec2f,
};

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
    var pos = array<vec2f, 4>(
        vec2f(-1.0, -1.0),
        vec2f( 1.0, -1.0),
        vec2f(-1.0,  1.0),
        vec2f( 1.0,  1.0)
    );

    var output: VertexOutput;
    output.position = vec4f(pos[vertexIndex], 0.0, 1.0);
    // Standard UV: (0,0) at top-left.
    // Clip space (-1, -1) is bottom-left.
    // We want (-1, -1) -> (0, 1) to map bottom of screen to bottom of texture (if texture is right-side up).
    // Let's assume texture is standard orientation (0,0 top-left).
    // pos.y = -1 -> 1.0
    // pos.y = 1 -> 0.0
    output.texCoord = vec2f(
        pos[vertexIndex].x * 0.5 + 0.5,
        1.0 - (pos[vertexIndex].y * 0.5 + 0.5)
    );
    return output;
}

struct PostProcessUniforms {
    time: f32,
    strength: f32,
    gamma: f32,
    brightness: f32,
    waterTint: vec4f,
    bloomIntensity: f32,
    bloomThreshold: f32,
    texelSize: vec2f,
    tonemap: f32,
    pad0: f32,
    pad1: f32,
    pad2: f32,
};

@group(0) @binding(0) var uTexture: texture_2d<f32>;
@group(0) @binding(1) var uSampler: sampler;
@group(0) @binding(2) var<uniform> uniforms: PostProcessUniforms;

fn extractBloom(sampleColor: vec3f, threshold: f32) -> vec3f {
    let luma = dot(sampleColor, vec3f(0.2126, 0.7152, 0.0722));
    let factor = smoothstep(threshold - 0.1, threshold + 0.35, luma);
    return sampleColor * factor;
}

fn applyEnhancedTonemap(c: vec3f) -> vec3f {
    let peak = max(c.r, max(c.g, c.b));
    let knee: f32 = 0.78;
    if (peak <= knee) {
        return c;
    }
    let span: f32 = 1.0 - knee;
    let over: f32 = peak - knee;
    let mapped: f32 = knee + (span * over) / (over + span);
    let scaled = c * (mapped / peak);
    let desat = clamp((peak - 1.2) * 0.25, 0.0, 0.35);
    return mix(scaled, vec3f(mapped), desat);
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
    var uv = input.texCoord;

    // Underwater distortion
    if (uniforms.strength > 0.0) {
        let xOffset = sin(uv.y * 10.0 + uniforms.time * 2.0) * 0.01 * uniforms.strength;
        let yOffset = cos(uv.x * 10.0 + uniforms.time * 2.0) * 0.01 * uniforms.strength;
        uv += vec2f(xOffset, yOffset);
        uv = clamp(uv, vec2f(0.001), vec2f(0.999));
    }

    var color = textureSample(uTexture, uSampler, uv);

    // Dual-ring soft bloom in uniform control flow
    if (uniforms.bloomIntensity > 0.0) {
        let t = uniforms.texelSize;
        var bloomAcc = vec3f(0.0);
        var weightSum: f32 = 0.0;
        let inner = array<vec2f, 4>(
            vec2f( 2.0,  2.0),
            vec2f(-2.0,  2.0),
            vec2f( 2.0, -2.0),
            vec2f(-2.0, -2.0)
        );
        let outer = array<vec2f, 8>(
            vec2f( 5.0,  0.0),
            vec2f(-5.0,  0.0),
            vec2f( 0.0,  5.0),
            vec2f( 0.0, -5.0),
            vec2f( 3.5,  3.5),
            vec2f(-3.5,  3.5),
            vec2f( 3.5, -3.5),
            vec2f(-3.5, -3.5)
        );
        for (var i = 0; i < 4; i++) {
            let suv = clamp(uv + inner[i] * t, vec2f(0.001), vec2f(0.999));
            bloomAcc += extractBloom(textureSample(uTexture, uSampler, suv).rgb, uniforms.bloomThreshold);
            weightSum += 1.0;
        }
        for (var i = 0; i < 8; i++) {
            let suv = clamp(uv + outer[i] * t, vec2f(0.001), vec2f(0.999));
            bloomAcc += extractBloom(textureSample(uTexture, uSampler, suv).rgb, uniforms.bloomThreshold) * 0.6;
            weightSum += 0.6;
        }
        color = vec4f(color.rgb + (bloomAcc / weightSum) * uniforms.bloomIntensity, color.a);
    }

    // Brightness
    color = vec4f(color.rgb * uniforms.brightness, color.a);

    // Filmic highlight roll-off (Enhanced preset only)
    if (uniforms.tonemap > 0.0) {
        color = vec4f(applyEnhancedTonemap(color.rgb), color.a);
    }

    // Gamma
    if (uniforms.gamma != 1.0) {
        // Avoid negative/zero base for pow
        color = vec4f(pow(abs(color.rgb), vec3f(1.0 / uniforms.gamma)), color.a);
    }

    // Water tint / screen blend (R_PolyBlend)
    if (uniforms.waterTint.a > 0.0) {
        color = vec4f(mix(color.rgb, uniforms.waterTint.rgb, uniforms.waterTint.a), color.a);
    }

    return color;
}
