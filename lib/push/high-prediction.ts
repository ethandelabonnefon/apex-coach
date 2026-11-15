/**
 * Alerte « hyper en approche » (nov. 2026) — pendant de `low-prediction.ts`.
 *
 * L'alerte hyper existante ne part qu'au-dessus de 250 mg/dL. Entre 180 et
 * 250, rien ne prévenait : la montée se découvrait en ouvrant l'app.
 *
 * Deux déclencheurs :
 *   - ça MONTE et la flèche mène au-dessus de la plage dans les 20 minutes
 *     (↗ ≈ +1 mg/dL/min · ↑↑ ≈ +2 mg/dL/min, mêmes bornes que l'hypo) ;
 *   - c'est HAUT ET STABLE, et une correction d'au moins 1 U est possible.
 *
 * Une hypo se traite toujours pareil (du sucre). Une montée, non : la même
 * courbe appelle « fais 1 U » ou « surtout n'ajoute rien » selon l'insuline
 * déjà active. Le message dépend donc du contexte, dans cet ordre :
 *
 *   1. la nuit (23 h → 7 h) : silence — l'alerte > 250 reste là pour ça ;
 *   2. montée EXPLIQUÉE (rebond d'hypo, bolus encore actif, 2e injection
 *      programmée, sport prévu) : silence, sauf si elle file vers 250 —
 *      alors « n'ajoute rien, revérifie dans 30 min » ;
 *   3. injections inconnues du serveur : pas de dose, « ouvre l'app » ;
 *   4. le soir (20 h → 23 h) : pas de dose, c'est le plan de nuit qui décide ;
 *   5. sinon la dose est celle de la carte « Correction suggérée » de l'app
 *      (`computeHyperCorrection`) — même calcul, même arrondi en dessous.
 *      Moins d'1 U possible → « trop tôt pour corriger, revérifie ».
 *
 * La notification ne modifie rien : elle conseille, l'injection se note
 * dans l'app.
 *
 * Pur : testable sans KV ni capteur.
 */

import { computeHyperCorrection, CORRECTION_MAX_IOB_U } from "../correction-suggestion";
import { MAX_READING_AGE_MIN } from "./low-prediction";

/** Horizon de projection (min) — le même que pour l'hypo. */
export const HIGH_SOON_HORIZON_MIN = 20;
/** Au-dessus, c'est l'alerte « Hyper » existante qui parle (mg/dL). */
export const HYPER_ALERT_THRESHOLD = 250;
/** Heures locales de silence : on ne réveille pas pour une montée. */
export const QUIET_FROM_HOUR = 23;
export const QUIET_UNTIL_HOUR = 7;
/** À partir de cette heure, la correction passe par le plan de nuit. */
export const EVENING_FROM_HOUR = 20;
/** Une hypo plus récente que ça explique la montée (rebond) (min). */
export const POST_LOW_WINDOW_MIN = 120;
/** Une 2e injection due dans ce délai couvre la montée (min). */
export const SPLIT_COVER_WINDOW_MIN = 120;
/** Délai annoncé avant de revérifier (min) — aussi le délai de re-notification. */
export const RECHECK_MIN = 30;

const RISING_VELOCITY: Record<string, number> = {
  SingleUp: 2,
  FortyFiveUp: 1,
};

const TREND_TO_ARROW: Record<string, number> = {
  SingleDown: 1,
  FortyFiveDown: 2,
  Flat: 3,
  FortyFiveUp: 4,
  SingleUp: 5,
};

export interface HighSoonInput {
  value: number;
  trend: string | undefined;
  /** Âge de la lecture capteur (min). */
  readingAgeMin: number;
  /** Cible (mg/dL). */
  target: number;
  /** Haut de la plage : au-dessus, on parle d'hyper (mg/dL). */
  thresholdHigh: number;
  /** Sensibilité (mg/dL par U). */
  isf: number;
  /** Insuline rapide encore active (U). `undefined` = le serveur ne sait pas. */
  iobUnits?: number;
  /** Heure locale 0-23. `undefined` = fuseau inconnu → on se tait. */
  localHour?: number;
  /** Minutes depuis la dernière hypo (mesure < 70 ou resucrage noté). */
  minutesSinceLow?: number | null;
  /** 2e injection programmée et pas encore faite. */
  pendingSplit?: { units: number; minutesUntil: number } | null;
  /** Séance de sport en cours ou prévue dans les 2 h. */
  sportSoon?: boolean;
  /** Réduction due à la sensibilité post-sport (%). */
  exerciseReductionPct?: number;
}

export type HighSoonAdvice =
  | { kind: "dose"; units: number; landing: number; iobDeducted: number }
  | {
      kind: "recheck";
      why:
        | "too-early"
        | "post-low"
        | "insulin-active"
        | "split-pending"
        | "sport"
        | "insulin-unknown"
        | "evening";
    };

export interface HighSoonResult {
  warn: boolean;
  /** Glycémie projetée à l'horizon (mg/dL), si une projection a été faite. */
  projected: number | null;
  /** Pourquoi on se tait, quand `warn` est faux. */
  reason?: string;
  advice?: HighSoonAdvice;
  title?: string;
  body?: string;
}

/** 0,3 → « 0,3 » · 2 → « 2 ». */
function fr(n: number): string {
  const r = Math.round(n * 10) / 10;
  return (Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)).replace(".", ",");
}

function silent(reason: string, projected: number | null = null): HighSoonResult {
  return { warn: false, projected, reason };
}

/**
 * Premier filtre, sans aucune donnée du store : la glycémie mérite-t-elle
 * qu'on aille lire la sauvegarde ? Évite de charger le store toutes les
 * 5 minutes pour rien.
 */
export function mayWarnHighSoon(input: {
  value: number;
  trend: string | undefined;
  readingAgeMin: number;
  thresholdHigh: number;
}): boolean {
  const { value, trend, readingAgeMin, thresholdHigh } = input;
  if (!Number.isFinite(value) || !Number.isFinite(readingAgeMin)) return false;
  if (readingAgeMin > MAX_READING_AGE_MIN || readingAgeMin < 0) return false;
  if (value > HYPER_ALERT_THRESHOLD) return false;
  const velocity = trend ? RISING_VELOCITY[trend] : undefined;
  if (velocity !== undefined) return value + velocity * HIGH_SOON_HORIZON_MIN > thresholdHigh;
  return trend === "Flat" && value > thresholdHigh;
}

export function assessHighSoon(input: HighSoonInput): HighSoonResult {
  const { value, trend, readingAgeMin, target, thresholdHigh, isf } = input;
  if (!mayWarnHighSoon({ value, trend, readingAgeMin, thresholdHigh })) {
    return silent("not_rising_or_in_range");
  }
  if (!(isf > 0) || !Number.isFinite(target)) return silent("bad_config");

  const velocity = trend ? RISING_VELOCITY[trend] ?? 0 : 0;
  const rising = velocity > 0;
  const projected = Math.round(value + velocity * HIGH_SOON_HORIZON_MIN);
  const alreadyHigh = value > thresholdHigh;

  // 1. Fuseau inconnu ou nuit : on ne réveille pas pour une montée.
  const hour = input.localHour;
  if (hour === undefined || !Number.isFinite(hour)) return silent("no_local_time", projected);
  if (hour >= QUIET_FROM_HOUR || hour < QUIET_UNTIL_HOUR) return silent("quiet_hours", projected);

  const title = rising
    ? alreadyHigh
      ? `Ça monte encore : ${value} mg/dL`
      : `Hyper en approche : ${value} mg/dL et ça monte`
    : `Glycémie haute : ${value} mg/dL`;
  const pace = rising
    ? alreadyHigh
      ? `À ce rythme tu es vers ${projected} dans une vingtaine de minutes.`
      : `À ce rythme tu dépasses ${thresholdHigh} dans une vingtaine de minutes.`
    : `Tu es au-dessus de ${thresholdHigh} et ça ne redescend pas.`;
  const recheck = `Revérifie dans ${RECHECK_MIN} min.`;

  const recheckResult = (
    why: Extract<HighSoonAdvice, { kind: "recheck" }>["why"],
    body: string,
  ): HighSoonResult => ({
    warn: true,
    projected,
    advice: { kind: "recheck", why },
    title,
    body,
  });

  // 2. Montée expliquée : ajouter de l'insuline serait une erreur. On ne
  //    sonne que si elle file vers le seuil d'hyper franche.
  const strong = projected > HYPER_ALERT_THRESHOLD;
  const sinceLow = input.minutesSinceLow;
  if (sinceLow !== null && sinceLow !== undefined && sinceLow >= 0 && sinceLow <= POST_LOW_WINDOW_MIN) {
    if (!strong) return silent("post_low_rebound", projected);
    return recheckResult(
      "post-low",
      `Rebond après ton hypo. Ne corrige pas tout de suite : tu risques de redescendre aussi vite. ${recheck}`,
    );
  }
  const iob = input.iobUnits;
  if (iob !== undefined && iob > CORRECTION_MAX_IOB_U) {
    if (!strong) return silent("insulin_active", projected);
    return recheckResult(
      "insulin-active",
      `Tu as encore ${fr(iob)} U de rapide actives : n'ajoute rien maintenant. ${recheck}`,
    );
  }
  const split = input.pendingSplit;
  if (split && split.units > 0 && split.minutesUntil <= SPLIT_COVER_WINDOW_MIN) {
    if (!strong) return silent("split_pending", projected);
    const when =
      split.minutesUntil <= 0
        ? "est à faire maintenant"
        : `est prévue dans ${Math.round(split.minutesUntil)} min`;
    return recheckResult(
      "split-pending",
      `Ta 2e injection (${fr(split.units)} U) ${when} : n'ajoute rien d'autre. ${recheck}`,
    );
  }
  if (input.sportSoon) {
    if (!strong) return silent("sport_soon", projected);
    return recheckResult(
      "sport",
      `Séance de sport en cours ou prévue : ne corrige pas maintenant, l'effort fera baisser. ${recheck}`,
    );
  }

  // 3. Le serveur ne connaît pas les injections : pas de dose à l'aveugle.
  if (iob === undefined) {
    return recheckResult(
      "insulin-unknown",
      `${pace} Je ne connais pas tes dernières injections : ouvre l'app avant de corriger. ${recheck}`,
    );
  }

  // 4. Le soir, la correction se décide dans le plan de nuit (elle doit
  //    tenir jusqu'au réveil) — même règle que la carte de l'app.
  if (hour >= EVENING_FROM_HOUR) {
    return recheckResult(
      "evening",
      `${pace} Le soir, passe par le plan de nuit dans l'app avant de corriger. ${recheck}`,
    );
  }

  // 5. Dose : exactement celle de la carte « Correction suggérée ».
  const correction = computeHyperCorrection({
    glucose: value,
    target,
    thresholdHigh,
    isf,
    iobUnits: iob,
    trendArrow: trend ? TREND_TO_ARROW[trend] : undefined,
    exerciseReductionPct: input.exerciseReductionPct,
  });

  if (correction?.kind === "dose") {
    const insulin =
      correction.iobDeducted > 0.05
        ? `Il reste ${fr(correction.iobDeducted)} U actives, déjà déduites`
        : "Aucune rapide active d'après l'app";
    return {
      warn: true,
      projected,
      advice: {
        kind: "dose",
        units: correction.units,
        landing: correction.landing,
        iobDeducted: correction.iobDeducted,
      },
      title,
      body:
        `${insulin} : fais ${correction.units} U de correction maintenant et note-la dans l'app. ` +
        `${recheck} Si tu viens d'injecter sans le noter, n'ajoute rien.`,
    };
  }

  // Haut et stable mais moins d'1 U à faire : rien d'utile à dire.
  if (!rising) return silent("flat_no_dose", projected);

  // Ça monte, mais 1 U ferait descendre trop bas depuis la valeur actuelle.
  return recheckResult(
    "too-early",
    `${pace} Trop tôt pour corriger : 1 U te ferait descendre de ${Math.round(isf)}. ` +
      `${recheck} Si tu as mangé sans injecter, passe par le calculateur.`,
  );
}
