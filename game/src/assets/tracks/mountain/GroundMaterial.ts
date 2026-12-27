import * as THREE from 'three';
import { createGrassTexture, createGravelTexture, createMassifTexture, createRockTexture } from './Textures';

/**
 * One material for every mineral or grassy surface: valley floor, cliffs, boulders.
 * Layers are chosen in world space from slope, altitude and the `surface` attribute,
 * so that a rock face, the terrain behind it and a boulder in front always match.
 *
 * `color` is the vegetation tint. `surface` holds three values, 1 being the most:
 *  - gravel: river banks, road verges, scree. Down to -1 for rock too bare to hold any soil;
 *  - wetness: shoreline and waterfall spray;
 *  - exposure: share of the sky seen from that point.
 */
export class GroundMaterial extends THREE.MeshStandardMaterial {
  // Own properties: this is how the track finds the textures to release.
  readonly rockMap = createRockTexture();
  readonly massifMap = createMassifTexture();
  readonly grassMap = createGrassTexture();
  readonly gravelMap = createGravelTexture();

  constructor() {
    super({ vertexColors: true, roughness: 1, metalness: 0 });
    this.name = 'alpine-ground';
  }

  override customProgramCacheKey(): string {
    return this.name;
  }

  override onBeforeCompile(shader: THREE.WebGLProgramParametersWithUniforms): void {
    shader.uniforms.rockMap = { value: this.rockMap };
    shader.uniforms.massifMap = { value: this.massifMap };
    shader.uniforms.grassMap = { value: this.grassMap };
    shader.uniforms.gravelMap = { value: this.gravelMap };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', /* glsl */ `
        #include <common>
        attribute vec3 surface;
        varying vec3 vSurface;
        varying vec3 vGroundPosition;
      `)
      .replace('#include <project_vertex>', /* glsl */ `
        #include <project_vertex>
        vec4 groundPosition = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          groundPosition = instanceMatrix * groundPosition;
        #endif
        vGroundPosition = (modelMatrix * groundPosition).xyz;
        vSurface = surface;
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GROUND_SHADER}`)
      .replace('#include <color_fragment>', /* glsl */ `
        Ground ground = shadeGround(
          vGroundPosition, inverseTransformDirection(normalize(vNormal), viewMatrix), vSurface, vColor, length(vViewPosition)
        );
        diffuseColor.rgb = ground.color;
      `)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = ground.roughness;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(ground.normal, 0.0)).xyz);')
      .replace('#include <aomap_fragment>', /* glsl */ `
        reflectedLight.indirectDiffuse *= ground.exposure;
        reflectedLight.directDiffuse *= mix(1.0, ground.exposure, 0.3);
        #if NUM_DIR_LIGHTS > 0
          // On a slope turned away from the sun, bumps lie in the shadow of one another.
          float sunlit = smoothstep(-0.05, 0.4, dot(normalize(vNormal), directionalLights[0].direction));
          reflectedLight.directDiffuse *= sunlit;
          reflectedLight.directSpecular *= sunlit;
        #endif
      `);
  }
}

const GROUND_SHADER = /* glsl */ `
  uniform sampler2D rockMap;
  uniform sampler2D massifMap;
  uniform sampler2D grassMap;
  uniform sampler2D gravelMap;
  varying vec3 vSurface;
  varying vec3 vGroundPosition;

  struct Ground { vec3 color; vec3 normal; float roughness; float exposure; };

  /** Slope in world axes (xyz) of the rock relief, blended from the three axis projections. */
  vec3 rockRelief(sampler2D map, vec3 p, vec3 dx, vec3 dy, vec3 weight, float scale, inout vec2 toneAndHeight) {
    vec3 slope = vec3(0.0);
    if (weight.x > 0.01) {
      vec4 texel = textureGrad(map, p.zy * scale, dx.zy * scale, dy.zy * scale);
      slope.zy += weight.x * (texel.xy * 2.0 - 1.0);
      toneAndHeight += weight.x * texel.zw;
    }
    if (weight.y > 0.01) {
      vec4 texel = textureGrad(map, p.xz * scale, dx.xz * scale, dy.xz * scale);
      slope.xz += weight.y * (texel.xy * 2.0 - 1.0);
      toneAndHeight += weight.y * texel.zw;
    }
    if (weight.z > 0.01) {
      vec4 texel = textureGrad(map, p.xy * scale + 0.37, dx.xy * scale, dy.xy * scale);
      slope.xy += weight.z * (texel.xy * 2.0 - 1.0);
      toneAndHeight += weight.z * texel.zw;
    }
    return slope;
  }

  /** Irregular frontier: the relief of the upper layer decides where it gives way. */
  float cover(float amount, float relief) {
    return smoothstep(0.32, 0.68, amount + (relief - 0.5) * 0.55 * (1.0 - abs(amount * 2.0 - 1.0)));
  }

  Ground shadeGround(vec3 p, vec3 up, vec3 surface, vec3 tint, float viewDistance) {
    // Derivatives are taken before any branch, where they are still defined.
    vec3 dx = dFdx(p);
    vec3 dy = dFdy(p);
    mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
    vec2 broad = vec2(texture2D(rockMap, p.xz / 173.0).b, texture2D(rockMap, turn * p.xz / 41.0).b) - 0.56;
    float patches = broad.x + broad.y;

    float altitude = p.y + patches * 90.0;
    float bare = smoothstep(150.0, 270.0, altitude);
    float steep = 1.0 - smoothstep(mix(0.66, 0.78, bare), mix(0.80, 0.93, bare), up.y + patches * 0.22);
    steep = max(steep, -surface.x);
    float loose = max(surface.x, bare * 0.85 * (1.0 - smoothstep(0.7, 0.95, up.y)));
    float snow = smoothstep(255.0, 330.0, altitude) * smoothstep(0.62, 0.8, up.y + broad.y * 0.2);

    vec2 fine = p.xz / 2.1;
    vec4 blades = texture2D(grassMap, fine);
    vec4 tussocks = texture2D(grassMap, turn * p.xz / 13.7);
    float swathes = texture2D(grassMap, p.zx / 67.0).b;
    vec3 color = tint * (0.38 + 0.8 * blades.b + 0.6 * (tussocks.b - 0.45) + 0.75 * (swathes - 0.45)) * (1.0 + patches * 0.5);
    // Moist hollows are darker and bluer, dry humps lean towards straw.
    color *= mix(vec3(0.78, 0.92, 0.9), vec3(1.0), smoothstep(-0.24, -0.02, patches));
    color *= mix(vec3(1.0), vec3(1.26, 1.07, 0.88), smoothstep(-0.02, 0.24, patches));
    vec3 slope = vec3(blades.x, 0.5, blades.y) * 1.5 - 0.75 + (vec3(tussocks.x, 0.5, tussocks.y) * 2.0 - 1.0) * vec3(0.5, 0.0, 0.5);
    float roughness = 0.95;

    if (loose > 0.02) {
      vec4 stones = textureGrad(gravelMap, p.xz / 1.9, dx.xz / 1.9, dy.xz / 1.9);
      vec4 cobbles = textureGrad(gravelMap, turn * p.xz / 7.3, turn * dx.xz / 7.3, turn * dy.xz / 7.3);
      float share = cover(loose, stones.a * 0.6 + cobbles.a * 0.4);
      vec3 stone = mix(vec3(0.33, 0.32, 0.30), vec3(0.40, 0.36, 0.29), smoothstep(-0.2, 0.2, broad.y));
      stone *= 0.3 + 1.05 * stones.b + 0.5 * (cobbles.b - 0.45);
      color = mix(color, stone, share);
      slope = mix(slope, (vec3(stones.x, 0.5, stones.y) * 2.0 - 1.0) * 1.5 + (vec3(cobbles.x, 0.5, cobbles.y) * 2.0 - 1.0) * 0.9, share);
    }

    if (steep > 0.02) {
      vec3 weight = pow(abs(up), vec3(4.0));
      weight /= weight.x + weight.y + weight.z;
      vec2 near = vec2(0.0);
      vec2 far = vec2(0.0);
      vec3 relief = rockRelief(rockMap, p, dx, dy, weight, 1.0 / 6.5, near) * 1.9;
      // Joints are averaged out with distance, and the shape of the mountainside takes over.
      float distant = smoothstep(60.0, 300.0, viewDistance);
      relief += rockRelief(rockMap, p, dx, dy, weight, 1.0 / 43.0, far) * mix(1.4, 0.12, distant);
      vec2 folds = vec2(0.0);
      relief += rockRelief(massifMap, p, dx, dy, weight, 1.0 / 290.0, folds) * mix(0.8, 1.3, distant);
      far = mix(far * 0.7 + folds * 0.3, far * 0.25 + folds * 0.75, distant);
      float share = cover(steep, near.y * 0.5 + far.y * 0.5);
      vec3 stone = mix(vec3(0.34, 0.345, 0.35), vec3(0.43, 0.385, 0.32), smoothstep(-0.12, 0.16, broad.y + (far.x - 0.56) * 0.5));
      stone *= 0.12 + 0.85 * near.x + 0.75 * far.x;
      // Rain leaves dark streaks, but only where it runs straight down.
      float upright = 1.0 - smoothstep(0.25, 0.6, abs(up.y));
      if (upright > 0.01) {
        vec2 facing = weight.xz / (weight.x + weight.z);
        vec3 run = vec3(1.0, 0.09, 1.0) / 23.0;
        float streak = facing.x * textureGrad(rockMap, p.zy * run.zy, dx.zy * run.zy, dy.zy * run.zy).b
          + facing.y * textureGrad(rockMap, p.xy * run.xy + 0.5, dx.xy * run.xy, dy.xy * run.xy).b;
        stone *= mix(1.0, mix(0.62, 1.08, smoothstep(0.40, 0.62, streak)), upright);
      }
      color = mix(color, stone, share);
      slope = mix(slope, relief, share);
      roughness = mix(roughness, 0.88, share);
    }

    if (snow > 0.02) {
      float share = cover(snow, blades.a);
      color = mix(color, vec3(0.80, 0.85, 0.92), share);
      slope *= 1.0 - 0.8 * share;
      roughness = mix(roughness, 0.7, share);
    }

    // A film of water fills the pores: darker, and smooth enough to catch the light.
    color *= 1.0 - 0.52 * surface.y;
    roughness = mix(roughness, 0.32, surface.y);

    vec3 normal = normalize(up - (slope - up * dot(slope, up)));
    return Ground(max(color, vec3(0.0)), normal, roughness, surface.z);
  }
`;
