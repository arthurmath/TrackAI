/**
 * RaceSession — encapsule une course active : monde physique, circuit, et un ou
 * plusieurs véhicules. En course classique (humain / inférence IA) il n'y a qu'un
 * véhicule ; en entraînement IA, N véhicules pilotés chacun par leur AIController
 * partagent le même monde (sans collision entre eux). Avance la physique à pas
 * fixe et fournit un rendu interpolé (alpha) découplé de la simulation.
 */
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import { VehicleController, SENSOR_INTERACTION_GROUP, type VehicleSpawn, type WheelTransform, type TireSmokeSource } from '../physics/VehicleController';
import { TrackConstructor, type BuiltTrack } from '../assets/tracks/TrackConstructor';
import { CarConstructor, type VehicleView } from '../assets/cars/CarConstructor';
import { AssetLoader } from '../utils/AssetLoader';
import { Recorder } from '../utils/Recorder';
import type { VehicleConfig } from '../assets/cars/types';
import type { TrackDefinition } from '../assets/tracks/types';
import type { Controller, VehicleObservation } from '../controllers/Controller';
import type { Lighting } from '../rendering/Lighting';
import { TireSmoke } from '../rendering/TireSmoke';
import { AI_CONFIG } from '../config';

const SENSOR_ANGLES = [0, 0.5, -0.5, 1.0, -1.0]; // radians (avant, ±30°, ±60°)
const SENSOR_MAX = 50;
// Distances (m) des points de visée échantillonnés DEVANT la voiture sur la
// courbe centrale, pour donner à l'IA l'anticipation des virages.
const LOOKAHEAD_DISTANCES = [10, 25];
// Distances (m) auxquelles on mesure la courbure signée du tracé (proche, loin),
// pour que l'IA anticipe la SÉVÉRITÉ d'un virage et freine avant.
const CURVATURE_DISTANCES = [15, 35];

/** Un véhicule piloté dans la session : physique, vue, contrôleur, buffers. */
interface SessionAgent {
  controller: Controller;
  vehicle: VehicleController;
  view: VehicleView;
  prevPos: THREE.Vector3;
  currPos: THREE.Vector3;
  prevQuat: THREE.Quaternion;
  currQuat: THREE.Quaternion;
  renderPos: THREE.Vector3;
  renderQuat: THREE.Quaternion;
  wheelTransforms: WheelTransform[];
  tireSmokeSources: TireSmokeSource[];
  flippedTimer: number;
  stuckTimer: number;
  stuckRefX: number;
  stuckRefZ: number;
  episodeEnd: boolean;
}

export class RaceSession {
  readonly physics: PhysicsWorld;
  readonly track: BuiltTrack;
  readonly race: Recorder;
  readonly vehicleConfig: VehicleConfig;
  readonly trackDef: TrackDefinition;

  private readonly lighting: Lighting;
  private readonly agents: SessionAgent[];
  private readonly tireSmoke: TireSmoke;
  /** Active le respawn automatique après blocage (mode entraînement). */
  private readonly trainingMode: boolean;

  // Buffers réutilisés (observation/capteurs) pour éviter les allocations par frame.
  private readonly _vel = new THREE.Vector3();
  private readonly _fwd = new THREE.Vector3();
  private readonly _ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
  private readonly _aim = new THREE.Vector3();
  // Tangentes de la courbe centrale (courbure), réutilisées pour éviter les allocations.
  private readonly _t0 = new THREE.Vector3();
  private readonly _t1 = new THREE.Vector3();
  // Longueur totale de la courbe centrale (m), calculée à la demande puis mise en cache.
  private _curveLength = 0;
  // Passe à true si un pas physique lève une exception (état Rapier corrompu).
  // Évite de spammer la console et permet de détecter le blocage.
  private physicsStepFailed = false;

  /**
   * Factory asynchrone : construit le monde physique, le circuit (chargement GLB
   * si modelPath est défini), puis un véhicule par contrôleur fourni.
   * Utilisez toujours cette méthode au lieu du constructeur direct.
   */
  static async create(
    scene: THREE.Scene,
    lighting: Lighting,
    vehicleConfig: VehicleConfig,
    trackDef: TrackDefinition,
    controllers: Controller[],
    options?: { trainingMode?: boolean; carEnvironmentMap?: THREE.Texture },
  ): Promise<RaceSession> {
    const physics = new PhysicsWorld(trackDef.gravity);
    const assetLoader = new AssetLoader();
    const trackFactory = new TrackConstructor(physics.world, scene, assetLoader);
    // Midnight Circuit keeps its moonlit materials without the garage fill light.
    const carEnvironmentMap = trackDef.id === 'track_2' ? undefined : options?.carEnvironmentMap;
    const carFactory = new CarConstructor(assetLoader, carEnvironmentMap);
    const track = await trackFactory.build(trackDef);
    // Une vue par véhicule (le circuit n'est construit qu'une fois).
    const views = await Promise.all(controllers.map(() => carFactory.build(vehicleConfig)));
    return new RaceSession(
      scene, lighting, vehicleConfig, trackDef, controllers, physics, track, views,
      options?.trainingMode ?? false,
    );
  }

  private constructor(
    scene: THREE.Scene,
    lighting: Lighting,
    vehicleConfig: VehicleConfig,
    trackDef: TrackDefinition,
    controllers: Controller[],
    physics: PhysicsWorld,
    track: BuiltTrack,
    views: VehicleView[],
    trainingMode: boolean,
  ) {
    this.physics = physics;
    this.track = track;
    this.vehicleConfig = vehicleConfig;
    this.trackDef = trackDef;
    this.lighting = lighting;
    this.trainingMode = trainingMode;
    this.tireSmoke = new TireSmoke(scene);

    const spawn: VehicleSpawn = this.track.spawn;
    this.agents = controllers.map((controller, i) => {
      const vehicle = new VehicleController(this.physics.world, vehicleConfig, spawn);
      const view = views[i];
      scene.add(view.group);
      const agent: SessionAgent = {
        controller,
        vehicle,
        view,
        prevPos: new THREE.Vector3(),
        currPos: new THREE.Vector3(),
        prevQuat: new THREE.Quaternion(),
        currQuat: new THREE.Quaternion(),
        renderPos: new THREE.Vector3(),
        renderQuat: new THREE.Quaternion(),
        wheelTransforms: [],
        tireSmokeSources: [],
        flippedTimer: 0,
        stuckTimer: 0,
        stuckRefX: 0,
        stuckRefZ: 0,
        episodeEnd: false,
      };
      // Initialise les buffers d'interpolation.
      vehicle.getChassisTransform(agent.currPos, agent.currQuat);
      agent.prevPos.copy(agent.currPos);
      agent.prevQuat.copy(agent.currQuat);
      agent.stuckRefX = agent.currPos.x;
      agent.stuckRefZ = agent.currPos.z;
      return agent;
    });

    // Recorder/HUD suivent l'agent principal (index 0). En entraînement, la course
    // est sans fin (endless) : sinon isRacing tomberait à la fin des 3 tours et
    // figerait tout l'entraînement.
    this.race = new Recorder(trackDef.id, vehicleConfig.id, undefined, this.trainingMode);
    this.lighting.apply(trackDef.lighting);
  }

  /** Agent principal : suivi par le HUD et le recorder. */
  private get primary(): SessionAgent {
    return this.agents[0];
  }

  /** Pas fixe de simulation. allowControl=false pendant le compte à rebours. */
  fixedUpdate(dt: number, allowControl: boolean): void {
    this.tireSmoke.update(dt);
    // 1) Applique les contrôles de chaque agent AVANT le pas physique unique.
    // Chaque agent est isolé dans un try/catch : une exception sur une voiture
    // (état physique NaN, contrôleur défaillant…) ne doit plus figer toute la
    // boucle de jeu (chrono + rendu + 50 voitures). L'erreur est loggée.
    for (let i = 0; i < this.agents.length; i++) {
      const agent = this.agents[i];
      try {
        const control = agent.controller.sample();

        if (control.reset) {
          this.respawnAgent(agent);
        }

        if (allowControl) {
          agent.vehicle.update(control, dt);
          agent.vehicle.getTireSmokeSources(agent.tireSmokeSources);
          this.tireSmoke.emit(agent.tireSmokeSources, dt);
        } else {
          agent.vehicle.update({ throttle: 0, brake: 0, steer: 0, handbrake: true, reset: false }, dt);
        }
      } catch (err) {
        console.error(`[RaceSession] Erreur (contrôle) sur l'agent ${i} :`, err);
      }
    }

    // 2) Un seul pas physique pour tout le monde.
    // Protégé : si l'état Rapier se corrompt (NaN → panique WASM), l'exception ne
    // doit PAS interrompre fixedUpdate à chaque frame (ce qui stopperait l'envoi
    // des observations et figerait l'entraînement). On loggue une seule fois.
    try {
      this.physics.step();
    } catch (err) {
      if (!this.physicsStepFailed) {
        this.physicsStepFailed = true;
        console.error('[RaceSession] ⚠️ physics.step() a levé une exception — état physique corrompu (NaN ?). Le monde Rapier est probablement mort.', err);
      }
    }

    // 3) Mise à jour par agent : buffers, progression, respawn auto, observation.
    for (let i = 0; i < this.agents.length; i++) {
      const agent = this.agents[i];

      // Même isolation que la boucle 1 : une exception sur un agent (progression
      // NaN, capteurs, observation…) ne doit pas interrompre la frame entière.
      try {
        agent.prevPos.copy(agent.currPos);
        agent.prevQuat.copy(agent.currQuat);
        agent.vehicle.getChassisTransform(agent.currPos, agent.currQuat);

        let progress = this.track.getProgress(agent.currPos);

        // Le recorder ne suit que l'agent principal.
        if (i === 0) {
          const raceProgress = (progress - (this.trackDef.startU ?? 0) + 1) % 1;
          this.race.update(dt, raceProgress);
        }

        // Respawn auto si retournée trop longtemps ou tombée sous la map.
        if (agent.vehicle.isFlipped() && agent.vehicle.speedKmh < 5) {
          agent.flippedTimer += dt;
        } else {
          agent.flippedTimer = 0;
        }
        const flipTimeout = this.trainingMode ? 1.5 : 2.5;
        if (agent.flippedTimer > flipTimeout || agent.currPos.y < -10) {
          this.respawnAgent(agent);
          progress = this.track.getProgress(agent.currPos);
          if (this.trainingMode) {
            agent.episodeEnd = true;
          }
        }

        // En entraînement : respawn au départ si immobile trop longtemps.
        if (this.trainingMode && allowControl && this.updateStuck(agent, dt)) {
          this.respawnAgent(agent);
          progress = this.track.getProgress(agent.currPos);
          agent.episodeEnd = true;
        }

        // Observation pour l'IA (si applicable). On n'envoie que pendant la phase
        // pilotable : les frames du compte à rebours fausseraient l'apprentissage.
        if (allowControl && agent.controller.pushObservation) {
          const sent = agent.controller.pushObservation(this.buildObservation(agent, progress));
          if (sent) agent.episodeEnd = false;
        }
      } catch (err) {
        console.error(`[RaceSession] Erreur (mise à jour) sur l'agent ${i} :`, err);
      }
    }
  }

  /** Rendu interpolé entre deux pas physiques (tous les véhicules). */
  render(alpha: number): void {
    for (const agent of this.agents) {
      agent.renderPos.lerpVectors(agent.prevPos, agent.currPos, alpha);
      agent.renderQuat.copy(agent.prevQuat).slerp(agent.currQuat, alpha);
      agent.vehicle.getWheelTransforms(agent.wheelTransforms);
      agent.view.update(agent.renderPos, agent.renderQuat, agent.wheelTransforms, agent.vehicle.speedKmh);
    }
    this.lighting.followTarget(this.primary.renderPos);
    this.tireSmoke.render();
  }

  /** Véhicule principal (compat : caméra, debug). */
  get vehicle(): VehicleController {
    return this.primary.vehicle;
  }
  get view(): VehicleView {
    return this.primary.view;
  }
  get renderPosition(): THREE.Vector3 {
    return this.primary.renderPos;
  }
  get renderRotation(): THREE.Quaternion {
    return this.primary.renderQuat;
  }
  get speedKmh(): number {
    const totalSpeedKmh = this.agents.reduce((total, agent) => total + agent.vehicle.speedKmh, 0);
    return this.agents.length > 0 ? totalSpeedKmh / this.agents.length : 0;
  }
  get speed01(): number {
    return Math.min(1, this.primary.vehicle.speedKmh / 320);
  }

  private buildObservation(agent: SessionAgent, progress: number): VehicleObservation {
    const t = agent.vehicle.body.translation();
    const r = agent.vehicle.body.rotation();
    agent.vehicle.getVelocity(this._vel);

    const sensors = this.castSensors(agent);
    const onCurve = this.track.curve.getPointAt(progress);
    const dist = Math.hypot(onCurve.x - t.x, onCurve.z - t.z);
    const offTrack = dist > this.trackDef.roadWidth * 0.6 || agent.vehicle.isFlipped();
    const lookahead = this.castLookahead(agent, progress);
    const curvature = this.castCurvature(progress);

    return {
      position: [t.x, t.y, t.z],
      rotation: [r.x, r.y, r.z, r.w],
      velocity: [this._vel.x, this._vel.y, this._vel.z],
      forwardSpeed: agent.vehicle.forwardSpeed,
      sensors,
      trackProgress: progress,
      offTrack,
      lookahead,
      curvature,
      episodeEnd: agent.episodeEnd || undefined,
    };
  }

  /**
   * Direction vers des points de visée situés DEVANT la voiture sur la courbe
   * centrale, exprimée dans le repère local (droite, avant) et normalisée.
   * Retourne [droite_10m, avant_10m, droite_25m, avant_25m]. Un virage à droite
   * imminent donne une composante « droite » positive et croissante.
   */
  private castLookahead(agent: SessionAgent, progress: number): number[] {
    const t = agent.vehicle.body.translation();
    agent.vehicle.getForward(this._fwd);
    // Repère local en projection horizontale (xz). right = forward tourné de -90°.
    const fx = this._fwd.x;
    const fz = this._fwd.z;
    const fLen = Math.hypot(fx, fz) || 1;
    const fwdX = fx / fLen;
    const fwdZ = fz / fLen;
    const rightX = fwdZ;
    const rightZ = -fwdX;

    if (this._curveLength === 0) this._curveLength = this.track.curve.getLength();

    const out: number[] = [];
    for (const meters of LOOKAHEAD_DISTANCES) {
      const u = (progress + meters / this._curveLength) % 1;
      this.track.curve.getPointAt(u, this._aim);
      const dx = this._aim.x - t.x;
      const dz = this._aim.z - t.z;
      const localRight = dx * rightX + dz * rightZ;
      const localFwd = dx * fwdX + dz * fwdZ;
      const len = Math.hypot(localRight, localFwd) || 1;
      out.push(localRight / len, localFwd / len);
    }
    return out;
  }

  /**
   * Courbure SIGNÉE du tracé devant la voiture : angle (rad, /π) entre la tangente
   * de la courbe centrale à la position courante et celle à `meters` plus loin, pour
   * chaque distance de CURVATURE_DISTANCES. Ne dépend que du tracé (pas de la voiture)
   * : signe = sens du virage, amplitude = sévérité. Permet le freinage anticipé.
   */
  private castCurvature(progress: number): number[] {
    if (this._curveLength === 0) this._curveLength = this.track.curve.getLength();
    this.track.curve.getTangentAt(progress % 1, this._t0);
    const out: number[] = [];
    for (const meters of CURVATURE_DISTANCES) {
      const u = (progress + meters / this._curveLength) % 1;
      this.track.curve.getTangentAt(u, this._t1);
      // Angle signé dans le plan horizontal (xz) entre t0 et t1.
      const cross = this._t0.x * this._t1.z - this._t0.z * this._t1.x;
      const dot = this._t0.x * this._t1.x + this._t0.z * this._t1.z;
      out.push(Math.atan2(cross, dot) / Math.PI);
    }
    return out;
  }

  /** Retourne true si la voiture est bloquée assez longtemps pour forcer un respawn. */
  private updateStuck(agent: SessionAgent, dt: number): boolean {
    const moved = Math.hypot(
      agent.currPos.x - agent.stuckRefX,
      agent.currPos.z - agent.stuckRefZ,
    );
    const speed = Math.abs(agent.vehicle.forwardSpeed);
    const moving =
      speed >= AI_CONFIG.trainingStuckSpeed ||
      moved >= AI_CONFIG.trainingStuckMoveMeters;

    if (moving) {
      agent.stuckTimer = 0;
      agent.stuckRefX = agent.currPos.x;
      agent.stuckRefZ = agent.currPos.z;
      return false;
    }

    agent.stuckTimer += dt;
    return agent.stuckTimer >= AI_CONFIG.trainingStuckSeconds;
  }

  private respawnAgent(agent: SessionAgent): void {
    agent.vehicle.respawn();
    for (const source of agent.tireSmokeSources) {
      source.intensity = 0;
      source.emissionRemainder = 0;
    }
    agent.flippedTimer = 0;
    agent.stuckTimer = 0;
    agent.vehicle.getChassisTransform(agent.currPos, agent.currQuat);
    agent.prevPos.copy(agent.currPos);
    agent.prevQuat.copy(agent.currQuat);
    agent.stuckRefX = agent.currPos.x;
    agent.stuckRefZ = agent.currPos.z;
  }

  private castSensors(agent: SessionAgent): number[] {
    const t = agent.vehicle.body.translation();
    agent.vehicle.getForward(this._fwd);
    const baseAngle = Math.atan2(this._fwd.x, this._fwd.z);
    const out: number[] = [];
    for (const off of SENSOR_ANGLES) {
      const a = baseAngle + off;
      const dir = { x: Math.sin(a), y: 0, z: Math.cos(a) };
      this._ray.origin = { x: t.x, y: t.y + 0.3, z: t.z };
      this._ray.dir = dir;
      // filterGroups : les capteurs ignorent les autres voitures ; on exclut aussi soi-même.
      const hit = this.physics.world.castRay(
        this._ray, SENSOR_MAX, true, undefined, SENSOR_INTERACTION_GROUP, undefined, agent.vehicle.body,
      );
      const toi = hit ? ((hit as { timeOfImpact?: number; toi?: number }).timeOfImpact ?? (hit as { toi?: number }).toi ?? SENSOR_MAX) : SENSOR_MAX;
      out.push(toi);
    }
    return out;
  }

  requestStopTraining(): void {
    for (const agent of this.agents) {
      agent.controller.requestStopTraining?.();
      break;
    }
  }

  dispose(scene: THREE.Scene): void {
    this.tireSmoke.dispose();
    for (const agent of this.agents) {
      scene.remove(agent.view.group);
      agent.view.dispose();
      agent.vehicle.dispose();
      agent.controller.dispose?.();
    }
    this.track.dispose();
    this.physics.dispose();
  }
}
