/** Accès en lecture seule. Run: npm test */
import test from "node:test";
import assert from "node:assert/strict";
import { buildReadView, isKeyValid, parseDays, readPresentedKey } from "./view";

const KEY = "k".repeat(64);
const NOW = Date.UTC(2026, 11, 24, 2, 0);

test("clé : refusée si absente, fausse, ou si le serveur n'en a pas de solide", () => {
  assert.equal(isKeyValid(KEY, KEY), true);
  assert.equal(isKeyValid(null, KEY), false);
  assert.equal(isKeyValid("autre", KEY), false);
  assert.equal(isKeyValid(KEY, undefined), false);
  assert.equal(isKeyValid("", ""), false);
  assert.equal(isKeyValid("court", "court"), false);
});

test("clé lue dans les en-têtes", () => {
  assert.equal(readPresentedKey(new Headers({ authorization: `Bearer ${KEY}` })), KEY);
  assert.equal(readPresentedKey(new Headers({ "x-api-key": KEY })), KEY);
  assert.equal(readPresentedKey(new Headers({ authorization: `Basic ${KEY}` })), null);
  assert.equal(readPresentedKey(new Headers()), null);
});

test("période bornée", () => {
  assert.deepEqual([null, "", "abc", "0", "7", "5000"].map(parseDays), [14, 14, 14, 1, 7, 90]);
});

test("seuls les champs prévus sortent, dans la fenêtre, du plus récent au plus ancien", () => {
  const view = buildReadView(
    {
      savedAt: "2026-12-24T01:00:00.000Z",
      timeZone: "Australia/Brisbane",
      state: {
        profile: { name: "SECRET" },
        insulinLogs: [
          { id: "SECRET", units: 5, injectedAt: "2026-12-22T09:00:00Z", carbsGrams: 50, carbsConfirmedGrams: 70, notes: "SECRET", insulinType: "Novorapid", mealType: "dinner" },
          { units: 2, injectedAt: "2026-12-23T09:00:00Z", isSplitDose: true },
          { units: 9, injectedAt: "2026-11-01T09:00:00Z" },
          { units: 9, injectedAt: "pas une date" },
          null,
        ],
        carbEntries: [{ id: "SECRET", carbsGrams: 15, label: "Jus", eatenAt: "2026-12-23T04:00:00Z" }],
        hypoEvents: [{ notes: "SECRET" }],
      },
    },
    [
      { date: "2026-12-23", status: "done", notifiedCount: 1, answeredAt: NOW, via: "app" },
      { date: "2026-12-22", status: "forgotten", notifiedCount: 4, answeredAt: NOW, via: "auto" },
      { date: "2026-11-01", status: "done", notifiedCount: 1 },
    ],
    7,
    NOW,
  );
  assert.doesNotMatch(JSON.stringify(view), /SECRET/);
  assert.deepEqual(view.injections.map((i) => i.unites), [2, 5]);
  assert.equal(view.injections[1].glucidesG, 70, "les glucides confirmés priment");
  assert.equal(view.glucides[0].glucidesG, 15);
  assert.deepEqual(view.lente.map((l) => l.statut), ["faite", "oubliee"]);
  assert.equal(view.lente[1].reponduA, null, "« oubliée » automatique n'est pas une réponse");
});

test("sauvegarde sans listes : réponse vide, pas d'erreur", () => {
  const v = buildReadView({ savedAt: "x", state: {} }, [], 14, NOW);
  assert.deepEqual([v.injections, v.glucides, v.lente, v.fuseau], [[], [], [], null]);
});
