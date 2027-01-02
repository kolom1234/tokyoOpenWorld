// 워커 재시작 복구(01 §9): 메인이 기억하는 워커 상태 — 살아 있는 바디(생성 명령·마지막 차량 입력)·정적 묶음·노면 젖음. 명령 큐를 감싸 지나가는
// 명령을 적어 두었다가, 워커가 다시 뜨면 마지막 스냅샷 자리에 같은 핸들로 다시 만든다(속도는 0). 셀 콜라이더 버퍼는 워커로 넘어가 메인에 없다 →
// 배선이 onRestart에서 다시 요청한다. 열차 칸은 게임이 프레임마다 보내므로 기억하지 않는다.
import type { CellKey, Quat } from '@sanpo/core';
import { cellOf } from '@sanpo/geo';
import type { Pose } from '../../api.ts';
import { type Command, slotOf } from '../protocol.ts';
import type { CommandQueue } from './command-queue.ts';
import type { SnapshotHistory } from './snapshot-reader.ts';

type Spawn = Extract<Command, { c: 'box' | 'character' | 'vehicle' }>;
type Of<K extends Command['c']> = Extract<Command, { c: K }>;

/** 차량은 지면에서 이만큼 띄워 다시 만든다(서스펜션이 받는다 — 처음 세울 때와 같은 값). */
const VEHICLE_LIFT_M = 0.05;

interface Memory {
  spawn: Spawn;
  /** 생성·순간이동 시각(s, 메인 시계) — 이보다 늦은 스냅샷만 그 결과를 담고 있다. */
  atS: number;
  input?: Of<'vehInput'>;
  /** 재시작 뒤 새 스냅샷에 나올 때까지 보여 줄 자세. */
  held?: Pose;
}

export interface Recovery {
  /** 기억하면서 넣는 큐. */
  readonly queue: CommandQueue;
  /** 워커가 다시 떴다: 밀린 명령은 버리고 상태를 다시 넣는다. 차량은 발밑 셀이 적재될 때까지 기다린다(release). */
  restore(): void;
  /** 프레임마다: 발밑 셀이 적재된 대기 차량을 만든다. */
  release(loaded: ReadonlySet<CellKey>): void;
  /** 아직 스냅샷에 없는 바디의 마지막 자세(없으면 false). */
  heldPose(h: number, out: Pose): boolean;
}

/** 전방(−Z)의 방위 — 경사에 기운 차체에서도 수평 방향만. */
function yawOf(q: Readonly<Quat>): number {
  return Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
}

export function emptyPose(): Pose {
  return {
    posWF: { x: 0, y: 0, z: 0 },
    quat: { x: 0, y: 0, z: 0, w: 1 },
    linVel: { x: 0, y: 0, z: 0 },
    grounded: false,
    groundMaterial: 0,
    escalator: false,
  };
}

/** 마지막으로 알던 자세: 생성·순간이동 뒤 스냅샷이 있으면 그것, 없으면(또는 값이 깨졌으면) 명령의 자리. */
function lastPose(m: Memory, history: SnapshotHistory): Pose {
  const p = emptyPose();
  const fresh = (history.latest?.[0] ?? Number.NEGATIVE_INFINITY) > m.atS;
  const ok = fresh && history.sample(slotOf(m.spawn.h), m.spawn.h, Number.POSITIVE_INFINITY, p);
  if (ok && [p.posWF.x, p.posWF.y, p.posWF.z, p.quat.w].every(Number.isFinite)) {
    p.linVel = { x: 0, y: 0, z: 0 };
    return p;
  }
  if (m.held) return m.held;
  const yaw = m.spawn.c === 'box' ? 0 : m.spawn.yaw;
  return {
    ...emptyPose(),
    posWF: { ...m.spawn.posWF },
    quat: { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) },
  };
}

/** 명령 하나를 기억에 반영. */
function note(
  c: Command,
  atS: number,
  bodies: Map<number, Memory>,
  statics: Map<string, Of<'statics'>>,
): Of<'wetness'> | undefined {
  if (c.c === 'box' || c.c === 'character' || c.c === 'vehicle') bodies.set(c.h, { spawn: c, atS });
  else if (c.c === 'despawn') bodies.delete(c.h);
  else if (c.c === 'teleport') {
    const m = bodies.get(c.h);
    if (!m) return undefined;
    bodies.set(c.h, {
      spawn: m.spawn.c === 'box' ? { ...m.spawn, posWF: c.posWF } : { ...m.spawn, posWF: c.posWF, yaw: c.yaw },
      atS,
      ...(m.input ? { input: m.input } : {}),
    });
  } else if (c.c === 'vehInput') {
    const m = bodies.get(c.h);
    if (m) m.input = c;
  } else if (c.c === 'statics') {
    if (c.group) statics.set(c.name, c);
    else statics.delete(c.name);
  } else if (c.c === 'wetness') return c;
  return undefined;
}

export function createRecovery(queue: CommandQueue, history: SnapshotHistory, nowS: () => number): Recovery {
  const bodies = new Map<number, Memory>();
  const statics = new Map<string, Of<'statics'>>();
  const waiting = new Set<number>();
  let wet: Of<'wetness'> | undefined;
  /** 바디 하나: 마지막 자리로 생성 명령을 고친다. 차량은 대기, 나머지는 바로(캐릭터는 걷기 모드가 풀 때까지 제자리 고정). */
  const revive = (h: number, m: Memory): void => {
    const p = lastPose(m, history);
    m.held = p;
    if (m.spawn.c === 'vehicle') {
      m.spawn = {
        ...m.spawn,
        posWF: { ...p.posWF, y: p.posWF.y + VEHICLE_LIFT_M },
        yaw: yawOf(p.quat),
      };
      waiting.add(h);
      return;
    }
    m.spawn = m.spawn.c === 'box' ? { ...m.spawn, posWF: p.posWF } : { ...m.spawn, posWF: p.posWF, yaw: yawOf(p.quat) };
    queue.push(m.spawn);
    if (m.spawn.c === 'character') queue.push({ c: 'charInput', h, moveWF: { x: 0, y: 0, z: 0 }, hold: true });
  };
  return {
    queue: {
      push(c) {
        wet = note(c, nowS(), bodies, statics) ?? wet;
        if (c.c === 'despawn') waiting.delete(c.h);
        queue.push(c);
      },
      drain: () => queue.drain(),
      get size() {
        return queue.size;
      },
    },
    restore() {
      queue.drain();
      waiting.clear();
      if (wet) queue.push(wet);
      for (const s of statics.values()) queue.push(s);
      for (const [h, m] of bodies) revive(h, m);
    },
    release(loaded) {
      for (const h of waiting) {
        const m = bodies.get(h);
        if (m && !loaded.has(cellOf(0, m.spawn.posWF.x, m.spawn.posWF.z))) continue;
        waiting.delete(h);
        if (!m) continue;
        queue.push(m.spawn);
        if (m.input) queue.push(m.input);
      }
    },
    heldPose(h, out) {
      const p = bodies.get(h)?.held;
      if (!p) return false;
      Object.assign(out.posWF, p.posWF);
      Object.assign(out.quat, p.quat);
      Object.assign(out.linVel, p.linVel);
      Object.assign(out, { grounded: p.grounded, groundMaterial: p.groundMaterial, escalator: p.escalator });
      return true;
    },
  };
}
