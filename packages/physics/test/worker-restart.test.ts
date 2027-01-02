// 물리 워커 재시작 복구(01 §9): 죽은 워커 대신 빈 워커가 떠도 캐릭터·차량·정적 묶음이 같은 핸들로 마지막 자리에 돌아오고, 셀은 onRestart에서 다시 넣는다.
// 그동안 hasCell = false(차량은 발밑 셀이 올 때까지 만들지 않음 — 허공 낙하 없음), 기다리던 레이는 null로 끝난다. 실제 Jolt(같은 스레드 전송).
import { createEventBus, createLogger, packCellKey, type Vec3d } from '@sanpo/core';
import { describe, expect, it } from 'vitest';
import BICYCLE from '../../../content/vehicles/bicycle.json' with { type: 'json' };
import SEDAN from '../../../content/vehicles/sedan.json' with { type: 'json' };
import { type BicycleParams, createInlineTransport, createPhysics, type SedanParams } from '../src/index.ts';

const log = createLogger({ level: 'error' });
/** L0_4_4 셀 한가운데. 바닥 윗면 y = 10. */
const O: Vec3d = { x: 1152, y: 10, z: 1152 };
const CELL = packCellKey(0, 4, 4);
const PARKED = { throttle: 0, brake: 1, steer: 0, handbrake: true, reverse: false };
const DOWN = { x: 0, y: -1, z: 0 };

async function setup(isolation: 'shared' | 'degraded') {
  const lb = createInlineTransport();
  const clock = { ms: 10_000 };
  const phys = createPhysics({
    bus: createEventBus(log),
    log,
    transport: lb,
    originWF: O,
    config: { isolation },
    now: () => clock.ms,
  });
  await lb.flush();
  await phys.ready;
  const sys = phys.systems()[0];
  if (!sys) throw new Error('no system');
  const run = async (frames: number, each?: () => void) => {
    for (let i = 0; i < frames; i++) {
      clock.ms += 1000 / 60;
      each?.();
      sys.update({} as never);
      await lb.flush();
    }
  };
  // 바닥 = 정적 묶음(승강장처럼 한 번만 보낸다), 셀 = 데이터 없이 적재 완료만.
  phys.setStaticGroup('floor', { boxes: Float64Array.from([O.x, O.y - 0.5, O.z, 60, 0.5, 60, 0, 1]) });
  const addCell = () => phys.addCell(CELL, { x: 1024, y: 0, z: 1024 }, undefined, undefined);
  addCell();
  await run(2);
  return { phys, lb, run, addCell };
}

describe.each(['shared', 'degraded'] as const)('physics worker restart (%s)', (isolation) => {
  it('brings the character and static groups back under the same handle and ends pending rays', async () => {
    const { phys, lb, run, addCell } = await setup(isolation);
    const ch = phys.spawnCharacter({ ...O, y: O.y + 0.02 }, 0.7);
    await run(60, () => phys.setCharacterInput(ch, { moveWF: { x: 1.35, y: 0, z: 0 }, yawRad: 0.7 }));
    const before = phys.pose(ch)?.posWF.x ?? 0;
    expect(before).toBeGreaterThan(O.x + 1);
    lb.crash();
    const ray = phys.raycast({ ...O, y: 20 }, DOWN, 30);
    await run(15);
    let restarts = 0;
    const off = phys.onRestart(() => void restarts++);
    lb.restart();
    expect(restarts).toBe(1);
    expect(await ray).toBeNull();
    expect(phys.hasCell(CELL)).toBe(false);
    // 셀이 다시 올 때까지: 제자리(고정), 바닥은 이미 있다.
    await run(30);
    expect(phys.stats().bodies).toBe(1);
    expect(phys.pose(ch)?.posWF.x).toBeCloseTo(before, 1);
    expect(phys.pose(ch)?.posWF.y).toBeCloseTo(O.y, 1);
    expect((await hitOf(phys, lb))?.posWF.y).toBeCloseTo(O.y, 3);
    addCell();
    await run(60, () => phys.setCharacterInput(ch, { moveWF: { x: 1.35, y: 0, z: 0 } }));
    expect(phys.hasCell(CELL)).toBe(true);
    const after = phys.pose(ch);
    expect(after?.posWF.x).toBeGreaterThan(before + 1);
    expect(after?.posWF.y).toBeCloseTo(O.y, 1);
    expect(after?.grounded).toBe(true);
    off();
    lb.restart();
    expect(restarts).toBe(1);
    phys.dispose();
  });

  it('re-creates vehicles where they stood, but only once the ground under them is loaded', async () => {
    const { phys, lb, run, addCell } = await setup(isolation);
    const car = phys.spawnVehicle('sedan', { ...O, y: O.y + 0.05 }, 0.5, SEDAN as unknown as SedanParams);
    const bike = phys.spawnVehicle(
      'bicycle',
      { x: O.x + 8, y: O.y + 0.05, z: O.z },
      -2,
      BICYCLE as unknown as BicycleParams,
    );
    phys.setVehicleInput(bike, PARKED);
    await run(90, () => phys.setVehicleInput(car, { ...PARKED, throttle: 1, brake: 0, handbrake: false }));
    phys.setVehicleInput(car, PARKED);
    await run(120);
    const at = { car: poseOf(phys, car), bike: poseOf(phys, bike) };
    expect(Math.hypot(at.car.x - O.x, at.car.z - O.z)).toBeGreaterThan(2);
    lb.crash();
    await run(15);
    lb.restart();
    await run(60);
    // 바닥 셀 전: 워커엔 없고(차량 상태 없음) 자세는 마지막 그대로 보인다.
    expect(phys.vehicleState(car)).toBeUndefined();
    expectNear(poseOf(phys, car), at.car, 1e-3);
    addCell();
    await run(120);
    expect(phys.vehicleState(car)?.wheels).toHaveLength(4);
    expect(phys.vehicleState(bike)?.wheels).toHaveLength(2);
    expectNear(poseOf(phys, car), at.car, 0.1);
    expectNear(poseOf(phys, bike), at.bike, 0.1);
    phys.dispose();
  });
});

it('keeps what was asked while the worker was down (despawn, teleport, spawn) and survives a second restart', async () => {
  const { phys, lb, run, addCell } = await setup('shared');
  const gone = phys.spawnCharacter({ ...O, x: O.x - 5 }, 0);
  const moved = phys.spawnCharacter(O, 0);
  await run(10);
  lb.crash();
  phys.despawn(gone);
  phys.teleport(moved, { ...O, z: O.z + 20 }, 1);
  await run(5);
  const late = phys.spawnCharacter({ ...O, z: O.z - 20 }, 0);
  lb.restart();
  addCell();
  await run(5);
  lb.restart(); // 셀이 오기 전후로 또 죽어도 같은 자리
  addCell();
  await run(30);
  expect(phys.pose(gone)).toBeUndefined();
  expect(phys.pose(moved)?.posWF.z).toBeCloseTo(O.z + 20, 1);
  expect(phys.pose(late)?.posWF.z).toBeCloseTo(O.z - 20, 1);
  expect(phys.stats().bodies).toBe(2);
  phys.dispose();
});

type Phys = ReturnType<typeof createPhysics>;
async function hitOf(phys: Phys, lb: ReturnType<typeof createInlineTransport>) {
  const r = phys.raycast({ x: O.x - 20, y: 20, z: O.z }, DOWN, 30);
  await lb.flush();
  return r;
}
function poseOf(phys: Phys, h: Parameters<Phys['pose']>[0]): Vec3d & { yaw: number } {
  const p = phys.pose(h);
  if (!p) throw new Error('no pose');
  return { ...p.posWF, yaw: 2 * Math.atan2(p.quat.y, p.quat.w) };
}
function expectNear(a: Vec3d & { yaw: number }, b: Vec3d & { yaw: number }, tol: number): void {
  for (const k of ['x', 'y', 'z', 'yaw'] as const) expect(Math.abs(a[k] - b[k]), k).toBeLessThan(tol);
}
