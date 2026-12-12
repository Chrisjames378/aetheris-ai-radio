export type ProducerGateId = 'composition' | 'arrangement' | 'sound_design' | 'mix' | 'master';
export interface ProducerGateEvidence { id: string; note: string; verifiedByUser: boolean; }
export interface ProducerGate { id: ProducerGateId; label: string; requiredEvidence: string[]; }
export const PRODUCER_QUALITY_GATES: ProducerGate[] = [
  { id: 'composition', label: 'Composition', requiredEvidence: ['structure', 'melody-or-hook', 'harmonic-direction'] },
  { id: 'arrangement', label: 'Arrangement', requiredEvidence: ['section-map', 'energy-curve', 'instrument-roles'] },
  { id: 'sound_design', label: 'Sound design', requiredEvidence: ['source-notes', 'space-and-depth', 'headroom-plan'] },
  { id: 'mix', label: 'Mix', requiredEvidence: ['balance-check', 'mono-compatibility', 'peak-check'] },
  { id: 'master', label: 'Master', requiredEvidence: ['loudness-measurement', 'true-peak-measurement', 'final-listen'] },
];
export function evaluateProducerGate(gateId: ProducerGateId, evidence: ProducerGateEvidence[]) {
  const gate = PRODUCER_QUALITY_GATES.find((item) => item.id === gateId);
  if (!gate) throw new Error('Unknown production gate.');
  const verified = new Set(evidence.filter((item) => item.verifiedByUser && item.note.trim()).map((item) => item.id));
  const missing = gate.requiredEvidence.filter((id) => !verified.has(id));
  return { gateId, passed: missing.length === 0, missing, verifiedCount: gate.requiredEvidence.length - missing.length };
}
