import test from "node:test";
import assert from "node:assert/strict";
import { capDoseByPrediction } from "./dose-capping";
import {
  computeFatCoverage,
  fatCoveragePct,
  normalizeCoveragePct,
  DEFAULT_FAT_COVERAGE_TIERS,
  FAT_COVERAGE_ABSOLUTE_CAP_U,
  computeNightCoverage,
  lateCarbEquivalentGrams,
  isSecondDoseBlockedByGlucose,
  nightBumpUnits,
  NIGHT_BUMP_FROM_MG_DL,
  DEFAULT_NIGHT_COVERAGE,
  NIGHT_CAP_MAX_U,
} from "./fat-coverage";
import { calculateBolus } from "./insulin-calculator";
import { DIABETES_CONFIG } from "./constants";
import type { DiabetesConfig } from "@/types";

/** Ratios réels d'Ethan (profil Maintien), en grammes par unité. */
const R = { lunch: 9.09, dinner: 7.69 };

test("LE test central — le midi de sèche ne déclenche plus rien", () => {
  // 60 g glucides, 15 g lipides, 60 g protéines. L'ancien modèle FPU
  // réclamait 2 U parce que les protéines pesaient 240 des 375 kcal.
  // Ethan sautait cette injection sans conséquence, tous les jours.
  const r = computeFatCoverage({ fatGrams: 15, carbBolusUnits: 60 / R.lunch });
  assert.equal(r.units, 0, "15 g de lipides ne justifient aucune 2ᵉ injection");
  assert.equal(r.pctApplied, 0);
});

// ─────────────────────────────────────────────────────────────────────
// Intégration — à travers calculateBolus, le chemin réellement emprunté
// par l'app. La fonction pure ci-dessus ne prouve rien du câblage :
// transmission des lipides, lecture du barème depuis la config, et
// splitDose.now qui doit rester le bolus initial.
// ─────────────────────────────────────────────────────────────────────

const cfg = {
  ...DIABETES_CONFIG,
  ratios: { morning: 10, lunch: 9.0909, snack: 8.333, dinner: 7.6923 },
  insulinRatios: [
    { id: "d", label: "Dîner", mealKey: "dinner", timeStart: "19:00", timeEnd: "21:00", ratio: 7.6923 },
    { id: "l", label: "Déjeuner", mealKey: "lunch", timeStart: "12:00", timeEnd: "14:00", ratio: 9.0909 },
  ],
} as DiabetesConfig;

test("intégration : à lipides égaux, les protéines ne changent RIEN à la dose", () => {
  // LE test de la correction. 30 g contre 90 g de protéines, tout le reste
  // identique : dose initiale ET 2ᵉ injection doivent être inchangées.
  const peu = calculateBolus(100, "dinner", 120, false, null, 0, cfg, 0, 50, 30);
  const beaucoup = calculateBolus(100, "dinner", 120, false, null, 0, cfg, 0, 50, 90);
  assert.equal(beaucoup.totalBolus, peu.totalBolus, "dose initiale inchangée");
  assert.equal(
    beaucoup.splitDose?.later,
    peu.splitDose?.later,
    `2ᵉ injection inchangée (30g prot: ${peu.splitDose?.later}, 90g prot: ${beaucoup.splitDose?.later})`,
  );
});

test("intégration : le midi de sèche ne produit aucune 2ᵉ injection", () => {
  const r = calculateBolus(60, "lunch", 120, false, null, 0, cfg, 0, 15, 60);
  assert.equal(r.splitDose, undefined, "15 g de lipides : rien, quels que soient les 60 g de protéines");
});

test("intégration : le dîner du 9 septembre donne 4 U dans 2 h 30", () => {
  const r = calculateBolus(109, "dinner", 120, false, null, 0, cfg, 0, 63.7, 49.5);
  assert.equal(r.splitDose?.later, 4);
  assert.equal(r.splitDose?.delayMinutes, 150);
  assert.equal(r.splitDose?.now, r.totalBolus, "splitDose.now doit être le bolus initial");
});

test("intégration : le barème personnalisé de la config est bien lu", () => {
  // La règle kcal de décembre 2026 est un PLANCHER : au dîner, baisser ses
  // paliers lipides ne descend plus sous ce qu'elle réclame. Pour vérifier
  // que le barème perso est bien lu, il faut donc l'éteindre.
  const sansNuit = { ...cfg, nightCoverage: { ...DEFAULT_NIGHT_COVERAGE, enabled: false } } as DiabetesConfig;
  const perso = { ...sansNuit, fatCoverageTiers: { moderate: 0.05, high: 0.05, veryHigh: 0.05 } } as DiabetesConfig;
  const parDefaut = calculateBolus(109, "dinner", 120, false, null, 0, sansNuit, 0, 63.7, 49.5);
  const reglé = calculateBolus(109, "dinner", 120, false, null, 0, perso, 0, 63.7, 49.5);
  assert.equal(parDefaut.splitDose?.later, 4);
  assert.equal(reglé.splitDose?.later, 1, "5 % de 14,2 U = 0,71 U → 1 U");
});

test("conséquence assumée : au dîner, la règle kcal est un plancher que les paliers lipides ne percent pas", () => {
  // Ce test existe pour que personne ne découvre ce comportement en
  // production. Ethan peut mettre ses paliers lipides à 5 % : au dîner,
  // la règle kcal continue de réclamer sa dose. Le SEUL moyen de revenir
  // au barème lipides seul est l'interrupteur `enabled` des réglages.
  const perso = { ...cfg, fatCoverageTiers: { moderate: 0.05, high: 0.05, veryHigh: 0.05 } } as DiabetesConfig;
  const r = calculateBolus(109, "dinner", 120, false, null, 0, perso, 0, 63.7, 49.5);
  assert.equal(r.splitDose?.later, 2, "1 207 kcal → 2 U, malgré le palier lipides à 5 %");

  const éteint = { ...perso, nightCoverage: { ...DEFAULT_NIGHT_COVERAGE, enabled: false } } as DiabetesConfig;
  assert.equal(
    calculateBolus(109, "dinner", 120, false, null, 0, éteint, 0, 63.7, 49.5).splitDose?.later,
    1,
    "l'interrupteur rend la main au barème lipides",
  );
});

test("LA nuit du 23 décembre : 210 g et 1 579 kcal donnent 3 U, pas 1", () => {
  // Le cas qui a motivé tout ce calibrage. Dîner à 21 h 28 : 210 g de
  // glucides, 39 g de lipides, 97 g de protéines. Le barème lipides seul
  // a donné 1 U (palier bas, 39 g < 45 g). La nuit a fini à 244 mg/dL
  // malgré 5 U rattrapées à la main à 00 h 50 puis 06 h 10.
  // Son ratio du soir RÉEL ce soir-là (profil « Travail australie »),
  // pas celui des autres tests : sans lui, le barème lipides calculerait
  // 10 % d'un bolus glucides deux fois trop gros et ce test ne
  // reproduirait pas la nuit qu'il a vécue.
  const réel = {
    ...cfg,
    ratios: { ...cfg.ratios, dinner: 15.9 },
    insulinRatios: cfg.insulinRatios.map((r) =>
      r.mealKey === "dinner" ? { ...r, ratio: 15.9 } : r,
    ),
  } as DiabetesConfig;

  const r = calculateBolus(210, "dinner", 108, false, null, 0, réel, 0, 39, 97);
  assert.equal(r.splitDose?.later, 3, "1 579 kcal / 426 − 0,62 = 3,09 → 3 U");
  assert.equal(
    r.splitDose?.delayMinutes,
    195,
    "posée à T+3h15, la fin d'action de son bolus — sur cette nuit-là le minimum passe de 59 à 110",
  );

  const avant = { ...réel, nightCoverage: { ...DEFAULT_NIGHT_COVERAGE, enabled: false } } as DiabetesConfig;
  assert.equal(
    calculateBolus(210, "dinner", 108, false, null, 0, avant, 0, 39, 97).splitDose?.later,
    1,
    "ce que l'ancien barème donnait ce soir-là",
  );
});

test("les trois portes de la règle kcal ferment indépendamment", () => {
  const base = { carbBolusUnits: 14, tiers: DEFAULT_FAT_COVERAGE_TIERS, mealTime: "dinner" };

  // Le midi passe à travers, quelles que soient les calories : la mesure
  // ne porte que sur les repas du soir.
  assert.equal(
    computeNightCoverage({ ...base, mealTime: "lunch", carbGrams: 210, fatGrams: 39, proteinGrams: 97 }).kcalUnits,
    0,
  );
  // Peu de glucides : le besoin de nuit mesuré est nul sous 60 g.
  assert.equal(
    computeNightCoverage({ ...base, carbGrams: 40, fatGrams: 80, proteinGrams: 90 }).kcalUnits,
    0,
  );
  // Assez de glucides mais repas léger : sous le seuil de calories.
  assert.equal(
    computeNightCoverage({ ...base, carbGrams: 90, fatGrams: 2, proteinGrams: 5 }).kcalUnits,
    0,
    "388 kcal, sous les 500 du seuil",
  );
  // Les trois ouvertes.
  const ok = computeNightCoverage({ ...base, carbGrams: 210, fatGrams: 39, proteinGrams: 97 });
  assert.equal(ok.kcalUnits, 3);
  assert.equal(ok.driver, "kcal");
});

test("le plafond mord, et il est borné même si la config déraille", () => {
  const énorme = computeNightCoverage({
    carbGrams: 400, fatGrams: 200, proteinGrams: 200, carbBolusUnits: 30, mealTime: "dinner",
  });
  assert.equal(énorme.units, 4, "plafond par défaut");
  assert.equal(énorme.capped, true);

  // Un plafond saisi au-delà de la borne dure ne doit pas passer.
  const triché = computeNightCoverage({
    carbGrams: 400, fatGrams: 200, proteinGrams: 200, carbBolusUnits: 30, mealTime: "dinner",
    night: { capU: 99 },
  });
  assert.ok(triché.units <= NIGHT_CAP_MAX_U, `plafonné à ${NIGHT_CAP_MAX_U} U, reçu ${triché.units}`);
});

test("le barème lipides reste le plancher quand les kcal ne suffisent pas", () => {
  // Repas gras mais peu calorique et peu glucidique : la règle kcal est
  // muette, le barème lipides prend le relais comme avant décembre.
  const r = computeNightCoverage({
    carbGrams: 20, fatGrams: 64, proteinGrams: 20, carbBolusUnits: 14, mealTime: "dinner",
  });
  assert.equal(r.kcalUnits, 0);
  assert.equal(r.driver, "fat");
  assert.ok(r.units > 0, "le barème lipides n'a pas été désactivé");
});

test("le dîner du 9 septembre donne les 4 U réellement nécessaires", () => {
  // 109 g glucides, 63,7 g lipides. Ethan a fait 3 U et s'est réveillé à
  // 146 pour une cible de 110 : il fallait ~3,5 U, soit 4 au stylo.
  // L'app en réclamait 5.
  const r = computeFatCoverage({ fatGrams: 63.7, carbBolusUnits: 109 / R.dinner });
  assert.equal(r.units, 4, `attendu 4 U, reçu ${r.units} (brut ${r.rawUnits.toFixed(2)})`);
  assert.equal(r.delayMinutes, 150, "au-delà de 60 g de lipides, 2 h 30");
});

test("la pizza donne 1 U et non 2 — l'arrondi est au plus proche", () => {
  // 80 g glucides, 30 g lipides → 10 % de 10,4 U = 1,04 U.
  // L'ancien Math.ceil aurait donné 2 U, soit le double du besoin.
  const r = computeFatCoverage({ fatGrams: 30, carbBolusUnits: 80 / R.dinner });
  assert.equal(r.units, 1, `attendu 1 U, reçu ${r.units}`);
});

test("le seuil de 30 g est net des deux côtés", () => {
  const dessous = computeFatCoverage({ fatGrams: 29, carbBolusUnits: 14 });
  const dessus = computeFatCoverage({ fatGrams: 30, carbBolusUnits: 14 });
  assert.equal(dessous.units, 0, "29 g : rien");
  assert.ok(dessus.units > 0, "30 g : une injection");
});

test("les trois paliers montent bien avec les lipides", () => {
  const t = DEFAULT_FAT_COVERAGE_TIERS;
  assert.equal(fatCoveragePct(20, t), 0);
  assert.equal(fatCoveragePct(35, t), t.moderate);
  assert.equal(fatCoveragePct(50, t), t.high);
  assert.equal(fatCoveragePct(70, t), t.veryHigh);
  assert.ok(t.moderate < t.high && t.high < t.veryHigh, "le barème doit être croissant");
});

test("une dose brute inférieure à une demi-unité ne déclenche pas de rappel", () => {
  // 30 g de lipides sur un tout petit repas : 10 % de 4 U = 0,4 U.
  const r = computeFatCoverage({ fatGrams: 30, carbBolusUnits: 4 });
  assert.equal(r.units, 0, "0,4 U ne vaut pas une injection");
  assert.equal(r.delayMinutes, 0);
});

test("le plafond absolu de 8 U tient sur un repas extrême", () => {
  const r = computeFatCoverage({ fatGrams: 150, carbBolusUnits: 60 });
  assert.equal(r.units, FAT_COVERAGE_ABSOLUTE_CAP_U);
  assert.equal(r.capped, true);
});

test("les entrées aberrantes ne produisent jamais de dose", () => {
  for (const bad of [NaN, -10, Infinity]) {
    assert.equal(computeFatCoverage({ fatGrams: bad, carbBolusUnits: 14 }).units, 0);
    assert.equal(computeFatCoverage({ fatGrams: 60, carbBolusUnits: bad }).units, 0);
  }
});

test("un palier hors bornes est refusé", () => {
  assert.equal(normalizeCoveragePct(0.25), 0.25);
  assert.equal(normalizeCoveragePct(0), 0);
  assert.equal(normalizeCoveragePct(0.41), null, "au-delà de 40 %, refus");
  assert.equal(normalizeCoveragePct(-0.1), null);
  assert.equal(normalizeCoveragePct(NaN), null);
});

test("un barème personnalisé est bien pris en compte", () => {
  const perso = { moderate: 0.05, high: 0.05, veryHigh: 0.05 };
  const r = computeFatCoverage({ fatGrams: 63.7, carbBolusUnits: 14.2, tiers: perso });
  assert.equal(r.units, 1, "5 % de 14,2 U = 0,71 U → 1 U");
});

// ─────────────────────────────────────────────────────────────────────
// Le bug du 24/12 : le plafond prédictif annulait la dose qu'il était
// censé seulement borner. Ces deux tests sont le cran d'arrêt.
// ─────────────────────────────────────────────────────────────────────

test("les glucides tardifs déclarés valent la dose × le ratio du soir", () => {
  assert.equal(lateCarbEquivalentGrams(3, 15.9), 48, "3 U à 15,9 g/U = 48 g encore à venir");
  assert.equal(lateCarbEquivalentGrams(0, 15.9), 0, "pas de dose, pas de glucides");
  assert.equal(lateCarbEquivalentGrams(-2, 15.9), 0, "une dose négative ne crée pas de glucides");
  assert.equal(lateCarbEquivalentGrams(3, 0), 0, "ratio absurde : on ne déclare rien");
  assert.equal(lateCarbEquivalentGrams(3, Number.NaN), 0, "ratio illisible : on ne déclare rien");
});

test("LA nuit du 23 décembre, suite : le plafond laisse passer les 3 U", () => {
  // Sans les glucides tardifs, `capDoseByPrediction` simulait avec le
  // modèle standard (digestion finie à 195 min), ne voyait plus rien à
  // compenser, et ramenait la dose à 0 en disant « ta glycémie
  // descendrait à 40 ». Mesuré : 48 des 52 nuits de l'archive annulées,
  // dont les 19 nuits ≥ 110 g. La règle était morte pour son cas d'usage.
  const mealMs = Date.parse("2026-12-23T21:28:00+10:00");
  const nowMs = Date.parse("2026-12-23T23:58:00+10:00"); // T+2 h 30
  const ratios = { morning: 14.29, lunch: 14.29, snack: 12.3, dinner: 15.9 };

  const ctx = (carbsGrams: number) => ({
    currentGlucose: 118,
    glucoseAgeMin: 2,
    insulinLogs: [
      { id: "a", timestamp: new Date(mealMs).toISOString(), units: 12, mealType: "dinner", carbsGrams: 210 },
    ] as never,
    carbEntries: [{ id: "c", timestamp: new Date(mealMs).toISOString(), grams: 210 }] as never,
    pendingMeal: { carbsGrams, fatGrams: 0, proteinGrams: 0, mealType: "dinner" as const },
    isf: 100,
    ratios,
    carbBolusUnits: 0,
    nowMs,
  });

  assert.equal(
    capDoseByPrediction(3, ctx(0)).units,
    0,
    "le bug, gardé en mémoire : sans glucides tardifs la dose disparaît",
  );
  const fixed = capDoseByPrediction(3, ctx(lateCarbEquivalentGrams(3, ratios.dinner)));
  assert.equal(fixed.units, 3, "avec les 48 g tardifs déclarés, les 3 U passent");
  assert.equal(fixed.capped, false);
});

test("l'unité en plus ne part que sur la règle kcal, avec une lecture fraîche", () => {
  // Au-dessus du seuil, barème kcal, lecture fraîche : +1 U.
  assert.equal(
    nightBumpUnits({ glucose: 165, glucoseAgeMin: 3, driver: "kcal" }),
    1,
  );
  // Pile au seuil : non. La mesure porte sur « au-dessus de 150 ».
  assert.equal(
    nightBumpUnits({ glucose: NIGHT_BUMP_FROM_MG_DL, glucoseAgeMin: 3, driver: "kcal" }),
    0,
  );
  // En dessous : non. Pas de symétrique vers le bas ici, c'est le
  // plafond prédictif qui réduit.
  assert.equal(
    nightBumpUnits({ glucose: 108, glucoseAgeMin: 3, driver: "kcal" }),
    0,
  );
  // Barème lipides : la mesure ne portait pas dessus.
  assert.equal(
    nightBumpUnits({ glucose: 165, glucoseAgeMin: 3, driver: "fat" }),
    0,
  );
  // Lecture trop vieille, ou pas de lecture du tout : on ne monte pas
  // une dose de nuit sur une valeur qui peut avoir trois heures.
  assert.equal(
    nightBumpUnits({ glucose: 165, glucoseAgeMin: 40, driver: "kcal" }),
    0,
  );
  assert.equal(nightBumpUnits({ glucose: 165, driver: "kcal" }), 0);
  assert.equal(
    nightBumpUnits({ glucose: null, glucoseAgeMin: 3, driver: "kcal" }),
    0,
  );
});

test("LA nuit du 23 décembre, fin : 3 U au dîner, 4 U à 00h43 parce qu'il est à 157", () => {
  const réel: DiabetesConfig = {
    ...DIABETES_CONFIG,
    ratios: { ...DIABETES_CONFIG.ratios, dinner: 15.9 },
  };
  const nuit = computeNightCoverage({
    carbGrams: 210,
    fatGrams: 39,
    proteinGrams: 97,
    carbBolusUnits: 210 / 15.9,
    mealTime: "dinner",
    night: réel.nightCoverage,
  });

  assert.equal(nuit.units, 3, "au dîner, le repas seul donne 3 U");

  // À T+3h15 il est à 157 : au-dessus de 150, donc la 4e unité.
  const bump = nightBumpUnits({
    glucose: 157,
    glucoseAgeMin: 3,
    driver: nuit.driver,
  });
  assert.equal(bump, 1);

  // Et le plafond réglé reste le dernier mot.
  const cap = réel.nightCoverage?.capU ?? DEFAULT_NIGHT_COVERAGE.capU;
  assert.equal(Math.min(nuit.units + bump, cap), 4);
});

// ── 2e dose : jamais sur une glycémie basse (27 déc. 2026) ────────────
//
// `capDoseByPrediction` ignore la première heure et reçoit la digestion que
// la dose dit couvrir : il laissait passer 2 U sur 2 à 69 mg/dL (19/10) et
// 1 U sur 2 à 55. Ce blocage lit la glycémie du moment, sans modèle.

test("2e dose : bloquée sous 90 mg/dL, y compris loin sous 70", () => {
  for (const g of [40, 55, 69, 80, 89]) {
    assert.equal(isSecondDoseBlockedByGlucose({ glucose: g, glucoseAgeMin: 3 }), true, `${g}`);
  }
});

test("2e dose : passe à partir de 90 (deux de ses nuits à 94 ont fini hautes)", () => {
  for (const g of [90, 94, 120, 247]) {
    assert.equal(isSecondDoseBlockedByGlucose({ glucose: g, glucoseAgeMin: 3 }), false, `${g}`);
  }
});

test("2e dose : une lecture absente ou vieille ne bloque pas (comportement inchangé)", () => {
  assert.equal(isSecondDoseBlockedByGlucose({ glucose: null, glucoseAgeMin: null }), false);
  assert.equal(isSecondDoseBlockedByGlucose({ glucose: 69, glucoseAgeMin: 40 }), false);
  assert.equal(isSecondDoseBlockedByGlucose({ glucose: Number.NaN, glucoseAgeMin: 3 }), false);
});
