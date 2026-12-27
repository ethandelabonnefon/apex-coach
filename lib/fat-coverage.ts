/**
 * Couverture des lipides — 2ᵉ injection (sept. 2026).
 *
 * Remplace le calcul par FPU, qui mettait les calories des lipides ET des
 * protéines dans le même sac. Deux défauts mesurés sur les données d'Ethan :
 *
 *  1. Il se déclenchait sur les protéines. Sur son midi de sèche (60 g
 *     glucides, 15 g lipides, 60 g protéines), l'app réclamait 2 U deux
 *     heures plus tard alors qu'il n'en a aucun besoin — les 60 g de
 *     protéines pesaient 240 des 375 kcal du calcul. Sur 47 repas
 *     exploitables de son archive, les protéines ne montrent AUCUNE
 *     relation dose-effet sur la montée tardive : +29 mg/dL entre 0 et
 *     40 g, +83 entre 40 et 60, +30 au-delà de 60. Non monotone : du bruit.
 *
 *  2. Le montant était très surestimé. Sur son dîner du 9 septembre (109 g
 *     glucides, 63,7 g lipides) l'app réclamait 5 U ; il en a fait 3 et
 *     s'est réveillé à 146 pour une cible de 110, soit un besoin réel de
 *     ~3,5 U.
 *
 * Les lipides, eux, ont un effet réel et tardif : mesuré au point T+5 h,
 * 0 mg/dL entre 10 et 20 g, +12 entre 20 et 30, +59 entre 30 et 45, +89
 * au-delà — et le pic arrive souvent à T+7 h voire T+9 h.
 *
 * ⚠️ Les paliers intermédiaires (10 % et 18 %) sont INTERPOLÉS entre les
 * deux ancrages mesurés, pas observés : Ethan n'a aucun repas propre entre
 * 45 et 60 g de lipides sur 90 jours. C'est pour cela qu'ils sont réglables.
 */

/** Barème par défaut : lipides du repas → part du bolus glucides. */
export interface FatCoverageTiers {
  /** 30–45 g de lipides. Ancré sur l'archive (montée de 0,4 à 0,8 U). */
  moderate: number;
  /** 45–60 g. Interpolé. */
  high: number;
  /** ≥ 60 g. Ancré sur la nuit du 9 septembre (3,5 U sur 14,2 U). */
  veryHigh: number;
}

export const DEFAULT_FAT_COVERAGE_TIERS: FatCoverageTiers = {
  moderate: 0.10,
  high: 0.18,
  veryHigh: 0.25,
};

/** Sous ce seuil, aucune 2ᵉ injection. Seuil « high-fat » de la littérature. */
export const FAT_COVERAGE_MIN_G = 30;
export const FAT_TIER_HIGH_G = 45;
export const FAT_TIER_VERY_HIGH_G = 60;

/** Plafond absolu conservé de l'ancien modèle (sécurité MDI). */
export const FAT_COVERAGE_ABSOLUTE_CAP_U = 8;

/** En deçà, on ne propose pas d'injection : une demi-unité ne vaut pas un rappel. */
const MIN_MEANINGFUL_UNITS = 0.5;

/** Bornes de saisie d'un palier. Au-delà de 40 %, une faute de frappe
 *  produirait une hypoglycémie sévère. */
export const FAT_COVERAGE_MIN_PCT = 0;
export const FAT_COVERAGE_MAX_PCT = 0.4;

export interface FatCoverage {
  /** Unités de la 2ᵉ injection. 0 = pas de 2ᵉ injection. */
  units: number;
  /** Délai (min) après le repas. */
  delayMinutes: number;
  /** Part du bolus glucides retenue (0 si sous le seuil de lipides). */
  pctApplied: number;
  /** Valeur avant arrondi — pour la transparence UI. */
  rawUnits: number;
  /** Le plafond absolu a-t-il mordu ? */
  capped: boolean;
}

/** Part du bolus glucides pour une quantité de lipides donnée. */
export function fatCoveragePct(fatGrams: number, tiers: FatCoverageTiers): number {
  if (!Number.isFinite(fatGrams) || fatGrams < FAT_COVERAGE_MIN_G) return 0;
  if (fatGrams < FAT_TIER_HIGH_G) return tiers.moderate;
  if (fatGrams < FAT_TIER_VERY_HIGH_G) return tiers.high;
  return tiers.veryHigh;
}

/**
 * Délai de la 2ᵉ injection. La courbe du 9 septembre montre que la montée
 * commence 2 h 30 après un repas à 64 g de lipides — le décalage est réel,
 * seul le montant était faux. Piloté par les lipides, comme le reste.
 */
export function fatCoverageDelayMinutes(fatGrams: number): number {
  return fatGrams >= FAT_TIER_VERY_HIGH_G ? 150 : 120;
}

/**
 * Calcule la 2ᵉ injection à partir des lipides du repas et du bolus glucides.
 *
 * Les protéines ne sont volontairement PAS un paramètre : elles ne doivent
 * plus pouvoir influencer la dose. Le jour où quelqu'un voudra les
 * réintroduire, il devra changer cette signature — et donc y réfléchir.
 */
export function computeFatCoverage(input: {
  fatGrams: number;
  /** Bolus glucides du repas (U), avant correction et tendance. */
  carbBolusUnits: number;
  tiers?: FatCoverageTiers;
}): FatCoverage {
  const tiers = input.tiers ?? DEFAULT_FAT_COVERAGE_TIERS;
  const pct = fatCoveragePct(input.fatGrams, tiers);
  const carbBolus = Number.isFinite(input.carbBolusUnits)
    ? Math.max(0, input.carbBolusUnits)
    : 0;

  const rawUnits = carbBolus * pct;
  if (pct === 0 || rawUnits < MIN_MEANINGFUL_UNITS) {
    return { units: 0, delayMinutes: 0, pctApplied: pct, rawUnits, capped: false };
  }

  // Arrondi au PLUS PROCHE, jamais au-dessus : sur une pizza à 30 g de
  // lipides, 1,04 U doit donner 1 U et non 2. L'ancien modèle utilisait
  // Math.ceil, ce qui gonflait systématiquement les petites doses.
  const rounded = Math.round(rawUnits);
  const units = Math.min(rounded, FAT_COVERAGE_ABSOLUTE_CAP_U);

  return {
    units,
    delayMinutes: fatCoverageDelayMinutes(input.fatGrams),
    pctApplied: pct,
    rawUnits,
    capped: rounded > FAT_COVERAGE_ABSOLUTE_CAP_U,
  };
}

/** Valide un palier saisi par l'utilisateur. `null` si hors bornes. */
export function normalizeCoveragePct(raw: number): number | null {
  if (!Number.isFinite(raw)) return null;
  if (raw < FAT_COVERAGE_MIN_PCT || raw > FAT_COVERAGE_MAX_PCT) return null;
  return Math.round(raw * 1000) / 1000;
}

/**
 * Charge tardive d'un repas, exprimée dans l'unité « FPU » historique, mais
 * pilotée par les **lipides seuls**.
 *
 * Le modèle de PRÉDICTION calculait cette charge comme
 * `(lipides×9 + protéines×4) / 100` — la même formule que l'ancien modèle de
 * dose. Sur le midi de sèche d'Ethan (15 g de lipides, 60 g de protéines),
 * il prédisait ainsi +63 mg/dL de montée tardive, dont **+40 attribuables aux
 * seules protéines** — une montée que ses 47 repas exploitables disent
 * inexistante.
 *
 * Conséquences vérifiées de cette sur-prédiction : le plan de nuit pouvait
 * proposer une correction pour une montée qui n'arrive pas, et le
 * plafonnement de dose protégeait moins (croyant la glycémie plus haute
 * qu'elle ne sera, il ne rabotait pas quand il l'aurait fallu).
 *
 * Cette fonction est la définition UNIQUE partagée par le calcul de dose, la
 * prédiction 8 h, la tuile des glucides actifs et le plan de nuit. Ces quatre
 * modules en avaient chacun leur copie ; elles ont divergé dès que l'une a
 * changé.
 */
export function lateFatLoad(fatGrams: number): number {
  if (!Number.isFinite(fatGrams) || fatGrams <= 0) return 0;
  return (fatGrams * 9) / 100;
}

// ─── Couverture de nuit par les kcal (décembre 2026) ────────────────────
//
// Le barème lipides ci-dessus est AVEUGLE À LA TAILLE DU REPAS : il prend
// un pourcentage du bolus glucides dès 30 g de lipides, et rien en dessous.
// Sur le dîner du 23/12/2026 (210 g de glucides, 39 g de lipides, 97 g de
// protéines, 1 579 kcal) il a donc proposé 1 U — palier bas, 10 % de
// 13,2 U — pour une nuit qui a fini à 244 mg/dL malgré 5 U rattrapées à la
// main à 00 h 50 puis 06 h 10.
//
// ─── Ce qui a été mesuré le 24/12/2026 ────────────────────────────────
// Besoin d'insuline découpé en deux phases sur les repas isolés pendant
// 10 h, commencés entre 80 et 150 mg/dL (n = 34) :
//
//   phase 1 = repas → T+3h15 (ce que le ratio doit couvrir)
//   phase 2 = T+3h15 → T+10h (ce que cette 2ᵉ injection doit couvrir)
//
//   taille        n    phase 2 (U, médiane [IC 95 %])
//   15–60 g       6    −0,3  [−0,5 ; +0,6]   → RIEN
//   60–90 g      11    +1,0  [ 0,0 ; +1,4]
//   90–120 g      9    +1,2  [+0,6 ; +4,2]
//   120 g et +    8    +2,1  [+1,1 ; +6,5]
//
// Le besoin de nuit est donc nul en petite quantité et croît avec le
// repas. Ce qui le prédit le mieux, ce sont les **kcal** (Spearman +0,63,
// p < 0,001) — seul modèle dont le R² hors échantillon est positif
// (+0,12 ; MAE 1,37 U). Lipides seuls : rho +0,46, R² +0,05.
// Protéines : rho +0,58.
//
// ⚠️ Ce dernier chiffre contredit l'analyse de septembre 2026 citée en
// haut de ce fichier (« les protéines ne montrent AUCUNE relation
// dose-effet »). Les deux peuvent être vraies : septembre mesurait la
// MONTÉE DE GLYCÉMIE à T+5 h, décembre mesure le BESOIN D'INSULINE
// NOCTURNE sur 10 h. Ce n'est pas la même grandeur. C'est pourquoi le
// barème lipides n'est pas retiré : il reste le plancher.
//
// ─── Rejeu sur 61 nuits (contrefactuel équitable, dose posée à T+2h30) ──
//
//   règle                      U moy   nuits >200   max médian   min <70
//   aucune 2ᵉ injection         0,0      37/61         228        16/61
//   barème lipides (sept.)      0,7      26/61         172        26/61
//   kcal, plafond 4 U           1,4      15/61         144        40/61
//
// Sur les 20 nuits à plus de 110 g de glucides : 6/20 au-dessus de 200
// contre 11/20 avec le barème lipides.
//
// ⚠️ LE COÛT EST RÉEL ET ASSUMÉ. Le contrefactuel est linéaire en ISF : il
// retire `ISF × dose × activité` de la courbe observée, donc il EXAGÈRE
// les descentes quand la digestion est encore en cours — exactement la
// situation qu'on dose ici. Les hypos ci-dessus sont pessimistes, les
// baisses de pic optimistes, et le capteur seul ne permet pas de trancher.
// Ethan a choisi cette version en connaissance de cause le 24/12/2026,
// après avoir vu ces chiffres. Les garde-fous qui restent :
//   • le plafond `capU` (4 U par défaut) ;
//   • `minKcal`, qui éteint la règle sur les petits repas (où la mesure
//     dit franchement « rien ») ;
//   • le plafond prédictif plancher-80 (`capDoseByPrediction`) appliqué au
//     moment de prendre la 2ᵉ injection, pas seulement au moment du repas ;
//   • `enabled`, pour revenir au barème lipides seul sans redéploiement.

/** Paramètres de la couverture de nuit. Réglables dans /diabete/parametres. */
export interface NightCoverageParams {
  /** Coupe la règle sous ce seuil. Interrupteur, pas réglage de dose. */
  enabled: boolean;
  /** kcal par unité d'insuline de nuit. Mesuré : 426. */
  kcalPerUnit: number;
  /** Ordonnée à l'origine (U), retranchée. Mesuré : 0,62. */
  offsetU: number;
  /** Plafond absolu de la 2ᵉ injection (U). */
  capU: number;
  /** Sous ce total de calories, aucune 2ᵉ injection au titre des kcal. */
  minKcal: number;
  /**
   * Sous cette quantité de glucides, aucune 2ᵉ injection au titre des kcal.
   *
   * Nécessaire, et pas par prudence : la ligne « 15–60 g → −0,3 U
   * [−0,5 ; +0,6] » du tableau ci-dessus dit que le besoin de nuit est NUL
   * sur les petits repas. Sans ce seuil, le midi de sèche (60 g de
   * glucides, 15 g de lipides, 60 g de protéines = 615 kcal) redéclenche
   * 1 U — exactement l'injection inutile que la correction de septembre
   * 2026 avait supprimée, et qu'Ethan sautait tous les jours sans
   * conséquence. Les protéines passeraient par la porte des calories.
   */
  minCarbGrams: number;
}

/**
 * Ajustement mesuré le 24/12/2026 : U = kcal/426 − 0,62, plafond 4 U.
 * `minKcal` 500 et `minCarbGrams` 60 reprennent la ligne « 15–60 g →
 * rien » du tableau ci-dessus — les deux portes doivent être franchies.
 */
export const DEFAULT_NIGHT_COVERAGE: NightCoverageParams = {
  enabled: true,
  kcalPerUnit: 426,
  offsetU: 0.62,
  capU: 4,
  minKcal: 500,
  minCarbGrams: 60,
};

/** Bornes de saisie. Au-delà, une faute de frappe produit une hypo sévère. */
export const NIGHT_KCAL_PER_UNIT_MIN = 200;
export const NIGHT_KCAL_PER_UNIT_MAX = 1200;
export const NIGHT_CAP_MAX_U = 8;
export const NIGHT_MIN_KCAL_MAX = 2000;

/**
 * Délai de la 2ᵉ injection quand c'est la règle kcal qui commande (min).
 *
 * **195 min = la fin d'action du bolus du repas** (`DEFAULT_DIA_MIN`), et
 * c'est le cœur du réglage. La v1 posait la dose à 150 min, par simple
 * reprise du barème lipides. Ethan a contesté : « mon insuline agit
 * 3 heures, sur les 3 premières heures j'étais bien, le problème c'est
 * que la quantité se digère pendant des heures ». Mesuré le 24/12/2026
 * sur ses 32 dîners ≥ 90 g, il a raison deux fois :
 *
 *  - **son bolus est bon** : glycémie médiane à T+3 h 15 = 109 mg/dL,
 *    pile en cible. Le ratio n'est pas en cause (il refusait d'y toucher,
 *    la mesure lui donne raison) ;
 *  - **ça monte APRÈS** : du pic de la nuit à cette valeur, +55 mg/dL
 *    médians, une fois l'insuline du repas épuisée.
 *
 * Et surtout : pendant la phase 1 il DESCEND souvent dans les 50-60.
 * Poser la 2ᵉ dose à T+2 h 30 l'empilait sur la queue du bolus du repas,
 * en plein creux. Rejeu des deux moments, même dose, mêmes 32 nuits :
 *
 *     à T+2 h 30 : 25/32 nuits sous 70 · 6/32 au-dessus de 200
 *     à T+3 h 15 : 18/32 nuits sous 70 · 6/32 au-dessus de 200
 *
 * Même contrôle des pics, sept nuits d'hypo en moins. Sur SA nuit du
 * 23 décembre : minimum 59 à T+2 h 30, minimum 110 à T+3 h 15, pour un
 * pic identique.
 *
 * Plus tard est pire : à T+4 h les dépassements de 200 remontent à 10/32,
 * le pic s'est déjà formé. 195 min est le point haut, et ce n'est pas une
 * coïncidence — c'est l'instant exact où son insuline cesse d'agir.
 */
export const NIGHT_COVERAGE_DELAY_MIN = 195;

/** Calories du repas. Atwater : 4/9/4. */
export function mealKcal(carbGrams: number, fatGrams: number, proteinGrams: number): number {
  const g = (x: number) => (Number.isFinite(x) && x > 0 ? x : 0);
  return g(carbGrams) * 4 + g(fatGrams) * 9 + g(proteinGrams) * 4;
}

/** Besoin de nuit brut (U, non arrondi) pour un total de calories. */
export function nightCoverageRawUnits(kcal: number, params: NightCoverageParams): number {
  if (!params.enabled) return 0;
  if (!Number.isFinite(kcal) || kcal < params.minKcal) return 0;
  if (!Number.isFinite(params.kcalPerUnit) || params.kcalPerUnit <= 0) return 0;
  const raw = kcal / params.kcalPerUnit - params.offsetU;
  return raw > 0 ? raw : 0;
}

/**
 * Repas auxquels la règle kcal s'applique. **Le dîner, et lui seul.**
 *
 * Ce n'est pas une restriction de prudence, c'est le périmètre de la
 * mesure : le rejeu des 61 nuits ne contient que des repas du soir, et la
 * question posée — « combien faut-il pour passer la nuit » — n'a pas de
 * sens pour un déjeuner, qui sera suivi d'un goûter et d'un dîner avec
 * leurs propres bolus. Appliquer ce barème au midi reviendrait à doser sur
 * des données qu'on n'a pas.
 *
 * Le barème lipides, lui, continue de s'appliquer à tous les repas : il a
 * ses propres ancrages et n'est pas touché.
 */
export function nightCoverageAppliesTo(mealTime: string | undefined): boolean {
  return mealTime === "dinner";
}

/** Ce qui a décidé le montant, pour que l'UI puisse le dire. */
export type NightCoverageDriver = "none" | "fat" | "kcal";

export interface NightCoverage extends FatCoverage {
  /** Calories du repas retenues pour le calcul. */
  kcal: number;
  /** Quelle des deux règles a donné le montant final. */
  driver: NightCoverageDriver;
  /** Montant qu'aurait donné le seul barème lipides (U). */
  fatUnits: number;
  /** Montant qu'aurait donné la seule règle kcal (U, arrondi). */
  kcalUnits: number;
}

/**
 * 2ᵉ injection = **le plus grand des deux** barèmes : lipides (sept. 2026)
 * et kcal (déc. 2026).
 *
 * Le `max` et non un remplacement : un repas peut être gras sans être
 * calorique (30 g de lipides ≈ 270 kcal, sous `minKcal`), et le barème
 * lipides reste ancré sur des mesures qui lui sont propres. Il devient le
 * plancher ; la règle kcal prend le relais dès que le repas est gros.
 * Sur les 61 nuits du rejeu, c'est la règle kcal qui commande partout —
 * le plancher ne sert que pour ces cas de bord.
 *
 * Les protéines entrent ici, et seulement ici, par les calories. La
 * signature de `computeFatCoverage` reste volontairement sans protéines :
 * son barème à elle ne doit toujours pas pouvoir être déclenché par un
 * midi de sèche à 60 g de protéines (375 kcal → sous `minKcal`, donc 0 U
 * par cette voie aussi).
 */
export function computeNightCoverage(input: {
  carbGrams: number;
  fatGrams: number;
  proteinGrams: number;
  /** Bolus glucides du repas (U), avant correction et tendance. */
  carbBolusUnits: number;
  /** Créneau du repas. La règle kcal ne s'applique qu'au dîner. */
  mealTime?: string;
  tiers?: FatCoverageTiers;
  night?: Partial<NightCoverageParams>;
}): NightCoverage {
  const params: NightCoverageParams = { ...DEFAULT_NIGHT_COVERAGE, ...(input.night ?? {}) };
  const fat = computeFatCoverage({
    fatGrams: input.fatGrams,
    carbBolusUnits: input.carbBolusUnits,
    tiers: input.tiers,
  });

  const kcal = mealKcal(input.carbGrams, input.fatGrams, input.proteinGrams);
  // Les trois portes de la règle kcal : le soir, un vrai repas en
  // glucides, et assez de calories. Aucune ne compense l'absence d'une autre.
  const carbs = Number.isFinite(input.carbGrams) ? input.carbGrams : 0;
  const gateOpen =
    nightCoverageAppliesTo(input.mealTime) && carbs >= params.minCarbGrams;
  const kcalRaw = gateOpen ? nightCoverageRawUnits(kcal, params) : 0;
  // Même arrondi que le barème lipides : au PLUS PROCHE, jamais au-dessus.
  const kcalRounded = kcalRaw >= MIN_MEANINGFUL_UNITS ? Math.round(kcalRaw) : 0;
  const cap = Math.max(0, Math.min(params.capU, NIGHT_CAP_MAX_U));
  const kcalUnits = Math.min(kcalRounded, cap);

  // `capU` est présenté à l'utilisateur comme « plafond de la 2ᵉ
  // injection ». Il doit donc plafonner la 2ᵉ injection, et pas seulement
  // la part kcal : sinon un dîner très gras passe par le barème lipides,
  // dont le plafond propre est de 8 U, et le réglage affiché ment. Quand
  // la règle de nuit ne s'applique pas (midi, petit repas), le barème
  // lipides garde son plafond historique — rien ne change pour lui.
  const raw = Math.max(fat.units, kcalUnits);
  const units = gateOpen && params.enabled ? Math.min(raw, cap) : raw;

  // Dès que la règle kcal réclame au moins autant que le barème lipides,
  // c'est elle qui commande — y compris à égalité. Sans ce « >= », un
  // dîner où les deux tombent sur le même chiffre garderait le délai du
  // barème lipides (2 h) au lieu des 2 h 30 du rejeu.
  const driver: NightCoverageDriver =
    units <= 0 ? "none" : kcalUnits > 0 && kcalUnits >= fat.units ? "kcal" : "fat";

  return {
    units,
    // Quand c'est la règle kcal qui commande, on pose la dose à l'instant
    // où le rejeu l'a posée. Sinon on garde le délai du barème lipides.
    delayMinutes:
      units <= 0
        ? 0
        : driver === "kcal"
          ? NIGHT_COVERAGE_DELAY_MIN
          : fat.delayMinutes,
    pctApplied: fat.pctApplied,
    rawUnits: Math.max(fat.rawUnits, kcalRaw),
    capped: units < raw || (driver === "kcal" ? kcalRounded > cap : fat.capped),
    kcal,
    driver,
    fatUnits: fat.units,
    kcalUnits,
  };
}

/** Valide un « kcal par unité » saisi. `null` si hors bornes. */
export function normalizeKcalPerUnit(raw: number): number | null {
  if (!Number.isFinite(raw)) return null;
  if (raw < NIGHT_KCAL_PER_UNIT_MIN || raw > NIGHT_KCAL_PER_UNIT_MAX) return null;
  return Math.round(raw);
}

/**
 * Les grammes de glucides que la 2ᵉ injection dit encore à venir.
 *
 * MESURÉ le 24/12/2026, et c'est un bug qu'on a failli expédier. Le
 * plafond prédictif (`capDoseByPrediction`) simule la nuit avec le modèle
 * d'absorption standard : `CARB_DURATION_MIN = 195`. À T+2 h 30, ce modèle
 * considère le dîner digéré à ~77 % — il ne reste presque rien pour
 * compenser l'insuline. Résultat sur les 52 nuits de l'archive où la règle
 * kcal propose une dose : **48 annulées, dont les 19 nuits ≥ 110 g**. La
 * nuit du 23 décembre, celle qui a motivé toute la règle, passait de 3 U
 * à 0 avec le message « à 3 U, ta glycémie descendrait à 40 ».
 *
 * Les deux moitiés de l'app se contredisaient : la règle dit « ce repas
 * digère encore », le plafond dit « ce repas est fini ». Le plafond
 * gagnait, et la fonctionnalité était morte pour le cas exact qu'elle
 * vise. Or c'est le plafond qui a tort : la mesure sur 34 repas isolés dit
 * que la phase 2 (T+3 h 15 → T+10 h) réclame encore +2,1 U médians
 * au-dessus de 120 g, et le dîner du 23 montait toujours à T+9 h.
 *
 * On rend donc les deux moitiés cohérentes : si on croit qu'il manque
 * `units` unités, c'est qu'il arrive encore `units × ratio` grammes que le
 * modèle standard n'a pas comptés. On les déclare au plafond, qui reste
 * libre de couper si la glycémie du moment ne les supporte pas.
 *
 * Ce n'est PAS un contournement du garde-fou : c'est lui donner la même
 * physiologie que la règle. Il continue de couper — simplement sur la
 * bonne courbe.
 */
export function lateCarbEquivalentGrams(units: number, ratioGramsPerUnit: number): number {
  if (!Number.isFinite(units) || units <= 0) return 0;
  if (!Number.isFinite(ratioGramsPerUnit) || ratioGramsPerUnit <= 0) return 0;
  return Math.round(units * ratioGramsPerUnit);
}

/**
 * Seuil, au moment de faire la 2ᵉ injection, au-dessus duquel elle monte
 * d'une unité (mg/dL). Et de combien elle monte.
 */
export const NIGHT_BUMP_FROM_MG_DL = 150;
export const NIGHT_BUMP_U = 1;
/** Au-delà, la lecture est trop vieille pour décider d'ajouter une unité. */
export const NIGHT_BUMP_MAX_AGE_MIN = 15;

/**
 * L'unité en plus quand, à l'heure de piquer, la glycémie dit déjà que la
 * nuit dérape.
 *
 * MESURÉ le 24/12/2026, en réponse à « pourquoi pas 5 U d'un coup ? ».
 * Deux résultats, dans cet ordre :
 *
 * **1. Les calories ne disent PAS si la nuit va déraper.** Sur ses
 * 32 dîners ≥ 90 g, corrélation entre les calories du repas et le maximum
 * réel de la nuit : rho +0,23, p = 0,20 — rien. Un dîner à 1 804 kcal a
 * culminé à 105 ; un dîner à 730 kcal a culminé à 248. Les calories
 * disent QUE ça digère encore (c'est ce qui justifie la 2ᵉ dose), elles ne
 * disent pas SI ça part en vrille. Décider 5 U à table, c'est parier sur
 * un signal qui ne prédit pas le résultat.
 *
 * **2. La glycémie à T+3 h 15 le dit** : rho +0,66, p < 0,001. Au-dessus
 * de 150 à cet instant, 5 nuits sur 6 dépassent 200 ; en dessous, 8 sur
 * 26. C'est le meilleur prédicteur mesuré, et il est disponible pile au
 * moment où on pose la dose.
 *
 * Donc on ne durcit pas le barème calorique (le rejeu dit que passer à
 * kcal/300 coûte 9 nuits d'hypo pour 4 nuits hautes gagnées). On ajoute
 * UNE unité, et seulement si la lecture du moment la justifie. Sur les
 * 6 nuits qui dérapent :
 *
 *     kcal seul : 5/6 au-dessus de 200 · 0/6 sous 70 · pic médian 263
 *     +1 U      : 2/6 au-dessus de 200 · 1/6 sous 70 · pic médian 195
 *     +2 U      : 2/6 au-dessus de 200 · 4/6 sous 70 · pic médian 185
 *
 * +2 ne gagne plus rien sur les pics et quadruple les hypos : c'est
 * exactement le « 5 U d'un coup ». Sur sa nuit du 23 décembre, 4 U donnent
 * un maximum de 198 avec un minimum à 84 ; 5 U font plonger le modèle à
 * −6. L'unité en plus est le bon pas, la suivante ne l'est pas.
 *
 * Pas de symétrique vers le bas ici : c'est `capDoseByPrediction` qui
 * réduit, avec un vrai modèle. Testé quand même — « −1 U si < 110 » fait
 * passer les nuits calmes de 1/26 à 4/26 au-dessus de 200. On s'abstient.
 *
 * Le plafond réglé par l'utilisateur reste le dernier mot : sur les
 * 6 nuits mesurées il ne mordait jamais, et il doit continuer de vouloir
 * dire ce qu'il affiche.
 */
export function nightBumpUnits(input: {
  /** Glycémie au moment de faire la 2ᵉ injection (mg/dL). */
  glucose?: number | null;
  /** Âge de cette lecture (min). Trop vieille → pas de montée. */
  glucoseAgeMin?: number | null;
  /** Seul le barème kcal a été mesuré ainsi. */
  driver: NightCoverageDriver;
}): number {
  if (input.driver !== "kcal") return 0;
  const g = input.glucose;
  if (typeof g !== "number" || !Number.isFinite(g)) return 0;
  const age = input.glucoseAgeMin;
  if (typeof age !== "number" || !Number.isFinite(age)) return 0;
  if (age > NIGHT_BUMP_MAX_AGE_MIN) return 0;
  return g > NIGHT_BUMP_FROM_MG_DL ? NIGHT_BUMP_U : 0;
}

/**
 * Sous cette glycémie (mg/dL), la 2ᵉ dose ne se fait pas. Même valeur que
 * `POST_SESSION_MIN_GLUCOSE` (appoint après le sport).
 */
export const SECOND_DOSE_MIN_GLUCOSE = 90;

/**
 * La 2ᵉ dose doit-elle être bloquée, vu la glycémie du moment ?
 *
 * `capDoseByPrediction` ne suffit pas : il ignore la première heure
 * (`CAPPING_GRACE_MIN`) et on lui déclare la digestion tardive que la dose
 * couvre, donc il ne réduit presque jamais. Rejoué : 2 U sur 2 gardées à
 * 69 mg/dL. Ici, aucun modèle : une mesure basse et fraîche bloque.
 *
 * Lecture absente ou vieille → pas de blocage (comportement inchangé).
 */
export function isSecondDoseBlockedByGlucose(input: {
  glucose?: number | null;
  glucoseAgeMin?: number | null;
}): boolean {
  const { glucose: g, glucoseAgeMin: age } = input;
  if (typeof g !== "number" || !Number.isFinite(g)) return false;
  if (typeof age !== "number" || !Number.isFinite(age) || age > NIGHT_BUMP_MAX_AGE_MIN) return false;
  return g < SECOND_DOSE_MIN_GLUCOSE;
}
