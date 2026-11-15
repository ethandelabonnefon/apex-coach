import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assessMealTest,
  buildProtocol,
  findFastingWindows,
  type FastingWindow,
  type ProtocolPoint,
} from "./protocol";
import type { SlotAnalysis } from "./dose-validation";
import type { BasalAdvice } from "./basal-advisor";

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = new Date(2026, 10, 14, 12, 0, 0, 0).getTime();

function at(daysAgo: number, hour: number, minute = 0): number {
  const d = new Date(NOW);
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, minute, 0, 0);
  return d.getTime();
}

function curve(days: number, valueAt: (t: number) => number): ProtocolPoint[] {
  const out: ProtocolPoint[] = [];
  for (let t = NOW - days * DAY; t <= NOW; t += 15 * MIN) out.push({ t, value: valueAt(t) });
  return out;
}

/** Dîner à 19 h 30 chaque soir, petit-déjeuner à 8 h. */
function dinnerAndBreakfast(days: number): number[] {
  const out: number[] = [];
  for (let d = 0; d <= days; d++) {
    for (const [h, m] of [[19, 30], [8, 0]]) {
      const t = at(d, h, m);
      if (t <= NOW) out.push(t);
    }
  }
  return out;
}

// ─── Fenêtres à jeun ──────────────────────────────────────────────────

test("dîner à 19 h 30, rien ensuite → une fenêtre à jeun par nuit, de 23 h 30 à 7 h 30", () => {
  const meals = dinnerAndBreakfast(3);
  const w = findFastingWindows({
    points: curve(4, () => 120),
    bolusesMs: meals,
    carbsMs: meals,
    fromMs: NOW - 4 * DAY,
    nowMs: NOW,
  });
  const nights = w.filter((x) => x.block === "night");
  assert.ok(nights.length >= 3);
  for (const n of nights) {
    assert.equal(n.verdict, "stable");
    assert.equal(new Date(n.startMs).getHours(), 23);
    assert.ok(n.hours >= 3 && n.hours <= 8);
  }
});

test("un resucrage à 2 h coupe la nuit : ce qui reste est trop court ou repart après", () => {
  const meals = dinnerAndBreakfast(1);
  const w = findFastingWindows({
    points: curve(2, () => 120),
    bolusesMs: meals,
    carbsMs: [...meals, at(0, 2, 0)],
    fromMs: NOW - 2 * DAY,
    nowMs: NOW,
  });
  // Nuit dernière : 23 h 30 → 2 h = 2 h 30 (trop court), puis 5 h → 8 h = 3 h.
  const lastNight = w.filter((x) => x.startMs >= at(1, 23, 0));
  assert.ok(lastNight.every((x) => x.startMs >= at(0, 5, 0) || x.endMs <= at(0, 2, 0)));
});

test("la glycémie descend de 140 à 95 à jeun → fenêtre « en baisse »", () => {
  const meals = dinnerAndBreakfast(1);
  const w = findFastingWindows({
    points: curve(2, (t) => {
      const h = new Date(t).getHours() + new Date(t).getMinutes() / 60;
      if (h >= 23.5) return 140;
      if (h < 8) return 140 - ((h + 0.5) / 8) * 45;
      return 120;
    }),
    bolusesMs: meals,
    carbsMs: meals,
    fromMs: NOW - 2 * DAY,
    nowMs: NOW,
  });
  assert.ok(w.some((x) => x.verdict === "falls"));
});

test("une hypo pendant la fenêtre la classe « en baisse » même si elle remonte ensuite", () => {
  const meals = dinnerAndBreakfast(1);
  const w = findFastingWindows({
    points: curve(2, (t) => {
      const h = new Date(t).getHours();
      return h >= 3 && h < 4 ? 62 : 120;
    }),
    bolusesMs: meals,
    carbsMs: meals,
    fromMs: NOW - 2 * DAY,
    nowMs: NOW,
  });
  const night = w.find((x) => x.block === "night");
  assert.equal(night?.verdict, "falls");
  assert.equal(night?.minValue, 62);
});

test("aucune injection notée → aucune fenêtre (rien de noté ≠ rien de pris)", () => {
  const w = findFastingWindows({
    points: curve(3, () => 120),
    bolusesMs: [],
    carbsMs: [],
    fromMs: NOW - 3 * DAY,
    nowMs: NOW,
  });
  assert.equal(w.length, 0);
});

test("départ à 250 : pas un test valable", () => {
  const meals = dinnerAndBreakfast(1);
  const w = findFastingWindows({
    points: curve(2, () => 250),
    bolusesMs: meals,
    carbsMs: meals,
    fromMs: NOW - 2 * DAY,
    nowMs: NOW,
  });
  assert.equal(w.length, 0);
});

// ─── Protocole ────────────────────────────────────────────────────────

function win(daysAgo: number, verdict: FastingWindow["verdict"], block: FastingWindow["block"] = "night"): FastingWindow {
  const startMs = at(daysAgo, 0, 0);
  const delta = verdict === "stable" ? 5 : verdict === "falls" ? -45 : 45;
  return {
    startMs,
    endMs: startMs + 6 * HOUR,
    hours: 6,
    startGlucose: 120,
    endGlucose: 120 + delta,
    delta,
    minValue: verdict === "falls" ? 75 : 115,
    block,
    day: `2026-11-${String(14 - daysAgo).padStart(2, "0")}`,
    verdict,
  };
}

function slot(mealType: string, over: Partial<SlotAnalysis> = {}): SlotAnalysis {
  return {
    mealType,
    verdict: "insufficient-data",
    eligibleCount: 0,
    hypoCount: 0,
    hypoRate: 0,
    confidence: "provisoire",
    windowDays: 14,
    floorReason: "window",
    excluded: {},
    avgLandingDelta: null,
    highLandingCount: 0,
    excludedWithHypo: 0,
    avgWindowMin: null,
    proposedRatio: null,
    ...over,
  };
}

const ALL_SLOTS = ["morning", "lunch", "snack", "dinner"].map((m) => slot(m));
const base = { basalDose: 18, basalAdvice: null, nowMs: NOW };

test("lente changée il y a 10 h → observation, et les quatre ratios attendent", () => {
  const p = buildProtocol({ ...base, windows: [], slots: ALL_SLOTS, basalChangedAtMs: NOW - 10 * HOUR });
  assert.equal(p.steps[0].status, "observing");
  assert.ok(p.steps.slice(1).every((s) => s.status === "waiting"));
  assert.equal(p.focus, "basal");
});

test("trois nuits stables sur trois jours → lente validée (la nuit), avec le test de jour proposé", () => {
  const p = buildProtocol({
    ...base,
    windows: [win(1, "stable"), win(2, "stable"), win(3, "stable")],
    slots: ALL_SLOTS,
  });
  assert.equal(p.steps[0].status, "validated");
  assert.match(p.steps[0].headline, /la nuit/);
  assert.match(p.steps[0].nextAction ?? "", /retarde un repas/);
  assert.equal(p.focus, "morning", "la lente validée, on passe aux ratios");
});

test("validée de jour comme de nuit quand une fenêtre de journée est stable", () => {
  const p = buildProtocol({
    ...base,
    windows: [win(1, "stable"), win(2, "stable"), win(3, "stable", "afternoon")],
    slots: ALL_SLOTS,
  });
  assert.equal(p.steps[0].status, "validated");
  assert.equal(p.steps[0].nextAction, null);
});

test("deux stables seulement → en cours, il en manque une", () => {
  const p = buildProtocol({ ...base, windows: [win(1, "stable"), win(2, "stable")], slots: ALL_SLOTS });
  assert.equal(p.steps[0].status, "testing");
  assert.deepEqual(p.steps[0].progress, { have: 2, need: 3 });
});

test("trois stables MAIS une nuit en baisse → pas validée", () => {
  const p = buildProtocol({
    ...base,
    windows: [win(1, "stable"), win(2, "stable"), win(3, "stable"), win(4, "falls")],
    slots: ALL_SLOTS,
  });
  assert.notEqual(p.steps[0].status, "validated");
});

test("deux nuits en baisse, une stable → lente trop forte, les ratios attendent", () => {
  const p = buildProtocol({
    ...base,
    windows: [win(1, "falls"), win(2, "falls"), win(3, "stable")],
    slots: ALL_SLOTS,
  });
  assert.equal(p.steps[0].status, "adjust");
  assert.match(p.steps[0].headline, /Trop forte/);
  assert.ok(p.steps.slice(1).every((s) => s.status === "waiting"));
});

test("les fenêtres des 48 h suivant un changement de lente ne comptent pas", () => {
  // Changée il y a 84 h (le 11 à minuit) : on juge à partir du 13 à minuit.
  const changed = NOW - 84 * HOUR;
  const p = buildProtocol({
    ...base,
    windows: [win(1, "stable"), win(2, "stable"), win(3, "stable")],
    slots: ALL_SLOTS,
    basalChangedAtMs: changed,
  });
  // Seule la fenêtre d'il y a 1 jour (le 13 à minuit) démarre après changed + 48 h.
  assert.equal(p.steps[0].status, "testing");
  assert.equal(p.steps[0].progress.have, 1);
});

test("l'analyse des hypos prime : « baisse ta lente » → étape à ajuster", () => {
  const advice = {
    status: "reduce",
    currentDose: 22,
    proposedDose: 20,
    headline: "Baisse ta lente de 2 U (22 → 20 U)",
    reasons: ["5 hypos sur 3 jours."],
    followUp: null,
  } as unknown as BasalAdvice;
  const p = buildProtocol({
    ...base,
    basalAdvice: advice,
    windows: [win(1, "stable"), win(2, "stable"), win(3, "stable")],
    slots: ALL_SLOTS,
  });
  assert.equal(p.steps[0].status, "adjust");
  assert.match(p.steps[0].headline, /22 → 20/);
});

const VALID_BASAL = [win(1, "stable"), win(2, "stable"), win(3, "stable", "morning")];

test("ratio : 5 repas propres, 0 hypo, atterrissage +10 → validé", () => {
  const slots = [
    slot("morning", { verdict: "ok", eligibleCount: 5, avgLandingDelta: 10 }),
    ...ALL_SLOTS.slice(1),
  ];
  const p = buildProtocol({ ...base, windows: VALID_BASAL, slots });
  assert.equal(p.steps[1].status, "validated");
  assert.equal(p.focus, "lunch");
});

test("ratio « ok » mais 1 hypo sur 6 → pas validé, on continue de compter", () => {
  const slots = [
    slot("morning", { verdict: "ok", eligibleCount: 6, hypoCount: 1, avgLandingDelta: 5 }),
    ...ALL_SLOTS.slice(1),
  ];
  const p = buildProtocol({ ...base, windows: VALID_BASAL, slots });
  assert.equal(p.steps[1].status, "testing");
  assert.match(p.steps[1].evidence.join(" "), /1 hypo sur 6 repas/);
});

test("ratio « ok » mais un repas écarté montrait une hypo → pas validé", () => {
  const slots = [
    slot("morning", { verdict: "ok", eligibleCount: 5, avgLandingDelta: 0, excludedWithHypo: 1 }),
    ...ALL_SLOTS.slice(1),
  ];
  assert.equal(buildProtocol({ ...base, windows: VALID_BASAL, slots }).steps[1].status, "testing");
});

test("ratio sur-dosé → à ajuster, et il passe avant les ratios seulement « en cours »", () => {
  const slots = [
    ALL_SLOTS[0],
    slot("lunch", { verdict: "over-bolus", eligibleCount: 6, hypoCount: 3 }),
    ...ALL_SLOTS.slice(2),
  ];
  const p = buildProtocol({ ...base, windows: VALID_BASAL, slots });
  assert.equal(p.steps[2].status, "adjust");
  assert.equal(p.focus, "lunch");
});

test("données insuffisantes → dit combien il manque et pourquoi des repas sont écartés", () => {
  const slots = [
    slot("morning", { eligibleCount: 2, excluded: { iob: 3, uncertain: 1 } }),
    ...ALL_SLOTS.slice(1),
  ];
  const step = buildProtocol({ ...base, windows: VALID_BASAL, slots }).steps[1];
  assert.equal(step.status, "testing");
  assert.match(step.headline, /3 repas propres/);
  assert.match(step.evidence.join(" "), /3 repas écartés — attends que l'insuline/);
});

test("tout validé → plus rien à travailler", () => {
  const ok = (m: string) => slot(m, { verdict: "ok", eligibleCount: 5, avgLandingDelta: 0 });
  const p = buildProtocol({
    ...base,
    windows: VALID_BASAL,
    slots: ["morning", "lunch", "snack", "dinner"].map(ok),
  });
  assert.equal(p.validatedCount, 5);
  assert.equal(p.focus, null);
});

// ─── Ce repas comptera-t-il ? ─────────────────────────────────────────

const meal = { mealType: "lunch", carbsGrams: 60, liveGlucose: 110, iobUnits: 0.2, carbsUncertain: false, sportAround: false };

test("repas propre → comptera", () => {
  const r = assessMealTest(meal);
  assert.equal(r?.counts, true);
  assert.deepEqual(r?.blockers, []);
});

test("chaque motif d'écart est annoncé avant l'injection", () => {
  assert.match(assessMealTest({ ...meal, iobUnits: 1.6 })!.blockers[0], /1,6 U encore actives/);
  assert.match(assessMealTest({ ...meal, liveGlucose: 72 })!.blockers[0], /départ à 72/);
  assert.match(assessMealTest({ ...meal, liveGlucose: undefined })!.blockers[0], /pas de mesure/);
  assert.match(assessMealTest({ ...meal, carbsUncertain: true })!.blockers[0], /incertaine/);
  assert.match(assessMealTest({ ...meal, sportAround: true })!.blockers[0], /sport/);
  assert.equal(assessMealTest({ ...meal, iobUnits: 2, liveGlucose: 70 })!.blockers.length, 2);
});

test("correction seule ou saisie libre → pas concerné", () => {
  assert.equal(assessMealTest({ ...meal, carbsGrams: 0 }), null);
  assert.equal(assessMealTest({ ...meal, mealType: "other" }), null);
});
