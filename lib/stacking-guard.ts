/**
 * Garde-fou d'empilement (16/11/2026).
 *
 * Le calculateur propose une dose qui tient compte de l'insuline déjà
 * active. Rien n'empêchait de monter au-dessus : le 16/11, à 247 puis 296,
 * Ethan a pris 3 U quand l'app en proposait 1, puis 7 U pour 6 — avec déjà
 * de la rapide en cours. Une glycémie haute donne l'impression que
 * l'insuline « ne marche pas » ; elle marche avec 2 à 3 heures de retard,
 * et tout ce qui a été ajouté entre-temps tombe d'un coup.
 *
 * Cette fonction ne bloque rien : elle dit ce qui travaille encore et
 * jusqu'à quelle heure attendre. La décision reste au patient.
 *
 * Pur : aucun React, aucun store.
 */

import { CORRECTION_MAX_IOB_U } from "./correction-suggestion";

/** Délai après une injection avant d'en juger l'effet (min). */
export const WAIT_AFTER_INJECTION_MIN = 120;
/** En dessous, une injection passée ne compte pas comme « la dernière » (U). */
const MIN_INJECTION_U = 1;

export interface StackingInput {
  /** Dose retenue par le calculateur (après plafonnement) (U). */
  proposedUnits: number;
  /** Dose que le patient s'apprête à enregistrer (U). */
  chosenUnits: number;
  /** Insuline rapide encore active (U). */
  iobUnits: number;
  /** Injections encore actives. */
  injections: { units: number; minutesAgo: number }[];
  /** Sensibilité (mg/dL par U). */
  isf: number;
  nowMs: number;
}

export interface StackingWarning {
  /** Unités ajoutées au-dessus de la proposition. */
  extraUnits: number;
  iobUnits: number;
  /** Baisse supplémentaire que ces unités provoqueront (mg/dL). */
  extraDropMgDl: number;
  /** Dernière injection d'au moins 1 U. */
  lastInjection: { units: number; atMs: number } | null;
  /** Heure avant laquelle ne rien ajouter ; `null` si elle est déjà passée. */
  waitUntilMs: number | null;
}

/** `null` quand il n'y a pas d'empilement à signaler. */
export function assessStacking(input: StackingInput): StackingWarning | null {
  const { proposedUnits, chosenUnits, nowMs } = input;
  if (!Number.isFinite(proposedUnits) || !Number.isFinite(chosenUnits)) return null;
  const extraUnits = chosenUnits - Math.max(0, proposedUnits);
  if (extraUnits < 1) return null;
  const iob = Number.isFinite(input.iobUnits) ? input.iobUnits : 0;
  // Sans insuline active, dépasser la proposition est un choix, pas un
  // empilement : même seuil que la carte de correction.
  if (iob <= CORRECTION_MAX_IOB_U) return null;

  const recent = input.injections
    .filter((i) => i.units >= MIN_INJECTION_U && Number.isFinite(i.minutesAgo) && i.minutesAgo >= 0)
    .sort((a, b) => a.minutesAgo - b.minutesAgo)[0];
  const lastInjection = recent
    ? { units: recent.units, atMs: nowMs - recent.minutesAgo * 60_000 }
    : null;
  const waitUntilMs =
    recent && recent.minutesAgo < WAIT_AFTER_INJECTION_MIN
      ? nowMs + (WAIT_AFTER_INJECTION_MIN - recent.minutesAgo) * 60_000
      : null;

  return {
    extraUnits,
    iobUnits: Math.round(iob * 10) / 10,
    extraDropMgDl: input.isf > 0 ? Math.round(extraUnits * input.isf) : 0,
    lastInjection,
    waitUntilMs,
  };
}
