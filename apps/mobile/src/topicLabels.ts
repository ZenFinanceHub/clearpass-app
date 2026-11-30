/**
 * Display names for the 14 DVSA topics, shared by the learner's Progress
 * screen and the instructor's pupil view. PURE (string keys, no runtime
 * @clearpass/core import) so plain Node tests it
 * (scripts/lib/topicLabels.test.mjs).
 *
 * topicScores is always keyed by these TopicCategory values; screens iterate
 * this list (never the stored keys), so every topic gets a name and a bar,
 * and an unknown key in older progress is ignored rather than drawn blank.
 */
import { TOPIC_KEYS } from './readinessData.ts';

export type TopicKey = (typeof TOPIC_KEYS)[number];

/** Full names (learner Progress). */
export const TOPIC_LABELS: Record<TopicKey, string> = {
  Alertness: 'Alertness',
  Attitude: 'Attitude',
  SafetyAndYourVehicle: 'Safety and Your Vehicle',
  SafetyMargins: 'Safety Margins',
  HazardAwareness: 'Hazard Awareness',
  VulnerableRoadUsers: 'Vulnerable Road Users',
  OtherTypes: 'Other Types of Vehicle',
  VehicleHandling: 'Vehicle Handling',
  MotorwayRules: 'Motorway Rules',
  RulesOfTheRoad: 'Rules of the Road',
  RoadAndTrafficSigns: 'Road and Traffic Signs',
  DocumentsAndRegulations: 'Documents and Regulations',
  AccidentsAndEmergencies: 'Accidents and Emergencies',
  VehicleLoading: 'Vehicle Loading',
};

/** Compact names (instructor cards and pupil detail). */
export const TOPIC_SHORT_LABELS: Record<TopicKey, string> = {
  Alertness: 'Alertness',
  Attitude: 'Attitude',
  SafetyAndYourVehicle: 'Safety & Vehicle',
  SafetyMargins: 'Safety Margins',
  HazardAwareness: 'Hazard Awareness',
  VulnerableRoadUsers: 'Vulnerable Users',
  OtherTypes: 'Other Vehicles',
  VehicleHandling: 'Vehicle Handling',
  MotorwayRules: 'Motorway Rules',
  RulesOfTheRoad: 'Rules of the Road',
  RoadAndTrafficSigns: 'Road Signs',
  DocumentsAndRegulations: 'Documents',
  AccidentsAndEmergencies: 'Accidents',
  VehicleLoading: 'Vehicle Loading',
};

/** One row per topic, in the standard order, whatever keys the stored scores have. */
export function topicMasteryRows(
  topicScores: Record<string, number> | null | undefined,
  labels: Record<TopicKey, string> = TOPIC_LABELS,
): { key: TopicKey; label: string; pct: number }[] {
  return TOPIC_KEYS.map((key) => {
    const v = topicScores?.[key];
    const pct = typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 0;
    return { key, label: labels[key], pct };
  });
}
