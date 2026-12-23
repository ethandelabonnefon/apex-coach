/**
 * Accès en lecture seule pour un service tiers (Muse, déc. 2026) — logique pure.
 *
 * L'app n'a pas d'authentification : son adresse suffit pour lire la
 * sauvegarde et en écrire une autre. Plutôt que de confier cette adresse à
 * un tiers, on lui ouvre une seule route, `/api/lecture`, protégée par une
 * clé et limitée à trois listes : injections, glucides, réponses sur la lente.
 *
 * Les champs sont recopiés UN PAR UN (liste blanche) : un champ ajouté plus
 * tard au store ne sort jamais d'ici sans décision explicite. Les notes
 * libres, en particulier, ne sortent pas.
 *
 * Pur : aucun import « server-only », aucun React.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import type { LenteDay } from "@/lib/lente-reminder/decide";

/** Longueur minimale de la clé : en dessous, la route reste fermée. */
export const MIN_KEY_LENGTH = 32;
export const DEFAULT_DAYS = 14;
export const MAX_DAYS = 90;

const DAY_MS = 86_400_000;

/** Clé présentée : `Authorization: Bearer <clé>` ou `x-api-key: <clé>`.
 * Jamais dans l'adresse, qui finit dans les journaux et les historiques. */
export function readPresentedKey(headers: Headers): string | null {
  const bearer = headers.get("authorization")?.match(/^Bearer\s+(\S+)\s*$/i)?.[1];
  return bearer ?? (headers.get("x-api-key")?.trim() || null);
}

/** Comparaison à temps constant. Clé absente ou trop courte côté serveur → refus. */
export function isKeyValid(presented: string | null, expected: string | undefined): boolean {
  const want = expected?.trim();
  if (!presented || !want || want.length < MIN_KEY_LENGTH) return false;
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(presented), h(want));
}

export function parseDays(raw: string | null): number {
  const n = raw === null || raw.trim() === "" ? NaN : Math.floor(Number(raw));
  return Number.isFinite(n) ? Math.min(MAX_DAYS, Math.max(1, n)) : DEFAULT_DAYS;
}

type Row = Record<string, unknown>;

function rows(v: unknown): Row[] {
  return Array.isArray(v) ? v.filter((x): x is Row => !!x && typeof x === "object") : [];
}
function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function str(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

/** Lignes datées dans la fenêtre, de la plus récente à la plus ancienne. */
function inWindow(list: Row[], key: string, sinceMs: number): { row: Row; at: string }[] {
  return list
    .map((row) => ({ row, ms: Date.parse(String(row[key])) }))
    .filter((x) => Number.isFinite(x.ms) && x.ms >= sinceMs)
    .sort((a, b) => b.ms - a.ms)
    .map((x) => ({ row: x.row, at: new Date(x.ms).toISOString() }));
}

export function buildReadView(
  backup: { savedAt: string; timeZone?: string; state: Record<string, unknown> },
  lenteDays: LenteDay[],
  days: number,
  nowMs: number,
) {
  const sinceMs = nowMs - days * DAY_MS;
  const sinceDay = new Date(sinceMs).toISOString().slice(0, 10);
  return {
    lectureSeule: true,
    periodeJours: days,
    /** Les données datent de la dernière synchro du téléphone, pas de l'appel. */
    donneesDu: backup.savedAt,
    fuseau: backup.timeZone ?? null,
    injections: inWindow(rows(backup.state.insulinLogs), "injectedAt", sinceMs).map(({ row, at }) => ({
      date: at,
      unites: num(row.units),
      insuline: str(row.insulinType),
      repas: str(row.mealType),
      // Les glucides confirmés après le repas priment sur l'estimation.
      glucidesG: num(row.carbsConfirmedGrams) ?? num(row.carbsGrams),
      deuxiemeDose: row.isSplitDose === true,
    })),
    glucides: inWindow(rows(backup.state.carbEntries), "eatenAt", sinceMs).map(({ row, at }) => ({
      date: at,
      glucidesG: num(row.carbsGrams),
      libelle: str(row.label),
    })),
    lente: lenteDays
      .filter((d) => d.date >= sinceDay)
      .map((d) => ({
        soir: d.date,
        statut: { done: "faite", "not-yet": "pas encore", forgotten: "oubliee", pending: "sans reponse" }[d.status],
        reponduA: d.answeredAt && d.via !== "auto" ? new Date(d.answeredAt).toISOString() : null,
      })),
  };
}
