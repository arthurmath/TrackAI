import * as THREE from 'three';
import { ALPHA_TEST } from './FoliageTextures';
import type { SceneryClock } from './SceneryClock';

/**
 * Leaves and needles on flat cards. They overlap many times over, hence a light shading
 * model, with a few departures from it:
 *  - normals describe the volume of the plant, so both faces of a card share them;
 *  - light shines through when the sun is behind;
 *  - the wind sways what is high above the root, `sway` metres per metre of height squared.
 */
export class FoliageMaterial extends THREE.MeshLambertMaterial {
  constructor(name: string, map: THREE.Texture, private readonly clock: SceneryClock, private readonly sway: number) {
    super({
      map,
      vertexColors: true,
      alphaTest: ALPHA_TEST,
      // Smooth leaf edges through the multisampling already enabled by the renderer.
      alphaToCoverage: true,
      // The coverage must not end up in the canvas, where the page would show through the
      // leaves: the colour is replaced as usual, while the alpha already there is kept.
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.ZeroFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
      side: THREE.DoubleSide,
      shadowSide: THREE.DoubleSide,
    });
    this.name = name;
  }

  override customProgramCacheKey(): string {
    return 'alpine-foliage';
  }

  override onBeforeCompile(shader: THREE.WebGLProgramParametersWithUniforms): void {
    shader.uniforms.time = this.clock;
    shader.uniforms.sway = { value: this.sway };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', /* glsl */ `
        #include <common>
        uniform float time;
        uniform float sway;
      `)
      .replace('#include <project_vertex>', /* glsl */ `
        vec4 mvPosition = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix * mvPosition;
          float above = max(mvPosition.y - instanceMatrix[3].y, 0.0);
          vec2 root = instanceMatrix[3].xz;
          // Long gusts travelling over the valley, and the flutter of each plant.
          float gust = sin(time * 0.9 + dot(root, vec2(0.045, 0.031))) + 0.5 * sin(time * 2.3 + root.x * 1.7 + root.y);
          mvPosition.xz += vec2(0.8, 0.45) * gust * sway * above * above;
        #endif
        mvPosition = modelViewMatrix * mvPosition;
        gl_Position = projectionMatrix * mvPosition;
      `);
    // A single shadow sample: the soft filter costs far more than it shows among needles.
    shader.fragmentShader = `#undef SHADOWMAP_TYPE_PCF_SOFT\n${shader.fragmentShader}`
      .replace('#include <normal_fragment_begin>', /* glsl */ `
        float faceDirection = 1.0;
        vec3 normal = normalize(vNormal);
        vec3 nonPerturbedNormal = normal;
      `)
      .replace('#include <lights_fragment_begin>', /* glsl */ `
        #include <lights_fragment_begin>
        #if NUM_DIR_LIGHTS > 0
          float backlight = pow(saturate(dot(-geometryViewDir, directLight.direction)), 3.0);
          float wrapped = saturate(0.45 - 0.55 * dot(geometryNormal, directLight.direction)) * 0.35;
          reflectedLight.directDiffuse += directLight.color * BRDF_Lambert(diffuseColor.rgb)
            * vec3(1.0, 1.08, 0.55) * (backlight * 0.75 + wrapped);
        #endif
      `);
  }
}
