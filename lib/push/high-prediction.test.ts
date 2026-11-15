import { test } from "node:test";
import assert from "node:assert/strict";
import { assessHighSoon, mayWarnHighSoon, type HighSoonInput } from "./high-prediction";

/** Après-midi, réglages d'Ethan, aucune insuline active, rien de spécial. */
const base: Omit<HighSoonInput, "value" | "trend"> = {
  readingAgeMin: 2,
  target: 110,
  thresholdHigh: 180,
  isf: 100,
  iobUnits: 0,
  localHour: 15,
  minutesSinceLow: null,
  pendingSplit: null,
  sportSoon: false,
  exerciseReductionPct: 0,
};

// ── Quand ça sonne ────────────────────────────────────────────────────

test("165 en montée → prévient, sans dose (1 U ferait descendre de 100)", () => {
  const r = assessHighSoon({ ...base, value: 165, trend: "FortyFiveUp" });
  assert.equal(r.warn, true);
  assert.equal(r.projected, 185);
  assert.deepEqual(r.advice, { kind: "recheck", why: "too-early" });
  assert.match(r.title ?? "", /Hyper en approche : 165 mg\/dL/);
  assert.match(r.body ?? "", /Trop tôt pour corriger/);
  assert.match(r.body ?? "", /Revérifie dans 30 min/);
});

test("145 en montée rapide → prévient (projeté 185)", () => {
  assert.equal(assessHighSoon({ ...base, value: 145, trend: "SingleUp" }).warn, true);
});

test("150 en montée simple → rien (projeté 170, reste dans la plage)", () => {
  const r = assessHighSoon({ ...base, value: 150, trend: "FortyFiveUp" });
  assert.equal(r.warn, false);
});

test("215 en montée, aucune insuline active → « fais 1 U »", () => {
  const r = assessHighSoon({ ...base, value: 215, trend: "FortyFiveUp" });
  assert.equal(r.warn, true);
  assert.equal(r.advice?.kind, "dose");
  if (r.advice?.kind !== "dose") return;
  assert.equal(r.advice.units, 1);
  assert.equal(r.advice.landing, 115);
  assert.match(r.title ?? "", /Ça monte encore : 215 mg\/dL/);
  assert.match(r.body ?? "", /fais 1 U de correction maintenant/);
  assert.match(r.body ?? "", /Si tu viens d'injecter sans le noter, n'ajoute rien/);
});

test("220 stable, aucune insuline active → « fais 1 U » aussi", () => {
  const r = assessHighSoon({ ...base, value: 220, trend: "Flat" });
  assert.equal(r.advice?.kind, "dose");
  assert.match(r.title ?? "", /Glycémie haute : 220 mg\/dL/);
});

test("195 stable → rien : moins d'1 U à faire, rien d'utile à dire", () => {
  assert.equal(assessHighSoon({ ...base, value: 195, trend: "Flat" }).warn, false);
});

test("la dose est toujours celle de la carte de l'app, jamais au-dessus", () => {
  // Carte de l'app : arrondi en dessous de (glycémie − cible) / sensibilité.
  for (let g = 181; g <= 250; g++) {
    for (const trend of ["Flat", "FortyFiveUp", "SingleUp"]) {
      const r = assessHighSoon({ ...base, value: g, trend });
      if (r.advice?.kind !== "dose") continue;
      assert.equal(r.advice.units, Math.floor((g - 110) / 100), `${g} ${trend}`);
      assert.ok(r.advice.landing >= 110, `${g} ${trend} atterrit à ${r.advice.landing}`);
    }
  }
});

test("un reste d'insuline active est déduit de la dose", () => {
  // 215 → 1,05 U théoriques − 0,3 U actives = 0,75 U → pas d'unité entière.
  const r = assessHighSoon({ ...base, value: 215, trend: "FortyFiveUp", iobUnits: 0.3 });
  assert.deepEqual(r.advice, { kind: "recheck", why: "too-early" });
  // 245 → 1,35 − 0,3 = 1,05 U → 1 U, et le message dit ce qui a été déduit.
  const r2 = assessHighSoon({ ...base, value: 245, trend: "FortyFiveUp", iobUnits: 0.3 });
  assert.equal(r2.advice?.kind, "dose");
  assert.match(r2.body ?? "", /Il reste 0,3 U actives, déjà déduites/);
});

test("après le sport la correction est réduite", () => {
  // 215 → 1,05 U × 0,75 = 0,79 U → plus d'unité entière.
  const r = assessHighSoon({ ...base, value: 215, trend: "FortyFiveUp", exerciseReductionPct: 25 });
  assert.deepEqual(r.advice, { kind: "recheck", why: "too-early" });
});

// ── Quand ça se tait, ou dit de ne rien ajouter ───────────────────────

test("bolus encore actif : montée attendue → silence", () => {
  const r = assessHighSoon({ ...base, value: 170, trend: "FortyFiveUp", iobUnits: 4 });
  assert.equal(r.warn, false);
  assert.equal(r.reason, "insulin_active");
});

test("bolus encore actif mais ça file vers 250 → « n'ajoute rien »", () => {
  const r = assessHighSoon({ ...base, value: 225, trend: "SingleUp", iobUnits: 3.2 });
  assert.equal(r.warn, true);
  assert.deepEqual(r.advice, { kind: "recheck", why: "insulin-active" });
  assert.match(r.body ?? "", /3,2 U de rapide actives : n'ajoute rien maintenant/);
  assert.doesNotMatch(r.body ?? "", /fais \d/);
});

test("rebond après une hypo : jamais de dose", () => {
  const quiet = assessHighSoon({ ...base, value: 215, trend: "FortyFiveUp", minutesSinceLow: 40 });
  assert.equal(quiet.warn, false);
  const strong = assessHighSoon({ ...base, value: 235, trend: "SingleUp", minutesSinceLow: 40 });
  assert.deepEqual(strong.advice, { kind: "recheck", why: "post-low" });
  assert.match(strong.body ?? "", /Rebond après ton hypo/);
});

test("hypo d'il y a plus de 2 h : n'explique plus la montée", () => {
  const r = assessHighSoon({ ...base, value: 215, trend: "FortyFiveUp", minutesSinceLow: 150 });
  assert.equal(r.advice?.kind, "dose");
});

test("2e injection programmée : pas de dose en plus", () => {
  const split = { units: 3, minutesUntil: 25 };
  assert.equal(
    assessHighSoon({ ...base, value: 215, trend: "FortyFiveUp", pendingSplit: split }).warn,
    false,
  );
  const strong = assessHighSoon({ ...base, value: 240, trend: "SingleUp", pendingSplit: split });
  assert.deepEqual(strong.advice, { kind: "recheck", why: "split-pending" });
  assert.match(strong.body ?? "", /Ta 2e injection \(3 U\) est prévue dans 25 min/);
});

test("sport en cours ou prévu : pas de dose", () => {
  assert.equal(
    assessHighSoon({ ...base, value: 215, trend: "FortyFiveUp", sportSoon: true }).warn,
    false,
  );
  const strong = assessHighSoon({ ...base, value: 240, trend: "SingleUp", sportSoon: true });
  assert.deepEqual(strong.advice, { kind: "recheck", why: "sport" });
});

test("injections inconnues du serveur : prévient, sans aucune dose", () => {
  const r = assessHighSoon({ ...base, value: 230, trend: "FortyFiveUp", iobUnits: undefined });
  assert.deepEqual(r.advice, { kind: "recheck", why: "insulin-unknown" });
  assert.doesNotMatch(r.body ?? "", /fais \d/);
});

test("le soir (20 h-23 h) : renvoie au plan de nuit, sans dose", () => {
  const r = assessHighSoon({ ...base, value: 230, trend: "FortyFiveUp", localHour: 21 });
  assert.deepEqual(r.advice, { kind: "recheck", why: "evening" });
  assert.match(r.body ?? "", /plan de nuit/);
});

test("la nuit (23 h-7 h) : silence", () => {
  for (const h of [23, 0, 3, 6]) {
    const r = assessHighSoon({ ...base, value: 230, trend: "SingleUp", localHour: h });
    assert.equal(r.warn, false, `à ${h} h`);
    assert.equal(r.reason, "quiet_hours");
  }
  assert.equal(assessHighSoon({ ...base, value: 230, trend: "SingleUp", localHour: 7 }).warn, true);
});

test("fuseau inconnu : silence plutôt qu'une notification à une heure inconnue", () => {
  const r = assessHighSoon({ ...base, value: 230, trend: "SingleUp", localHour: undefined });
  assert.equal(r.warn, false);
});

test("au-dessus de 250 : c'est l'alerte Hyper existante qui parle", () => {
  assert.equal(assessHighSoon({ ...base, value: 260, trend: "SingleUp" }).warn, false);
});

test("mesure périmée, glycémie qui descend, flèche absente → rien", () => {
  assert.equal(assessHighSoon({ ...base, value: 215, trend: "FortyFiveUp", readingAgeMin: 25 }).warn, false);
  assert.equal(assessHighSoon({ ...base, value: 215, trend: "FortyFiveDown" }).warn, false);
  assert.equal(assessHighSoon({ ...base, value: 215, trend: undefined }).warn, false);
});

test("premier filtre : ne laisse passer que ce qui peut sonner", () => {
  const g = (value: number, trend: string | undefined) =>
    mayWarnHighSoon({ value, trend, readingAgeMin: 2, thresholdHigh: 180 });
  assert.equal(g(120, "Flat"), false);
  assert.equal(g(150, "FortyFiveUp"), false);
  assert.equal(g(165, "FortyFiveUp"), true);
  assert.equal(g(200, "Flat"), true);
  assert.equal(g(200, "FortyFiveDown"), false);
  assert.equal(g(260, "SingleUp"), false);
});
