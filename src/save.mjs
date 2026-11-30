import { eligibleVehicles, STARTER_VEHICLE_ID, vehicles } from './vehicles.mjs';

export const SAVE_KEY = 'getaway-totally-accidental-chapter-1-v1';

const CITY_HATCHBACK_ID = 'city-hatchback';
const legacyCoupeMissionId = /^C1-(?:0[1-9]|1[0-9]|2[01])$/;

export function newProgress(starterId = STARTER_VEHICLE_ID) {
  return { version: 1, bank: 0, cleared: [], ownedVehicleIds: [starterId], pending: null };
}

const between = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;

function validPhysicalCheckpoint(physics, player, elapsed) {
  if (physics === undefined) return true;
  const validActor = actor => actor &&
    typeof actor.id === 'string' && actor.id.length > 0 && actor.id.length <= 80 &&
    between(actor.pose?.x, -1e6, 1e6) && between(actor.pose?.y, -1e6, 1e6) &&
    between(actor.pose?.heading, -Math.PI, Math.PI) &&
    between(actor.motion?.x, -2000, 2000) && between(actor.motion?.y, -2000, 2000) &&
    between(actor.motion?.angular, -500, 500) && typeof actor.sleeping === 'boolean' &&
    between(actor.yieldUntil, 0, elapsed + 1);
  return physics && validActor(physics.player) && physics.player.id === 'player' &&
    Math.hypot(physics.player.pose.x - player.x, physics.player.pose.y - player.y) <= .001 &&
    Math.abs(physics.player.pose.heading - player.heading) <= .001 &&
    Math.abs(Math.hypot(physics.player.motion.x, physics.player.motion.y) - player.speed) <= .002 &&
    Array.isArray(physics.actors) && physics.actors.length <= 128 && physics.actors.every(validActor) &&
    !physics.actors.some(actor => actor.id === 'player') &&
    new Set(physics.actors.map(actor => actor.id)).size === physics.actors.length &&
    between(physics.lastPlayerDamage, -1, elapsed);
}

export function validContinuation(value, vehicle) {
  const { player, powertrain, elapsed, gripLoss, impactTurn, contact, clearOfWall, propHits } = value ?? {};
  const profile = vehicle.powertrain;
  return value?.version === 1 && player &&
    [player.x, player.y].every(axis => between(axis, -1e6, 1e6)) &&
    [player.heading, player.travelHeading].every(angle => between(angle, -Math.PI, Math.PI)) &&
    between(player.speed, 0, value.physics === undefined ? vehicle.speed : vehicle.speed * 2) &&
    (profile?.kind === 'combustion'
      ? Number.isInteger(powertrain?.gear) && between(powertrain.gear, 1, profile.gearRatios.length) &&
        between(powertrain.rpm, profile.idleRpm, profile.maxRpm) && between(powertrain.shiftRemaining, 0, profile.shiftSeconds)
      : powertrain === null) &&
    between(elapsed, 0, 86400) && between(gripLoss, 0, 1) && between(impactTurn, -.22, .22) &&
    validPhysicalCheckpoint(value.physics, player, elapsed) &&
    typeof contact === 'boolean' && between(clearOfWall, 0, elapsed + .201) &&
    Array.isArray(propHits) && propHits.length <= 128 &&
    propHits.every(hit => Array.isArray(hit) && hit.length === 2 && typeof hit[0] === 'string' &&
      hit[0].length > 0 && hit[0].length <= 80 && between(hit[1]?.time, 0, elapsed) &&
      between(hit[1]?.dx, -1, 1) && between(hit[1]?.dy, -1, 1) && (hit[1]?.side === -1 || hit[1]?.side === 1)) &&
    new Set(propHits.map(([id]) => id)).size === propHits.length;
}

function validPending(pending, chapter, cleared, ownedVehicleIds, starterId) {
  if (pending === null) return true;
  if (!pending || !cleared.includes(pending.missionId) || !Object.hasOwn(vehicles, pending.vehicleId)) return false;
  const mission = chapter.missions.find(entry => entry.id === pending.missionId);
  if (!mission || pending.haul !== mission.payout ||
      (pending.firstClear !== undefined && typeof pending.firstClear !== 'boolean') || !Number.isInteger(pending.damage) ||
      pending.damage < 1 || pending.damage > vehicles[pending.vehicleId].maxDamage) return false;
  const takeover = mission.objective?.takeover;
  if (takeover || pending.takeoverParkedCarId !== undefined) {
    const parked = mission.parkedCars?.find(car => car.id === takeover?.parkedCarId);
    return parked !== undefined && pending.takeoverParkedCarId === parked.id && pending.vehicleId === parked.vehicleId;
  }
  if (eligibleVehicles(mission, ownedVehicleIds).includes(pending.vehicleId)) return true;

  // A pending clear was earned with the old eligible cars. New runs use the authored default.
  return starterId === CITY_HATCHBACK_ID && mission.defaultVehicleId === CITY_HATCHBACK_ID &&
    legacyCoupeMissionId.test(mission.id) && !mission.stolenVehicleId &&
    ownedVehicleIds.includes(STARTER_VEHICLE_ID) &&
    eligibleVehicles({ ...mission, defaultVehicleId: STARTER_VEHICLE_ID }, ownedVehicleIds).includes(pending.vehicleId);
}

function validProgress(value, chapter, starterId) {
  return value?.version === 1 && Number.isSafeInteger(value.bank) && value.bank >= 0 &&
    Array.isArray(value.cleared) && value.cleared.length <= chapter.missions.length &&
    value.cleared.every((id, index) => chapter.missions[index].id === id) &&
    Array.isArray(value.ownedVehicleIds) &&
    (value.ownedVehicleIds.includes(starterId) || value.ownedVehicleIds.includes(STARTER_VEHICLE_ID)) &&
    new Set(value.ownedVehicleIds).size === value.ownedVehicleIds.length &&
    value.ownedVehicleIds.every(id => Object.hasOwn(vehicles, id)) &&
    validPending(value.pending, chapter, value.cleared, value.ownedVehicleIds, starterId);
}

export function progressStore(chapter, { getStorage, fixture = false, onNotice = () => {} }) {
  const key = fixture ? `${SAVE_KEY}-fixture` : SAVE_KEY;
  const useHatchback = !fixture && chapter.id === 'chapter-1' && chapter.missions[0]?.defaultVehicleId === CITY_HATCHBACK_ID;
  const starterId = useHatchback ? CITY_HATCHBACK_ID : STARTER_VEHICLE_ID;
  let current = newProgress(starterId);
  let storage;
  try {
    storage = getStorage();
    const raw = storage.getItem(key);
    if (raw !== null) {
      try {
        const saved = JSON.parse(raw);
        if (!validProgress(saved, chapter, starterId)) throw new Error('Invalid save');
        current = saved.ownedVehicleIds.includes(starterId) ? saved :
          { ...saved, ownedVehicleIds: [...saved.ownedVehicleIds, starterId] };
      } catch {
        onNotice('Saved Chapter 1 progress could not be read. A new save will start when you make progress.');
      }
    }
  } catch {
    onNotice('Browser storage is unavailable. Progress is available for this session.');
  }
  return {
    read: () => current,
    write(next) {
      current = next;
      try {
        storage.setItem(key, JSON.stringify(current));
        onNotice('');
      } catch {
        onNotice('Browser storage could not save progress. Keep this tab open to retain your session.');
      }
      return current;
    },
  };
}
