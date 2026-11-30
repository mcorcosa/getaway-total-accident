const motionByDrive = new WeakMap();
const smokeLife = .32;
const maxPuffs = 44;
const still = { x: 0, y: 0, scaleY: 1, lean: 0 };
const empty = { ...still, puffs: [] };
const clamp = t => Math.max(0, Math.min(1, t));
const ease = t => t * t * (3 - 2 * t);

function steeringOf(input) {
  return Number.isFinite(input.steering) ? input.steering : Number(Boolean(input.right)) - Number(Boolean(input.left));
}

function addTirePuffs(state, drive, mark) {
  const { player, elapsed } = drive;
  const sin = Math.sin(player.heading);
  const cos = Math.cos(player.heading);
  for (const { start, end } of mark.tracks) {
    const side = Math.sign((end.x - player.x) * -sin + (end.y - player.y) * cos);
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const distance = Math.hypot(dx, dy);
    // Keep the source at the actual contact. Drift slightly aft and outward after emission.
    state.puffs.push({
      x: end.x, y: end.y, born: elapsed, strength: mark.strength,
      vx: -(distance ? dx / distance : cos) * 8 - side * sin * 3.5,
      vy: -(distance ? dy / distance : sin) * 8 + side * cos * 3.5,
    });
  }
  if (state.puffs.length > maxPuffs) state.puffs.splice(0, state.puffs.length - maxPuffs);
}

// Call immediately after a fixed simulation step with the mark that preceded that step.
export function advanceCarMotion(drive, input, previousMark, dt) {
  let state = motionByDrive.get(drive);
  if (!state) {
    state = { elapsed: 0, direction: 0, committed: 0, burst: 0, amount: 0, latched: false, puffs: [] };
    motionByDrive.set(drive, state);
  }
  if (drive.elapsed <= state.elapsed) return;
  state.elapsed = drive.elapsed;
  const expired = state.puffs.findIndex(puff => drive.elapsed - puff.born < smokeLife);
  state.puffs.splice(0, expired === -1 ? state.puffs.length : expired);
  const mark = drive.skidMarks.at(-1);
  if (mark && mark !== previousMark) addTirePuffs(state, drive, mark);

  const steer = steeringOf(input);
  const direction = Math.sign(steer);
  const magnitude = Math.abs(steer);
  const pace = drive.player.speed / drive.vehicle.speed;
  const balanced = !input.brake && !drive.impact && drive.clearOfWall > 0;
  if (magnitude < .58) state.latched = false;
  if (!state.latched && !state.amount && balanced && magnitude >= .84 && pace >= .76) {
    state.committed = state.direction === direction ? state.committed + dt : dt;
    state.direction = direction;
    // Three high-pace ticks fit in the initial speed drop before full steer settles at 67%.
    if (state.committed + 1e-9 >= .05) {
      state.burst = .13;
      state.latched = true;
    }
  } else {
    state.committed = 0;
  }
  if (!balanced || direction !== state.direction || magnitude < .74 || pace < .62) state.burst = 0;
  state.amount = clamp(state.amount + (state.burst > 0 ? dt / .083 : -dt / .145));
  state.burst = Math.max(0, state.burst - dt);
}

export function readCarMotion(drive, reducedMotion = false) {
  const state = motionByDrive.get(drive);
  if (!state || drive.outcome) return empty;
  const puffs = state.puffs.map(puff => {
    const age = drive.elapsed - puff.born;
    const phase = clamp(age / smokeLife);
    const drift = age * (reducedMotion ? .55 : 1);
    const size = 2.5 + puff.strength * 1.4 + phase * (reducedMotion ? 2.7 : 4.1);
    return {
      x: puff.x + puff.vx * drift,
      y: puff.y + puff.vy * drift,
      size,
      alpha: (.17 + puff.strength * .18) * (1 - phase) ** 1.55 * (reducedMotion ? .72 : 1),
    };
  });
  if (reducedMotion) return { ...still, puffs };

  const lean = state.amount ? state.direction * ease(state.amount) : 0;
  const scaleY = 1 - Math.abs(lean) * .17;
  const pace = drive.player.speed / drive.vehicle.speed;
  const vibration = lean ? 0 : ease(clamp((pace - .83) / .17));
  const outsideTire = -Math.sign(lean) * drive.vehicle.width * .34;
  const phase = drive.elapsed * Math.PI * 2 * 16;
  return {
    lean,
    scaleY,
    x: .13 * vibration * Math.sin(phase * 1.19),
    y: outsideTire * (1 - scaleY) + .19 * vibration * Math.sin(phase),
    puffs,
  };
}
