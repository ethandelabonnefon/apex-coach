import { test } from "node:test";
import assert from "node:assert/strict";
import { assessNightRisk, measurePredictionAccuracy, type RiskPoint } from "./night-risk";

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** 23 h, heure locale, un jour quelconque. */
const NOW = new Date(2026, 10, 14, 23, 0, 0, 0).getTime();

/**
 * Construit `days` nuits passées. `startOf(k)` donne la glycémie de départ
 * de la nuit d'il y a k jours, `hypoOf(k)` dit si elle finit en hypo.
 */
function history(
  days: number,
  startOf: (k: number) => number,
  hypoOf: (k: number) => boolean,
): RiskPoint[] {
  const pts: RiskPoint[] = [];
  for (let k = 1; k <= days; k++) {
    const start = NOW - k * DAY;
    const g = startOf(k);
    for (let m = 0; m <= 8 * 60; m += 15) {
      const inHypo = hypoOf(k) && m >= 180 && m < 240;
      pts.push({ t: start + m * MIN, value: inHypo ? 62 : g });
    }
  }
  return pts;
}

test("nuits commencées bas → risque élevé, compté sur les nuits comparables", () => {
  // 10 nuits à 90 dont 7 en hypo ; 10 nuits à 160 sans hypo.
  const pts = history(
    20,
    (k) => (k <= 10 ? 90 : 160),
    (k) => k <= 7,
  );
  const r = assessNightRisk({ points: pts, currentGlucose: 88, nowMs: NOW });
  assert.ok(r);
  assert.equal(r.level, "high");
  assert.equal(r.bucket.nights, 10);
  assert.equal(r.bucket.hypoNights, 7);
  assert.equal(r.safeFrom, 100, "à 100 et plus : 0 hypo sur 10");
  assert.match(r.detail, /7 hypos sur 10/);
  assert.match(r.detail, /À 100 et plus/);
  assert.equal(r.clearlySaferAbove, true, "70 % contre 0 % : la collation se justifie");
});

test("écart trop faible entre la tranche et le seuil sûr → pas de conseil de collation", () => {
  // 2 hypos sur 8 à 90 (25 %) ; 2 sur 10 à 160 (20 %) : 5 points d'écart.
  const pts = history(
    18,
    (k) => (k <= 8 ? 90 : 160),
    (k) => k <= 2 || k === 9 || k === 10,
  );
  const r = assessNightRisk({ points: pts, currentGlucose: 92, nowMs: NOW });
  assert.equal(r?.level, "moderate");
  assert.equal(r?.clearlySaferAbove, false);
});

test("même historique, coucher à 165 → risque faible", () => {
  const pts = history(20, (k) => (k <= 10 ? 90 : 160), (k) => k <= 7);
  const r = assessNightRisk({ points: pts, currentGlucose: 165, nowMs: NOW });
  assert.equal(r?.level, "low");
  assert.equal(r?.bucket.hypoNights, 0);
});

test("trop peu de nuits dans la tranche → on ne prétend rien", () => {
  const pts = history(3, () => 110, () => true);
  const r = assessNightRisk({ points: pts, currentGlucose: 110, nowMs: NOW });
  assert.equal(r?.level, "unknown");
});

test("un point isolé à 68 ne fait pas une nuit d'hypo, un point à 55 si", () => {
  const base = history(6, () => 110, () => false);
  const withBlip = base.map((p, i) => (i === 10 ? { ...p, value: 68 } : p));
  assert.equal(assessNightRisk({ points: withBlip, currentGlucose: 110, nowMs: NOW })?.bucket.hypoNights, 0);
  const withDeep = base.map((p, i) => (i === 10 ? { ...p, value: 55 } : p));
  assert.equal(assessNightRisk({ points: withDeep, currentGlucose: 110, nowMs: NOW })?.bucket.hypoNights, 1);
});

test("lente changée il y a 3 jours : on compte les nuits d'AVANT, en le disant", () => {
  const pts = history(20, () => 90, (k) => k > 3);
  const r = assessNightRisk({
    points: pts,
    currentGlucose: 90,
    nowMs: NOW,
    basalChangedAtMs: NOW - 3 * DAY - HOUR,
  });
  assert.equal(r?.basis, "previous-basal");
  assert.match(r?.detail ?? "", /avant ton dernier changement de lente/);
});

test("8 nuits sous la nouvelle lente : seules celles-là comptent", () => {
  // Avant (k > 9) : hypo chaque nuit. Depuis (k ≤ 8) : aucune.
  const pts = history(30, () => 90, (k) => k > 9);
  const r = assessNightRisk({
    points: pts,
    currentGlucose: 90,
    nowMs: NOW,
    basalChangedAtMs: NOW - 10 * DAY,
  });
  assert.equal(r?.basis, "current-basal");
  assert.equal(r?.bucket.hypoNights, 0);
  assert.equal(r?.level, "low");
});

test("une nuit sans capteur n'est pas comptée comme une nuit sans hypo", () => {
  // La nuit d'il y a 5 jours n'a qu'une heure de mesures sur huit.
  const start5 = NOW - 5 * DAY;
  const pts = history(10, () => 90, () => false).filter(
    (p) => !(p.t >= start5 + 60 * MIN && p.t <= start5 + 8 * HOUR),
  );
  const r = assessNightRisk({ points: pts, currentGlucose: 90, nowMs: NOW });
  assert.equal(r?.totalNights, 9);
});

test("aucune archive → null", () => {
  assert.equal(assessNightRisk({ points: [], currentGlucose: 100, nowMs: NOW }), null);
});

test("précision mesurée : marge qui a contenu 8 nuits sur 10", () => {
  const errors = [10, -20, 30, -40, 50, -60, 70, -80, 90, -200];
  const logs = errors.map((e, i) => ({
    createdAt: new Date(NOW - i * DAY).toISOString(),
    predictedWakeupGlucose: 120,
    actualWakeupGlucose: 120 + e,
    errorMgDl: e,
  }));
  const acc = measurePredictionAccuracy(logs);
  assert.ok(acc);
  assert.equal(acc.nights, 10);
  assert.equal(acc.meanAbsError, 65);
  assert.equal(acc.within30Pct, 30);
  assert.equal(acc.band80, 80);
});

test("moins de 5 nuits résolues → pas de marge affichée", () => {
  const logs = [1, 2, 3, 4].map((i) => ({
    createdAt: new Date(NOW - i * DAY).toISOString(),
    predictedWakeupGlucose: 120,
    errorMgDl: 10,
  }));
  assert.equal(measurePredictionAccuracy(logs), null);
  assert.equal(
    measurePredictionAccuracy([{ createdAt: new Date(NOW).toISOString(), predictedWakeupGlucose: 120 }]),
    null,
  );
});
