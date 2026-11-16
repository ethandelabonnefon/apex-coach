import { test } from "node:test";
import assert from "node:assert/strict";
import { assessStacking } from "./stacking-guard";

const NOW = new Date(2026, 10, 16, 15, 4, 0, 0).getTime();
const MIN = 60_000;

test("le cas du 16/11 à 15 h 04 : 3 U pour 1 proposée, bolus du déjeuner encore actif", () => {
  const w = assessStacking({
    proposedUnits: 1,
    chosenUnits: 3,
    iobUnits: 2.6,
    injections: [{ units: 5, minutesAgo: 85 }],
    isf: 100,
    nowMs: NOW,
  });
  assert.ok(w);
  assert.equal(w.extraUnits, 2);
  assert.equal(w.iobUnits, 2.6);
  assert.equal(w.extraDropMgDl, 200);
  assert.equal(w.lastInjection?.units, 5);
  // Déjeuner à 13 h 39 → attendre 15 h 39.
  assert.equal(w.waitUntilMs, NOW + 35 * MIN);
});

test("dose proposée respectée → rien", () => {
  assert.equal(
    assessStacking({ proposedUnits: 6, chosenUnits: 6, iobUnits: 5, injections: [{ units: 3, minutesAgo: 40 }], isf: 100, nowMs: NOW }),
    null,
  );
});

test("dose baissée à la main → rien", () => {
  assert.equal(
    assessStacking({ proposedUnits: 6, chosenUnits: 4, iobUnits: 5, injections: [{ units: 3, minutesAgo: 40 }], isf: 100, nowMs: NOW }),
    null,
  );
});

test("dose montée sans insuline active → un choix, pas un empilement", () => {
  assert.equal(
    assessStacking({ proposedUnits: 4, chosenUnits: 6, iobUnits: 0.3, injections: [], isf: 100, nowMs: NOW }),
    null,
  );
});

test("le calculateur proposait 0 U à cause de l'insuline active, 1 U saisie → signalé", () => {
  const w = assessStacking({
    proposedUnits: 0,
    chosenUnits: 1,
    iobUnits: 1.8,
    injections: [{ units: 2, minutesAgo: 60 }, { units: 6, minutesAgo: 150 }],
    isf: 100,
    nowMs: NOW,
  });
  assert.equal(w?.extraUnits, 1);
  assert.equal(w?.lastInjection?.units, 2, "la plus récente, pas la plus grosse");
  assert.equal(w?.waitUntilMs, NOW + 60 * MIN);
});

test("dernière injection il y a plus de 2 h mais encore de l'insuline active → pas d'heure d'attente", () => {
  const w = assessStacking({
    proposedUnits: 1,
    chosenUnits: 2,
    iobUnits: 0.9,
    injections: [{ units: 8, minutesAgo: 150 }],
    isf: 100,
    nowMs: NOW,
  });
  assert.ok(w);
  assert.equal(w.waitUntilMs, null);
});
