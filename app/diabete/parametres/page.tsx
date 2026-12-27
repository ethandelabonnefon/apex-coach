"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useStore } from "@/lib/store";
import {
  DEFAULT_FAT_COVERAGE_TIERS,
  normalizeCoveragePct,
  FAT_COVERAGE_MIN_G,
  FAT_TIER_HIGH_G,
  FAT_TIER_VERY_HIGH_G,
  DEFAULT_NIGHT_COVERAGE,
  nightCoverageRawUnits,
  normalizeKcalPerUnit,
  NIGHT_KCAL_PER_UNIT_MIN,
  NIGHT_KCAL_PER_UNIT_MAX,
  NIGHT_CAP_MAX_U,
  NIGHT_MIN_KCAL_MAX,
} from "@/lib/fat-coverage";
import { DIABETES_CONFIG } from "@/lib/constants";
import { MEAL_CORRECTION_MIN_ISF } from "@/lib/insulin-calculator";
import type { InsulinRatio } from "@/types";
import { StoreBackupPanel } from "@/components/diabete/StoreBackupPanel";
import { Badge } from "@/components/ui/Badge";
import WhoopConnection from "@/components/whoop/WhoopConnection";
import DeviceSettings from "@/components/diabete/DeviceSettings";
import { REDUCE_MAX_UNITS as BASAL_MAX_STEP_U } from "@/lib/basal-advisor";
import {
  Check,
  ChevronRight,
  AlertTriangle,
  Pencil,
  RotateCcw,
  X,
  Copy,
  Trash2,
  History,
  Download,
} from "lucide-react";

// ─── Mon programme fixe (4 ratios) ─────────────────
// Présenté en phrase naturelle. L'utilisateur peut éditer la valeur uniquement.
const MEAL_SLOTS: Array<{
  mealKey: "morning" | "lunch" | "snack" | "dinner";
  label: string;
  sentenceSuffix: string;
  timeStart: string;
  timeEnd: string;
}> = [
  { mealKey: "morning", label: "Petit-déjeuner", sentenceSuffix: "le matin", timeStart: "07:00", timeEnd: "10:00" },
  { mealKey: "lunch", label: "Déjeuner", sentenceSuffix: "à midi", timeStart: "12:00", timeEnd: "14:00" },
  { mealKey: "snack", label: "Goûter", sentenceSuffix: "au goûter", timeStart: "15:00", timeEnd: "17:00" },
  { mealKey: "dinner", label: "Dîner", sentenceSuffix: "au dîner", timeStart: "19:00", timeEnd: "21:00" },
];

// ─── Helpers de conversion ─────────────────
function gPerUtoUper10g(gPerU: number): number {
  if (!gPerU || gPerU <= 0) return 1;
  return 10 / gPerU;
}
function uPer10gToGperU(uPer10g: number): number {
  if (!uPer10g || uPer10g <= 0) return 10;
  return 10 / uPer10g;
}
function formatU(value: number, decimals = 1): string {
  const rounded = Math.round(value * 10) / 10;
  if (rounded === Math.floor(rounded)) return String(rounded);
  return rounded.toFixed(decimals).replace(".", ",");
}
/** Accepte `1,5` ou `1.5` (saisie française) */
function parseFrenchNumber(raw: string): number {
  const cleaned = raw.replace(",", ".").trim();
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

// ═══════════════════════════════════════════════════════
// RatioSentence — phrase éditable pour un créneau
// Fix Phase 9 :
//  - sync `draft` avec la prop via useEffect (corrige le stale state
//    qui rendait l'input inmodifiable après sauvegarde)
//  - input qui accepte la virgule (1,5) ET le point (1.5)
//  - bouton pencil visible par défaut sur mobile (pas d'hover-only)
// ═══════════════════════════════════════════════════════
function RatioSentence({
  slot,
  unitsPer10g,
  onSave,
}: {
  slot: (typeof MEAL_SLOTS)[number];
  unitsPer10g: number;
  onSave: (value: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string>(() => formatU(unitsPer10g));

  // Sync draft quand la prop change (après save/migration/reset)
  useEffect(() => {
    if (!editing) {
      setDraft(formatU(unitsPer10g));
    }
  }, [unitsPer10g, editing]);

  const commit = () => {
    const parsed = parseFrenchNumber(draft);
    if (parsed > 0 && parsed <= 10) {
      onSave(Math.round(parsed * 10) / 10); // arrondi à 0.1 U
    } else {
      setDraft(formatU(unitsPer10g));
    }
    setEditing(false);
  };

  const cancel = () => {
    setDraft(formatU(unitsPer10g));
    setEditing(false);
  };

  const unitWord = unitsPer10g === 1 ? "unité" : "unités";

  return (
    <div className="surface-2 rounded-2xl p-4 sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm sm:text-base text-text-secondary leading-relaxed flex-1 min-w-0">
          {editing ? (
            <span className="flex flex-wrap items-center gap-1">
              <input
                type="text"
                inputMode="decimal"
                autoFocus
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commit();
                  if (e.key === "Escape") cancel();
                }}
                className="num w-16 bg-bg-secondary border border-diabete/50 rounded-lg px-2 py-1.5 text-lg font-semibold text-diabete focus:outline-none focus:border-diabete"
              />
              <span className="text-diabete font-semibold">
                {unitWord} pour 10g de glucide
              </span>
              <span className="text-text-primary">{slot.sentenceSuffix}</span>
            </span>
          ) : (
            <>
              <span className="num text-2xl sm:text-3xl font-semibold text-diabete mr-1">
                {formatU(unitsPer10g)}
              </span>
              <span className="text-diabete font-medium">
                {unitWord} pour 10g de glucide
              </span>{" "}
              <span className="text-text-primary font-medium">{slot.sentenceSuffix}</span>
            </>
          )}
        </p>

        {editing ? (
          <div className="flex gap-1 flex-shrink-0">
            <button
              onClick={commit}
              className="p-2 rounded-lg bg-diabete/15 text-diabete hover:bg-diabete/25 transition-colors tap-scale"
              aria-label="Valider"
            >
              <Check className="w-4 h-4" />
            </button>
            <button
              onClick={cancel}
              className="p-2 rounded-lg text-text-tertiary hover:text-text-secondary hover:bg-bg-hover transition-colors tap-scale"
              aria-label="Annuler"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <button
            onClick={() => setEditing(true)}
            className="p-2 rounded-lg text-text-tertiary hover:text-diabete hover:bg-diabete/10 transition-colors tap-scale flex-shrink-0"
            aria-label="Modifier"
          >
            <Pencil className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════
// Page principale
// ═══════════════════════════════════════════════════════
export default function DiabeteParametresPage() {
  const {
    diabetesConfig,
    updateDiabetesConfig,
    setActiveRatioProfile,
    duplicateRatioProfile,
    updateRatioProfile,
    deleteRatioProfile,
    profile: userProfile,
    updateProfile: updateUserProfile,
    hypoEvents,
    clearHypoEvents,
  } = useStore();
  const [saved, setSaved] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [hypoCleared, setHypoCleared] = useState(false);

  // Profils (Phase 10a) ─────────────────────────────────────────────
  const profiles = diabetesConfig.profiles ?? [];
  const activeProfileId = diabetesConfig.activeProfileId;
  const activeProfile = profiles.find((p) => p.id === activeProfileId);

  const [newProfileName, setNewProfileName] = useState("");
  const [creatingProfile, setCreatingProfile] = useState(false);
  const [renamingProfile, setRenamingProfile] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [confirmDeleteProfile, setConfirmDeleteProfile] = useState<string | null>(null);

  // Basal — affiché au niveau du profil actif (source de vérité = profile.basalDose)
  const [basalDraft, setBasalDraft] = useState<string>(
    () => (activeProfile?.basalDose ?? userProfile.basalDose).toString(),
  );
  const [editingBasal, setEditingBasal] = useState(false);

  useEffect(() => {
    if (!editingBasal) {
      setBasalDraft((activeProfile?.basalDose ?? userProfile.basalDose).toString());
    }
  }, [activeProfile?.basalDose, userProfile.basalDose, editingBasal]);

  const commitBasal = () => {
    const parsed = parseFrenchNumber(basalDraft);
    if (parsed >= 0 && parsed <= 100 && activeProfile) {
      // Garde-fou (16/11/2026) : la lente se règle par marches de 2 U au
      // plus. Un saut plus grand reste possible, mais pas par mégarde.
      const current = activeProfile.basalDose ?? userProfile.basalDose;
      const next = Math.round(parsed * 2) / 2;
      const jump = Math.abs(next - current);
      if (jump > BASAL_MAX_STEP_U) {
        const ok = confirm(
          `Tu passes ta lente de ${formatU(current, 1)} U à ${formatU(next, 1)} U : ${formatU(jump, 1)} U d'un coup.\n\n` +
            `L'app conseille des marches de ${BASAL_MAX_STEP_U} U au plus, puis 3 jours d'observation : ` +
            "avec un saut plus grand, on ne sait pas si la bonne dose était entre les deux.\n\n" +
            "Appliquer quand même ?",
        );
        if (!ok) {
          setEditingBasal(false);
          return;
        }
      }
      updateRatioProfile(activeProfile.id, { basalDose: Math.round(parsed * 2) / 2 });
      // Sync aussi UserProfile pour la cohérence (la route /profil lit userProfile.basalDose)
      updateUserProfile({ basalDose: Math.round(parsed * 2) / 2 });
    }
    setEditingBasal(false);
  };

  const handleCreateProfile = () => {
    const name = newProfileName.trim();
    if (!name || !activeProfile) return;
    duplicateRatioProfile(activeProfile.id, name);
    setNewProfileName("");
    setCreatingProfile(false);
    flash();
  };

  const handleRename = (profileId: string) => {
    const name = renameDraft.trim();
    if (!name) return;
    updateRatioProfile(profileId, { name });
    setRenamingProfile(null);
    setRenameDraft("");
    flash();
  };

  const handleDeleteProfile = (profileId: string) => {
    deleteRatioProfile(profileId);
    setConfirmDeleteProfile(null);
    flash();
  };

  // General settings (local draft, commité au bouton "Sauvegarder")
  const [unitsPer50mg, setUnitsPer50mg] = useState<string>(
    formatU(50 / diabetesConfig.insulinSensitivityFactor, 2),
  );
  const [targetGlucose, setTargetGlucose] = useState(diabetesConfig.targetGlucose);
  const [targetMin, setTargetMin] = useState(diabetesConfig.targetRange.min);
  const [targetMax, setTargetMax] = useState(diabetesConfig.targetRange.max);
  const [activeDuration, setActiveDuration] = useState(diabetesConfig.insulinActiveDuration);

  // Re-sync si le config change côté store (ex: après migration/reset)
  useEffect(() => {
    setUnitsPer50mg(formatU(50 / diabetesConfig.insulinSensitivityFactor, 2));
    setTargetGlucose(diabetesConfig.targetGlucose);
    setTargetMin(diabetesConfig.targetRange.min);
    setTargetMax(diabetesConfig.targetRange.max);
    setActiveDuration(diabetesConfig.insulinActiveDuration);
  }, [diabetesConfig]);

  const existingRatios = diabetesConfig.insulinRatios || [];

  const getRatioForSlot = (mealKey: string): InsulinRatio | null => {
    return existingRatios.find((r) => r.mealKey === mealKey) || null;
  };

  const getUnitsPer10g = (mealKey: string): number => {
    const existing = getRatioForSlot(mealKey);
    if (existing && existing.ratio > 0) return gPerUtoUper10g(existing.ratio);
    // Fallback legacy (morning, lunch, snack, dinner)
    const legacy = (diabetesConfig.ratios as Record<string, number | undefined>)[mealKey];
    if (legacy && legacy > 0) return gPerUtoUper10g(legacy);
    return 1;
  };

  const handleUpdateSlot = (mealKey: string, newUnitsPer10g: number) => {
    const slot = MEAL_SLOTS.find((s) => s.mealKey === mealKey);
    if (!slot) return;

    const newGperU = uPer10gToGperU(newUnitsPer10g);

    const newRatio: InsulinRatio = {
      id: getRatioForSlot(mealKey)?.id || `r-${mealKey}`,
      label: slot.label,
      mealKey: slot.mealKey,
      timeStart: slot.timeStart,
      timeEnd: slot.timeEnd,
      ratio: newGperU,
    };

    // Reconstruire la liste en gardant les 4 slots (crée les manquants)
    const newRatios: InsulinRatio[] = MEAL_SLOTS.map((s) => {
      if (s.mealKey === mealKey) return newRatio;
      const existing = getRatioForSlot(s.mealKey);
      if (existing) return existing;
      return {
        id: `r-${s.mealKey}`,
        label: s.label,
        mealKey: s.mealKey,
        timeStart: s.timeStart,
        timeEnd: s.timeEnd,
        ratio: uPer10gToGperU(getUnitsPer10g(s.mealKey)),
      };
    });

    // Sync legacy `ratios` (toutes les clés — Phase 9 inclut snack)
    const legacy = {
      morning: newRatios.find((r) => r.mealKey === "morning")?.ratio ?? diabetesConfig.ratios.morning,
      lunch: newRatios.find((r) => r.mealKey === "lunch")?.ratio ?? diabetesConfig.ratios.lunch,
      snack: newRatios.find((r) => r.mealKey === "snack")?.ratio ?? diabetesConfig.ratios.snack,
      dinner: newRatios.find((r) => r.mealKey === "dinner")?.ratio ?? diabetesConfig.ratios.dinner,
    };

    updateDiabetesConfig({
      insulinRatios: newRatios,
      ratios: legacy,
    });
    flash();
  };

  const handleSaveSettings = () => {
    const per50 = parseFrenchNumber(unitsPer50mg);
    if (per50 <= 0) return;
    const isf = 50 / per50;
    updateDiabetesConfig({
      insulinSensitivityFactor: isf,
      targetGlucose,
      targetRange: { min: targetMin, max: targetMax },
      insulinActiveDuration: activeDuration,
    });
    flash();
  };

  const handleResetRatios = () => {
    updateDiabetesConfig({
      insulinRatios: [...DIABETES_CONFIG.insulinRatios],
      ratios: { ...DIABETES_CONFIG.ratios },
      insulinSensitivityFactor: DIABETES_CONFIG.insulinSensitivityFactor,
    });
    setConfirmReset(false);
    flash();
  };

  const flash = () => {
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };

  // Remise à zéro de l'apprentissage hypo (sept. 2026) — périmètre STRICT :
  // uniquement hypoEvents. confirm() natif obligatoire avant une suppression
  // irréversible de données de santé.
  const handleClearHypoEvents = () => {
    const n = hypoEvents.length;
    const confirmed = window.confirm(
      `Effacer ${n} événement${n > 1 ? "s" : ""} d'hypoglycémie ?\n\n` +
        "Ceci supprime définitivement ton historique d'hypos (glycémie de départ, glucides consommés, évaluation) — la donnée qui alimente ton GRG personnel appris.\n\n" +
        "Ça ne touche à RIEN d'autre : tes injections, tes séances de sport, tes glucides, tes glycémies, tes repas et tes diagnostics restent intacts.\n\n" +
        "Cette action est irréversible.",
    );
    if (!confirmed) return;
    clearHypoEvents();
    setHypoCleared(true);
    setTimeout(() => setHypoCleared(false), 4000);
  };

  // Export des données (sauvegarde manuelle + entrée du backtest, sept. 2026) —
  // le store persiste sous "apex-coach-storage" sans partialize, donc tout
  // l'état vit dans localStorage. On l'exporte tel quel : c'est ce qui en
  // fait une vraie sauvegarde. Forme du fichier = contrat consommé par le
  // backtest (Task 5) : { exportedAt, version, state }.
  //
  // Fix round 1 (sept. 2026) : Ethan utilise l'app surtout en PWA installée
  // sur iPhone. En mode standalone iOS, un <a download> sur une URL blob est
  // peu fiable (rien ne se passe, ou le fichier s'ouvre dans un visualiseur
  // sans bouton "Enregistrer"). Le chemin fiable sur Safari iOS 15+ est la
  // Web Share API avec fichier (feuille de partage native → Fichiers,
  // AirDrop, Mail). On tente le partage natif quand la plateforme peut
  // spécifiquement partager CE fichier, et on retombe sur le téléchargement
  // classique sinon (desktop, ou tout échec de partage autre qu'une
  // annulation utilisateur).
  const handleExportData = async () => {
    let payload: { exportedAt: string; version: number; state: unknown };
    try {
      const raw = localStorage.getItem("apex-coach-storage");
      if (!raw) {
        alert("Aucune donnée à exporter sur cet appareil.");
        return;
      }
      const parsed = JSON.parse(raw) as { state?: unknown; version?: number };
      payload = {
        exportedAt: new Date().toISOString(),
        version: parsed.version ?? 3,
        state: parsed.state ?? null,
      };
    } catch {
      alert("Export impossible — les données locales sont illisibles.");
      return;
    }

    const filename = `apex-coach-export-${new Date().toISOString().slice(0, 10)}.json`;
    const json = JSON.stringify(payload, null, 2);
    const file = new File([json], filename, { type: "application/json" });

    // navigator.canShare({ files }) — pas juste navigator.share, qui existe
    // sur des plateformes incapables de partager des fichiers — confirme que
    // CE fichier est partageable avant de tenter le partage natif.
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: "Export Apex Coach" });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          // Utilisateur a fermé/annulé la feuille de partage : pas une erreur.
          return;
        }
        // Tout autre échec du partage : on continue vers le téléchargement classique.
      }
    }

    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // ─── Couverture des lipides (sept. 2026) ───────────────────────────
  const fatTiers = diabetesConfig.fatCoverageTiers ?? DEFAULT_FAT_COVERAGE_TIERS;
  const [fatTierError, setFatTierError] = useState<string | null>(null);

  function handleFatTierChange(key: "moderate" | "high" | "veryHigh", raw: string) {
    setFatTierError(null);
    if (raw.trim() === "") return;
    const pct = normalizeCoveragePct(Number(raw.replace(",", ".")) / 100);
    if (pct === null) {
      setFatTierError("Un palier doit rester entre 0 et 40 %.");
      return;
    }
    updateDiabetesConfig({ fatCoverageTiers: { ...fatTiers, [key]: pct } });
  }

  // ─── Couverture de nuit par les kcal (déc. 2026) ───────────────────
  const night = diabetesConfig.nightCoverage ?? DEFAULT_NIGHT_COVERAGE;
  const [nightError, setNightError] = useState<string | null>(null);

  function handleNightChange(
    key: "enabled" | "kcalPerUnit" | "capU" | "minKcal",
    raw: string | boolean,
  ) {
    setNightError(null);
    if (key === "enabled") {
      updateDiabetesConfig({ nightCoverage: { ...night, enabled: Boolean(raw) } });
      return;
    }
    if (typeof raw !== "string" || raw.trim() === "") return;
    const n = Number(raw.replace(",", "."));
    if (!Number.isFinite(n)) return;

    // Chaque borne est un garde-fou, pas une coquetterie : une faute de
    // frappe ici (un zéro oublié sur « calories par unité ») multiplierait
    // la dose de nuit par dix.
    if (key === "kcalPerUnit") {
      if (normalizeKcalPerUnit(n) === null) {
        setNightError(
          `Les calories par unité doivent rester entre ${NIGHT_KCAL_PER_UNIT_MIN} et ${NIGHT_KCAL_PER_UNIT_MAX}.`,
        );
        return;
      }
      updateDiabetesConfig({ nightCoverage: { ...night, kcalPerUnit: Math.round(n) } });
      return;
    }
    if (key === "capU") {
      if (n < 0 || n > NIGHT_CAP_MAX_U) {
        setNightError(`Le plafond doit rester entre 0 et ${NIGHT_CAP_MAX_U} U.`);
        return;
      }
      updateDiabetesConfig({ nightCoverage: { ...night, capU: Math.round(n) } });
      return;
    }
    if (n < 0 || n > NIGHT_MIN_KCAL_MAX) {
      setNightError(`Le seuil doit rester entre 0 et ${NIGHT_MIN_KCAL_MAX} kcal.`);
      return;
    }
    updateDiabetesConfig({ nightCoverage: { ...night, minKcal: Math.round(n) } });
  }

  /** Aperçu du barème, pour qu'un réglage ne soit jamais saisi à l'aveugle. */
  function nightPreview(kcal: number): number {
    const raw = nightCoverageRawUnits(kcal, night);
    return Math.min(raw >= 0.5 ? Math.round(raw) : 0, Math.max(0, night.capU));
  }

  const isfInternal = diabetesConfig.insulinSensitivityFactor;

  return (
    <div className="max-w-[720px] mx-auto px-4 sm:px-6 py-5 lg:py-8 pb-32 stagger">
      {/* En-tête — plus de bouton « Retour » : la barre de navigation est
          toujours là, et un bouton de plus en haut n'apportait rien. */}
      <header className="mb-6">
        <p className="eyebrow">Diabète T1</p>
        <h1 className="h-title">Réglages</h1>
      </header>

      {saved && (
        <div className="mb-4 text-center">
          <Badge variant="success" size="sm">
            <Check className="w-3 h-3 mr-1" />
            Sauvegardé
          </Badge>
        </div>
      )}

      {/* ── Profils ratios (Sèche / PDM / Par défaut…) ── */}
      <section className="panel mb-4">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-[15px] font-semibold">Profil actif</h2>
            <p className="text-xs text-text-tertiary mt-1">
              Chaque profil stocke tes ratios, ton ISF et ta basale. Bascule pour la sèche ou la PDM.
            </p>
          </div>
          <Link
            href="/diabete/historique"
            className="shrink-0 flex items-center gap-1.5 text-[11px] text-text-tertiary hover:text-diabete transition-colors px-2 py-1.5 rounded-lg border border-border-subtle hover:border-diabete/30 tap-scale"
            title="Voir l'historique 30j"
          >
            <History className="w-3 h-3" />
            Historique
          </Link>
        </div>

        {/* Chips profils */}
        <div className="flex flex-wrap gap-2 mb-3">
          {profiles.map((p) => {
            const isActive = p.id === activeProfileId;
            const isRenaming = renamingProfile === p.id;
            if (isRenaming) {
              return (
                <div key={p.id} className="flex items-center gap-1 bg-bg-secondary border border-diabete/50 rounded-md px-3 py-1.5">
                  <input
                    autoFocus
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleRename(p.id);
                      if (e.key === "Escape") { setRenamingProfile(null); setRenameDraft(""); }
                    }}
                    className="bg-transparent text-xs text-text-primary outline-none w-24"
                  />
                  <button
                    onClick={() => handleRename(p.id)}
                    className="text-diabete hover:opacity-80"
                    aria-label="Valider"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => { setRenamingProfile(null); setRenameDraft(""); }}
                    className="text-text-tertiary hover:text-text-secondary"
                    aria-label="Annuler"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            }
            return (
              <button
                key={p.id}
                onClick={() => { if (!isActive) setActiveRatioProfile(p.id); flash(); }}
                onDoubleClick={() => { setRenamingProfile(p.id); setRenameDraft(p.name); }}
                className={`group flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium border transition-all tap-scale ${
                  isActive
                    ? "bg-diabete/15 border-diabete/40 text-diabete glow-accent-2"
                    : "bg-bg-tertiary border-border-subtle text-text-secondary hover:border-diabete/30 hover:text-text-primary"
                }`}
                title={isActive ? "Profil actif (double-clic pour renommer)" : "Cliquer pour activer (double-clic pour renommer)"}
              >
                {isActive && <Check className="w-3 h-3" />}
                <span>{p.name}</span>
                <span className="num text-[10px] opacity-70">
                  · {formatU(p.basalDose, 1)}U basal
                </span>
              </button>
            );
          })}

          {!creatingProfile ? (
            <button
              onClick={() => setCreatingProfile(true)}
              className="flex items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium border border-dashed border-border-default text-text-tertiary hover:text-diabete hover:border-diabete/40 tap-scale"
            >
              <Copy className="w-3 h-3" />
              Nouveau profil
            </button>
          ) : (
            <div className="flex items-center gap-1 bg-bg-secondary border border-diabete/50 rounded-md px-3 py-1.5">
              <input
                autoFocus
                placeholder="Nom du profil…"
                value={newProfileName}
                onChange={(e) => setNewProfileName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleCreateProfile();
                  if (e.key === "Escape") { setCreatingProfile(false); setNewProfileName(""); }
                }}
                className="bg-transparent text-xs text-text-primary outline-none w-28"
              />
              <button
                onClick={handleCreateProfile}
                className="text-diabete hover:opacity-80"
                aria-label="Créer"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => { setCreatingProfile(false); setNewProfileName(""); }}
                className="text-text-tertiary hover:text-text-secondary"
                aria-label="Annuler"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Infos du profil actif */}
        {activeProfile && (
          <div className="surface-2 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-xs text-text-tertiary">
                <span className="text-diabete font-medium">{activeProfile.name}</span>
                {activeProfile.description ? ` — ${activeProfile.description}` : ""}
              </p>
              {/* Basal editable inline */}
              <div className="mt-2 flex items-center gap-2 text-sm text-text-secondary">
                <span>Insuline lente :</span>
                {editingBasal ? (
                  <>
                    <input
                      type="text"
                      inputMode="decimal"
                      autoFocus
                      value={basalDraft}
                      onChange={(e) => setBasalDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") commitBasal();
                        if (e.key === "Escape") setEditingBasal(false);
                      }}
                      onBlur={commitBasal}
                      className="num w-16 bg-bg-secondary border border-diabete/50 rounded-lg px-2 py-1 text-base font-semibold text-diabete focus:outline-none"
                    />
                    <span className="text-text-secondary text-sm">U / soir</span>
                  </>
                ) : (
                  <button
                    onClick={() => setEditingBasal(true)}
                    className="flex items-center gap-1.5 group tap-scale"
                  >
                    <span className="num text-lg font-semibold text-diabete">
                      {formatU(activeProfile.basalDose, 1)}
                    </span>
                    <span className="text-sm text-text-secondary">U / soir</span>
                    <Pencil className="w-3 h-3 text-text-tertiary group-hover:text-diabete transition-colors" />
                  </button>
                )}
              </div>
            </div>
            {/* Supprimer profil (sauf si actif ou dernier) */}
            {profiles.length > 1 && activeProfile.id !== activeProfileId ? null : null}
          </div>
        )}

        {/* Liste des autres profils avec action supprimer */}
        {profiles.filter((p) => p.id !== activeProfileId).length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {profiles
              .filter((p) => p.id !== activeProfileId)
              .map((p) => (
                <button
                  key={p.id}
                  onClick={() => setConfirmDeleteProfile(p.id)}
                  className="flex items-center gap-1 text-[10px] text-text-tertiary hover:text-error transition-colors px-2 py-1 rounded-md border border-border-subtle hover:border-error/30 tap-scale"
                  title={`Supprimer le profil "${p.name}"`}
                >
                  <Trash2 className="w-2.5 h-2.5" />
                  {p.name}
                </button>
              ))}
          </div>
        )}

        {/* Confirm delete profile */}
        {confirmDeleteProfile && (() => {
          const target = profiles.find((p) => p.id === confirmDeleteProfile);
          if (!target) return null;
          return (
            <div className="mt-4 rounded-xl bg-error/10 border border-error/25 p-4">
              <p className="text-sm text-text-primary font-medium mb-1">
                Supprimer le profil « {target.name} » ?
              </p>
              <p className="text-xs text-text-tertiary mb-3">
                Les injections déjà enregistrées sous ce profil resteront dans l&apos;historique.
              </p>
              <div className="flex gap-2">
                <button
                  onClick={() => handleDeleteProfile(target.id)}
                  className="bg-error text-ink text-xs font-semibold px-3 py-2 rounded-lg hover:bg-error/90 transition-colors tap-scale"
                >
                  Oui, supprimer
                </button>
                <button
                  onClick={() => setConfirmDeleteProfile(null)}
                  className="text-xs text-text-secondary px-3 py-2 rounded-lg hover:text-text-primary transition-colors"
                >
                  Annuler
                </button>
              </div>
            </div>
          );
        })()}
      </section>

      {/* ── 4 ratios en phrases naturelles ── */}
      <section className="panel mb-4">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="flex-1">
            <h2 className="text-[15px] font-semibold">
              Ratios insuline / glucides
            </h2>
            <p className="text-xs text-text-tertiary mt-1">
              Tape l&apos;icône <Pencil className="inline w-3 h-3 mx-0.5" /> pour modifier.
              Accepte virgule ou point (ex : 1,5 ou 1.5).
            </p>
          </div>
          <button
            type="button"
            onClick={() => setConfirmReset(true)}
            className="shrink-0 flex items-center gap-1.5 text-[11px] text-text-tertiary hover:text-diabete transition-colors px-2 py-1.5 rounded-lg border border-border-subtle hover:border-diabete/30 tap-scale"
            title="Réinitialiser aux valeurs par défaut"
          >
            <RotateCcw className="w-3 h-3" />
            Réinitialiser
          </button>
        </div>

        <div className="space-y-2">
          {MEAL_SLOTS.map((slot) => (
            <RatioSentence
              key={slot.mealKey}
              slot={slot}
              unitsPer10g={getUnitsPer10g(slot.mealKey)}
              onSave={(value) => handleUpdateSlot(slot.mealKey, value)}
            />
          ))}
        </div>

        {confirmReset && (
          <div className="mt-4 rounded-xl bg-warning/10 border border-warning/25 p-4">
            <p className="text-sm text-text-primary font-medium mb-1">
              Réinitialiser les ratios ?
            </p>
            <p className="text-xs text-text-tertiary mb-3">
              Tes valeurs seront remplacées par les defaults Ethan : Matin 1,5 · Midi 1 · Goûter 1,2 · Soir 1 U pour 10g.
            </p>
            <div className="flex gap-2">
              <button
                onClick={handleResetRatios}
                className="bg-warning text-ink text-xs font-semibold px-3 py-2 rounded-lg hover:bg-warning/90 transition-colors tap-scale"
              >
                Oui, réinitialiser
              </button>
              <button
                onClick={() => setConfirmReset(false)}
                className="text-xs text-text-secondary px-3 py-2 rounded-lg hover:text-text-primary transition-colors"
              >
                Annuler
              </button>
            </div>
          </div>
        )}
      </section>

      {/* ── Couverture des lipides (sept. 2026) ──
          Les paliers du milieu sont INTERPOLÉS entre deux ancrages mesurés,
          pas observés : Ethan n'a aucun repas propre entre 45 et 60 g de
          lipides sur 90 jours. D'où le réglage — c'est aussi ce que
          recommande la littérature, qui donne une fourchette de 24 à 75 %
          à titrer individuellement. */}
      <section className="panel mb-4">
        <h2 className="text-base font-semibold text-text-primary mb-1">
          Couverture des lipides
        </h2>
        <p className="text-xs text-text-tertiary leading-snug mb-4">
          Part du bolus glucides ajoutée en 2<sup>e</sup> injection quand le repas
          est gras. En dessous de {FAT_COVERAGE_MIN_G} g de lipides, aucune
          injection. Les protéines n’entrent pas dans ce calcul.
        </p>
        <p className="text-[11px] text-warning leading-snug mb-4">
          Au dîner, baisser ces paliers ne descend pas sous ce que réclame la
          couverture de nuit ci-dessous — on garde le plus grand des deux. Pour
          revenir à ces paliers seuls, coupe l’interrupteur de la section
          suivante.
        </p>

        <div className="space-y-2">
          {([
            ["moderate", `${FAT_COVERAGE_MIN_G} à ${FAT_TIER_HIGH_G} g de lipides`],
            ["high", `${FAT_TIER_HIGH_G} à ${FAT_TIER_VERY_HIGH_G} g`],
            ["veryHigh", `${FAT_TIER_VERY_HIGH_G} g et plus`],
          ] as const).map(([key, label]) => (
            <div
              key={key}
              className="flex items-center justify-between gap-3 bg-bg-secondary border border-border-default rounded-xl px-3 py-2.5"
            >
              <span className="text-xs text-text-secondary">{label}</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={40}
                  step={1}
                  value={Math.round(fatTiers[key] * 100)}
                  onChange={(e) => handleFatTierChange(key, e.target.value)}
                  className="w-16 min-h-11 num text-base font-semibold text-center bg-bg-secondary border border-border-subtle rounded-lg text-text-primary"
                />
                <span className="text-xs text-text-tertiary">%</span>
              </div>
            </div>
          ))}
        </div>

        {fatTierError && <p className="mt-2 text-xs text-error">{fatTierError}</p>}

        <p className="mt-3 text-[11px] text-text-tertiary leading-snug">
          Le palier haut vient de ton dîner du 9 septembre : 25 % de ton bolus
          glucides donnaient les 4 U qu&apos;il fallait. Les deux autres sont
          des estimations — ajuste-les selon ce que tu observes.
        </p>
      </section>

      {/* ── Couverture de nuit par les kcal (déc. 2026) ──
          Le barème lipides ci-dessus est aveugle à la taille du repas. Mesuré
          sur 34 repas isolés : le besoin entre T+3h15 et T+10h est nul sous
          60 g de glucides et monte à ~2 U au-delà de 120 g, et ce sont les
          kcal qui le prédisent le mieux. Le rejeu sur 61 nuits dit que la
          règle coupe les hypers ET fait descendre plus souvent sous 80 —
          d'où l'interrupteur et le plafond, bien en vue. */}
      <section className="panel mb-4">
        <h2 className="text-base font-semibold text-text-primary mb-1">
          Couverture de nuit
        </h2>
        <p className="text-xs text-text-tertiary leading-snug mb-4">
          Pour les gros repas, la 2<sup>e</sup> injection se calcule sur les
          calories du repas et non sur les seuls lipides. On garde le plus
          grand des deux. La dose est revérifiée par la prédiction au moment
          de la faire, et réduite si ta glycémie ne la permet pas.
        </p>

        <label className="flex items-center justify-between gap-3 bg-bg-secondary border border-border-default rounded-xl px-3 py-2.5 mb-2">
          <span className="text-xs text-text-secondary">
            Activer le calcul par calories
          </span>
          <input
            type="checkbox"
            checked={night.enabled}
            onChange={(e) => handleNightChange("enabled", e.target.checked)}
            className="w-5 h-5 shrink-0 accent-[var(--color-diabete)]"
          />
        </label>

        <div className="space-y-2">
          {([
            ["kcalPerUnit", "Calories par unité", "kcal", 1],
            ["capU", "Plafond de la 2ᵉ injection", "U", 1],
            ["minKcal", "Rien en dessous de", "kcal", 50],
          ] as const).map(([key, label, unit, step]) => (
            <div
              key={key}
              className="flex items-center justify-between gap-3 bg-bg-secondary border border-border-default rounded-xl px-3 py-2.5"
            >
              <span className="text-xs text-text-secondary">{label}</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <input
                  type="number"
                  inputMode="numeric"
                  step={step}
                  value={night[key]}
                  onChange={(e) => handleNightChange(key, e.target.value)}
                  disabled={!night.enabled}
                  className="w-20 min-h-11 num text-base font-semibold text-center bg-bg-secondary border border-border-subtle rounded-lg text-text-primary disabled:opacity-40"
                />
                <span className="text-xs text-text-tertiary">{unit}</span>
              </div>
            </div>
          ))}
        </div>

        {nightError && <p className="mt-2 text-xs text-error">{nightError}</p>}

        <div className="mt-3 rounded-xl border border-border-default bg-bg-secondary px-3 py-2.5">
          <p className="label mb-1.5">Ce que ça donne</p>
          <div className="space-y-0.5">
            {[600, 1000, 1400, 1800].map((kcal) => (
              <div key={kcal} className="flex justify-between text-[11px]">
                <span className="text-text-tertiary num">{kcal} kcal</span>
                <span className="text-text-secondary num">
                  {nightPreview(kcal)} U
                </span>
              </div>
            ))}
          </div>
        </div>

        <p className="mt-3 text-[11px] text-text-tertiary leading-snug">
          Mesuré le 24 décembre sur tes repas. Rejoué sur 61 nuits : les nuits
          au-dessus de 200 passent de 26 à 15, mais les passages sous 70
          augmentent aussi. C&apos;est un compromis que tu as choisi — baisse
          le plafond ou coupe l&apos;interrupteur si tu fais des hypos.
        </p>
      </section>

      {/* ── Sensibilité & cibles ── */}
      <section className="panel mb-4">
        <h2 className="text-base font-semibold text-text-primary mb-4">
          Sensibilité &amp; cibles
        </h2>

        <div className="space-y-4">
          <div>
            <p className="label mb-1.5">Correction glycémique</p>
            <div className="flex items-center gap-2 flex-wrap">
              <input
                type="text"
                inputMode="decimal"
                value={unitsPer50mg}
                onChange={(e) => setUnitsPer50mg(e.target.value)}
                className="num w-20 bg-bg-secondary border border-border-subtle rounded-lg px-3 py-2 text-sm font-semibold text-text-primary focus:outline-none focus:border-diabete/50 transition-colors"
              />
              <span className="text-sm text-text-secondary">U pour</span>
              <span className="num text-sm font-semibold text-text-primary">50 mg/dL</span>
              <span className="text-sm text-text-secondary">au-dessus de la cible</span>
            </div>
            <p className="text-[11px] text-text-tertiary mt-1.5">
              Équivaut à : 1U fait baisser {formatU(isfInternal, 0)} mg/dL
            </p>
            {isfInternal < MEAL_CORRECTION_MIN_ISF && (
              <p className="text-[11px] text-text-tertiary mt-1">
                Avec un repas, la correction est plus douce : 1U pour {MEAL_CORRECTION_MIN_ISF} mg/dL.
                Tes repas pris au-dessus de {diabetesConfig.targetRange.max} ont souvent fini sous 70.
              </p>
            )}
          </div>

          <div>
            <p className="label mb-1.5">Glycémie cible</p>
            <div className="flex items-center gap-2">
              <input
                type="number"
                inputMode="numeric"
                value={targetGlucose}
                onChange={(e) => setTargetGlucose(Number(e.target.value))}
                min={70}
                max={150}
                className="num w-24 bg-bg-secondary border border-border-subtle rounded-lg px-3 py-2 text-sm font-semibold text-text-primary focus:outline-none focus:border-diabete/50 transition-colors"
              />
              <span className="text-sm text-text-secondary">mg/dL</span>
            </div>
          </div>

          <div>
            <p className="label mb-1.5">Plage cible (zone verte)</p>
            <div className="flex items-center gap-2">
              <input
                type="number"
                inputMode="numeric"
                value={targetMin}
                onChange={(e) => setTargetMin(Number(e.target.value))}
                min={50}
                max={100}
                className="num w-20 bg-bg-secondary border border-border-subtle rounded-lg px-3 py-2 text-sm font-semibold text-text-primary focus:outline-none focus:border-diabete/50 transition-colors"
              />
              <span className="text-text-tertiary">—</span>
              <input
                type="number"
                inputMode="numeric"
                value={targetMax}
                onChange={(e) => setTargetMax(Number(e.target.value))}
                min={140}
                max={250}
                className="num w-20 bg-bg-secondary border border-border-subtle rounded-lg px-3 py-2 text-sm font-semibold text-text-primary focus:outline-none focus:border-diabete/50 transition-colors"
              />
              <span className="text-sm text-text-secondary">mg/dL</span>
            </div>
          </div>

          <div>
            <p className="label mb-1.5">Durée d&apos;action de l&apos;insuline</p>
            <div className="flex items-center gap-2">
              <input
                type="number"
                inputMode="numeric"
                value={activeDuration}
                onChange={(e) => setActiveDuration(Number(e.target.value))}
                min={120}
                max={360}
                step={15}
                className="num w-24 bg-bg-secondary border border-border-subtle rounded-lg px-3 py-2 text-sm font-semibold text-text-primary focus:outline-none focus:border-diabete/50 transition-colors"
              />
              <span className="text-sm text-text-secondary">
                minutes
                <span className="num text-text-tertiary ml-1">
                  ({(activeDuration / 60).toFixed(1)}h)
                </span>
              </span>
            </div>
          </div>

          <button
            onClick={handleSaveSettings}
            className="bg-diabete text-ink text-sm font-semibold px-4 py-2.5 rounded-xl hover:bg-diabete/90 transition-colors tap-scale"
          >
            Sauvegarder les paramètres
          </button>
        </div>
      </section>

      {/* ── Apparence & matériel (ex-page Profil) ── */}
      <DeviceSettings />

      {/* ── Connexion Whoop (Phase F2) ── */}
      <WhoopConnection />
      <Link
        href="/whoop"
        className="-mt-2 mb-4 flex h-11 items-center justify-between rounded-lg border border-border-default bg-bg-secondary px-4 text-sm font-medium text-text-primary hover:bg-bg-hover transition-colors"
      >
        Voir mes données Whoop (récupération, effort, sommeil)
        <ChevronRight className="w-4 h-4 text-text-tertiary" />
      </Link>

      {/* ── Export des données (sauvegarde manuelle, sept. 2026) ──
          Action sûre : carte dédiée, volontairement séparée de la zone
          dangereuse ci-dessous pour ne jamais se mêler visuellement à une
          suppression. Sert aussi d'entrée au backtest du modèle. */}
      <div className="mt-4">
        <StoreBackupPanel />
      </div>

      <section className="panel">
        <div className="panel-hd">
          <div className="flex items-center gap-2">
            <Download className="w-4 h-4 text-diabete" />
            <h2>Exporter mes données</h2>
          </div>
        </div>
        <p className="text-xs text-text-tertiary mt-1 leading-snug">
          Télécharge tout ton historique en un fichier : injections, glucides, hypos, séances, réglages. Ta seule sauvegarde — le stockage du navigateur peut être vidé.
        </p>
        <button
          type="button"
          onClick={handleExportData}
          className="mt-3 flex items-center gap-1.5 bg-diabete/10 text-diabete text-xs font-semibold px-3 py-2 rounded-lg border border-diabete/30 hover:bg-diabete/20 transition-colors tap-scale"
        >
          <Download className="w-3.5 h-3.5" />
          Télécharger l&apos;export
        </button>
      </section>

      {/* ── Zone dangereuse : remise à zéro de l'apprentissage hypo (sept. 2026) ──
          Périmètre STRICT demandé par Ethan : UNIQUEMENT hypoEvents. Rien
          d'autre (injections, sport, glucides, glycémies, repas,
          diagnostics) n'est effacé. Pas d'option "tout effacer". */}
      <section className="panel mt-4 border border-error/25">
        <div className="panel-hd">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-error" />
            <h2>Zone dangereuse</h2>
          </div>
        </div>
        <p className="text-sm font-medium text-text-primary">
          Réinitialiser l&apos;apprentissage des hypoglycémies
        </p>
        <p className="text-xs text-text-tertiary mt-1 leading-snug">
          {/* Phrase assemblée en une fois : le découpage JSX autour des
              expressions de pluriel avalait l'espace au saut de ligne
              (« 0 événementd'hypoglycémie »). Sur l'étiquette d'une
              suppression définitive, la typo doit être irréprochable. */}
          {`Efface définitivement ${
            hypoEvents.length > 1
              ? `tes ${hypoEvents.length} événements d'hypoglycémie enregistrés`
              : hypoEvents.length === 1
                ? "ton événement d'hypoglycémie enregistré"
                : "l'historique d'hypoglycémie (actuellement vide)"
          } (glycémie de départ, glucides consommés, évaluation) — la donnée qui alimente ton GRG personnel appris. Ne touche à rien d'autre : injections, sport, glucides, glycémies, repas et diagnostics restent intacts.`}
        </p>
        <button
          type="button"
          onClick={handleClearHypoEvents}
          className="mt-3 flex items-center gap-1.5 bg-error/10 text-error text-xs font-semibold px-3 py-2 rounded-lg border border-error/30 hover:bg-error/20 transition-colors tap-scale"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Effacer l&apos;historique des hypoglycémies
        </button>
        {hypoCleared && (
          <p className="text-xs text-success mt-2">
            Historique des hypoglycémies effacé.
          </p>
        )}
      </section>
    </div>
  );
}
