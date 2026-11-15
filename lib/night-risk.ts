/**
 * Risque d'hypo nocturne lu sur les nuits passées (nov. 2026).
 *
 * Pourquoi ce module existe : la prévision « glycémie au réveil » a été
 * mesurée sur 54 nuits réelles. Elle se trompe de 69 mg/dL en moyenne et ne
 * tombe à ±30 qu'une nuit sur quatre — moins bien que la règle naïve
 * « réveil = coucher ». Ce n'est pas un réglage à retoucher : entre le
 * coucher et le réveil, la glycémie d'Ethan varie réellement de ±70 mg/dL
 * (écart-type mesuré). Aucun modèle ne donnera un chiffre fiable.
 *
 * En revanche, la même archive répond très bien à une question plus utile :
 * « quand je me couche à cette glycémie-là, est-ce que je fais une hypo ? »
 * Sur 55 nuits : 83 % d'hypos en partant sous 80, 59 % entre 80 et 100,
 * 0 sur 11 au-dessus de 150.
 *
 * Ce module ne modélise donc RIEN. Il compte : parmi les nuits passées qui
 * commençaient, à la même heure, dans la même tranche de glycémie, combien
 * ont fini sous 70. C'est vérifiable à la main, et ça s'améliore tout seul
 * à chaque nuit.
 *
 * Même règle que le reste de l'app : changer la lente change le régime.
 * Dès qu'il y a assez de nuits sous la lente actuelle, seules celles-là
 * comptent ; d'ici là, on montre les nuits d'avant en le disant.
 *
 * Pur : aucun import serveur.
 */

export interface RiskPoint {
  t: number;
  value: number;
}

export interface NightRiskInput {
  points: RiskPoint[];
  /** Glycémie au moment où l'on regarde (mg/dL). */
  currentGlucose: number;
  nowMs: number;
  /** Dernier changement de lente (ms). */
  basalChangedAtMs?: number;
  /** Durée de nuit observée après l'instant de référence (h). */
  nightHours?: number;
}

export interface NightBucket {
  /** Borne basse incluse (mg/dL). */
  from: number;
  /** Borne haute exclue (mg/dL), `Infinity` pour la dernière. */
  to: number;
  label: string;
  nights: number;
  hypoNights: number;
}

export type NightRiskLevel = "high" | "moderate" | "low" | "unknown";

export interface NightRisk {
  level: NightRiskLevel;
  /** Tranche de la glycémie actuelle. */
  bucket: NightBucket;
  /** Toutes les tranches, pour l'affichage détaillé. */
  buckets: NightBucket[];
  /** Nuits retenues au total. */
  totalNights: number;
  /** Sur quelles nuits porte le comptage. */
  basis: "current-basal" | "previous-basal" | "all";
  /**
   * Plus petite glycémie de coucher à partir de laquelle les nuits passées
   * ont été presque toutes sans hypo (≤ 1 sur 5), `null` si aucune tranche
   * ne le montre encore.
   */
  safeFrom: number | null;
  safeNights: number;
  safeHypoNights: number;
  /**
   * Se coucher au-dessus de `safeFrom` a NETTEMENT mieux marché que la
   * tranche actuelle (au moins 20 points de moins d'hypos). Sans cet écart,
   * conseiller une collation ne reposerait sur rien.
   */
  clearlySaferAbove: boolean;
  headline: string;
  detail: string;
}

/** Tranches de glycémie au coucher (mg/dL). */
export const NIGHT_BUCKET_EDGES = [80, 100, 120, 150] as const;
/** Nuits minimales dans une tranche pour en tirer un niveau de risque. */
export const MIN_BUCKET_NIGHTS = 4;
/** Nuits sous la lente actuelle à partir desquelles on n'utilise qu'elles. */
export const MIN_NIGHTS_CURRENT_BASAL = 7;
/** Profondeur maximale de l'historique (jours). */
export const MAX_LOOKBACK_DAYS = 60;
/** Tolérance pour retrouver la glycémie d'une nuit passée à la même heure (min). */
const MATCH_TOLERANCE_MIN = 20;
/** Part minimale des points attendus pendant la nuit pour la retenir. */
const MIN_NIGHT_COVERAGE = 0.6;

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function bucketLabel(from: number, to: number): string {
  if (from === 0) return `sous ${to}`;
  if (!Number.isFinite(to)) return `à ${from} et plus`;
  return `entre ${from} et ${to}`;
}

function makeBuckets(): NightBucket[] {
  const edges = [0, ...NIGHT_BUCKET_EDGES, Infinity];
  const out: NightBucket[] = [];
  for (let i = 0; i < edges.length - 1; i++) {
    out.push({
      from: edges[i],
      to: edges[i + 1],
      label: bucketLabel(edges[i], edges[i + 1]),
      nights: 0,
      hypoNights: 0,
    });
  }
  return out;
}

/** Index du premier point dont `t` ≥ `target` (les points sont triés). */
function lowerBound(points: RiskPoint[], target: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function nearestValue(points: RiskPoint[], target: number): number | null {
  const i = lowerBound(points, target);
  let best: RiskPoint | null = null;
  for (const j of [i - 1, i]) {
    if (j < 0 || j >= points.length) continue;
    if (!best || Math.abs(points[j].t - target) < Math.abs(best.t - target)) best = points[j];
  }
  return best && Math.abs(best.t - target) <= MATCH_TOLERANCE_MIN * MIN_MS ? best.value : null;
}

/**
 * Une nuit a-t-elle eu une hypo ? Même critère que l'analyse de la lente :
 * deux points sous 70 qui se suivent, ou un point franchement bas (< 60).
 * Un point isolé à 68 peut être un appui sur le capteur en dormant.
 */
function nightHadHypo(values: number[]): boolean {
  for (let i = 0; i < values.length; i++) {
    if (values[i] < 60) return true;
    if (values[i] < 70 && i + 1 < values.length && values[i + 1] < 70) return true;
  }
  return false;
}

interface PastNight {
  startMs: number;
  startGlucose: number;
  hypo: boolean;
}

function collectNights(input: NightRiskInput, points: RiskPoint[]): PastNight[] {
  const nightHours = input.nightHours ?? 8;
  const expected = (nightHours * 60) / 15;
  const nights: PastNight[] = [];
  for (let k = 1; k <= MAX_LOOKBACK_DAYS; k++) {
    // Même heure d'horloge, k jours plus tôt.
    const startMs = input.nowMs - k * DAY_MS;
    const endMs = startMs + nightHours * HOUR_MS;
    if (endMs > input.nowMs) continue;
    const startGlucose = nearestValue(points, startMs);
    if (startGlucose === null) continue;
    const a = lowerBound(points, startMs);
    const b = lowerBound(points, endMs);
    const values = points.slice(a, b).map((p) => p.value);
    if (values.length < MIN_NIGHT_COVERAGE * expected) continue;
    nights.push({ startMs, startGlucose, hypo: nightHadHypo(values) });
  }
  return nights;
}

function fill(nights: PastNight[]): NightBucket[] {
  const buckets = makeBuckets();
  for (const n of nights) {
    const b = buckets.find((x) => n.startGlucose >= x.from && n.startGlucose < x.to);
    if (!b) continue;
    b.nights++;
    if (n.hypo) b.hypoNights++;
  }
  return buckets;
}

export function assessNightRisk(input: NightRiskInput): NightRisk | null {
  if (!Number.isFinite(input.currentGlucose)) return null;
  const points = input.points
    .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.value) && p.t <= input.nowMs)
    .sort((a, b) => a.t - b.t);
  if (points.length === 0) return null;

  const all = collectNights(input, points);
  if (all.length === 0) return null;

  // 24 h de marge après un changement : la nuit du changement est encore
  // à cheval sur les deux doses.
  const changed = input.basalChangedAtMs;
  const current =
    changed !== undefined && Number.isFinite(changed)
      ? all.filter((n) => n.startMs >= changed + DAY_MS)
      : [];
  let nights = all;
  let basis: NightRisk["basis"] = "all";
  if (changed !== undefined && Number.isFinite(changed)) {
    if (current.length >= MIN_NIGHTS_CURRENT_BASAL) {
      nights = current;
      basis = "current-basal";
    } else {
      nights = all.filter((n) => n.startMs < changed);
      basis = "previous-basal";
      if (nights.length === 0) {
        nights = all;
        basis = "all";
      }
    }
  }

  const buckets = fill(nights);
  const bucket = buckets.find(
    (b) => input.currentGlucose >= b.from && input.currentGlucose < b.to,
  )!;

  // Seuil « sûr » : la plus basse borne au-dessus de laquelle au plus une
  // nuit sur cinq a fini en hypo, avec au moins 5 nuits pour le dire.
  let safeFrom: number | null = null;
  let safeNights = 0;
  let safeHypoNights = 0;
  for (const edge of [100, 120, 150]) {
    const above = nights.filter((n) => n.startGlucose >= edge);
    const hypos = above.filter((n) => n.hypo).length;
    if (above.length >= 5 && hypos / above.length <= 0.2) {
      safeFrom = edge;
      safeNights = above.length;
      safeHypoNights = hypos;
      break;
    }
  }

  const rate = bucket.nights > 0 ? bucket.hypoNights / bucket.nights : 0;
  const level: NightRiskLevel =
    bucket.nights < MIN_BUCKET_NIGHTS
      ? "unknown"
      : rate >= 0.5
        ? "high"
        : rate >= 0.25
          ? "moderate"
          : "low";

  const basisNote =
    basis === "previous-basal"
      ? " (nuits d'avant ton dernier changement de lente : le risque devrait avoir baissé, je recompte au fil des nuits)"
      : "";

  let headline: string;
  if (level === "unknown") {
    headline = "Pas encore assez de nuits comparables";
  } else if (level === "high") {
    headline = `Risque élevé d'hypo cette nuit`;
  } else if (level === "moderate") {
    headline = `Risque modéré d'hypo cette nuit`;
  } else {
    headline = `Risque faible d'hypo cette nuit`;
  }

  const counted =
    bucket.nights === 0
      ? `Aucune nuit passée ne commençait ${bucket.label} à cette heure-ci.`
      : `Tes nuits commencées ${bucket.label} à cette heure-ci : ${bucket.hypoNights} hypo${bucket.hypoNights > 1 ? "s" : ""} sur ${bucket.nights}${basisNote}.`;
  const safe =
    safeFrom !== null && input.currentGlucose < safeFrom
      ? ` À ${safeFrom} et plus au coucher : ${safeHypoNights} sur ${safeNights}.`
      : "";

  const safeRate = safeNights > 0 ? safeHypoNights / safeNights : 0;
  const clearlySaferAbove =
    safeFrom !== null &&
    input.currentGlucose < safeFrom &&
    bucket.nights >= MIN_BUCKET_NIGHTS &&
    rate - safeRate >= 0.2;

  return {
    level,
    bucket,
    buckets,
    totalNights: nights.length,
    basis,
    safeFrom,
    safeNights,
    safeHypoNights,
    clearlySaferAbove,
    headline,
    detail: counted + safe,
  };
}

// ───────────────────────────────────────────────────────────────────────
// Précision mesurée de la prévision de réveil
// ───────────────────────────────────────────────────────────────────────

export interface ResolvedPrediction {
  createdAt: string;
  predictedWakeupGlucose: number;
  actualWakeupGlucose?: number;
  errorMgDl?: number;
}

export interface PredictionAccuracy {
  nights: number;
  /** Erreur absolue moyenne (mg/dL). */
  meanAbsError: number;
  /** Part des nuits où la prévision est tombée à ±30 mg/dL (%). */
  within30Pct: number;
  /** Marge qui a contenu l'erreur 8 nuits sur 10 (mg/dL). */
  band80: number;
}

/** En dessous, on n'affiche aucune marge : trop peu de nuits pour la mesurer. */
export const MIN_NIGHTS_FOR_ACCURACY = 5;

/**
 * Précision réelle de la prévision de réveil, mesurée sur les dernières
 * nuits résolues. Sert à afficher une FOURCHETTE honnête au lieu d'un
 * chiffre seul : « 120 » ne dit pas que l'erreur habituelle est de ±90.
 */
export function measurePredictionAccuracy(
  logs: ResolvedPrediction[],
  limit: number = 20,
): PredictionAccuracy | null {
  const resolved = logs
    .filter((l) => typeof l.errorMgDl === "number" && Number.isFinite(l.errorMgDl))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, limit);
  if (resolved.length < MIN_NIGHTS_FOR_ACCURACY) return null;
  const abs = resolved.map((l) => Math.abs(l.errorMgDl as number)).sort((a, b) => a - b);
  const mean = abs.reduce((s, v) => s + v, 0) / abs.length;
  const idx = Math.min(abs.length - 1, Math.ceil(abs.length * 0.8) - 1);
  return {
    nights: abs.length,
    meanAbsError: Math.round(mean),
    within30Pct: Math.round((abs.filter((v) => v <= 30).length / abs.length) * 100),
    band80: Math.round(abs[idx] / 5) * 5,
  };
}
