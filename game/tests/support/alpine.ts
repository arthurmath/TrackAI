/** Real data of Alpine Wilds, shared by the tests of its landscape. */
import './typescript-loader.ts';
import * as THREE from 'three';
import type { MountainLandscape, TrackDefinition } from '../../src/assets/tracks/types';

const { track_5 } = await import('../../src/assets/tracks/data/track_5');
const { buildMountainEnvironment } = await import('../../src/assets/tracks/MountainEnvironment');
const { MountainTerrain } = await import('../../src/assets/tracks/mountain/Terrain');

function landscapeOf(track: TrackDefinition): MountainLandscape {
  if (!track.landscape) throw new Error(`Track ${track.id} has no landscape.`);
  return track.landscape;
}

export const definition: TrackDefinition = track_5;
export const landscape = landscapeOf(track_5);
export const halfRoad = definition.roadWidth / 2;

/** Centreline, sampled like TrackConstructor does. */
export const samples: THREE.Vector3[] = ((): THREE.Vector3[] => {
  const points = definition.centerline.map(({ x, y, z }) => new THREE.Vector3(x, y, z));
  const curve = new THREE.CatmullRomCurve3(points, true, 'centripetal', 0.5);
  curve.arcLengthDivisions = definition.segments * 2;
  curve.updateArcLengths();
  return Array.from({ length: definition.segments }, (_, i) => curve.getPointAt(i / definition.segments));
})();

export const terrain = new MountainTerrain(samples, landscape, definition.roadWidth, definition.banking);

export function buildEnvironment(track: TrackDefinition = definition): { group: THREE.Group; solids: THREE.BufferGeometry[] } {
  const group = new THREE.Group();
  const solids = buildMountainEnvironment(group, samples, track);
  return { group, solids };
}

export function find(root: THREE.Object3D, name: string): THREE.Object3D {
  const object = root.getObjectByName(name);
  if (!object) throw new Error(`Nothing is named ${name}.`);
  return object;
}

/** Unlike a bare `instanceof`, keeps the types of the geometry and of the material. */
export const isMesh = (object: THREE.Object3D): object is THREE.Mesh => object instanceof THREE.Mesh;

export function findMesh(root: THREE.Object3D, name: string): THREE.Mesh {
  const object = find(root, name);
  if (!isMesh(object)) throw new Error(`${name} is not a mesh.`);
  return object;
}

/** Every mesh under an object, itself included. */
export function meshesOf(root: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  root.traverse(object => { if (isMesh(object)) meshes.push(object); });
  return meshes;
}

export interface Instance { x: number; y: number; z: number; radius: number }

/** Every object of a scattered population. Models have a horizontal radius of one before scaling. */
export function instancesOf(root: THREE.Object3D, name: string): Instance[] {
  const matrix = new THREE.Matrix4();
  const axis = new THREE.Vector3();
  return find(root, name).children.flatMap(square => {
    const [mesh] = square.children;
    if (!(mesh instanceof THREE.InstancedMesh)) throw new Error(`${square.name} does not start with an instanced mesh.`);
    return Array.from({ length: mesh.count }, (_, i): Instance => {
      mesh.getMatrixAt(i, matrix);
      const [x, y, z] = matrix.elements.slice(12);
      return { x, y, z, radius: axis.setFromMatrixColumn(matrix, 0).length() };
    });
  });
}
