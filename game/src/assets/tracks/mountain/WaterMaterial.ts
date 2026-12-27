import * as THREE from 'three';
import type { SceneryClock } from './SceneryClock';
import { createWaterTexture } from './Textures';

/**
 * Glacial stream. Geometry attributes:
 *  - `flow`: metres across, metres downstream, current (m/s), turbulence [0..1];
 *  - `depth`: metres of water above the bed, negative beyond the shoreline.
 */
export class RiverMaterial extends THREE.MeshStandardMaterial {
  readonly waterMap = createWaterTexture();

  constructor(private readonly clock: SceneryClock) {
    super({ transparent: true, depthWrite: false, roughness: 0.12, metalness: 0 });
    this.name = 'alpine-river';
  }

  override customProgramCacheKey(): string {
    return this.name;
  }

  override onBeforeCompile(shader: THREE.WebGLProgramParametersWithUniforms): void {
    shader.uniforms.waterMap = { value: this.waterMap };
    shader.uniforms.time = this.clock;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', /* glsl */ `
        #include <common>
        attribute vec4 flow;
        attribute float depth;
        varying vec4 vFlow;
        varying float vDepth;
        varying vec3 vWaterPosition;
      `)
      .replace('#include <project_vertex>', /* glsl */ `
        #include <project_vertex>
        vFlow = flow;
        vDepth = depth;
        vWaterPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${RIVER_SHADER}`)
      .replace('#include <color_fragment>', /* glsl */ `
        Water water = shadeWater(inverseTransformDirection(normalize(vNormal), viewMatrix));
        vec3 waterView = inverseTransformDirection(normalize(vViewPosition), viewMatrix);
        float fresnel = 0.02 + 0.98 * pow(1.0 - max(dot(water.normal, waterView), 0.0), 5.0);
        fresnel *= 1.0 - 0.85 * water.foam;
        diffuseColor = vec4(water.color, max(water.opacity, fresnel) * smoothstep(0.0, 0.06, vDepth));
      `)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, 0.8, water.foam);')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(water.normal, 0.0)).xyz);')
      .replace('#include <opaque_fragment>', /* glsl */ `
        outgoingLight = mix(outgoingLight, reflectedSky(reflect(-waterView, water.normal)), fresnel);
        #include <opaque_fragment>
      `);
  }
}

const RIVER_SHADER = /* glsl */ `
  uniform sampler2D waterMap;
  uniform float time;
  varying vec4 vFlow;
  varying float vDepth;
  varying vec3 vWaterPosition;

  struct Water { vec3 color; vec3 normal; float foam; float opacity; };

  /**
   * Texture carried by the current. Two copies, each reset while the other one is
   * visible: the pattern never stretches, whatever the speed of its neighbours.
   */
  vec4 carried(float scale, float speed, float period) {
    float cycle = time / period;
    vec2 phase = vec2(fract(cycle), fract(cycle + 0.5));
    vec2 position = vFlow.xy;
    vec4 a = texture2D(waterMap, (position - vec2(0.0, speed * period * (phase.x - 0.5))) / scale + vec2(floor(cycle) * 0.37, 0.0));
    vec4 b = texture2D(waterMap, (position - vec2(0.0, speed * period * (phase.y - 0.5))) / scale + vec2(floor(cycle + 0.5) * 0.37 + 0.5, 0.0));
    return mix(b, a, 1.0 - abs(phase.x * 2.0 - 1.0));
  }

  Water shadeWater(vec3 up) {
    float current = vFlow.z;
    float turbulence = vFlow.w;
    float depth = max(vDepth, 0.0);
    vec4 waves = carried(5.2, current, 2.6);
    vec4 chop = carried(1.7, current * 1.15, 1.5);
    // Breeze: visible where the water is still. It wanders and dies out in places, which
    // also hides the repetition of the texture on the pool and on the lake.
    vec2 plan = vWaterPosition.xz;
    vec4 weather = texture2D(waterMap, plan / 53.0 + time * vec2(0.004, 0.003));
    vec4 breeze = texture2D(waterMap, plan / 7.0 + weather.xy * 0.7 + time * vec2(0.021, 0.013));
    vec4 gust = texture2D(waterMap, plan.yx / 2.9 - weather.yx * 0.9 - time * vec2(0.034, 0.019));

    vec2 slope = (waves.xy * 2.0 - 1.0) * (0.05 + 0.34 * turbulence + 0.05 * current)
      + (chop.xy * 2.0 - 1.0) * (0.03 + 0.2 * turbulence + 0.03 * current)
      + (breeze.xy + gust.xy - 1.0) * mix(0.012, 0.06, smoothstep(0.3, 0.7, weather.a));
    vec3 normal = normalize(up - vec3(slope.x, 0.0, slope.y));

    float shallows = exp(-depth * 3.0);
    float lace = waves.b * 0.62 + chop.b * 0.5;
    // Larger tongues of green water keep the rapids from being evenly white.
    float tongues = texture2D(waterMap, vec2(vFlow.x / 9.0, (vFlow.y - time * current * 0.35) / 34.0)).a;
    float amount = turbulence * mix(0.35, 1.0, smoothstep(0.35, 0.65, tongues)) + shallows * smoothstep(0.5, 2.5, current) * 0.4;
    float foam = smoothstep(1.05 - amount * 0.85, 1.5 - amount * 0.7, lace + 0.25 * amount);

    vec3 shallow = vec3(0.17, 0.40, 0.36);
    vec3 deep = vec3(0.018, 0.150, 0.165);
    vec3 color = mix(shallow, deep, 1.0 - exp(-depth * 0.85));
    // Air bubbles lighten the water well before they turn into foam.
    color = mix(color, vec3(0.34, 0.60, 0.58), turbulence * 0.55);
    color = mix(color, vec3(0.86, 0.90, 0.92), foam);
    float opacity = mix(0.94 * (1.0 - exp(-depth * 1.7)) + 0.06, 1.0, foam);
    return Water(color, normal, foam, opacity);
  }

  /** Colours of the day sky, above a wooded skyline that hides the horizon. */
  vec3 reflectedSky(vec3 direction) {
    float elevation = max(direction.y, 0.0);
    vec3 sky = mix(vec3(0.58, 0.75, 0.85), vec3(0.127, 0.445, 0.807), pow(elevation, 0.45));
    float bearing = atan(direction.z, direction.x);
    float skyline = 0.20 + 0.05 * sin(bearing * 5.0) + 0.03 * sin(bearing * 13.0 + 1.0);
    vec3 slopes = mix(vec3(0.050, 0.085, 0.048), vec3(0.20, 0.235, 0.235), smoothstep(0.3, 1.0, elevation / skyline));
    // Soft edge: ripples smaller than a pixel blur the mirrored skyline.
    vec3 above = mix(slopes, sky * 1.15, smoothstep(skyline - 0.10, skyline + 0.14, direction.y));
    // A steep wavelet mirrors its neighbours rather than the landscape.
    return mix(vec3(0.16, 0.34, 0.34), above, smoothstep(-0.12, 0.08, direction.y));
  }
`;

/** Falling water. Attribute `fall`: metres across, seconds since the lip, share of the drop, layer. */
export class WaterfallMaterial extends THREE.MeshStandardMaterial {
  readonly waterMap = createWaterTexture();

  constructor(private readonly clock: SceneryClock) {
    super({ transparent: true, depthWrite: false, roughness: 0.75, metalness: 0, side: THREE.DoubleSide });
    this.name = 'alpine-waterfall';
  }

  override customProgramCacheKey(): string {
    return this.name;
  }

  override onBeforeCompile(shader: THREE.WebGLProgramParametersWithUniforms): void {
    shader.uniforms.waterMap = { value: this.waterMap };
    shader.uniforms.time = this.clock;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', /* glsl */ `
        #include <common>
        attribute vec4 fall;
        varying vec4 vFall;
      `)
      .replace('#include <project_vertex>', /* glsl */ `
        #include <project_vertex>
        vFall = fall;
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', /* glsl */ `
        #include <common>
        uniform sampler2D waterMap;
        uniform float time;
        varying vec4 vFall;
      `)
      .replace('#include <color_fragment>', /* glsl */ `
        // Every drop keeps its place in the texture: the streaks stretch as it accelerates.
        float drop = vFall.y - time;
        float layer = vFall.w;
        vec4 veil = texture2D(waterMap, vec2(vFall.x / 6.1 + layer * 0.31, drop * 0.34 + layer * 0.17));
        vec4 strands = texture2D(waterMap, vec2(vFall.x / 1.9 + layer * 0.57, drop * 0.55));
        vec4 spray = texture2D(waterMap, vec2(vFall.x / 0.8, drop * 1.3 + layer * 0.4));
        float body = veil.a * 0.55 + strands.a * 0.45 + strands.b * 0.28 + spray.b * 0.12;
        // Solid at the lip, torn apart by the air on the way down.
        float torn = mix(0.24, 0.52, smoothstep(0.0, 0.9, vFall.z)) + layer * 0.07;
        float edge = 1.0 - smoothstep(0.72, 1.0, abs(vUv.x * 2.0 - 1.0) + (strands.a - 0.5) * 0.35);
        diffuseColor.a = smoothstep(torn, torn + 0.34, body) * edge * mix(0.96, 0.8, vFall.z);
        diffuseColor.a *= smoothstep(0.0, 0.015, vFall.z);
        diffuseColor.rgb = mix(vec3(0.42, 0.62, 0.66), vec3(0.93, 0.96, 0.98), smoothstep(0.35, 0.85, body));
      `);
    // The sheet has UVs of its own, without any of the standard maps that would enable them.
    shader.defines = { ...shader.defines, USE_UV: '' };
  }
}

/** Drifting spray, as soft billboards animated entirely on the GPU. */
export class MistMaterial extends THREE.ShaderMaterial {
  constructor(clock: SceneryClock) {
    super({
      name: 'alpine-mist',
      transparent: true,
      depthWrite: false,
      fog: true,
      uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), time: clock },
      vertexShader: /* glsl */ `
        attribute vec3 drift;
        // Period (s), phase [0..1], size (m), opacity.
        attribute vec4 puff;
        uniform float time;
        varying vec2 vPuffUv;
        varying float vOpacity;
        #include <fog_pars_vertex>
        void main() {
          float age = fract(time / puff.x + puff.y);
          float angle = puff.y * 6.283 + age * 0.9;
          vPuffUv = mat2(cos(angle), sin(angle), -sin(angle), cos(angle)) * position.xy + 0.5;
          vOpacity = puff.w * smoothstep(0.0, 0.22, age) * (1.0 - smoothstep(0.35, 1.0, age));
          vec3 center = instanceMatrix[3].xyz + drift * age;
          vec4 mvPosition = modelViewMatrix * vec4(center, 1.0);
          mvPosition.xy += position.xy * puff.z * (0.45 + 0.9 * age);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vPuffUv;
        varying float vOpacity;
        #include <fog_pars_fragment>
        void main() {
          vec2 p = vPuffUv * 2.0 - 1.0;
          float body = 1.0 - smoothstep(0.0, 1.0, length(p));
          float wisps = 0.75 + 0.25 * sin(p.x * 5.0 + sin(p.y * 4.0) * 1.7) * sin(p.y * 6.0 + p.x * 2.0);
          float alpha = pow(body, 1.4) * wisps * vOpacity;
          if (alpha < 0.003) discard;
          gl_FragColor = vec4(vec3(0.80, 0.86, 0.90), alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
        }
      `,
    });
  }
}
