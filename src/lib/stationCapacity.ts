import type { StationCapacitySnapshot } from '../types/radio';

export function calculateStationCapacity(current: number, core: number, autonomous: number): StationCapacitySnapshot {
  for (const [label, value] of [['current', current], ['core', core], ['autonomous', autonomous]] as const) {
    if (!Number.isInteger(value) || value < 0) throw new Error(`Station ${label} count must be a non-negative integer.`);
  }
  return { current, core, autonomous, total: core + autonomous };
}
