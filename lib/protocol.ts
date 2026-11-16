/**
 * Mon protocole — la lente et les quatre ratios, validés par des preuves
 * comptées (nov. 2026).
 *
 * La question posée : « comment être sûr que ma lente est la bonne et que
 * chaque ratio est correct ? » La réponse des diabétologues tient en deux
 * tests, que l'app faisait déjà à moitié sans jamais les assembler :
 *
 *  1. LA LENTE se juge À JEUN d'insuline rapide et de glucides. Si la
 *     glycémie tient à ±30 mg/dL pendant plusieurs heures sans rien pour la
 *     pousser ni la tirer, la lente est juste. Si elle descend, elle est
 *     trop forte ; si elle monte, trop faible. (« Test de basale ».)
 *
 *  2. UN RATIO se juge sur un REPAS PROPRE : glucides connus, glycémie de
 *     départ correcte, pas d'insuline déjà active, pas de sport, pas de
 *     correction derrière. Si la glycémie revient près de son point de
 *     départ quand l'insuline a fini d'agir, sans hypo, le ratio est juste.
 *
 * Et un ORDRE : la lente d'abord. Un ratio réglé sur une lente fausse est
 * faux — il compense l'erreur du fond. C'est pourquoi changer la lente
 * remet les ratios en attente.
 *
 * Ce module ne propose aucune dose. Il dit, pour chacun des cinq réglages :
 * validé / à ajuster / en cours / en attente, avec le nombre de preuves, et
 * ce qu'il manque pour conclure. Les doses à changer restent calculées par
 * `basal-advisor.ts` et `dose-validation.ts`.
 *
 * « Sûr à 100 % » n'existe pas : une glycémie dépend aussi du sommeil, du
 * stress, d'un rhume. « Validé » veut dire ici : vérifié sur plusieurs jours
 * distincts, dans des conditions propres, sans une seule hypo. C'est le
 * niveau de preuve qu'un diabétologue demande avant de dire « on ne touche
 * plus ».
 *
 * Pur : aucun import serveur, aucun accès au store.
 */

import { localParts } from "./local-time";
import type { BasalAdvice, DayBlock } from "./basal-advisor";
import type { ExclusionReason, SlotAnalysis } from "./dose-validation";

// ───────────────────────────────────────────────────────────────────────
// Constantes
// ───────────────────────────────────────────────────────────────────────

/** Insuline rapide : délai après lequel elle n'agit plus (min). */
export const FASTING_AFTER_BOLUS_MIN = 240;
/** Glucides : délai après lequel ils sont digérés (min). */
export const FASTING_AFTER_CARBS_MIN = 180;
/** Durée minimale d'une fenêtre à jeun pour qu'elle prouve quelque chose (h). */
export const MIN_FASTING_HOURS = 3;
/** On ne juge pas au-delà : plus long, d'autres facteurs s'en mêlent (h). */
export const MAX_FASTING_HOURS = 8;
/** Variation tolérée sur une fenêtre à jeun pour dire « stable » (mg/dL). */
export const STABLE_DELTA = 30;
/** Glycémie de départ acceptable pour un test de lente (mg/dL). */
export const FASTING_START_MIN = 80;
export const FASTING_START_MAX = 220;
/** Fenêtres stables, sur autant de jours distincts, pour valider la lente. */
export const BASAL_WINDOWS_TO_VALIDATE = 3;
/**
 * Après un changement de lente, on attend avant de juger (h). 3 jours,
 * aligné sur `OBSERVATION_AFTER_CHANGE_H` de l'analyse de la lente.
 */
export const BASAL_SETTLE_HOURS = 72;
/**
 * Les périodes à jeun comptent comme preuves à partir de ce délai (h) : au
 * 3e jour la nouvelle dose agit déjà, la mesure est valable même si le
 * verdict attend la fin des 3 jours.
 */
export const BASAL_WINDOWS_FROM_HOURS = 48;

/** Repas propres nécessaires pour valider un ratio. */
export const MEALS_TO_VALIDATE = 5;
/** Écart moyen toléré entre l'atterrissage et le départ (mg/dL). */
export const LANDING_TOLERANCE = 40;

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;

// ───────────────────────────────────────────────────────────────────────
// Fenêtres à jeun (test de la lente)
// ───────────────────────────────────────────────────────────────────────

export interface ProtocolPoint {
  t: number;
  value: number;
}

export interface FastingWindow {
  startMs: number;
  endMs: number;
  hours: number;
  startGlucose: number;
  endGlucose: number;
  /** endGlucose − startGlucose (mg/dL). */
  delta: number;
  minValue: number;
  /** Moment de la journée du milieu de la fenêtre. */
  block: DayBlock;
  /** Jour local du début (`YYYY-MM-DD`). */
  day: string;
  verdict: "stable" | "falls" | "rises";
}

export interface FastingInput {
  points: ProtocolPoint[];
  /** Instants de toutes les injections de rapide (ms). */
  bolusesMs: number[];
  /** Instants de toutes les prises de glucides, repas compris (ms). */
  carbsMs: number[];
  fromMs: number;
  nowMs: number;
  timeZone?: string;
}

interface StoreInsulinLog {
  units: number;
  injectedAt: Date | string | number;
  carbsGrams?: number;
  carbsConfirmedGrams?: number;
}

interface StoreCarbEntry {
  eatenAt: string;
  insulinUnits?: number;
}

/**
 * Traduit les journaux du store en événements « insuline » et « glucides »
 * pour la recherche de fenêtres à jeun. Un repas compte dans les deux :
 * c'est une injection ET une prise de glucides.
 */
export function buildFastingEvents(
  insulinLogs: StoreInsulinLog[] | undefined,
  carbEntries: StoreCarbEntry[] | undefined,
): { bolusesMs: number[]; carbsMs: number[] } {
  const bolusesMs: number[] = [];
  const carbsMs: number[] = [];
  for (const log of insulinLogs ?? []) {
    const t = new Date(log.injectedAt).getTime();
    if (!Number.isFinite(t)) continue;
    if (log.units > 0) bolusesMs.push(t);
    if ((log.carbsConfirmedGrams ?? log.carbsGrams ?? 0) > 0) carbsMs.push(t);
  }
  for (const entry of carbEntries ?? []) {
    const t = new Date(entry.eatenAt).getTime();
    if (!Number.isFinite(t)) continue;
    carbsMs.push(t);
    if ((entry.insulinUnits ?? 0) > 0) bolusesMs.push(t);
  }
  return { bolusesMs, carbsMs };
}

function blockOf(hour: number): DayBlock {
  if (hour < 6) return "night";
  if (hour < 12) return "morning";
  if (hour < 18) return "afternoon";
  return "evening";
}

function lowerBound(points: ProtocolPoint[], target: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Trouve les périodes où plus rien n'agit que la lente : aucune insuline
 * rapide depuis 4 h, aucun glucide depuis 3 h, et rien de tout ça pendant.
 *
 * Elles existent sans rien faire de spécial — presque toutes les fins de
 * nuit en sont. Pour en obtenir en journée il faut retarder ou sauter un
 * repas : c'est le « test de basale » classique, et l'écran le propose.
 */
export function findFastingWindows(input: FastingInput): FastingWindow[] {
  const points = input.points
    .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.value))
    .sort((a, b) => a.t - b.t);
  if (points.length === 0) return [];

  // Chaque événement « salit » un intervalle : [instant, instant + délai].
  const dirty: [number, number][] = [
    ...input.bolusesMs.map((t): [number, number] => [t, t + FASTING_AFTER_BOLUS_MIN * MIN_MS]),
    ...input.carbsMs.map((t): [number, number] => [t, t + FASTING_AFTER_CARBS_MIN * MIN_MS]),
  ]
    .filter(([a]) => Number.isFinite(a))
    .sort((a, b) => a[0] - b[0]);

  // Fusion des intervalles salis.
  const merged: [number, number][] = [];
  for (const iv of dirty) {
    const last = merged[merged.length - 1];
    if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
    else merged.push([iv[0], iv[1]]);
  }

  // Les trous entre intervalles salis sont les fenêtres à jeun candidates.
  // Sans AUCUN événement noté, on ne conclut rien : « rien de noté » ne veut
  // pas dire « rien de pris » (cf. garde-fou identique dans basal-advisor).
  if (merged.length === 0) return [];
  const gaps: [number, number][] = [];
  for (let i = 0; i < merged.length; i++) {
    const start = merged[i][1];
    const end = i + 1 < merged.length ? merged[i + 1][0] : input.nowMs;
    gaps.push([start, end]);
  }

  const windows: FastingWindow[] = [];
  for (const [gapStart, gapEnd] of gaps) {
    const startMs = Math.max(gapStart, input.fromMs);
    const endMs = Math.min(gapEnd, input.nowMs, startMs + MAX_FASTING_HOURS * HOUR_MS);
    if (endMs - startMs < MIN_FASTING_HOURS * HOUR_MS) continue;

    const a = lowerBound(points, startMs);
    const b = lowerBound(points, endMs + 1);
    const seg = points.slice(a, b);
    // Couverture capteur : au moins 60 % des points attendus (un par 15 min).
    const expected = (endMs - startMs) / (15 * MIN_MS);
    if (seg.length < 0.6 * expected) continue;
    const first = seg[0];
    const last = seg[seg.length - 1];
    // Le début et la fin doivent être réellement mesurés, pas extrapolés.
    if (first.t - startMs > 30 * MIN_MS || endMs - last.t > 30 * MIN_MS) continue;
    if (first.value < FASTING_START_MIN || first.value > FASTING_START_MAX) continue;

    const minValue = Math.min(...seg.map((p) => p.value));
    const delta = last.value - first.value;
    const mid = (startMs + endMs) / 2;
    const verdict: FastingWindow["verdict"] =
      minValue < 70 || delta <= -STABLE_DELTA ? "falls" : delta >= STABLE_DELTA ? "rises" : "stable";
    windows.push({
      startMs,
      endMs,
      hours: Math.round(((endMs - startMs) / HOUR_MS) * 10) / 10,
      startGlucose: first.value,
      endGlucose: last.value,
      delta,
      minValue,
      block: blockOf(localParts(mid, input.timeZone).hour),
      day: localParts(startMs, input.timeZone).day,
      verdict,
    });
  }
  return windows;
}

// ───────────────────────────────────────────────────────────────────────
// Étapes du protocole
// ───────────────────────────────────────────────────────────────────────

export type StepKey = "basal" | "morning" | "lunch" | "snack" | "dinner";

/**
 * - `validated` : vérifié, on n'y touche plus.
 * - `adjust`    : les preuves disent que le réglage est faux.
 * - `testing`   : pas encore assez de preuves, on compte.
 * - `observing` : réglage changé récemment, trop tôt pour juger.
 * - `waiting`   : bloqué par une étape précédente (la lente).
 */
export type StepStatus = "validated" | "adjust" | "testing" | "observing" | "waiting";

export interface ProtocolStep {
  key: StepKey;
  label: string;
  status: StepStatus;
  /** Une ligne, lisible seule. */
  headline: string;
  /** Les faits comptés. */
  evidence: string[];
  /** Ce qu'il faut faire pour avancer, ou `null` s'il n'y a rien à faire. */
  nextAction: string | null;
  /** Preuves réunies / preuves nécessaires. */
  progress: { have: number; need: number };
}

export interface Protocol {
  steps: ProtocolStep[];
  /** L'étape sur laquelle travailler maintenant, `null` si tout est validé. */
  focus: StepKey | null;
  validatedCount: number;
  summary: string;
}

const SLOT_LABELS: Record<Exclude<StepKey, "basal">, string> = {
  morning: "Ratio du matin",
  lunch: "Ratio du midi",
  snack: "Ratio du goûter",
  dinner: "Ratio du soir",
};

const BLOCK_LABELS: Record<DayBlock, string> = {
  night: "la nuit",
  morning: "le matin",
  afternoon: "l'après-midi",
  evening: "le soir",
};

const EXCLUSION_HINTS: Record<ExclusionReason, string> = {
  uncertain: "confirme les glucides quand l'app te le demande après le repas",
  "no-coverage": "garde le capteur connecté pendant les 4 h qui suivent",
  iob: "attends que l'insuline du repas précédent ait fini d'agir (moins de 1 U active)",
  correction: "pas de correction ni d'appoint dans les 4 h",
  sport: "pas de sport dans les 4 h avant ni après",
  "sport-carbs": "pas de séance déclarée autour du repas",
  "short-window": "laisse au moins 2 h avant le repas suivant",
  "low-at-meal": "commence au-dessus de 80 mg/dL",
};

function plural(n: number, one: string, many: string): string {
  return `${n} ${n > 1 ? many : one}`;
}

function signed(n: number): string {
  const r = Math.round(n);
  return r > 0 ? `+${r}` : String(r);
}

function distinctDays(windows: FastingWindow[]): number {
  return new Set(windows.map((w) => w.day)).size;
}

export interface BuildProtocolInput {
  basalDose: number;
  basalAdvice: BasalAdvice | null;
  /** Fenêtres à jeun DEPUIS le dernier changement de lente. */
  windows: FastingWindow[];
  slots: SlotAnalysis[];
  basalChangedAtMs?: number;
  nowMs: number;
  /** Où en est la glycémie depuis le changement (cf. `summarizeSinceChange`). */
  sinceChange?: SinceChange | null;
}

/** Temps passé haut et bas depuis le dernier changement de lente. */
export interface SinceChange {
  hours: number;
  pctAbove180: number;
  pctBelow70: number;
}

/**
 * Résume la courbe depuis le changement de lente. `null` s'il y a trop peu
 * de mesures pour qu'un pourcentage veuille dire quelque chose (< 6 h).
 */
export function summarizeSinceChange(
  points: { t: number; value: number }[],
  changedAtMs: number | undefined,
  nowMs: number,
): SinceChange | null {
  if (changedAtMs === undefined || !Number.isFinite(changedAtMs)) return null;
  const v = points.filter((p) => p.t >= changedAtMs && p.t <= nowMs).map((p) => p.value);
  if (v.length < 24) return null;
  const pct = (f: (x: number) => boolean) => Math.round((v.filter(f).length / v.length) * 100);
  return {
    hours: Math.round((nowMs - changedAtMs) / HOUR_MS),
    pctAbove180: pct((x) => x > 180),
    pctBelow70: pct((x) => x < 70),
  };
}

/**
 * Ce que l'app dit pendant les 3 jours d'observation. Avant le 16/11/2026
 * elle affichait « en attente » et rien d'autre : Ethan est resté seul
 * avec 42 % de son temps au-dessus de 180, sans savoir si ça venait de la
 * lente ou des repas, et il a remonté sa dose de 4 U au bout de 2 jours.
 */
function observingEvidence(input: BuildProtocolInput): string[] {
  const lines = [
    "Une lente met deux à trois jours à donner son plein effet. Ce qui est mesuré avant ne juge pas encore la nouvelle dose.",
  ];
  const sc = input.sinceChange;
  if (sc) {
    lines.push(
      `Depuis le changement (${sc.hours} h) : ${sc.pctAbove180} % du temps au-dessus de 180, ${sc.pctBelow70} % sous 70.`,
    );
  }
  const early = input.windows;
  if (early.length > 0) {
    const shown = early
      .slice(-3)
      .map((w) => `${w.startGlucose} → ${w.endGlucose} (${BLOCK_LABELS[w.block]})`)
      .join(", ");
    lines.push(`À jeun depuis le changement, sans repas ni rapide : ${shown}.`);
    const rises = early.filter((w) => w.verdict === "rises").length;
    const falls = early.filter((w) => w.verdict === "falls").length;
    if (rises > 0 && falls === 0) {
      lines.push(
        "À jeun ta glycémie monte : la nouvelle dose est peut-être trop basse. On le saura au bout des 3 jours.",
      );
    } else if (rises === 0 && (sc?.pctAbove180 ?? 0) >= 30) {
      // Le temps passé haut domine : c'est la question que le patient se
      // pose (« ma lente ne fait plus effet ? »), on y répond d'abord.
      lines.push(
        "Tu es souvent haut, mais à jeun ta glycémie ne monte pas : ça vient des repas ou des corrections, pas de la lente.",
      );
    } else if (falls > 0 && rises === 0 && (sc?.pctBelow70 ?? 0) >= 4) {
      lines.push(
        "À jeun ta glycémie descend encore. Si des hypos à jeun continuent, je proposerai la marche suivante sans attendre.",
      );
    }
  }
  return lines;
}
function buildBasalStep(input: BuildProtocolInput): ProtocolStep {
  const { windows, basalAdvice, basalChangedAtMs, nowMs, basalDose } = input;
  const label = `Lente · ${basalDose} U`;
  const settled =
    basalChangedAtMs === undefined || nowMs - basalChangedAtMs >= BASAL_SETTLE_HOURS * HOUR_MS;
  const usable = settled
    ? windows.filter(
        (w) =>
          basalChangedAtMs === undefined ||
          w.startMs >= basalChangedAtMs + BASAL_WINDOWS_FROM_HOURS * HOUR_MS,
      )
    : [];
  // L'analyse des hypos peut conclure pendant l'observation : des hypos à
  // jeun qui continuent appellent la marche suivante sans attendre.
  const adviceActionable =
    basalAdvice !== null &&
    (basalAdvice.status === "reduce" || basalAdvice.status === "increase");
  const stable = usable.filter((w) => w.verdict === "stable");
  const falls = usable.filter((w) => w.verdict === "falls");
  const rises = usable.filter((w) => w.verdict === "rises");
  const progress = {
    have: Math.min(BASAL_WINDOWS_TO_VALIDATE, distinctDays(stable)),
    need: BASAL_WINDOWS_TO_VALIDATE,
  };

  const evidence: string[] = [];
  if (usable.length > 0) {
    evidence.push(
      `${plural(usable.length, "période à jeun mesurée", "périodes à jeun mesurées")} (ni insuline rapide ni glucides) : ${stable.length} stable${stable.length > 1 ? "s" : ""}, ${falls.length} en baisse, ${rises.length} en hausse.`,
    );
    const last = usable[usable.length - 1];
    evidence.push(
      `La dernière : ${last.startGlucose} → ${last.endGlucose} mg/dL en ${String(last.hours).replace(".", ",")} h, ${BLOCK_LABELS[last.block]} (${signed(last.delta)}).`,
    );
  }

  if (!settled && !adviceActionable) {
    const hours = Math.max(1, Math.round((nowMs - (basalChangedAtMs as number)) / HOUR_MS));
    return {
      key: "basal",
      label,
      status: "observing",
      headline: `Changée il y a ${hours} h : je juge au bout de 3 jours`,
      evidence: observingEvidence(input),
      nextAction:
        "D'ici là, ne change ni la lente ni les ratios : deux réglages modifiés ensemble, on ne sait plus lequel a marché. Si tu es haut, corrige avec la dose que l'app propose, pas plus, et attends 2 h avant une autre correction.",
      progress: { have: 0, need: BASAL_WINDOWS_TO_VALIDATE },
    };
  }

  // L'analyse des hypos (basal-advisor) prime : elle voit ce que les
  // fenêtres à jeun ne voient pas (hypos à toute heure pendant les repas).
  if (basalAdvice && adviceActionable) {
    return {
      key: "basal",
      label,
      status: "adjust",
      headline: basalAdvice.headline,
      evidence: [...basalAdvice.reasons, ...evidence],
      nextAction: "Valide le changement dans le bilan automatique, puis laisse passer 3 jours.",
      progress,
    };
  }

  if (falls.length >= 2 && distinctDays(falls) >= 2 && falls.length > stable.length) {
    return {
      key: "basal",
      label,
      status: "adjust",
      headline: "Trop forte : ta glycémie descend à jeun",
      evidence,
      nextAction:
        "Baisse-la de 2 U au plus dans Réglages, puis laisse passer 3 jours avant de rejuger.",
      progress,
    };
  }
  if (rises.length >= 2 && distinctDays(rises) >= 2 && rises.length > stable.length && falls.length === 0) {
    return {
      key: "basal",
      label,
      status: "adjust",
      headline: "Trop faible : ta glycémie monte à jeun",
      evidence,
      nextAction: "Monte-la de 1 U dans Réglages, puis laisse passer 3 jours avant de rejuger.",
      progress,
    };
  }

  const stableShare = usable.length > 0 ? stable.length / usable.length : 0;
  if (distinctDays(stable) >= BASAL_WINDOWS_TO_VALIDATE && falls.length === 0 && stableShare >= 0.75) {
    const blocks = new Set(stable.map((w) => w.block));
    const dayTested = blocks.has("morning") || blocks.has("afternoon") || blocks.has("evening");
    return {
      key: "basal",
      label,
      status: "validated",
      headline: dayTested
        ? "Validée : stable à jeun, de jour comme de nuit"
        : "Validée la nuit : stable à jeun",
      evidence,
      nextAction: dayTested
        ? null
        : "Pour la confirmer en journée : un jour calme, retarde un repas de 4 h sans rien manger ni injecter. L'app mesure toute seule.",
      progress,
    };
  }

  const missing = BASAL_WINDOWS_TO_VALIDATE - distinctDays(stable);
  return {
    key: "basal",
    label,
    status: "testing",
    headline:
      usable.length === 0
        ? "Pas encore de période à jeun mesurée"
        : `Il manque ${plural(missing, "période stable", "périodes stables")} pour conclure`,
    evidence:
      evidence.length > 0
        ? evidence
        : [
            "Une période à jeun = au moins 3 h sans insuline rapide depuis 4 h et sans glucides depuis 3 h. La fin de nuit en est une quand le dîner est pris tôt et qu'il n'y a ni correction ni resucrage.",
          ],
    nextAction:
      "Le plus simple : dîne tôt, sans correction ni collation après, et laisse la nuit se faire. Trois nuits comme ça suffisent.",
    progress,
  };
}

function topExclusionHints(slot: SlotAnalysis, max = 2): string[] {
  return (Object.entries(slot.excluded) as [ExclusionReason, number][])
    .filter(([, n]) => (n ?? 0) > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([reason, n]) => `${plural(n, "repas écarté", "repas écartés")} — ${EXCLUSION_HINTS[reason]}`);
}

function buildSlotStep(
  slot: SlotAnalysis,
  basalBlocks: boolean,
): ProtocolStep {
  const key = slot.mealType as Exclude<StepKey, "basal">;
  const label = SLOT_LABELS[key] ?? slot.mealType;
  const progress = {
    have: Math.min(MEALS_TO_VALIDATE, slot.eligibleCount),
    need: MEALS_TO_VALIDATE,
  };
  const evidence: string[] = [];
  if (slot.eligibleCount > 0) {
    evidence.push(
      `${plural(slot.eligibleCount, "repas propre", "repas propres")} sur ${slot.windowDays} jours : ${plural(slot.hypoCount, "suivi d'une hypo", "suivis d'une hypo")}` +
        (slot.avgLandingDelta !== null
          ? `, atterrissage moyen ${signed(slot.avgLandingDelta)} mg/dL par rapport au départ.`
          : "."),
    );
  }
  const hints = topExclusionHints(slot);

  if (basalBlocks) {
    return {
      key,
      label,
      status: "waiting",
      headline: "En attente : la lente d'abord",
      evidence: [
        "Un ratio réglé sur une lente fausse compense l'erreur du fond. On le juge une fois la lente stabilisée.",
        ...evidence,
      ],
      nextAction:
        "Garde ce ratio pour l'instant et note tes repas comme d'habitude : ils compteront dès que la lente sera jugée.",
      progress,
    };
  }

  if (slot.verdict === "over-bolus") {
    return {
      key,
      label,
      status: "adjust",
      headline: "Trop d'insuline : des hypos après ce repas",
      evidence,
      nextAction: "Valide la baisse proposée dans Historique → Validation des doses.",
      progress,
    };
  }
  if (slot.verdict === "under-bolus") {
    return {
      key,
      label,
      status: "adjust",
      headline: "Pas assez d'insuline : tu atterris haut, sans hypo",
      evidence,
      nextAction: "Valide la hausse proposée dans Historique → Validation des doses.",
      progress,
    };
  }

  if (slot.verdict === "ok") {
    const landingOk =
      slot.avgLandingDelta === null || Math.abs(slot.avgLandingDelta) <= LANDING_TOLERANCE;
    if (slot.hypoCount === 0 && slot.excludedWithHypo === 0 && landingOk) {
      return {
        key,
        label,
        status: "validated",
        headline: "Validé : tu reviens à ton point de départ, sans hypo",
        evidence,
        nextAction: null,
        progress,
      };
    }
    const why =
      slot.hypoCount > 0
        ? `${plural(slot.hypoCount, "hypo", "hypos")} sur ${slot.eligibleCount} repas : pas assez pour baisser, trop pour valider.`
        : slot.excludedWithHypo > 0
          ? `${plural(slot.excludedWithHypo, "repas écarté montrait", "repas écartés montraient")} une hypo : je ne valide pas tant que ça dure.`
          : `Atterrissage moyen ${signed(slot.avgLandingDelta ?? 0)} mg/dL : hors de la marge de ±${LANDING_TOLERANCE}.`;
    return {
      key,
      label,
      status: "testing",
      headline: "Presque : encore quelques repas pour trancher",
      evidence: [...evidence, why],
      nextAction: "Continue comme ça : les prochains repas propres diront si c'est le ratio ou le hasard.",
      progress,
    };
  }

  const missing = MEALS_TO_VALIDATE - slot.eligibleCount;
  return {
    key,
    label,
    status: "testing",
    headline: `Il manque ${plural(missing, "repas propre", "repas propres")}`,
    evidence: [...evidence, ...hints],
    nextAction:
      "Un repas propre : glucides connus, départ au-dessus de 80, moins de 1 U encore active, ni sport ni correction dans les 4 h. Le calculateur te dit avant d'injecter si le repas comptera.",
    progress,
  };
}

export function buildProtocol(input: BuildProtocolInput): Protocol {
  const basal = buildBasalStep(input);
  // Tant que la lente est à corriger ou vient de changer, les ratios attendent.
  const basalBlocks = basal.status === "adjust" || basal.status === "observing";
  const order: Exclude<StepKey, "basal">[] = ["morning", "lunch", "snack", "dinner"];
  const slotSteps = order
    .map((k) => input.slots.find((s) => s.mealType === k))
    .filter((s): s is SlotAnalysis => Boolean(s))
    .map((s) => buildSlotStep(s, basalBlocks));

  const steps = [basal, ...slotSteps];
  const validatedCount = steps.filter((s) => s.status === "validated").length;

  // L'étape à travailler : la lente tant qu'elle n'est pas validée, puis le
  // premier ratio à corriger, puis le premier encore en cours.
  const focus: StepKey | null =
    basal.status !== "validated"
      ? "basal"
      : (slotSteps.find((s) => s.status === "adjust") ??
          slotSteps.find((s) => s.status === "testing"))?.key ?? null;

  let summary: string;
  if (validatedCount === steps.length) {
    summary = "Tes cinq réglages sont validés. On n'y touche plus tant que rien ne change.";
  } else if (basal.status === "observing") {
    summary = "Lente changée récemment : tout le reste attend qu'elle se stabilise.";
  } else if (basal.status === "adjust") {
    summary = "La lente d'abord : tant qu'elle est fausse, aucun ratio ne peut être jugé.";
  } else if (basal.status === "testing") {
    summary = `${validatedCount} réglage${validatedCount > 1 ? "s" : ""} validé${validatedCount > 1 ? "s" : ""} sur ${steps.length}. Priorité : confirmer la lente.`;
  } else {
    summary = `${validatedCount} réglage${validatedCount > 1 ? "s" : ""} validé${validatedCount > 1 ? "s" : ""} sur ${steps.length}.`;
  }

  return { steps, focus, validatedCount, summary };
}

// ───────────────────────────────────────────────────────────────────────
// « Ce repas comptera-t-il ? » — au moment du bolus
// ───────────────────────────────────────────────────────────────────────

export interface MealTestInput {
  /** Créneau choisi dans le calculateur. */
  mealType: string;
  carbsGrams: number;
  /** Glycémie FRAÎCHE du capteur, `undefined` s'il est muet. */
  liveGlucose: number | undefined;
  /** Insuline rapide encore active (U). */
  iobUnits: number;
  /** « Je ne suis pas sûr de la quantité ». */
  carbsUncertain: boolean;
  /** Une séance est prévue ou vient d'avoir lieu (réduction sport active). */
  sportAround: boolean;
}

export interface MealTestAssessment {
  /** Le repas servira à juger le ratio — si la suite se passe proprement. */
  counts: boolean;
  /** Pourquoi il ne comptera pas (vide si `counts`). */
  blockers: string[];
  /** Ce qu'il reste à respecter après l'injection. */
  afterwards: string;
}

/**
 * Dit AVANT d'injecter si ce repas pourra servir à valider le ratio.
 *
 * C'est le point faible signalé en octobre 2026 : 4 repas analysables pour
 * 7 écartés, chaque exclusion justifiée, l'ensemble affamant l'analyse — et
 * on ne l'apprenait qu'après coup, dans l'historique. Reprend exactement
 * les critères de `selectEligibleMeals` qui sont connaissables à l'avance.
 */
export function assessMealTest(input: MealTestInput): MealTestAssessment | null {
  if (!["morning", "lunch", "snack", "dinner"].includes(input.mealType)) return null;
  if (!(input.carbsGrams > 0)) return null;

  const blockers: string[] = [];
  if (input.carbsUncertain) blockers.push("quantité de glucides incertaine");
  if (input.liveGlucose === undefined) blockers.push("pas de mesure du capteur au départ");
  else if (input.liveGlucose < 80) blockers.push(`départ à ${input.liveGlucose} mg/dL (il faut 80 ou plus)`);
  if (input.iobUnits > 1) {
    blockers.push(`${input.iobUnits.toFixed(1).replace(".", ",")} U encore actives (il en faut moins de 1)`);
  }
  if (input.sportAround) blockers.push("sport autour du repas");

  return {
    counts: blockers.length === 0,
    blockers,
    afterwards:
      "Pour qu'il compte jusqu'au bout : confirme les glucides quand l'app te le demande, pas de correction ni de sport dans les 4 h.",
  };
}
