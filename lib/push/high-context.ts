/**
 * Contexte de l'alerte « hyper en approche », lu dans la sauvegarde du store.
 *
 * Le serveur ne voit que la courbe. Pour dire « fais 1 U » sans empiler sur
 * un bolus en cours, il lui faut ce que l'écran sait déjà : les injections,
 * les réglages, le sport, les resucrages. Tout cela est dans la sauvegarde
 * du store, synchronisée à chaque changement.
 *
 * Même calcul d'insuline active que la page Suivi (`activeIOB`, durée
 * d'action des réglages) : la notification et l'écran doivent afficher le
 * même chiffre.
 *
 * Pur : prend l'état en entrée, ne lit ni KV ni horloge.
 */

import { activeIOB, DEFAULT_DIA_MIN } from "../glucose-prediction";
import { computeExerciseAdjustment, resolveRecentExercise } from "../exercise-insulin-adjustment";
import type { DeclaredSportSession } from "@/types";

/** Au-delà, la sauvegarde est trop vieille pour qu'on s'y fie (h). */
export const MAX_BACKUP_AGE_H = 36;
/** Une séance qui commence dans ce délai compte comme « prévue » (min). */
export const SPORT_SOON_WINDOW_MIN = 120;

/** Dose conseillée par la dernière notification, tenue pour injectée. */
export interface AdvisedDose {
  atMs: number;
  units: number;
}

export interface HighContext {
  target: number;
  thresholdHigh: number;
  isf: number;
  /** `undefined` quand les injections ne sont pas connues de façon fiable. */
  iobUnits?: number;
  minutesSinceLow: number | null;
  sportSoon: boolean;
  exerciseReductionPct: number;
}

type AnyState = Record<string, unknown>;

function list<T>(state: AnyState, key: string): T[] {
  const v = state[key];
  return Array.isArray(v) ? (v as T[]) : [];
}

function ms(iso: unknown): number {
  return typeof iso === "string" ? new Date(iso).getTime() : NaN;
}

export function buildHighContext(input: {
  /** `state` de la sauvegarde ; `null` s'il n'y en a pas. */
  state: AnyState | null;
  /** Date de la sauvegarde (ISO). */
  savedAt?: string;
  nowMs: number;
  /** Mesures récentes du capteur, pour repérer une hypo juste avant. */
  recentReadings?: { t: number; value: number }[];
  /** Dernière dose conseillée par notification (cf. `AdvisedDose`). */
  advised?: AdvisedDose | null;
}): HighContext | null {
  const { state, nowMs } = input;
  if (!state) return null;

  const cfg = (state.diabetesConfig ?? {}) as {
    targetGlucose?: number;
    targetRange?: { max?: number };
    insulinSensitivityFactor?: number;
    insulinActiveDuration?: number;
  };
  const target = Number(cfg.targetGlucose);
  const thresholdHigh = Number(cfg.targetRange?.max);
  const isf = Number(cfg.insulinSensitivityFactor);
  if (!(target > 0) || !(thresholdHigh > target) || !(isf > 0)) return null;
  const dia = Number(cfg.insulinActiveDuration) > 0 ? Number(cfg.insulinActiveDuration) : DEFAULT_DIA_MIN;

  // ── Insuline active ────────────────────────────────────────────────
  const backupAgeH = (nowMs - ms(input.savedAt)) / 3_600_000;
  const backupFresh = Number.isFinite(backupAgeH) && backupAgeH >= 0 && backupAgeH <= MAX_BACKUP_AGE_H;

  let iobUnits: number | undefined;
  if (backupFresh) {
    const logs = list<{ units?: number; injectedAt?: string }>(state, "insulinLogs");
    const boluses: { units: number; minutesAgo: number }[] = [];
    let lastLoggedMs = -Infinity;
    for (const log of logs) {
      const at = ms(log.injectedAt);
      const units = Number(log.units);
      if (!Number.isFinite(at) || !(units > 0)) continue;
      const minutesAgo = (nowMs - at) / 60_000;
      // Une injection datée dans le futur (horloge déréglée) ne prouve rien.
      if (minutesAgo >= 0 && at > lastLoggedMs) lastLoggedMs = at;
      if (minutesAgo >= 0 && minutesAgo < dia) boluses.push({ units, minutesAgo });
    }
    // Dose conseillée par la notification précédente : tant qu'aucune
    // injection n'a été notée depuis, on la tient pour FAITE. Sans ça, une
    // correction faite mais pas notée appellerait une 2e correction
    // 30 minutes plus tard — l'empilement que tout le reste évite.
    const adv = input.advised;
    if (adv && adv.units > 0 && lastLoggedMs < adv.atMs - 120_000) {
      const minutesAgo = (nowMs - adv.atMs) / 60_000;
      if (minutesAgo >= 0 && minutesAgo < dia) boluses.push({ units: adv.units, minutesAgo });
    }
    iobUnits = Math.round(activeIOB(boluses, dia) * 10) / 10;
  }

  // ── Hypo récente (mesure < 70 ou resucrage noté) ───────────────────
  let lastLowMs = -Infinity;
  for (const p of input.recentReadings ?? []) {
    if (p.value < 70 && p.t <= nowMs && p.t > lastLowMs) lastLowMs = p.t;
  }
  for (const ev of list<{ detectedAt?: string; consumedAt?: string }>(state, "hypoEvents")) {
    const at = ms(ev.consumedAt ?? ev.detectedAt);
    if (Number.isFinite(at) && at <= nowMs && at > lastLowMs) lastLowMs = at;
  }
  const minutesSinceLow = Number.isFinite(lastLowMs) ? (nowMs - lastLowMs) / 60_000 : null;

  // ── Sport ──────────────────────────────────────────────────────────
  const declared = list<DeclaredSportSession>(state, "declaredSportSessions");
  const sportSoon = declared.some((s) => {
    if (s.cancelledAt || s.endedAt) return false;
    const start = ms(s.startAt);
    if (!Number.isFinite(start)) return false;
    const plannedEnd = start + Math.max(0, Number(s.plannedDurationMin) || 0) * 60_000;
    return start - nowMs <= SPORT_SOON_WINDOW_MIN * 60_000 && nowMs <= plannedEnd;
  });

  let exerciseReductionPct = 0;
  try {
    const recent = resolveRecentExercise({
      nowMs,
      completedWorkouts: list<{ id: string; date: string; duration?: number }>(state, "completedWorkouts"),
      completedRunningSessions: list<{ id: string; date: string; actualDuration?: number }>(
        state,
        "completedRunningSessions",
      ),
      declaredSportSessions: declared,
    });
    exerciseReductionPct = computeExerciseAdjustment(recent, nowMs)?.reductionPct ?? 0;
  } catch {
    // Journal de sport illisible : on ne réduit pas, mais on ne bloque pas
    // non plus l'alerte pour ça.
    exerciseReductionPct = 0;
  }

  return { target, thresholdHigh, isf, iobUnits, minutesSinceLow, sportSoon, exerciseReductionPct };
}
