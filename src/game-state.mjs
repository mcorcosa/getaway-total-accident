import { purchaseGarageVehicle } from './garage.mjs';
import { STEP, startDrive, stepDrive } from './simulation.mjs';
import { validContinuation } from './save.mjs';
import { chooseVehicle, eligibleVehicles, vehicles } from './vehicles.mjs';
import { bodyFits, distance, makeMap, withParkedCars } from './world.mjs';

function mainFinish(drive) {
  const { player, powertrain, elapsed, gripLoss, impactTurn, contact, clearOfWall, propHits } = drive;
  return {
    version: 1, player: { ...player }, powertrain: powertrain && { ...powertrain },
    elapsed, gripLoss, impactTurn, contact, clearOfWall, propHits: [...propHits],
    physics: drive.groundPhysics.snapshot(),
  };
}

function continueDrive(mission, map, vehicle, damage, checkpoint, liveDrive) {
  const segment = {
    ...mission.bonus, spawn: mission.spawn,
    objective: { kind: 'pickup-delivery', pickups: [mission.bonus.pickup], destination: mission.objective.destination },
  };
  if (liveDrive) {
    liveDrive.segment = segment;
    liveDrive.outcome = null;
    liveDrive.pickedUp = false;
    liveDrive.collectedPickupIds = new Set();
    return liveDrive;
  }
  const drive = startDrive(segment, map, vehicle, damage, checkpoint);
  const { player, powertrain, elapsed, gripLoss, impactTurn, contact, clearOfWall, propHits } = checkpoint;
  return {
    ...drive,
    player: { x: player.x, y: player.y, heading: player.heading, speed: player.speed, travelHeading: player.travelHeading },
    powertrain: powertrain && { gear: powertrain.gear, rpm: powertrain.rpm, shiftRemaining: powertrain.shiftRemaining },
    elapsed, gripLoss, impactTurn, contact, clearOfWall,
    propHits: new Map(propHits.map(([id, hit]) => [id, { time: hit.time, dx: hit.dx, dy: hit.dy, side: hit.side }])),
  };
}

export function createGame({ world, chapter, fixture }, store) {
  const state = { phase: 'home', run: null, progress: store.read(), failure: null };
  const driveOnLand = fixture === false;
  const mapsByPieces = new Map();
  const maps = new Map(chapter.missions.map(mission => {
    const key = JSON.stringify(mission.mapPieceIds);
    if (!mapsByPieces.has(key)) mapsByPieces.set(key, makeMap(world, mission.mapPieceIds, { driveOnLand }));
    return [mission.id, withParkedCars(mapsByPieces.get(key), mission.parkedCars)];
  }));
  const pending = state.progress.pending;
  if (pending) {
    state.phase = 'success';
    state.run = {
      mission: chapter.missions.find(mission => mission.id === pending.missionId),
      vehicleId: pending.vehicleId, haul: pending.haul, damage: pending.damage,
      firstClear: pending.firstClear === true, bonus: false, drive: null,
    };
  }

  function save(patch) {
    state.progress = store.write({ ...state.progress, ...patch });
  }

  function home() {
    state.run?.drive?.groundPhysics.dispose();
    state.phase = 'home';
    state.run = null;
    state.failure = null;
  }

  function openMission(missionId) {
    const index = chapter.missions.findIndex(mission => mission.id === missionId);
    if (index < 0 || index > state.progress.cleared.length) return false;
    state.run?.drive?.groundPhysics.dispose();
    const mission = chapter.missions[index];
    state.run = {
      mission, vehicleId: chooseVehicle(mission, state.progress.ownedVehicleIds),
      haul: 0, damage: 0, firstClear: false, bonus: false, drive: null,
    };
    state.failure = null;
    state.phase = 'briefing';
    return true;
  }

  function canBonus() {
    const { run } = state;
    if (!run?.mission.bonus) return false;
    if (run.mission.bonus.resumeFrom !== 'main-finish') return true;
    if (run.mission.patrol) return false;
    const vehicle = vehicles[run.vehicleId];
    const map = maps.get(run.mission.id);
    const checkpoint = state.progress.pending?.continuation;
    if (!validContinuation(checkpoint, vehicle) || !bodyFits(map, vehicle, checkpoint.player)) return false;
    if (checkpoint.physics) {
      const actorIds = new Set([
        ...(map.softProps ?? []).map(({ id }) => id),
        ...(map.parkedCars ?? []).map(({ id }) => id),
        ...(run.mission.traffic ?? []).map(({ id }) => id),
      ]);
      if (checkpoint.physics.actors.length !== actorIds.size ||
          checkpoint.physics.actors.some(({ id }) => !actorIds.has(id))) return false;
    }
    const target = run.mission.objective.destination;
    // A swept goal can be reached before the final step has moved the car its full distance.
    if (distance(checkpoint.player, target) > target.radius + 2 * STEP * vehicle.speed) return false;
    const propIds = new Set((map.softProps ?? []).map(prop => prop.id));
    for (const { prop } of map.treeTrunks ?? []) propIds.add(prop.id);
    return checkpoint.propHits.every(([id]) => propIds.has(id));
  }

  function start() {
    const run = state.run;
    const vehicle = vehicles[run.vehicleId];
    const segment = run.bonus ? run.mission.bonus : run.mission;
    if (!vehicle || !segment) return false;
    const damage = run.bonus ? run.damage : vehicle.maxDamage;
    const map = maps.get(run.mission.id);
    const continuation = run.bonus && segment.resumeFrom === 'main-finish';
    if (continuation && !canBonus()) return false;
    const drive = continuation ? continueDrive(run.mission, map, vehicle, damage,
      state.progress.pending.continuation, run.drive) :
      startDrive(segment, map, vehicle, damage);
    if (run.bonus) save({ pending: null });
    run.damage = damage;
    run.drive = drive;
    state.phase = 'driving';
    return true;
  }

  function bank() {
    const balance = state.progress.bank + state.run.haul;
    if (!Number.isSafeInteger(balance)) return false;
    save({ bank: balance, pending: null });
    home();
    return true;
  }

  function tick(input, dt) {
    if (state.phase !== 'driving') return false;
    const run = state.run;
    const outcome = stepDrive(run.drive, input, dt);
    run.damage = run.drive.damage;
    if (run.drive.takeover) run.vehicleId = run.drive.takeover.vehicleId;
    if (!outcome) return false;
    if (outcome.kind === 'failure') {
      run.drive.groundPhysics.dispose();
      state.failure = { reason: outcome.reason, lost: run.haul, bonus: run.bonus };
      run.haul = 0;
      state.phase = 'failure';
      return true;
    }
    run.haul += run.drive.segment.payout;
    if (run.bonus) {
      run.drive.groundPhysics.dispose();
      if (!bank()) {
        state.failure = { reason: 'balance-limit', lost: run.haul, bonus: true };
        state.phase = 'failure';
      }
      return true;
    }
    const { mission, vehicleId, haul, damage } = run;
    run.firstClear = !state.progress.cleared.includes(mission.id);
    const cleared = run.firstClear ? [...state.progress.cleared, mission.id] : state.progress.cleared;
    const continuation = mission.bonus?.resumeFrom === 'main-finish' ? mainFinish(run.drive) : undefined;
    if (!continuation) run.drive.groundPhysics.dispose();
    const award = mission.awardVehicleId;
    const ownedVehicleIds = award && !state.progress.ownedVehicleIds.includes(award)
      ? [...state.progress.ownedVehicleIds, award] : state.progress.ownedVehicleIds;
    save({ cleared, ownedVehicleIds, pending: { missionId: mission.id, vehicleId, haul, damage, firstClear: run.firstClear,
      ...(run.drive.takeover && { takeoverParkedCarId: run.drive.takeover.parkedCarId }),
      ...(continuation && validContinuation(continuation, run.drive.vehicle) && { continuation }) } });
    state.phase = 'success';
    return true;
  }

  function dispatch(action, value) {
    const { phase, run } = state;
    switch (action) {
      case 'open':
        return phase === 'home' && openMission(value);
      case 'garage':
      case 'shop':
      case 'daily':
        if (phase !== 'home' && !['garage', 'shop', 'daily'].includes(phase)) return false;
        state.phase = action;
        return true;
      case 'buy-vehicle': {
        if (phase !== 'garage') return false;
        const purchase = purchaseGarageVehicle(state.progress, value);
        if (!purchase) return false;
        save({ bank: purchase.bank, ownedVehicleIds: purchase.ownedVehicleIds });
        return true;
      }
      case 'home':
        if (!['briefing', 'failure', 'pause', 'garage', 'shop', 'daily'].includes(phase)) return false;
        home();
        return true;
      case 'vehicle':
        if (phase !== 'briefing' || !eligibleVehicles(run.mission, state.progress.ownedVehicleIds).includes(value)) return false;
        run.vehicleId = value;
        return true;
      case 'start':
        if (phase !== 'briefing' && phase !== 'bonus-briefing') return false;
        return start();
      case 'bank':
        return phase === 'success' && bank();
      case 'bonus':
        if (phase !== 'success' || !canBonus()) return false;
        state.phase = 'bonus-briefing';
        run.bonus = true;
        return true;
      case 'cancel-bonus':
        if (phase !== 'bonus-briefing') return false;
        state.phase = 'success';
        run.bonus = false;
        return true;
      case 'pause':
        if (phase !== 'driving') return false;
        state.phase = 'pause';
        return true;
      case 'resume':
        if (phase !== 'pause') return false;
        state.phase = 'driving';
        return true;
      case 'replay':
        return phase === 'failure' && openMission(run.mission.id);
      default:
        return false;
    }
  }

  return { state, dispatch, tick, canBonus, mapFor: missionId => maps.get(missionId) };
}
