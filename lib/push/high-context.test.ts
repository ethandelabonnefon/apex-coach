import { test } from "node:test";
import assert from "node:assert/strict";
import { buildHighContext } from "./high-context";

const MIN = 60_000;
const HOUR = 3_600_000;
const NOW = new Date("2026-11-15T05:00:00.000Z").getTime();

const cfg = {
  targetGlucose: 110,
  targetRange: { min: 70, max: 180 },
  insulinSensitivityFactor: 100,
  insulinActiveDuration: 195,
};

function iso(msAgo: number): string {
  return new Date(NOW - msAgo).toISOString();
}

function ctx(state: Record<string, unknown>, extra: Partial<Parameters<typeof buildHighContext>[0]> = {}) {
  return buildHighContext({
    state: { diabetesConfig: cfg, ...state },
    savedAt: iso(10 * MIN),
    nowMs: NOW,
    ...extra,
  });
}

test("pas de sauvegarde ou réglages illisibles → pas de contexte", () => {
  assert.equal(buildHighContext({ state: null, nowMs: NOW }), null);
  assert.equal(buildHighContext({ state: { diabetesConfig: {} }, savedAt: iso(0), nowMs: NOW }), null);
});

test("aucune injection récente → 0 U actives", () => {
  const c = ctx({ insulinLogs: [{ units: 6, injectedAt: iso(5 * HOUR) }] });
  assert.equal(c?.iobUnits, 0);
  assert.equal(c?.target, 110);
  assert.equal(c?.thresholdHigh, 180);
  assert.equal(c?.isf, 100);
});

test("bolus d'il y a 30 min → presque tout est encore actif", () => {
  const c = ctx({ insulinLogs: [{ units: 6, injectedAt: iso(30 * MIN) }] });
  assert.ok((c?.iobUnits ?? 0) > 4, `IOB ${c?.iobUnits}`);
  assert.ok((c?.iobUnits ?? 0) <= 6);
});

test("sauvegarde trop vieille → insuline active inconnue", () => {
  const c = ctx({ insulinLogs: [] }, { savedAt: iso(40 * HOUR) });
  assert.equal(c?.iobUnits, undefined);
});

test("dose conseillée il y a 30 min et rien de noté depuis → tenue pour faite", () => {
  const c = ctx({ insulinLogs: [] }, { advised: { atMs: NOW - 30 * MIN, units: 1 } });
  assert.ok((c?.iobUnits ?? 0) > 0.5, `IOB ${c?.iobUnits}`);
});

test("dose conseillée puis notée dans l'app → pas comptée deux fois", () => {
  const advised = { atMs: NOW - 30 * MIN, units: 1 };
  const logged = ctx({ insulinLogs: [{ units: 1, injectedAt: iso(27 * MIN) }] }, { advised });
  const alone = ctx({ insulinLogs: [{ units: 1, injectedAt: iso(27 * MIN) }] });
  assert.equal(logged?.iobUnits, alone?.iobUnits);
});

test("hypo récente : mesure sous 70 ou resucrage noté", () => {
  const fromCurve = ctx({}, { recentReadings: [{ t: NOW - 45 * MIN, value: 62 }, { t: NOW - 15 * MIN, value: 140 }] });
  assert.equal(Math.round(fromCurve?.minutesSinceLow ?? -1), 45);
  const fromLog = ctx({ hypoEvents: [{ detectedAt: iso(70 * MIN), consumedAt: iso(65 * MIN) }] });
  assert.equal(Math.round(fromLog?.minutesSinceLow ?? -1), 65);
  assert.equal(ctx({})?.minutesSinceLow, null);
});

test("séance déclarée : en cours ou dans les 2 h → sport prévu", () => {
  const session = (startMsFromNow: number, extra: Record<string, unknown> = {}) => ({
    id: "s1",
    sportKey: "course",
    family: "running",
    startAt: new Date(NOW + startMsFromNow).toISOString(),
    plannedDurationMin: 45,
    ...extra,
  });
  assert.equal(ctx({ declaredSportSessions: [session(60 * MIN)] })?.sportSoon, true);
  assert.equal(ctx({ declaredSportSessions: [session(-20 * MIN)] })?.sportSoon, true);
  assert.equal(ctx({ declaredSportSessions: [session(4 * HOUR)] })?.sportSoon, false);
  assert.equal(ctx({ declaredSportSessions: [session(-3 * HOUR)] })?.sportSoon, false);
  assert.equal(
    ctx({ declaredSportSessions: [session(30 * MIN, { cancelledAt: iso(5 * MIN) })] })?.sportSoon,
    false,
  );
});

test("course terminée il y a 1 h → correction réduite", () => {
  const c = ctx({
    declaredSportSessions: [
      {
        id: "s2",
        sportKey: "course",
        family: "running",
        startAt: iso(2 * HOUR),
        plannedDurationMin: 60,
        actualDurationMin: 60,
        endedAt: iso(1 * HOUR),
      },
    ],
  });
  assert.equal(c?.sportSoon, false);
  assert.ok((c?.exerciseReductionPct ?? 0) > 0, `réduction ${c?.exerciseReductionPct}`);
});
