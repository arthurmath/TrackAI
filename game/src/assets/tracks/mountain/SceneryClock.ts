import type * as THREE from 'three';

/** Seconds, shared by every moving part of the scenery so that they stay in step. */
export interface SceneryClock { value: number }

/** Refreshes the clock from the render loop: the scenery needs no update call from the game. */
export function runClock(object: THREE.Object3D, clock: SceneryClock): void {
  object.onBeforeRender = () => {
    // Wrapped to keep enough precision in the shaders after hours of play.
    clock.value = performance.now() / 1000 % 3600;
  };
}
