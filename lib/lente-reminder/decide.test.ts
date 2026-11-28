/**
 * Rappel de la lente — décisions du soir.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  applyAnswer,
  buildLentePush,
  closePastDays,
  decideLente,
  emptyDay,
  mergeLenteDays,
  upsertDay,
  MAX_LENTE_DAYS,
  type LenteDay,
} from "./decide";

const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 27, 10, 0); // 20 h 00 à Brisbane (UTC+10)
const at = (hour: number) => ({ hour, day: "2026-11-27" });

test("avant 20 h : rien", () => {
  assert.deepEqual(decideLente(undefined, T0, at(19)), { action: "none", reason: "before_reminder" });
});

test("20 h, aucune entrée : premier rappel", () => {
  assert.deepEqual(decideLente(undefined, T0, at(20)), { action: "notify", kind: "first" });
});

test("entrée d'un autre soir : traitée comme un soir neuf", () => {
  const yesterday: LenteDay = { date: "2026-11-26", status: "done", notifiedCount: 1 };
  assert.deepEqual(decideLente(yesterday, T0, at(20)), { action: "notify", kind: "first" });
});

test("sans réponse : relance après 45 min, pas avant", () => {
  const d: LenteDay = { ...emptyDay("2026-11-27"), notifiedCount: 1, lastNotifiedAt: T0 };
  assert.equal(decideLente(d, T0 + 40 * MIN, at(20)).action, "none");
  assert.deepEqual(decideLente(d, T0 + 45 * MIN, at(20)), { action: "notify", kind: "relance" });
});

test("sans réponse : 4 notifications au plus", () => {
  const d: LenteDay = { ...emptyDay("2026-11-27"), notifiedCount: 4, lastNotifiedAt: T0 };
  assert.deepEqual(decideLente(d, T0 + 120 * MIN, at(22)), { action: "none", reason: "max_notifications" });
});

test("« Oui » : plus rien ce soir, même à 23 h", () => {
  const days = applyAnswer([], "2026-11-27", "yes", "notification", T0 + 2 * MIN);
  assert.equal(days[0].status, "done");
  assert.equal(decideLente(days[0], T0 + 60 * MIN, at(21)).action, "none");
  assert.equal(decideLente(days[0], T0 + 200 * MIN, at(23)).action, "none");
});

test("« Non » : relance 30 min après la réponse", () => {
  let days = upsertDay([], { ...emptyDay("2026-11-27"), notifiedCount: 1, lastNotifiedAt: T0 });
  days = applyAnswer(days, "2026-11-27", "no", "app", T0 + 5 * MIN);
  const d = days[0];
  assert.equal(d.status, "not-yet");
  assert.equal(d.notifiedCount, 1, "le compteur du soir est conservé");
  assert.equal(decideLente(d, T0 + 30 * MIN, at(20)).action, "none");
  assert.deepEqual(decideLente(d, T0 + 35 * MIN, at(20)), { action: "notify", kind: "after-no" });
});

test("23 h sans « Oui » : la date passe « oubliée »", () => {
  const d: LenteDay = { ...emptyDay("2026-11-27"), notifiedCount: 4, lastNotifiedAt: T0 };
  assert.deepEqual(decideLente(d, T0 + 180 * MIN, at(23)), { action: "mark-forgotten" });
  const no = applyAnswer([d], "2026-11-27", "no", "app", T0);
  assert.deepEqual(decideLente(no[0], T0 + 180 * MIN, at(23)), { action: "mark-forgotten" });
});

test("« Oui » après « oubliée » : corrigé en faite", () => {
  const forgotten: LenteDay = { date: "2026-11-27", status: "forgotten", notifiedCount: 4 };
  const days = applyAnswer([forgotten], "2026-11-27", "yes", "app", T0 + 200 * MIN);
  assert.equal(days[0].status, "done");
});

test("soir passé resté sans « Oui » : rattrapé en « oubliée »", () => {
  const days: LenteDay[] = [
    { date: "2026-11-26", status: "not-yet", notifiedCount: 2 },
    { date: "2026-11-25", status: "pending", notifiedCount: 3 },
    { date: "2026-11-24", status: "done", notifiedCount: 1 },
    { date: "2026-11-23", status: "pending", notifiedCount: 0 },
  ];
  const next = closePastDays(days, "2026-11-27", T0);
  assert.deepEqual(next.map((d) => d.status), ["forgotten", "forgotten", "done", "pending"]);
  assert.equal(next[0].via, "auto");
});

test("closePastDays ne touche pas le soir en cours", () => {
  const days: LenteDay[] = [{ date: "2026-11-27", status: "pending", notifiedCount: 2 }];
  assert.equal(closePastDays(days, "2026-11-27", T0), days);
});

test("le journal est trié du plus récent et plafonné", () => {
  let days: LenteDay[] = [];
  for (let i = 0; i < MAX_LENTE_DAYS + 10; i++) {
    const d = new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
    days = upsertDay(days, emptyDay(d));
  }
  assert.equal(days.length, MAX_LENTE_DAYS);
  assert.ok(days[0].date > days[1].date);
});

test("textes : la dose apparaît si connue, jamais « undefined »", () => {
  assert.match(buildLentePush("first", 22).body, /22 U/);
  assert.doesNotMatch(buildLentePush("first").body, /undefined|U\./);
  assert.match(buildLentePush("after-no", 22).body, /Fais-la maintenant \(22 U\)/);
  assert.match(buildLentePush("relance").title, /lente/);
});

test("fusion : le serveur fait foi, sauf réponse locale plus récente", () => {
  const server: LenteDay[] = [
    { date: "2026-11-27", status: "not-yet", notifiedCount: 2, answeredAt: T0 },
    { date: "2026-11-26", status: "forgotten", notifiedCount: 4, answeredAt: T0 - 86_400_000 },
  ];
  const local: LenteDay[] = [
    { date: "2026-11-27", status: "done", notifiedCount: 1, answeredAt: T0 + MIN, via: "app" },
    { date: "2026-11-26", status: "pending", notifiedCount: 0 },
  ];
  const merged = mergeLenteDays(local, server);
  assert.deepEqual(merged.map((d) => [d.date, d.status]), [
    ["2026-11-27", "done"],
    ["2026-11-26", "forgotten"],
  ]);
  assert.deepEqual(mergeLenteDays([], []), []);
});
