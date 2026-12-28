// ChatBench (plan 020) — banc de captures DÉTERMINISTES du fil de chat et du
// composer. Monté par main.tsx sur #chatbench[-état][-light] ; jamais dans le
// parcours normal (chunk lazy). Rend le VRAI composant Chat avec des fixtures
// figées : aucun sidecar requis.
// États : rich (défaut) · running · stream · activityparity · slottransition · thinking · agents · error · contexts · word · proposer · markdown · typeset · cli · annotes · actionsclaude · actionscodex · claudeagents · finagents · questions · reponses · approbation · approuvees · calcul · outilsrecus · calmes · arretnet · revision · epure · regarde · relecteur (-encours, -rien).
import type { LinkedAgentSummary } from "../lib/threadLinks";
import { setReviewSession } from "../lib/reviewSession";
import { useEffect, useRef, useState } from "react";
import "../styles/tokens.css";
import "../styles/typeset.css";
import "../styles/primitives.css";
import "../App.css";
import { Button } from "./ui";
import Chat from "./Chat";
import { CONSIGNES_LIVREES, basculerConsigne, type ConsigneDuFil } from "../lib/consignes";
import { choisirSpecialiste, type Specialiste } from "../lib/specialistes";
import type { AgentEvent } from "../lib/ws";
import type { ProviderInfo } from "../lib/providers";
import type { DraftAttachment, QueuedTurn } from "../lib/chatDraftStore";
import { fileAttachment, parseAttachment, pastedTextAttachment } from "../lib/composerAttachments";
import { annotationDisplayText } from "../lib/annotationDisplayText";
import { userBubbleAttachmentFields } from "../lib/turnPayload";
import { retouched } from "../lib/draftTiles";
import { arrivalAttachments } from "../lib/inbox";
import type { LiveContext } from "../lib/liveContext";
import { reduceHarnessEvents, materializeHarnessHistory } from "../lib/harnessEvents";
import { codexComposite, codexObservedLive, claudeObservedLive } from "../lib/chat/streamReplayFixtures";

const NOW = Date.now();
const BENCH_PINS = [{ index: 6, label: "Validation W&M reproduite", anchor: "La validation reproduit" }];
const ts = (offsetS: number) => NOW - offsetS * 1000;
const noop = () => {};

const PROVIDERS: ProviderInfo[] = [
  {
    id: "claude", label: "Claude Code", kind: "cli", version: "2.1.0", ok: true,
    models: ["claude-fable-5", "claude-sonnet-5"], defaultModel: "claude-fable-5",
    // échelle réelle de claude.rs, ultracode compris : le banc doit montrer le
    // cran terminal détaché, pas une échelle raccourcie
    efforts: ["low", "medium", "high", "xhigh", "max", "ultracode"],
    capabilities: {
      resume: true, steering: true, queue: true, goals: false, tools: true,
      toolOutput: true, permissions: true,
      permissionModes: ["default", "acceptEdits", "plan", "bypassPermissions", "auto"],
    },
  },
  {
    id: "codex", label: "Codex", kind: "cli", version: "0.142.5", ok: true,
    models: ["gpt-5.5"], defaultModel: "gpt-5.5", efforts: ["low", "medium", "high"],
    capabilities: { resume: true, steering: true, queue: true, goals: true, tools: true, toolOutput: true, permissions: true, permissionModes: ["default"] },
  },
];

function tool(id: string, name: string, detail: string, output: string, dur: number, offsetS: number): AgentEvent {
  return {
    kind: "tool_update", id, name, detail, output, status: "completed",
    input: { file_path: detail }, source: null, durationMs: dur, ts: ts(offsetS),
  } as AgentEvent;
}

const RICH: AgentEvent[] = [
  { kind: "user", text: "Reproduis la validation Williamson & Menounos sur les régions RGI ouest, puis mets à jour la figure 3.", ts: ts(400), label: "albedo_trends.csv · fig3_spatial.svg" } as AgentEvent,
  // figure annotée depuis la galerie (2026-09-04) : vignette 56 px + badges
  { kind: "user", text: "", ts: ts(398), images: [{ name: "fig3_regional_years.png",
    src: "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="#2c2f34"/><path d="M14 92 40 70 62 78 90 44 108 52" fill="none" stroke="#b9bec4" stroke-width="4"/><circle cx="62" cy="78" r="12" fill="#dadee3"/><text x="62" y="83" text-anchor="middle" font-size="14" font-family="sans-serif" fill="#1e2124">1</text></svg>'),
    notes: [
      { n: 1, text: "déplacer la carte — elle recouvre le creux de 2012" },
      { n: 2, text: "l'axe des années déborde, garder une étiquette sur deux" },
    ] }] } as AgentEvent,
  { kind: "thinking", text: "Je dois d'abord relire la méthodologie de W&M 2021, vérifier les seuils par région, puis recalculer les tendances avant de régénérer la figure.", ts: ts(395) } as AgentEvent,
  tool("t1", "Read", "analysis/albedo_trends.py", "240 lignes", 900, 390),
  tool("t2", "Bash", "python analysis/albedo_trends.py --regions west", "Tendance moyenne : −0,35 %/an (vs −0,33 attendu)", 8200, 380),
  tool("t3", "Edit", "manuscrit/fig3_spatial.svg", "Figure régénérée", 1400, 370),
  { kind: "edit", projectRoot: "/tmp/bench", files: [{ path: "manuscrit/fig3_spatial.svg", add: 12, del: 4 }], ts: ts(365) } as AgentEvent,
  {
    kind: "text",
    text: "La validation reproduit le résultat de Williamson & Menounos : **−0,35 %/an** sur les régions ouest (écart +0,02 attribuable au masque de neige transitoire).\n\n| Région | Tendance | n |\n|---|---|---|\n| Coast | −0,41 | 214 |\n| Rockies | −0,29 | 187 |\n\nLa figure 3 a été régénérée avec les nouvelles pentes.",
    ts: ts(360),
  } as AgentEvent,
  {
    kind: "done", ok: true, result: "Validation terminée.", projectRoot: "/tmp/bench",
    filesChanged: ["manuscrit/fig3_spatial.svg", "analysis/albedo_trends.py"],
    usage: { context: 84200, output: 8120, cost: 0.42, turns: 3 }, ts: ts(355),
  } as AgentEvent,
];

const RUNNING: AgentEvent[] = [
  { kind: "user", text: "Analyse la tendance d'albédo 2000–2025 sur les 11 régions.", ts: ts(272) } as AgentEvent,
  { kind: "started", ts: ts(271) } as AgentEvent,
  {
    kind: "tool_update", id: "r1", name: "Bash", detail: "python analysis/albedo_trends.py --all",
    output: "", status: "running", input: {}, source: null, ts: ts(180),
  } as AgentEvent,
  { kind: "streaming", text: "Je lance le calcul des tendances par région. Les premières valeurs pour Coast et Rockies sont cohérentes avec…", ts: ts(10) } as AgentEvent,
];

const THINKING: AgentEvent[] = [
  { kind: "user", text: "Analyse les données locales et prépare une réponse.", ts: ts(20) } as AgentEvent,
  { kind: "started", ts: ts(19) } as AgentEvent,
  { kind: "tool", name: "__thinking" } as AgentEvent,
];

// Pensée vivante LONGUE : fenêtre 4 lignes + « tout afficher » + repli.
const LONG_THINKING: AgentEvent[] = [
  { kind: "user", text: "Vérifie la cohérence des surfaces RGI.", ts: ts(60) } as AgentEvent,
  { kind: "started", ts: ts(59) } as AgentEvent,
  tool("lt-read", "Read", "gee_pipeline/config.py", "RGI_REGIONS…", 640, 55),
  {
    kind: "thinking_live",
    ts: ts(5),
    text: [
      "Points à vérifier avant de répondre :",
      "",
      "11. Residual scales 0.033/0.027/0.021 disjoint — les commentaires du script disent 0.0321/0.0271/0.0216 ✓ cohérent (arrondi).",
      "12. **\"regions 01 and 02 ... and their 11 subregions\"** : affirme que RGI v7 définit exactement 11 sous-régions — à confirmer contre `RGI_REGIONS`.",
      "13. Divergences 2 190 centré contre 0 non-centré — plausible d'après les essais prior_tau ; invérifiable rapidement sans le fichier.",
      "14. ESS 1362/2227, BFMI 0.736–0.788 — viennent du fit ; l'idata nc existe (`bayes_REGION_c_idata.nc`), on pourrait charger et vérifier.",
      "",
      "- Magnus formula",
      "- ERA5-Land 0.1° nearest cell",
    ].join("\n"),
  } as AgentEvent,
];

// Réponse « façon Hermes » (fournie par Thierry 2026-08-21) : pensée longue
// structurée puis réponse à titres + tableau + listes + code inline.
const HERMES_REPLY: AgentEvent[] = [
  { kind: "user", text: "ouin et sinon le reste est bon?", ts: ts(220), label: "methods_en.tex" } as AgentEvent,
  { kind: "thinking", text: "The user asks: « ouin et sinon le reste est bon? » — apart from what I found (Downscaled meteorological variables, the model equation, 02_05), is the REST of the methods section good?\n\nSo they want an assessment of the remaining parts of the Methods section I haven't covered in detail:\n\n- Study area and glacier surface (S2 dynamic mask)\n- MODIS albedo retrieval (Ren et al. 2021, screening, BRDF, N2B conversion)\n- Priors (checked — matches script)\n- Model checking (checked — 71.3 p_loo, 3 obs k>0.7, psense 0.058 vs 0.053 flagged)\n\nWhat can I verify quickly to say « the rest is good » responsibly?\n\n11. Residual scales 0.033/0.027/0.021 disjoint — the script comments say 0.0321/0.0271/0.0216 ✓ consistent (rounded).\n12. **\"gains 18.8 elpd\"** — flagged already (19.9 in gaussian era comments; need Student-era number).\n13. Divergences 2,190 centered vs 0 non-centered — plausible from prior_tau experiments; can't verify quickly unless a file exists.\n14. ESS numbers 1362/2227, BFMI 0.736–0.788 — from the fit; the idata nc exists (`bayes_REGION_c_idata.nc`) — could load and verify with `az.summary`.\n\nLet me run batch 1 now.", ts: ts(215) } as AgentEvent,
  tool("hr-1", "Read", "gee_pipeline/config.py", "RATIO_THRESHOLD…", 480, 200),
  tool("hr-2", "Bash", "rg -n \'NDSI|Liang|Stroeve\' gee_pipeline", "7 correspondances", 1200, 190),
  { kind: "text", text: "Bonne question — je vérifie le reste avec la même rigueur, par lots : les paramètres du masque S2 et de l\'albédo MODIS contre le code GEE, et les chiffres statistiques restants contre tes sorties.", ts: ts(180) } as AgentEvent,
  tool("hr-3", "Bash", "python -c \'import arviz\'", "ESS bulk min 1362", 9400, 120),
  { kind: "text", text: "## Vérifié exact, chiffre par chiffre ✓\n\n| énoncé | vérification |\n|---|---|\n| ratio B4/B11 > 2.0 (Bolch), NDWI ≥ 0.45 | `gee_pipeline/config.py` : `RATIO_THRESHOLD: 2.0`, `NDWI_THRESHOLD: 0.45` — exact |\n| NDSI > 0.4 neige/glace | `DEFAULT_REN_NDSI_THRESHOLD = 0.4` — exact |\n| albédo moyen 0,478, étendue 0,292–0,631 | recalculé sur le panel : identique aux décimales |\n| « 6 of 30 cells return a positive fire slope » | recompté sur les OLS par cellule : exactement 6/30 |\n\n## Drapeaux restants\n\n1. **EC+POM vs EC+POM+SOM** — la section dit « EC+POM+SOM, dry only » ; `fire_deposition_timing.py` définit le composite comme EC+POM. C'est la définition du traitement.\n2. **Poids médian de rétrécissement 0,13** — introuvable ; la colonne de `pentes_regionales_retrecissement.csv` contient des valeurs impossibles sous *w = τ²/(τ²+SE²)*.\n3. **« 450 elpd » / « 43 elpd »** — dans aucun CSV ouvert du carnet.\n\n## Recommandation finale\n\nConformément à tes invariants (#2 et #4) : avant soumission, une passe de **Source Map** sur la Methods — chaque nombre → fichier artefact + SHA. Ce que j'ai pu tracer est juste, donc la section est écrite sur des données réelles, pas décorée.", ts: ts(60) } as AgentEvent,
  {
    kind: "done", ok: true, result: "Vérification terminée.", projectRoot: "/tmp/bench",
    filesChanged: [], usage: { context: 96000, output: 4200, cost: 0.31, turns: 1 }, ts: ts(55),
  } as AgentEvent,
];

// Ordre du tour : la pensée PRÉCÈDE la réponse qu'elle a servi à écrire —
// elle se lit donc au-dessus (Thierry 2026-08-21, comparaison Hermes).
const THINKING_ORDER: AgentEvent[] = [
  { kind: "user", text: "quest ce que tu penses tu reste?", ts: ts(30) } as AgentEvent,
  {
    kind: "thinking_live",
    ts: ts(26),
    text: [
      "The user asks \"quest ce que tu penses tu reste?\" — a bit ambiguous.",
      "I think they're asking what I think remains (from the corrections list).",
      "Let me give a concise prioritized view of what's left and my recommendation.",
    ].join("\n"),
  } as AgentEvent,
  {
    kind: "streaming",
    ts: ts(4),
    text: "Mon avis sur ce qui reste, par ordre de ce qui compte vraiment :\n\n**À faire avant toute autre chose — A1, le bug `\\cite`.** C'est le seul défaut qui peut casser la compilation.\n\n**Ensuite, C3 et C5 — les deux « gratuits ».**",
  } as AgentEvent,
];

// Cas signalé par Thierry (2026-08-21) : cinq lectures d'affilée = UNE ligne
// déposée. Aucun cumul ne doit s'afficher au-dessus, il la répéterait.
const CINQ_LECTURES: AgentEvent[] = [
  { kind: "user", text: "Relis la section méthode.", ts: ts(110) } as AgentEvent,
  tool("cl-1", "Read", "manuscrit/methods_en.tex", "420 lignes", 380, 100),
  tool("cl-2", "Read", "gee_pipeline/config.py", "RGI_REGIONS", 240, 95),
  tool("cl-3", "Read", "analysis/albedo_trends.py", "240 lignes", 310, 90),
  tool("cl-4", "Read", "docs/DATA_CHANGELOG.md", "88 lignes", 150, 85),
  tool("cl-5", "Read", "manuscrit/refs.bib", "1200 lignes", 520, 80),
  { kind: "tool", name: "__thinking" } as AgentEvent,
];

const STREAM: AgentEvent[] = [
  { kind: "user", text: "Inspecte puis corrige le composer.", ts: ts(30) } as AgentEvent,
  { kind: "text", text: "Je commence par lire les composants concernés.", ts: ts(28) } as AgentEvent,
  tool("stream-read", "Read", "src/components/Chat.tsx", "Lecture terminée", 420, 26),
  tool("stream-test", "Bash", "npx vitest run src/components/chat", "38 tests verts", 2100, 24),
  { kind: "text", text: "Le premier contrôle passe. Je vérifie maintenant la présentation active.", ts: ts(20) } as AgentEvent,
  {
    kind: "tool_update", id: "stream-search", name: "Bash", detail: "rg -n active-turn src",
    output: "", status: "running", input: {}, source: null, ts: ts(4),
  } as AgentEvent,
];

const ACTIVITY_PARITY: AgentEvent[] = [
  { kind: "user", text: "Lis le composant puis génère une visualisation de contrôle.", ts: ts(36) } as AgentEvent,
  { kind: "text", text: "Je vérifie d’abord l’état réel du composant et ses tests.", ts: ts(34) } as AgentEvent,
  {
    kind: "tool_update", id: "parity-read", name: "Bash", detail: "pwd && sed -n '1,160p' src/components/Chat.tsx",
    output: "", status: "completed", source: "codex", ts: ts(31),
    input: {
      command: "pwd && sed -n '1,160p' src/components/Chat.tsx",
      commandActions: [
        { type: "unknown", command: "pwd" },
        { type: "read", command: "sed -n '1,160p' src/components/Chat.tsx", name: "Chat.tsx", path: "/repo/src/components/Chat.tsx" },
      ],
    },
  } as AgentEvent,
  { kind: "text", text: "La lecture confirme le chemin de rendu. Je produis maintenant l’aperçu demandé.", ts: ts(25) } as AgentEvent,
  {
    kind: "tool_update", id: "parity-image", name: "image_generation", detail: "Scientific activity timeline",
    output: "", status: "inProgress", source: "codex", ts: ts(4),
    input: { revisedPrompt: "Scientific activity timeline" },
  } as AgentEvent,
  { kind: "thinking_live", text: "Je prépare aussi le libellé final.", ts: ts(2) } as AgentEvent,
];

const SLOT_TRANSITION: AgentEvent[] = [
  { kind: "user", text: "Lis le composant puis poursuis l’analyse.", ts: ts(24) } as AgentEvent,
  { kind: "text", text: "Je vérifie le composant concerné.", ts: ts(22) } as AgentEvent,
  {
    kind: "tool_update", id: "slot-read", name: "Read", detail: "src/components/Chat.tsx",
    output: "", status: "completed", source: "codex", ts: ts(8),
    input: { file_path: "src/components/Chat.tsx" },
  } as AgentEvent,
  { kind: "tool", name: "__thinking" } as AgentEvent,
];

const IMAGE_VIEW: AgentEvent[] = [
  { kind: "user", text: "Inspecte cette capture.", ts: ts(20) } as AgentEvent,
  {
    kind: "tool_update", id: "image-1", name: "view_image", output: "", status: "completed",
    input: {
      paths: ["data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='240' height='160' viewBox='0 0 240 160'%3E%3Crect width='240' height='160' fill='%23282b31'/%3E%3Crect x='18' y='18' width='204' height='124' rx='10' fill='%23373b43' stroke='%238b929f'/%3E%3Ccircle cx='70' cy='62' r='15' fill='%23aeb6c4'/%3E%3Cpath d='M34 124l48-42 34 28 28-24 62 38' fill='none' stroke='%23d5d9e0' stroke-width='8'/%3E%3C/svg%3E"],
    },
    source: "codex", ts: ts(10),
  } as AgentEvent,
];

const AGENTS: AgentEvent[] = [
  { kind: "user", text: "/recherche Trouve les meilleures pratiques pour nos figures scientifiques.", ts: ts(32) } as AgentEvent,
  { kind: "text", text: "Je sépare la recherche éditoriale, la télédétection et la pile Python, puis je recoupe les résultats.", ts: ts(30) } as AgentEvent,
  {
    kind: "tool_update", id: "spawn-editorial", name: "agent:spawnAgent", output: "", status: "completed", source: "codex",
    agentActivity: { tool: "spawnAgent", receiverThreadIds: ["agent-editorial"], agentsStates: { "agent-editorial": { status: "running", message: null } }, prompt: "Review editorial figure guidelines", model: "gpt-5.6-codex", reasoningEffort: "high" },
    ts: ts(28),
  } as AgentEvent,
  {
    kind: "tool_update", id: "activity-editorial", name: "agent:activity", output: "", status: "inProgress", source: "codex",
    agentActivity: { tool: "activity", receiverThreadIds: ["agent-editorial"], agentsStates: { "agent-editorial": { status: "running", message: null } }, agentThreadId: "agent-editorial", agentPath: "/root/editorial", activityKind: "started" },
    ts: ts(27),
  } as AgentEvent,
  {
    kind: "tool_update", id: "spawn-remote", name: "agent:spawnAgent", output: "", status: "completed", source: "codex",
    agentActivity: { tool: "spawnAgent", receiverThreadIds: ["agent-remote"], agentsStates: { "agent-remote": { status: "running", message: null } }, prompt: "Review remote sensing figure design", model: "gpt-5.6-codex", reasoningEffort: "high" },
    ts: ts(26),
  } as AgentEvent,
  {
    kind: "tool_update", id: "activity-remote", name: "agent:activity", output: "", status: "inProgress", source: "codex",
    agentActivity: { tool: "activity", receiverThreadIds: ["agent-remote"], agentsStates: { "agent-remote": { status: "running", message: null } }, agentThreadId: "agent-remote", agentPath: "/root/remote_sensing", activityKind: "started" },
    ts: ts(25),
  } as AgentEvent,
  { kind: "tool", name: "__thinking" } as AgentEvent,
];

// Événements du CLI claude rendus comme dans le terminal : avis de hook en
// échec, liste de tâches (TaskCreate/TaskUpdate) en checklist, sous-agent
// Claude dont la rangée montre ce qu'il fait, mémoire enregistrée.
const CLI_EVENTS: AgentEvent[] = [
  { kind: "user", text: "Mets à jour la figure 4 et vérifie les unités.", ts: ts(40) } as AgentEvent,
  { kind: "todos", items: [
    { text: "Régénérer la figure 4", completed: true },
    { text: "Vérifier les unités de la table S2", completed: false, active: true },
    { text: "Relire la légende", completed: false },
  ], ts: ts(38) } as AgentEvent,
  tool("c1", "Bash", "python analysis/fig4.py --regions west", "fig4.svg écrit", 2400, 36),
  { kind: "tool", name: "__notice", detail: "Hook PostToolUse:Bash en erreur (code 1) : ruff a trouvé 2 avertissements dans analysis/fig4.py", tone: "warning", ts: ts(35) } as AgentEvent,
  {
    kind: "tool_update", id: "subagent:a1", name: "agent:activity", output: "", status: "inProgress", source: "claude",
    detail: "3 outils · 12k jetons",
    agentActivity: { tool: "activity", receiverThreadIds: ["a1"], agentsStates: { a1: { status: "running", message: "Lecture de tables/S2.csv" } }, agentThreadId: "a1", agentPath: "general-purpose", prompt: "Vérifie les unités de la table S2", activityKind: "interacted" },
    ts: ts(30),
  } as AgentEvent,
  { kind: "tool", name: "__notice", detail: "Mémoire enregistrée (1 fichier).", tone: "info", ts: ts(28) } as AgentEvent,
];

const ERROR: AgentEvent[] = [
  { kind: "user", text: "Relance l'extraction GEE MOD10A1 pour 2024.", ts: ts(500) } as AgentEvent,
  tool("e1", "Bash", "python extraction_gee_albedo.py --year 2024", "…", 4000, 490),
  tool("e2", "WebFetch", "earthengine.googleapis.com", "429 Too Many Requests", 1200, 480),
  { kind: "error", message: "Quota Earth Engine dépassé (429) — reprise possible après 60 min.", stopped: false, projectRoot: "/tmp/bench", filesChanged: [], usage: { context: 21000, output: 900, cost: 0.04, turns: 1 }, ts: ts(470) } as AgentEvent,
];

const MARKDOWN: AgentEvent[] = [
  { kind: "user", text: "Montre-moi le pipeline en Mermaid et un extrait du script.", ts: ts(300) } as AgentEvent,
  {
    kind: "text",
    text: "Voici le pipeline :\n\n```mermaid\nflowchart LR\n  GEE[GEE MOD10A1] --> CSV[Drive CSV]\n  CSV --> NAS[(NAS DuckDB)]\n  NAS --> FIG[fig3_spatial.svg]\n```\n\nEt l'extrait :\n\n```python\ndef trend(df, region):\n    slope = theilslopes(df.albedo, df.year)\n    return slope[0] * 100  # %/an\n```",
    ts: ts(295),
  } as AgentEvent,
  { kind: "done", ok: true, result: "ok", projectRoot: "/tmp/bench", filesChanged: [], usage: { context: 12000, output: 640, cost: 0.02, turns: 1 }, ts: ts(290) } as AgentEvent,
];

// Réponse type de Claude qui passe par TOUTE la grammaire Markdown qu'il
// produit réellement (titres, listes imbriquées, tâches, citation, tableau
// aligné, code, diff, maths, note de bas de page, barré, <br> de cellule) :
// le banc de référence du rendu typographique du chat.
const TYPESET: AgentEvent[] = [
  { kind: "user", text: "Fais le point sur la validation et propose la suite.", ts: ts(300) } as AgentEvent,
  {
    kind: "text",
    text: [
      "## Bilan de la validation",
      "",
      "La pente régionale reproduit **−0,35 %/an** (attendu *−0,33*), calculée dans `analysis/albedo_trends.py:42` avec l'estimateur de [Theil-Sen](https://en.wikipedia.org/wiki/Theil%E2%80%93Sen_estimator). L'ancienne valeur ~~−0,41 %/an~~ venait du masque de neige transitoire[^1].",
      "",
      "### Ce qui a changé",
      "",
      "- Le masque MOD10A1 exclut maintenant les pixels < 40 % de couverture",
      "  - seuil testé à 30, 40 et 50 %",
      "  - 40 % garde 92 % des glaciers",
      "- Les régions sont pondérées par l'aire glacier :",
      "  1. aire RGI 7.0",
      "  2. pondération $w_i = A_i / \\sum_j A_j$",
      "- Figure 3 régénérée : aires en km<sup>2</sup>, relance avec <kbd>Cmd</kbd>+<kbd>R</kbd>",
      "",
      "1. **Relire** la section 3.2 du manuscrit.",
      "",
      "   Le paragraphe sur les seuils cite encore l'ancienne valeur.",
      "",
      "2. **Relancer** la figure 4 :",
      "",
      "   ```bash",
      "   python analysis/fig4.py --regions west --mask 0.4",
      "   ```",
      "",
      "3. Vérifier les unités de la table S2.",
      "",
      "#### Tâches",
      "",
      "- [x] Reproduire W&M 2021",
      "- [x] Régénérer la figure 3",
      "- [ ] Mettre à jour la table S2",
      "",
      "> La tendance est robuste au choix du seuil : l'écart reste sous **0,02 %/an**",
      "> pour tous les seuils testés.",
      "",
      "| Région | Pente (%/an) | IC 95 % | n | Remarque |",
      "|:---|---:|:---:|---:|:---|",
      "| Coast | −0,41 | ±0,06 | 214 | Plus forte baisse<br>depuis 2015 |",
      "| Rockies | −0,29 | ±0,05 | 187 | Stable |",
      "| Interior | −0,33 | ±0,08 | 96 | Peu de pixels |",
      "",
      "Le forçage radiatif s'écrit :",
      "",
      "$$",
      "\\mathrm{RF} = -\\Delta\\alpha \\times SW_{\\downarrow} \\qquad [\\mathrm{W\\,m^{-2}}]",
      "$$",
      "",
      "```diff",
      "- MASK_THRESHOLD = 0.3",
      "+ MASK_THRESHOLD = 0.4",
      "```",
      "",
      "```python",
      "def trend(df, region):",
      "    \"\"\"Pente de Theil-Sen en %/an.\"\"\"",
      "    slope, *_ = theilslopes(df.albedo, df.year)",
      "    return slope * 100",
      "```",
      "",
      "```",
      "sortie brute sans langage",
      "```",
      "",
      "---",
      "",
      "Prochaine étape : valider la table S2 puis relire la section 3.2.",
      "",
      "[^1]: Williamson & Menounos (2021), section 2.3.",
    ].join("\n"),
    ts: ts(295),
  } as AgentEvent,
  { kind: "done", ok: true, result: "ok", projectRoot: "/tmp/bench", filesChanged: [], usage: { context: 12000, output: 640, cost: 0.02, turns: 1 }, ts: ts(290) } as AgentEvent,
];

const NO_HORIZONTAL_SCROLL: AgentEvent[] = [
  { kind: "user", text: "Explique le pipeline scientifique complet.", ts: ts(300) } as AgentEvent,
  {
    kind: "text",
    text: [
      "### Ce que la figure montre",
      "",
      "| Panneau | Contenu |",
      "| --- | --- |",
      "| a | Somme domaine (11 régions) de l’équivalent de fonte potentiel, en Gt w.e./an, avec une description volontairement longue |",
      "| b | Intensité régionale (mm w.e./an, moyenne pondérée par aire glacier) : 22 points scientifiques |",
      "",
      "$$",
      "\\mathrm{RF}=-\\Delta\\alpha_{fire,JJA}\\times SW\\qquad[\\mathrm{W\\,m^{-2}}]",
      "$$",
      "",
      "$$",
      "\\mathrm{melt}=\\mathrm{RF}\\times92\\times86400/L_f\\qquad[\\mathrm{mm\\,w.e.}]",
      "$$",
      "",
      "```python",
      "result = compute_fire_melt_budget_for_every_region_and_year_with_a_deliberately_long_identifier(dataset)",
      "```",
    ].join("\n"),
    ts: ts(295),
  } as AgentEvent,
  { kind: "done", ok: true, result: "ok", projectRoot: "/tmp/bench", filesChanged: [], ts: ts(290) } as AgentEvent,
];

// Marge du fil (capture Thierry 2026-11-09) : une douzaine de questions, la
// dernière réponse est un tableau qui s'empile en fiches dans un panneau
// étroit. Sert à vérifier que les encoches de la marge restent hors du texte.
const MARGE_QUESTIONS = [
  "Charge le panel albédo 2000–2025.", "Filtre les glaciers sous 2 km².", "Calcule Δα par zone.",
  "Ajoute le forçage radiatif.", "Convertis en fonte équivalente.", "Pondère par la surface de glace.",
  "Vérifie les unités de SW↓.", "Compare avec Williamson & Menounos.", "Refais la figure 2.",
  "Sépare ablation et accumulation.", "Arrondis à trois chiffres.", "Donne le tableau final par zone.",
];
const MARGE: AgentEvent[] = MARGE_QUESTIONS.flatMap((q, i) => [
  { kind: "user", text: q, ts: ts(1200 - i * 90) } as AgentEvent,
  { kind: "text", text: i < MARGE_QUESTIONS.length - 1
    ? `Étape ${i + 1} faite : ${q.replace(/\.$/, "").toLowerCase()} — résultat enregistré dans le carnet.`
    : [
      "Bilan par zone du glacier, saison de fonte 2025 :",
      "",
      "| Zone | Δα | SW↓ (W m⁻²) | RF (W m⁻²) | Fonte (mm w.e.) | Poids (surface de glace) |",
      "|:---|---:|---:|---:|---:|---:|",
      "| Ablation | −0,0141 | 244 | 3,42 | 81 | 0,57 |",
      "| Accumulation | −0,0144 | 243 | 3,50 | 83 | 0,22 |",
      "| Ensemble | −0,0142 | 244 | 3,45 | 82 | 0,21 |",
      "",
      "Les deux zones répondent presque pareil ; l’écart de fonte tient au poids de surface.",
    ].join("\n"), ts: ts(1150 - i * 90) } as AgentEvent,
]);

// Revue un par un d'un relecteur (2026-11-12) : carte du commentaire, avis
// de Claude, barre Réglé / À voir avec lui / Suivant. Commentaires inventés.
const REVUE_1 = { author: "Christophe Kinnard", n: 2, total: 135, line: 114,
  comment: "Pas sûr de suivre. L’écart-type de quoi exactement ?",
  quote: "exceeded the standard deviation of albedo", now: "exceeds the year-to-year variability of summer albedo" };
const REVUE_2 = { author: "Christophe Kinnard", n: 3, total: 135, line: 121,
  comment: "Bilan annuel de chaque année, ou bilan annuel moyen ?",
  quote: "their average annual mass loss", now: "their mean annual mass loss" };
const REVUE: AgentEvent[] = [
  { kind: "user", text: "", ts: ts(300), label: "Christophe · 2 sur 135",
    files: [{ name: "Christophe · 2 sur 135", path: "/tmp/bench/main.tex", kind: "review", lines: "114", review: REVUE_1 }] } as AgentEvent,
  { kind: "text", text: "Ta retouche répond déjà à sa question : « year-to-year variability of summer albedo » dit de quel écart il s’agit. Rien à lui répondre.", ts: ts(290) } as AgentEvent,
  { kind: "user", text: "", ts: ts(200), label: "Christophe · 3 sur 135",
    files: [{ name: "Christophe · 3 sur 135", path: "/tmp/bench/main.tex", kind: "review", lines: "121", review: REVUE_2 }] } as AgentEvent,
  { kind: "text", text: "Le bilan annuel moyen : les 231 mm sont comparés à la perte moyenne 2002–2023, pas à celle d’une année. Sa question est légitime, la phrase ne le dit pas.\n\nJ’ai proposé d’ajouter « over 2002--2023 » sur le texte : tu l’acceptes ou la refuses dans l’éditeur. Pas besoin de lui répondre, la correction suffit.", ts: ts(190) } as AgentEvent,
];

// Tableaux de prose larges (capture Thierry 2026-10-31) : ils doivent tenir
// dans le panneau sans défilement horizontal, et s'empiler en fiches quand le
// panneau devient trop étroit.
const PLAN_TABLE = [
  "# Refaire la figure 3",
  "",
  "| Méthode | Source (lue) | Principe |",
  "| --- | --- | --- |",
  "| Couche de surface | Doherty et al. 2014, *ACP*, p. 11700 : 1 à 3 cm dans CLM4 | On répartit le dépôt dans les 2 premiers centimètres de neige, de masse volumique ρ |",
  "| Dilution dans les précipitations | Khan et al. 2023, p. 6 : « 0.43 mg m⁻² mm⁻¹ » | On divise le dépôt par la lame d’eau de la même période |",
].join("\n");
const WIDE_TABLES: AgentEvent[] = [
  { kind: "user", text: "Compare les méthodes de conversion masse → concentration.", ts: ts(300) } as AgentEvent,
  {
    kind: "text",
    text: [
      "**2. De la masse à la concentration dans la neige : trois méthodes publiées**",
      "",
      "| Méthode | Source (lue) | Principe |",
      "| --- | --- | --- |",
      "| Couche de surface | Flanner et al. 2007, p. 5 : la couche « never exceeds 2-cm thickness » ; Doherty et al. 2014, *ACP*, p. 11700 : 1 à 3 cm dans CLM4 | On répartit le dépôt D[mg m⁻²] dans les 2 premiers centimètres de neige, de masse volumique ρ |",
      "| Dilution dans les précipitations | Khan et al. 2023, p. 6 : « 0.43 mg m⁻² mm⁻¹ or 432 µg L⁻¹ » | On divise le dépôt par la lame d’eau des précipitations de la même période |",
      "| Enrichissement par la fonte | Doherty et al. 2013, p. 5553 et éq. 2-4, p. 5561 | Quand la neige fond, les particules restent en surface : la concentration peut monter jusqu’à 10 à 100 fois la valeur initiale |",
      "",
      "| Région | Pente (%/an) | IC 95 % | n | Remarque |",
      "|:---|---:|:---:|---:|:---|",
      "| Coast | −0,41 | ±0,06 | 214 | Plus forte baisse depuis 2015 |",
      "| Rockies | −0,29 | ±0,05 | 187 | Stable |",
      "| Interior | −0,33 | ±0,08 | 96 | Peu de pixels |",
      "",
      "| Saison | Albédo |",
      "| --- | ---: |",
      "| Hiver | 0,72 |",
      "| Été | 0,41 |",
      "",
      // un identifiant d'un seul tenant, et une colonne par année
      "| Variable | Fichier |",
      "| --- | --- |",
      "| RAQDPS_FW_PM25_depot_humide_JJA_moyenne_par_bande | posterieur_region_bande_v14_final.parquet, colonne depot_humide_log1p_centre_reduit |",
      "",
      "| Région | 2012 | 2013 | 2014 | 2015 | 2016 | 2017 | 2018 | 2019 | 2020 | 2021 | 2022 | 2023 |",
      `|:---|${"---:|".repeat(12)}`,
      "| Rocheuses canadiennes | 0,698 | 0,694 | 0,690 | 0,686 | 0,682 | 0,678 | 0,674 | 0,670 | 0,666 | 0,662 | 0,658 | 0,654 |",
    ].join("\n"),
    ts: ts(295),
  } as AgentEvent,
  { kind: "proposed_plan", planId: "tables-plan", markdown: PLAN_TABLE, ts: ts(294) } as AgentEvent,
  { kind: "interaction", requestId: "tables-appr", interactionType: "approval", title: "Plan prêt à exécuter", markdown: PLAN_TABLE,
    choices: [{ optionId: "oui", label: "Oui", kind: "allow_once" }], state: "pending", ts: ts(293) } as AgentEvent,
  { kind: "done", ok: true, result: "ok", projectRoot: "/tmp/bench", filesChanged: [], ts: ts(290) } as AgentEvent,
];

const CONTEXTS_ATTACHMENTS = [
  { name: "albedo_trends.csv", lines: null, text: "ctx-1", kind: "file" as const },
  { name: "fig3_spatial.svg", lines: null, text: "ctx-2", kind: "file" as const },
  { name: "williamson_menounos_2021_supplementary_materials.pdf", lines: "p.4-9", text: "ctx-3", kind: "quote" as const },
  { name: "williamson_menounos_2021_supplementary_materials.pdf", lines: "p.12", text: "ctx-4", kind: "quote" as const },
  { name: "notes_reunion.md", lines: "40", text: "ctx-5", kind: "paste" as const },
  { name: "ch3_methodologie.tex", lines: null, text: "ctx-6", kind: "file" as const },
  // capture collée : la pilule doit montrer la VIGNETTE, pas une icône, et le
  // nom d'horodatage cède la place à un libellé parlant (2026-08-24)
  { name: "coller-1787605830634.png", lines: null, text: "ctx-7",
    imageUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAFlklEQVR42gXB0YesXAAA8P6cHnvs6dPH5eayxLLaLHMMk5iMJsMcwyTKaDLMMUxiMpoMcyyb2Kw2l3tcvvTQQ3o6T+mhP+T7/RhWqTnlP175Kyh/ROW3pHzLyhdQPjUlM5QPqLzbysNT7ki5hco1Vi5YCTPlXCgnohxr5dAqe6rsBsVhWPAfB/7y4I8AfovgWwJfMvgEINPAhwHeIXjY4O6BGwLXEFxiEGJwzsCpAEcCDjXYt2BHgTMAm2HVv5z6h1d/C+q3qH5J6qesZkD90NR3Q31A9W6rN0+9IvUSqmGsnrF6ytRjoR6Iuq/VXas6VLUHdcuw+h9O/83r34L+Jeqfkp7J+gfQ3zX9Yeh3qN9s/erpF6SHoX6O9RPWj5l+KPQ90Xe17rS6TfXtoG8Y1vzNmd+8+SWYn6KZSeaHbL4D86GZd8O8QfNqmxfPDJF5Ds1TbB6xecjMfWHuiOnUpt2aW2puBnPNsPCbg188/BRgJsIPCb7L8AHgXYM3A14hvNgw9OAZwVMIjzE8YLjP4K6ADoF2Dbct3FC4HuCKYa0vzvrkrUywPkTrXbIesnUH1k2zroZ1gVZoW2fPOiHrGFqH2Npja5dZTmHZxNrW1qa11tRaDdaSYd1Pzs1490Nw30X3Ibl32b0B96q5F8MNoXu23ZPnHpF7CN197O6w62SuXbhb4m5qd926K+ouB3fBsH7G+R+8/y74D9G/S/5N9q/Av2h+aPhn6J9s/+j5B+TvQ38X+w727czfFv6G+OvaX7X+kvqLwZ8zLPrg0DuPHgK6i+gmoauMLgCFGjob6ATR0UYHD+0R2oXIiZGN0TZDmwKtCVrVaNmiBUXzAWkMG7xzwYMP7kJwE4OrFFzkIATBWQtORnCEwcEO9l6wQ4ETBnYcbHGwyYJ1EaxIsKyDRRvMaaANwYxhowcX3fnoJkRXMbpIUShHZxCdtOhoRAcY7e1o50UOiuww2sbRBkfrLFoV0ZJEizqat5FGo9kQTRk2uXPJjU+uQnIRk1BKznJyAslRSw5GsofJzk4cL7FRsg2TTZyscbLKkmWRLEgyrxOtTWY0mQ7JhGHxjcNXHl8EHIr4LOGTjI8AHzS8N/AOYsfGtoe3CG9CvI7xCuNlhhcFnhOs1XjW4inFkwG/MWx65dILn4ZCehbTk5Qe5fQA0r2W7ozUgaltp1sv3aB0HaarOF3idJGl8yLVSDqr02mbTmj6NqSvDJtfuDzk87OQn8T8KOUHOd+DfKfljpHbMN/a+cbL1yhfhfkyzhc4n2e5VuQzkk/rfNLmbzR/HfIXhi1Drjzz5Ukoj2J5kMq9XO5A6WilbZRbWG7scu2VK1Quw3IRl3Ncalk5K8opKSd1+daWr7R8GcpnhiVnjpx4chTIQSR7iexk4gBia2RrkA0ka5usPLJEZBGSeUw0TGYZmRZkQshbTV5b8kLJ80Akhq1OXHXkq4NQ7cVqJ1WOXNmg2mrVxqjWsFrZ1dKrFqiah5UWVzNcTbNqUlRvpHqtq5e2eqaVNFRPDNscuebAN3uh2YmNIzW23GxBs9GatdGsYLO0m4XXzFGjhc0sbqa4mWTNW9G8kualbp7bRqLN09D8YtjuwHV7vtsJnSN2ttRt5W4DurXWrYxuCbuF3c29TkPdLOymcTfB3VvWvRbdC+me605quyfa/Rq6nwxL9xzd8dQRqC3SrUQ3Ml0DutLo0qALSOc21Tw6Q3Qa0klM3zB9zehLQZ8JlWr61NJflP4c6A+G7Xdc7/C9LfRbsd9I/VruV6Bfav3C6Oew1+x+5vVT1E/C/i3uX3H/kvXPRS+R/qnuf7X9T9r/GPp/GXZ0uNHmx60wbsRxLY0reVyCcaGNc2PU4Dizx6k3TtD4Fo6v8fiCx+dslIrxiYy/6vFnO/6g47/D+M//R5m1rp1APu0AAAAASUVORK5CYII=" },
];

// Passages annotés dans l'éditeur Word (2026-11-12, variante 2 « Puces ») :
// une puce par passage, ¶ et note, sinon le passage.
const WORD_DOC = "/Documents/These/Chapitre1_brouillon_revCK.docx";
// « Proposer » de l'éditeur Word : le message envoyé, en citation sobre.
const WORD_REPLY_EVENTS: AgentEvent[] = [
  { kind: "user", text: "Fais le point sur la section 2.3.", ts: ts(300) } as AgentEvent,
  { kind: "text", text: "… et la section 2.3 reste cohérente avec la figure 4.", ts: ts(290) } as AgentEvent,
  { kind: "user", text: "", ts: ts(20), label: "Chapitre1_brouillon_2026-11-02_revCK.docx",
    files: [{ name: "Chapitre1_brouillon_2026-11-02_revCK.docx", path: "/Users/bench/Doctorat/Chapitre1_brouillon_2026-11-02_revCK.docx", kind: "file",
      reply: { author: "Christophe Kinnard", comment: "Pourquoi 0,6 et pas 0,5 ? Une courte analyse de sensibilité serait la bienvenue.", where: "¶ 17" } }],
    liveContext: { path: "/Users/bench/Doctorat/Chapitre1_brouillon_2026-11-02_revCK.docx", name: "Chapitre1_brouillon_2026-11-02_revCK.docx", paragraph: 17 } } as AgentEvent,
];

// Réponse annotée puis renvoyée (2026-11-14) : quatre passages de la
// réponse de Claude, chacun suivi de la réplique tapée, et la trace du .docx
// regardé. Le 4e passage est coupé en plein mot, comme une sélection réelle.
const ANNOTES_DOC = "/Users/bench/Enseignement/TP6_Lafreniere_Emy_commente.docx";
const ANNOTES_REPLY = [
  "Voici ce que je propose pour finir la correction du TP6 :",
  "",
  "- Supprimer l'ancienne bulle « remontée du niveau ». Tu peux aussi reformuler les bulles Calculs et Q3.",
  "- Supprimer les 3 anciennes bulles : le commentaire général du haut, la conclusion Q1 sans « h2 = 0,11 m » et la Q2 qui dit seulement « Bonne justification avec l'annexe. ».",
  "- Pour le coefficient de ruissellement : 0,5 ?",
  "- Ton commentaire rapporte que 1,42 × 10⁻⁵ « ne découle pas de ta ligne ». En fait, ce résultat en découle bien si 19,9 est la hauteur retenue.",
].join("\n");
const ANNOTES_EVENTS: AgentEvent[] = [
  { kind: "user", text: "Relis mes bulles sur le TP6 d'Emy et dis-moi ce qu'il faut retoucher.", ts: ts(600) } as AgentEvent,
  { kind: "text", text: ANNOTES_REPLY, ts: ts(560) } as AgentEvent,
  { kind: "user", ts: ts(20), text: [
    "Annotations sur ma réponse :",
    "[1] « Supprimer l'ancienne bulle « remontée du niveau ». Tu peux aussi reformuler les bulles Calculs et Q3. »",
    "    → fait le",
    "[2] « Supprimer les 3 anciennes bulles : le commentaire général du haut, la conclusion Q1 sans « h2 = 0,11 m » et la Q2 qui dit seulement « Bonne justification avec l'annexe. ». »",
    "    → fait le",
    "[3] « 0,5 ? »",
    "    → 0.5",
    "[4] « ort que 1,42 × 10⁻⁵ « ne découle pas de ta ligne ». En fait, ce résultat en découle bien si 19,9 es »",
    "    → justetement ici est ce que ca réponse final correspond a 15.9 ou 19.9",
  ].join("\n"),
    liveContext: { path: ANNOTES_DOC, name: "TP6_Lafreniere_Emy_commente.docx", paragraph: 211 } } as AgentEvent,
];

const WORD_ATTACHMENTS: typeof CONTEXTS_ATTACHMENTS = [
  { name: "Chapitre1_brouillon_revCK.docx", lines: null, kind: "file" as const,
    text: `${WORD_DOC} (p7-p8) : « In North America, previous studies have reported darker surfaces and estimated additional melt from wildfire deposits. »\nCommentaire : peux tu relire l'ensemble maintenant` },
  { name: "Chapitre1_brouillon_revCK.docx", lines: null, kind: "file" as const,
    text: `${WORD_DOC} (p12) : « The albedo decline of 0.0021 per summer is consistent with earlier estimates. »\nCommentaire : (voir passage)` },
  { name: "albedo_trends.csv", lines: null, text: "ctx-1", kind: "file" as const },
];

const FIGURE_THUMB = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="#f6f6f2"/><path d="M10 40 30 28 50 36 70 18 110 30M10 70 30 62 50 74 70 54 110 66" fill="none" stroke="#4a4a48" stroke-width="2"/><rect x="10" y="88" width="100" height="22" fill="#94d2bd"/><circle cx="78" cy="40" r="9" fill="#141413"/><text x="78" y="44" text-anchor="middle" font-size="11" font-family="sans-serif" fill="#fff">1</text></svg>');

// « La marge » (2026-12-25) : des notes sur deux documents, sept sur un seul,
// des fichiers sans note, un passage de bulle, des lignes de code.
const NOTES_DOC = "/Users/bench/Doctorat/Projet_de_these_ENV9301_2026-12-23.docx";
const NOTES_PDF = "/Users/bench/Doctorat/Chapitre1_albedo_glaciers_feux_de_foret_2026-12-20.pdf";
const passage = (path: string, where: string, quote: string, note: string) => `${path} (${where}) : « ${quote} »\nCommentaire : ${note || "(voir passage)"}`;
const NOTES = [
  passage(NOTES_DOC, "p307", "La neige fraîche réfléchit la plus grande part du rayonnement solaire", "Ajoute une référence ici."),
  passage(NOTES_DOC, "p308", "Plus sombre, elle absorbe davantage d'énergie et la fonte s'accélère.", "Trop vite dit, nuance avec la poussière et le carbone."),
  passage(NOTES_PDF, "p.4", "ses grains grossissent et la surface s'assombrit", "Le docx dit autre chose, aligne les deux."),
];
const SEPT_NOTES = [
  ...NOTES.slice(0, 2),
  passage(NOTES_DOC, "p309", "on compare des images prises au même endroit, à plusieurs dates, avant de retenir la pente", "Précise quel satellite."),
  passage(NOTES_DOC, "p311-p312", "La poussière et le carbone noir accélèrent ce passage.\nLes étés de 2017 et de 2023 en sont les exemples les plus nets.", ""),
  passage(NOTES_DOC, "p314", "0,0021 par été", "Par été ou par an?"),
  passage(NOTES_DOC, "p320", "Les sept autres régions restent sous 0,65 W m⁻².", "Donne l'incertitude."),
  passage(NOTES_DOC, "p322, bulle de Christophe", "à nuancer", "Je réponds quoi?"),
];
const noteAttachments = (texts: string[]) => texts.map((text): DraftAttachment => {
  const path = text.split(" (")[0];
  return { name: path.split("/").pop()!, path, lines: null, kind: "file", text };
});
/** Le message que l'app écrit vraiment quand on envoie ces notes. */
const sentNotes = (typed: string, texts: string[]) => {
  const attachments = noteAttachments(texts);
  return { kind: "user", text: annotationDisplayText(typed, attachments), ...userBubbleAttachmentFields(attachments, "/Users/bench/Doctorat") };
};
const NOTES_EVENTS = [
  { ...sentNotes("Traite mes notes une par une.", NOTES), ts: ts(300) },
  { kind: "text", text: "La référence est ajoutée au paragraphe 307 et la phrase du 308 nuance la poussière et le carbone.", ts: ts(280) },
  { ...sentNotes("", SEPT_NOTES), ts: ts(240) },
  { kind: "text", text: "Les sept notes sont traitées.", ts: ts(220) },
  { kind: "user", text: "Est-ce que la figure 3 dit la même chose que le texte?", ts: ts(180),
    files: [NOTES_DOC, NOTES_PDF, "/Users/bench/Doctorat/fig3_albedo.png"].map((path) => ({ name: path.split("/").pop()!, path, kind: "file" })),
    liveContext: { path: NOTES_DOC, name: "Projet_de_these_ENV9301_2026-12-23.docx", paragraph: 308 } },
  { kind: "text", text: "Oui, à une nuance près : le texte arrondit la pente.", ts: ts(160) },
  { ...sentNotes("", [passage("/Users/bench/Doctorat/scripts/tendance.R", "p.L120-134", "fit <- lmer(albedo ~ year + (1 | glacier), data = panel, REML = TRUE)", "Pourquoi REML ici?")]), ts: ts(120),
    liveContext: { path: NOTES_PDF, name: NOTES_PDF.split("/").pop()!, page: 12 } },
  { kind: "text", text: "Pour estimer la variance entre glaciers sans biais.", ts: ts(100) },
  { kind: "user", text: "", files: [{ name: "notes.md", path: "/Users/bench/Doctorat/notes.md", kind: "file" }], ts: ts(60) },
] as AgentEvent[];
/** Envoyées sans un mot tapé : une note du Word, celle d'un cahier, une ronde sur un .tex. */
const UNE_NOTE_EVENTS = [
  { ...sentNotes("", NOTES.slice(0, 1)), ts: ts(300) },
  { kind: "text", text: "La référence est ajoutée au paragraphe 307.", ts: ts(280) },
  ...["/Users/bench/Doctorat/albedo.ipynb [5] (L2-3) : « pente = modele.params['annee']\nprint(pente) »\nCommentaire : Donne aussi l'intervalle.",
    "Ronde d'annotations 2 sur main.tex : 2 notes.\n\n[c1] ligne 41 · 2 · Données\nPassage : « Les étés de 2017 et de 2023 en sont les exemples les plus nets. »\nNote : Cite la source.\n\n[c2] lignes 58-60 · 3 · Méthode\nPassage : « La pente vaut 0,0021 par été. »\nNote : (voir le passage)\n\nRéponds avec l'outil atelier_revision (path « /Users/bench/Doctorat/main.tex », round « r1 »)",
  ].flatMap((text, index) => {
    const attachments = [parseAttachment(text)];
    return [{ kind: "user", text: annotationDisplayText("", attachments), ...userBubbleAttachmentFields(attachments, "/Users/bench/Doctorat"), ts: ts(240 - index * 60) },
      { kind: "text", text: "C'est fait.", ts: ts(220 - index * 60) }];
  }),
] as AgentEvent[];
const FIGURE_JOINTE: DraftAttachment = { name: "fig3_albedo.png", lines: null, text: "/Users/bench/Doctorat/fig3_albedo.png", imageUrl: FIGURE_THUMB };
const FIGURE_ANNOTEE: DraftAttachment = { ...FIGURE_JOINTE, name: "fig2_capteurs.png", notes: [{ n: 1, text: "Agrandis la légende." }] };
const NOTES_ATTACHMENTS = [...noteAttachments(NOTES), FIGURE_JOINTE, pastedTextAttachment("Collage 1", "a\nb\nc"), fileAttachment(NOTES_PDF)];

// Atelier partout (lot 1, 2026-11-14) : un fichier du Finder, une sélection
// envoyée depuis Safari et un lien atelier://, tels que lib/inbox les dépose.
const PARTOUT_ATTACHMENTS: DraftAttachment[] = [
  ...arrivalAttachments({ id: 1, via: "service", sourceApp: "Finder", receivedAtMs: 0, kind: "files", omitted: 0,
    entries: [{ path: "/Users/bench/GEO1063/TP2_Gagnon.docx", isDir: false }, { path: "/Users/bench/GEO1063/Rendus", isDir: true }] }),
  ...arrivalAttachments({ id: 2, via: "service", sourceApp: "Safari", receivedAtMs: 0, kind: "text", truncated: false, title: null,
    text: "The darkening is concentrated in late summer, when wildfire smoke deposits black carbon on exposed ice." }),
  ...arrivalAttachments({ id: 3, via: "link", sourceApp: null, receivedAtMs: 0, kind: "link", title: null,
    url: "https://tc.copernicus.org/articles/19/2207/2025" }),
];

const QUEUED_TURNS: QueuedTurn[] = [
  {
    id: "queue-1", prompt: "Compare ensuite les résultats avec la version précédente.",
    provider: "claude", model: "claude-fable-5", effort: "medium", permissionMode: "acceptEdits", fastMode: false,
    attachments: [], webSearch: false, additionalDirectories: [], pluginSkills: [], autoReview: null, createdAt: ts(8),
  },
  {
    id: "queue-2", prompt: "Prépare finalement une légende courte pour la figure 3.",
    provider: "claude", model: "claude-fable-5", effort: "medium", permissionMode: "acceptEdits", fastMode: false,
    attachments: [], webSearch: false, additionalDirectories: [], pluginSkills: [], autoReview: null, createdAt: ts(4),
  },
];

// --- Scénario VIVANT (diagnostic « ça monte et ça descend », 2026-08-23) ---
// Rejoue un tour réaliste DANS LE TEMPS : pensée qui grandit mot à mot, outil
// qui court avec fenêtre de silence (→ « en attente · Ns »), dépôts successifs
// (→ apparition du cumul), puis réponse streamée. Sert au banc de mesure des
// sauts de scroll ; aucune capture golden ne le référence (non déterministe).
const LIVE_THOUGHT = ("Je dois vérifier la section méthodes contre les sorties du pipeline avant de répondre. "
  + "D'abord relire le panel bayésien, puis confronter chaque chiffre cité au CSV source, et enfin juger "
  + "si la structure de la section tient la route pour la soumission.").split(" ");
const LIVE_ANSWER = ("La section est solide dans l'ensemble. **Points forts** : la chaîne de "
  + "traçabilité des chiffres est complète, chaque valeur citée provient d'un artefact "
  + "vérifiable, et la justification du modèle Student-t est bien argumentée.\n\n"
  + "**À corriger avant soumission** :\n\n1. Le seuil NDSI cité (0,42) ne correspond pas "
  + "au code (0,40).\n2. La phrase sur les 11 sous-régions gagnerait une référence RGI v7 "
  + "explicite.\n3. Le tableau 2 répète une valeur déjà donnée dans le texte.\n\n"
  + "Rien de structurel : une passe de cohérence chiffre-par-chiffre suffit.").split(" ");

function liveEventsAt(elapsedMs: number): AgentEvent[] {
  const out: AgentEvent[] = [
    { kind: "user", text: "que penses tu de cette section", ts: NOW, label: "methods_en.tex (lines 198-224)" } as AgentEvent,
    { kind: "started", ts: NOW } as AgentEvent,
  ];
  // 0,2 s → ~3,2 s : la pensée grandit mot à mot
  if (elapsedMs >= 200) {
    const mots = Math.min(LIVE_THOUGHT.length, Math.floor((elapsedMs - 200) / 60));
    if (mots > 0) out.push({ kind: "thinking_live", text: LIVE_THOUGHT.slice(0, mots).join(" "), ts: NOW } as AgentEvent);
  }
  // 3,4 s : un Bash part et court 5 s — fenêtre de silence, comme la capture
  // de Thierry (« A exécuté f=$(find …) » + « en attente · 3 s »)
  if (elapsedMs >= 3400) {
    out.push({
      kind: "tool_update", id: "live-bash", name: "Bash",
      detail: 'f=$(find . -name "panel_bayes_JJA.csv" 2>/dev/null | head -1); echo "FILE: $f"',
      output: elapsedMs >= 8400 ? "FILE: ./data/panel_bayes_JJA.csv" : "",
      status: elapsedMs >= 8400 ? "completed" : "running", input: {}, source: null,
      durationMs: elapsedMs >= 8400 ? 5000 : undefined, ts: NOW,
    } as AgentEvent);
  }
  // 8,6 s puis 9,0 s : deux lectures déposées (déclenche le cumul à ≥2 lignes)
  if (elapsedMs >= 8600) out.push(tool("live-r1", "Read", "manuscrit/methods_en.tex", "27 lignes", 300, 0));
  if (elapsedMs >= 9000) out.push(tool("live-r2", "Read", "analysis/panel_bayes.py", "180 lignes", 260, 0));
  // 9,6 s → fin : réponse streamée mot à mot (~18 mots/s)
  if (elapsedMs >= 9600) {
    const mots = Math.min(LIVE_ANSWER.length, Math.floor((elapsedMs - 9600) / 55));
    if (mots > 0) out.push({ kind: "streaming", text: LIVE_ANSWER.slice(0, mots).join(" "), ts: NOW } as AgentEvent);
  }
  return out;
}

// Transcript long : vérifier en vrai navigateur que la liste virtualise
// (pendant du test jsdom « virtualise un long transcript »).
// Fil long RÉALISTE : 200 questions réparties sur plusieurs séances, avec de
// vraies pauses entre elles (2 s d'écart partout ne produisait qu'un chapitre
// et ne disait rien du pli de la marge — plan « marge pliée », 2026-08-25).
const LONG_TRANSCRIPT: AgentEvent[] = (() => {
  const out: AgentEvent[] = [];
  const SEANCES = [26, 21, 9, 5, 2, 0.4];   // heures avant maintenant
  let n = 0;
  SEANCES.forEach((heures, s) => {
    const depart = ts(heures * 3600);
    const combien = [40, 30, 46, 28, 42, 14][s];
    for (let i = 0; i < combien; i++) {
      const quand = depart + i * 95_000;    // ~1,6 min entre deux questions
      out.push({ kind: "user", text: `Question ${n}`, ts: quand } as AgentEvent);
      out.push({
        kind: "text",
        text: `Réponse ${n} — un paragraphe de longueur raisonnable pour donner une hauteur réaliste à la ligne.`,
        ts: quand + 20_000,
      } as AgentEvent);
      n += 1;
    }
  });
  return out;
})();

/** Épingles du fil long : le pli doit montrer les marques EN RELIEF. */
const LONG_PINS = [
  { index: 34, label: "structure conforme B2 ?", anchor: "Question 17" },
  { index: 96, label: "science ouverte + ODD", anchor: "Question 48" },
  { index: 210, label: "reference isabelle", anchor: "Question 105" },
  { index: 288, label: "4 pages, compile propre", anchor: "Question 144" },
];

// Spécialistes du banc (plan specialistes-2026-10-18) : fiches de
// démonstration, aucun texte réel.
const BENCH_SPECIALISTES: Specialiste[] = [
  { id: "sp1", nom: "Glaciologue albédo", nomCourt: "Glaciologue", role: "Albédo des glaciers, MODIS et Landsat",
    instructions: "Tu es glaciologue.", skills: ["bilan-energie-fonte"], tousSkills: false, connecteurs: ["scholar"], visible: true },
  { id: "sp2", nom: "Analyste stats", nomCourt: "Stats", role: "Modèles bayésiens et tendances",
    instructions: "Tu es statisticien.", skills: [], tousSkills: true, connecteurs: [], visible: true },
  { id: "sp3", nom: "Références", nomCourt: "Références", role: "Trouver et vérifier les sources",
    instructions: "Tu vérifies les références.", skills: [], tousSkills: true, connecteurs: ["scholar"], visible: true },
];

// Passage révisé (variante E, 2026-11-01) : l'agent envoie les deux versions
// dans un bloc ```revision, le chat souligne le nouveau et barre le retiré.
const REVISION: AgentEvent[] = [
  { kind: "user", text: "Propose-moi d5 au complet, plus précis sur les limites des dépôts.", ts: ts(300) } as AgentEvent,
  {
    kind: "text",
    text: [
      "**d5 proposé, au complet**",
      "",
      "```revision",
      "--- avant",
      "Within each region, however, RAQDPS deposition agrees from year to year with two independent records, the MERRA-2 reanalysis and MODIS aerosol optical depth (Methods; Supplementary Figs.~\\SFsmoke{} and~\\SFmerra{}). As in RAQDPS, black carbon deposition from all sources in MERRA-2 doubled after about 2010 near the glaciers of western Canada and the conterminous United States and peaked in 2023 \\citep{Menounos2025}. Our deposition data are not complete; they omit the wet deposition of organic matter (Methods), quantify carbon by mass rather than by its light absorption and exclude mineral dust, which fires may deposit together with carbon \\citep{Kaspari2015}. These omissions likely bias the fire slope low.",
      "+++ après",
      "Within each region, however, RAQDPS deposition agrees from year to year with two independent records, the MERRA-2 reanalysis and the share of MODIS observations flagged as high aerosol (Methods; Supplementary Figs.~\\SFsmoke{} and~\\SFmerra{}). As in RAQDPS, black carbon deposition from all sources in MERRA-2 doubled after about 2010 near the glaciers of western Canada and the conterminous United States and peaked in 2023 \\citep{Menounos2025}. Our deposition data are nevertheless not complete; they omit the wet deposition of organic matter (Methods), quantify carbon by mass rather than by its light absorption and exclude mineral dust, which fires may deposit together with carbon \\citep{Kaspari2015}. Where these components follow the carbon in our data, as dust carried in the same smoke may do, the fire slope includes their darkening. Wet deposition, by contrast, occurs only with precipitation and does not always follow the carbon in our data. Such differences make our deposition values less accurate and weaken the fire slope.",
      "```",
      "",
      "Le premier changement nomme le relevé MODIS réellement utilisé ; la fin remplace un sens de biais non démontré par le mécanisme.",
    ].join("\n"),
    ts: ts(295),
  } as AgentEvent,
  { kind: "done", ok: true, result: "ok", projectRoot: "/tmp/bench", filesChanged: [], usage: { context: 12000, output: 640, cost: 0.02, turns: 1 }, ts: ts(290) } as AgentEvent,
];

// #chatbench-epure : la réponse de la capture de Thierry (2026-11-12), pour
// juger la « colonne de lecture » (variante B) sur un vrai cas dense.
const EPURE: AgentEvent[] = [
  { kind: "user", text: "Que veut dire l'écart-type dans c244 ? Corrige le chiffre si besoin.", ts: ts(340) } as AgentEvent,
  tool("e1", "mcp__atelier__atelier_docx", "revCK.docx", "136 commentaires", 900, 335),
  tool("e2", "mcp__corpuscribe__search", "year-to-year variability", "6 articles", 700, 330),
  tool("e3", "mcp__corpuscribe__search", "interannual variability", "31 articles", 700, 326),
  tool("e4", "Bash", "python -c 'import pandas as pd; …'", "0.0349", 2100, 322),
  tool("e5", "Bash", "rg -n 'standard deviation' manuscrit/", "2 lignes", 300, 318),
  tool("e6", "Bash", "python scripts/phrase_p90.py", "47 mots, p90 42", 900, 314),
  tool("e7", "Bash", "latexmk -pdf main.tex", "ok", 6100, 306),
  { kind: "edit", projectRoot: "/tmp/bench", files: [{ path: "revCK.docx", add: 2, del: 2 }], ts: ts(300) } as AgentEvent,
  {
    kind: "text",
    text: [
      "J'ai posé le brouillon de réponse dans la carte de c244.",
      "",
      "**Ce que veut dire l'écart-type.** Oui, c'est l'écart-type temporel : celui des 22 étés de 2002–2023, dans la zone de transition de la région. Il dit qu'en 2023, le feu seul a baissé l'albédo de cette région plus que la variation normale d'un été à l'autre. Le `.tex` le dit déjà avec « year-to-year variability ».",
      "",
      "**La correction dans le `.docx`** est en suivi, p20 :",
      "",
      "```revision revCK.docx · p. 20",
      "--- avant",
      "above the standard deviation of summer albedo in this region (0.03; Extended Data Fig. 5a).",
      "+++ après",
      "above the year-to-year variability of summer albedo in this region (standard deviation of 0.035 over 2002–2023; Extended Data Fig. 5a).",
      "```",
      "",
      "**Le chiffre.** J'ai recalculé l'écart-type à partir de `analysis/fitted_vs_counterfactual.csv`. Pour la Mackenzie et Selwyn (02-01), il vaut 0,0349. C'est la même valeur que la bande grise de l'ED Fig. 5a. Le texte disait 0,03, arrondi trop bas. J'ai donc mis 0,035 dans le `.docx`, ce qui règle aussi le point ouvert « 0,03 contre 0,035 ». La conclusion ne change pas : 0,046 reste au-dessus de 0,035.",
      "",
      "### Contrôles",
      "",
      "- **Corpuscribe.**",
      "  - « year-to-year variability » se trouve dans 6 articles ;",
      "  - « interannual variability » dans 31 ;",
      "  - « standard deviation of » dans 34.",
      "- **redaction-article.** La phrase entière fait 47 mots, au-dessus du p90 (42). C'est le seul point de tension.",
      "",
      "**Le `.tex`.** Je propose de mettre 0,035 et de couper la phrase en deux. La deuxième phrase commence par l'information déjà donnée (« This value »). Elle finit sur le point nouveau, la variabilité d'une année à l'autre.",
      "",
      "```revision results.tex · proposition",
      "--- avant",
      "For a single region in a single summer, the darkening is highest in the Mackenzie and Selwyn Mountains in 2023, at 0.046 (0.020 to 0.071; Fig.~\\ref{fig:heatmap}b), above the year-to-year variability of summer albedo in this region (standard deviation of 0.03; Extended Data Fig.~\\ref{fig:observed}a).",
      "+++ après",
      "For a single region in a single summer, the darkening is highest in the Mackenzie and Selwyn Mountains in 2023, at 0.046 (0.020 to 0.071; Fig.~\\ref{fig:heatmap}b). This value exceeds the year-to-year variability of summer albedo in this region (standard deviation of 0.035 over 2002--2023; Extended Data Fig.~\\ref{fig:observed}a).",
      "```",
      "",
      "Je l'applique dans le `.tex`, avec les phrases de c238 et c243 ? Si oui, je fais la même coupure dans le `.docx`.",
    ].join("\n"),
    ts: ts(298),
  } as AgentEvent,
  { kind: "done", ok: true, result: "ok", projectRoot: "/tmp/bench", filesChanged: ["revCK.docx"], usage: { context: 12000, output: 640, cost: 0.02, turns: 1 }, ts: ts(296) } as AgentEvent,
];

const PROPOSAL: AgentEvent[] = [
  { kind: "user", text: "Je voudrais un spécialiste pour le glacier Peyto, tu peux le partir avec moi ?", ts: ts(40) },
  { kind: "text", text: "Voici une première fiche. Garde-la telle quelle ou ajuste-la dans les réglages.", ts: ts(30) },
  { kind: "specialist_proposal", id: "sp_bench", ts: ts(28), proposal: {
    nom: "Spécialiste Peyto", nomCourt: "Peyto", role: "Bilan de masse et albédo du glacier Peyto (Rocheuses canadiennes).",
    instructions: "Tu connais le glacier Peyto : stations météo, bilans de masse annuels et séries d'albédo.\nCite toujours la source d'une valeur mesurée.\nDistingue les mesures de terrain des produits satellitaires.",
    skills: ["bilan-energie-fonte", "chaine-donnees-albedo"], connecteurs: ["scholar"], replaceId: null,
  } } as AgentEvent,
];

// Rangées d'actions (refonte 2026-10-18) : Claude décrit chaque commande
// (`input.description`, la phrase devient le titre de la rangée), une pensée
// cite du code entre backticks, un échec porte son code de sortie, et la
// dernière commande tourne encore. Pendant Codex : la sortie arrive au fil de
// l'eau, les trois dernières lignes vivent sous la rangée en cours.
const bash = (id: string, command: string, description: string | null, output: string, status: string, offsetS: number, extra: Record<string, unknown> = {}): AgentEvent => ({
  kind: "tool_update", id, name: "Bash", detail: command, output, status, source: null, ts: ts(offsetS),
  input: description ? { command, description } : { command }, ...extra,
} as AgentEvent);

const ACTIONS_CLAUDE: AgentEvent[] = [
  { kind: "user", text: "Vérifie que les figures du chapitre 2 tiennent dans la colonne, puis recompile.", ts: ts(58) } as AgentEvent,
  { kind: "thinking", text: "Les figures sont dans `figures/ch2/`. Je compare leur largeur au `\\columnwidth` du gabarit avant de recompiler.", ts: ts(56) } as AgentEvent,
  tool("ac-read", "Read", "manuscrit/chapitre2.tex", "412 lignes", 300, 54),
  bash("ac-width", "python scripts/largeur_figures.py figures/ch2 --max 8.4cm", "Vérifie la largeur des figures du chapitre 2",
    "7 figures conformes, 1 trop large : fig2_5.pdf (9,1 cm)", "completed", 50, { durationMs: 1300 }),
  bash("ac-build", "latexmk -pdf -interaction=nonstopmode manuscrit/these.tex", "Compile la thèse en PDF",
    "! LaTeX Error: File `fig2_5_v2.pdf' not found.", "failed", 44, { durationMs: 4200, exitCode: 12 }),
  { kind: "text", text: "La compilation cherche `fig2_5_v2.pdf`, qui n'existe pas encore. Je régénère la figure à 8,4 cm puis je relance.", ts: ts(38) } as AgentEvent,
  tool("ac-edit", "Edit", "analysis/fig2_5.py", "Largeur fixée à 8,4 cm", 900, 30),
  bash("ac-regen", "python analysis/fig2_5.py --width 8.4cm -o figures/ch2/fig2_5_v2.pdf", "Régénère la figure 2.5 à la largeur de colonne",
    "", "running", 12),
];

// Questions de l'agent (variante C, 2026-10-31) : une question à la fois,
// rangées numérotées ; puis la même carte repliée après réponse.
const QUESTIONS_FIELDS = [
  { id: "q0", header: "Portée", question: "Le fichier des modifications doit couvrir quelle période, et pour qui ?", allowOther: true, options: [
    { label: "Depuis l'envoi à Christophe (Recommended)", description: "Toutes les modifications du manuscrit depuis le brouillon du 19 octobre (commit 517a1278), résumées par section, en français, pour Christophe." },
    { label: "Tout l'historique", description: "Un seul fichier qui regroupe les quatre journaux (intro, résultats, discussion, méthodes), de la plus récente à la plus ancienne." },
    { label: "Cette semaine seulement", description: "Les modifications du 28 au 31 octobre (citations vérifiées, coupes à 3 000 mots, Discussion en trois parties, filtre de fumée)." },
  ] },
  { id: "q1", header: "Format", question: "Quel format ?", allowOther: true, options: [
    { label: "Markdown dans documentation/ (Recommended)", description: "Un fichier .md versionné dans le dépôt, à côté des autres notes du projet." },
    { label: "Word (.docx)", description: "Pour l'envoyer en pièce jointe à Christophe." },
  ] },
];
const QUESTIONS_BASE: AgentEvent[] = [
  { kind: "user", text: "Fais un fichier qui résume les modifications du manuscrit.", ts: ts(40) } as AgentEvent,
  tool("qa-read", "Read", "manuscrit/journal_modifications.md", "212 lignes", 300, 36),
];
const QUESTIONS: AgentEvent[] = [...QUESTIONS_BASE,
  { kind: "interaction", requestId: "bench-q", interactionType: "user_input", title: "Claude a des questions",
    fields: QUESTIONS_FIELDS, state: "pending", ts: ts(30) } as AgentEvent,
];
const QUESTIONS_ANSWERED: AgentEvent[] = [...QUESTIONS_BASE,
  { kind: "interaction", requestId: "bench-q", interactionType: "user_input", title: "Claude a des questions",
    fields: QUESTIONS_FIELDS, state: "answered", answerSummary: "Portée: Depuis l'envoi à Christophe (Recommended) · Format: Markdown dans documentation/ (Recommended)", ts: ts(30) } as AgentEvent,
  { kind: "text", text: "C'est noté : un fichier Markdown dans `documentation/`, depuis l'envoi à Christophe.", ts: ts(20) } as AgentEvent,
];

// Approbation de commande (variante C compacte, 2026-11-09) : la carte en
// attente, puis l'historique où chaque approbation tient en une ligne.
const APPR_CHOICES = [
  { optionId: "allow", label: "Autoriser", kind: "allow_once" },
  { optionId: "toujours", label: "Oui, et ne plus demander pour « python3 -c ' * »", kind: "allow_always" },
  { optionId: "deny", label: "Refuser", kind: "reject_once" },
  { optionId: "stop", label: "Refuser et arrêter", kind: "reject_always", cancelTurn: true },
];
const APPR_CMD = `cd /Users/tofunori/Documents/Doctorat/Chapitre1-Albedo; f=$(find resultats -name surface_brulee_region_synthese.json | head -1); echo $f; python3 -c "import json;s=json.load(open('$f'));g=s['groupes']['RGI 02'];print(g['regions']);print('surf500',g['tendance_surface_500km'])"; grep -n -i "western" manuscrit/sections/results_en.tex`;
const appr = (id: string, detail: string, state: string, offsetS: number, answerSummary?: string): AgentEvent => ({
  kind: "interaction", requestId: id, interactionType: "approval", title: "Exécution de commande", detail,
  reason: "Une variable de cette commande ne peut pas être vérifiée avant l'exécution.", feedback: true,
  choices: APPR_CHOICES, state, ...(answerSummary ? { answerSummary } : {}), ts: ts(offsetS),
} as AgentEvent);
const APPROVAL: AgentEvent[] = [
  { kind: "user", text: "D'où viennent les deux rapports (2,1 et 2,3) de la synthèse ?", ts: ts(50) } as AgentEvent,
  { kind: "text", text: "Je retrace d'où viennent les deux rapports (2,1 et 2,3) dans les sorties.", ts: ts(46) } as AgentEvent,
  appr("ap-1", APPR_CMD, "pending", 40),
];
const APPROVED: AgentEvent[] = [
  { kind: "user", text: "D'où viennent les deux rapports (2,1 et 2,3) de la synthèse ?", ts: ts(90) } as AgentEvent,
  appr("ap-a", `cd /Users/tofunori/Documents/Doctorat/Chapitre1-Albedo; python3 -c "a=[0.936014,0.115402,0.165456];b=[1.40122,0.241062,0.85934];print(sum(b)/sum(a))"`, "answered", 80, "Oui, et ne plus demander pour « python3 -c ' * »"),
  bash("ap-a-run", `python3 -c "a=[0.936014,0.115402,0.165456];b=[1.40122,0.241062,0.85934];print(sum(b)/sum(a))"`, "Calcule le rapport des deux périodes", "2.1012", "completed", 78, { durationMs: 900 }),
  appr("ap-b", `cd /Users/tofunori/Documents/Doctorat/Chapitre1-Albedo; git log -S"ratio between the two periods is 2.1" --oneline -- manuscrit/sections/results_en.tex`, "answered", 70, "Autoriser"),
  bash("ap-b-run", `git log -S"ratio between the two periods is 2.1" --oneline`, "Cherche quand le rapport est passé à 2,1", "a1b2c3d Discussion : rapport 2,1", "completed", 68, { durationMs: 3900 }),
  appr("ap-c", APPR_CMD, "answered", 60, "Refuser · « Lis plutôt le fichier de synthèse directement »"),
  { kind: "text", text: "D'accord, je lis directement `resultats/surface_brulee_region_synthese.json`.", ts: ts(55) } as AgentEvent,
];

// Carte de calcul (variante « Flottante », 2026-11-16) : une tâche proposée
// (avant le clic) puis la même, envoyée et en attente sur Narval.
const CALCUL_SCRIPT = [
  "#!/bin/bash",
  "#SBATCH --account=def-ckinnard_cpu",
  "#SBATCH --cpus-per-task=1 --mem=2G --time=0:15:00",
  "module load python/3.11",
  "cd /scratch/tofunori",
  "sacct -u tofunori -S 2026-10-01 \\",
  "  --format=JobName%30,Elapsed,TotalCPU,MaxRSS \\",
  "  | grep -E \"toposcale|manteau\"",
  "python3 resume_durees.py --sortie durees_oct.csv",
].join("\n");
const calcul = (jobId: string, status: "proposed" | "queued", offsetS: number, remoteId?: string): AgentEvent => ({
  kind: "compute_job", jobId, status, ...(remoteId ? { remoteId } : {}), ts: ts(offsetS),
  job: {
    host: "narval", hostLabel: "Narval", label: "Durée des calculs TopoSCALE gfmed passés (lecture seule)",
    workDir: "/scratch/tofunori", script: CALCUL_SCRIPT,
    resources: { cpus: 1, mem: "2G", time: "0:15:00", account: "def-ckinnard_cpu" },
    estimate: { wallHours: 0.25, cpuHours: 0.25 },
    purpose: "Lire la durée réelle des calculs TopoSCALE et manteau d’octobre, pour estimer le nouveau calcul (versions A, B, B′, C) avant de le lancer.",
  },
} as AgentEvent);
const CALCUL: AgentEvent[] = [
  { kind: "user", text: "Combien de temps ont pris les calculs TopoSCALE d'octobre sur Narval ?", ts: ts(90) } as AgentEvent,
  { kind: "text", text: "Je te propose une petite tâche en lecture seule sur Narval.", ts: ts(85) } as AgentEvent,
  calcul("calc-a", "proposed", 80),
  { kind: "text", text: "Une fois lancée, la carte suit la tâche :", ts: ts(70) } as AgentEvent,
  calcul("calc-b", "queued", 60, "9535495"),
];

// Capture de Thierry (2026-11-10) : un long tour où chaque commande est
// autorisée — un reçu « Commande autorisée » entre chaque étape.
const OUTILS_RECUS: AgentEvent[] = [
  { kind: "user", text: "Vérifie que les chiffres des Résultats correspondent aux fichiers sources, puis donne ton avis.", ts: ts(2000) } as AgentEvent,
  appr("or-1", `sed -n '200,260p' manuscrit/supplement_en.tex`, "answered", 1990, "Autoriser"),
  bash("or-1-run", `sed -n '200,260p' manuscrit/supplement_en.tex`, "Affiche les Tableaux S3 à S6 et la légende de la Fig. S14", "…", "completed", 1988, { durationMs: 1900 }),
  appr("or-2", `ls resultats/`, "answered", 1980, "Autoriser"),
  bash("or-2-run", `ls resultats/`, "Liste les fichiers de résultats disponibles pour recalculer les chiffres", "…", "completed", 1978, { durationMs: 58 }),
  bash("or-3-run", `ls -R resultats/sources`, "Inspecte la structure des fichiers sources des chiffres", "…", "completed", 1970, { durationMs: 382000 }),
  appr("or-4", `python3 scripts/recalcule.py`, "answered", 1500, "Autoriser"),
  { kind: "text", text: "Je recalcule les chiffres des Résultats sur les fichiers sources (dernière étape avant mon avis).", ts: ts(1490) } as AgentEvent,
  bash("or-4-run", `python3 scripts/recalcule.py`, "Recalcule les chiffres des Résultats depuis les fichiers sources", "…", "completed", 1480, { durationMs: 26000 }),
  appr("or-5", `python3 scripts/robustesse.py`, "answered", 1400, "Autoriser"),
  bash("or-5-run", `python3 scripts/robustesse.py`, "Vérifie les comptes de robustesse, les pentes régionales et les formes concaves", "…", "completed", 1398, { durationMs: 1900 }),
  appr("or-6", `python3 scripts/fumee.py`, "answered", 1300, "Autoriser"),
  bash("or-6-run", `python3 scripts/fumee.py`, "Vérifie les pentes selon le filtre de fumée et compte les mots des sections", "…", "completed", 1298, { durationMs: 292000 }),
  appr("or-7", `python3 scripts/avis.py`, "answered", 20, "Autoriser"),
];

// Variante A « rangées calmes » (2026-11-14), d'après la capture de Thierry :
// la relecture de ses corrections de TP. Bilans courts, durées au bord, un
// appel sans succès rattrapé (fichier introuvable), une commande autorisée,
// une règle retenue ; plus aucune croix. `arretnet` finit sur l'échec qui
// arrête le travail, le seul rouge.
const mcp = (id: string, name: string, detail: string, dur: number, offsetS: number): AgentEvent => ({
  kind: "tool_update", id, name: `mcp__atelier__${name}`, detail, output: "ok", status: "completed",
  input: { path: detail }, source: "mcp", durationMs: dur, ts: ts(offsetS),
} as AgentEvent);
const CALMES_DEBUT: AgentEvent[] = [
  { kind: "user", text: "Relis toutes mes corrections du TP2 et dis-moi si quelque chose cloche.", ts: ts(600) } as AgentEvent,
  ...["Cournoyer", "Filion", "Marcotte-Gratton", "Minkubu", "Roy", "Vaillancourt"].map((nom, i) =>
    mcp(`cd-w${i}`, "atelier_docx", `TP2/${nom}.docx`, 38 + i * 7, 590 - i)),
  mcp("cd-w6", "atelier_annotate", "TP2/Filion_corrigé.pdf", 64, 583),
  tool("cd-r1", "Read", "TP2/Grille_TP2.xlsx", "42 lignes", 41, 580),
  tool("cd-r2", "Read", "TP2/Consignes_TP2.md", "118 lignes", 22, 579),
  tool("cd-r3", "Read", "TP2/Barème.md", "36 lignes", 18, 578),
  tool("cd-r4", "Read", "TP2/Copies_commentées.md", "210 lignes", 27, 577),
  bash("cd-c1", "python3 scripts/compte_copies.py TP2", "Compte les copies remises", "6", "completed", 576, { durationMs: 310 }),
  bash("cd-c2", "python3 scripts/notes.py TP2 --resume", "Résume les notes déjà attribuées", "…", "completed", 575, { durationMs: 280 }),
  { kind: "text", text: "Pour l'instant, rien d'incohérent dans les 6 copies Word que j'ai relues. Je passe aux 3 PDF annotés (Filion, Minkubu, Vaillancourt), puis je regarde quelques figures.", ts: ts(560) } as AgentEvent,
  { ...appr("cd-a1", "python3 scripts/extrait_annotations.py TP2/*.pdf", "answered", 555, "Autoriser"), itemId: "cd-x1" } as AgentEvent,
  bash("cd-x1", "python3 scripts/extrait_annotations.py TP2/*.pdf", "Extrait les annotations des trois copies PDF", "…", "completed", 550, { durationMs: 4200 }),
  { ...appr("cd-a2", "python3 -c 'import fitz, pypdf'", "answered", 548, "Oui, et ne plus demander pour « python3 -c ' * »"), itemId: "cd-x2" } as AgentEvent,
  bash("cd-x2", "python3 -c 'import fitz, pypdf'", "Vérifie les outils PDF disponibles", "", "completed", 545, { durationMs: 3300 }),
  { kind: "text", text: "Les trois PDF se lisent bien. Je compare maintenant les schémas des copies entre eux.", ts: ts(540) } as AgentEvent,
  mcp("cd-i1", "atelier_docx", "TP2/Marcotte-Gratton.docx", 412, 530),
  mcp("cd-i2", "atelier_annotate", "TP2/Filion.pdf", 1800, 528),
  tool("cd-r5", "Read", "TP2/Cournoyer.docx", "…", 96, 526),
  tool("cd-r6", "Read", "TP2/Grille_TP2.xlsx", "42 lignes", 41, 525),
  { ...tool("cd-r7", "Read", "TP2/Complément_TP2.pdf", "File does not exist. Note: your current working directory is /Users/bench/GEO1063.", 12, 524), status: "failed" } as AgentEvent,
  { ...appr("cd-a3", "cmp TP2/schemas/marcotte.png TP2/schemas/cournoyer.png", "answered", 522, "Autoriser"), itemId: "cd-x3" } as AgentEvent,
  bash("cd-x3", "cmp TP2/schemas/marcotte.png TP2/schemas/cournoyer.png", "Compare les deux schémas octet par octet", "", "completed", 520, { durationMs: 2100 }),
  { kind: "text", text: "Point important trouvé : le schéma de Marcotte-Gratton est l'exemple du complément, la même image que celui de Cournoyer. Je vérifie maintenant les schémas et les figures des autres copies.", ts: ts(500) } as AgentEvent,
  ...["Filion", "Minkubu", "Roy", "Vaillancourt", "Cournoyer"].map((nom, i) =>
    mcp(`cd-f${i}`, "atelier_docx", `TP2/${nom}.docx`, 90 + i * 11, 490 - i)),
  tool("cd-r8", "Read", "TP2/Copies_commentées.md", "210 lignes", 79, 484),
];
const CALMES: AgentEvent[] = [
  ...CALMES_DEBUT,
  bash("cd-live", "python3 scripts/compare_figures.py TP2", "Compare les figures des autres copies", "", "inProgress", 12),
];
const ARRET_NET: AgentEvent[] = [
  ...CALMES_DEBUT,
  { kind: "text", text: "Les figures concordent. Il reste à produire les copies corrigées en PDF.", ts: ts(470) } as AgentEvent,
  { ...appr("cd-a4", "rm -rf TP2/tmp", "answered", 465, "Refuser"), itemId: "cd-x4" } as AgentEvent,
  bash("cd-x4", "rm -rf TP2/tmp", "Supprime le dossier temporaire", "The user doesn't want to proceed with this tool use.", "failed", 462),
  bash("cd-x5", "grep -c 'schéma' TP2/Barème.md", "Cherche le mot schéma dans le barème", "", "failed", 460, { durationMs: 14, exitCode: 1 }),
  bash("cd-x6", "libreoffice --headless --convert-to pdf TP2/*.docx", "Convertit les copies en PDF",
    "zsh:1: command not found: libreoffice", "failed", 455, { durationMs: 40, exitCode: 127 }),
  { kind: "done", ok: false, result: "Le tour a échoué : la conversion en PDF exige LibreOffice.", ts: ts(450) } as AgentEvent,
];

// Sous-agents Claude (maquette 2026-10-18, piste A) : la mission titre chaque
// rangée, le type passe en étiquette ; en cours puis terminés.
function claudeAgent(id: string, type: string, description: string, status: string, offsetS: number, message?: string): AgentEvent {
  // Comme le CLI : un seul id par agent, le fil n'en garde que le dernier état.
  return {
    kind: "tool_update", id: `subagent:${id}`, name: "agent:activity", output: "",
    status: status === "running" ? "inProgress" : "completed", source: "claude",
    agentActivity: { tool: "activity", receiverThreadIds: [id], agentThreadId: id, agentPath: type, description, startedAt: ts(64),
      ...(status === "running" ? {} : { durationMs: (64 - offsetS) * 1000 }),
      prompt: AGENT_PROMPTS[id],
      agentsStates: { [id]: { status, message: message ?? description } }, activityKind: status === "running" ? "started" : "notification" },
    ts: ts(offsetS),
  } as AgentEvent;
}
const AGENT_PROMPTS: Record<string, string> = {
  fig: "Liste toutes les figures citées dans manuscrit/chapitre2.tex et vérifie que chaque fichier existe dans figures/ch2/ à la largeur de colonne (8,4 cm).",
  meth: "Relis la section Méthode de manuscrit/chapitre2.tex. Repère les phrases ambiguës ou les étapes du traitement MODIS qui manquent, et propose une reformulation courte pour chacune.",
  calc: "Recalcule l'albédo moyen de juin à août pour la région ouest avec analysis/albedo_jja.py et compare-le à la valeur du tableau 2.3.",
};
// Transcripts des sous-agents (vue à la place du chat, 2026-10-19) : ce que
// getAgentHistory relit du disque pour un agent Claude.
const AGENT_TRANSCRIPTS = new Map<string, AgentEvent[]>([
  ["meth", [
    { kind: "thinking", text: "Je lis d'abord la section en entier pour repérer l'ordre des étapes.", ts: ts(62) } as AgentEvent,
    tool("m-read", "Read", "manuscrit/chapitre2.tex", "lignes 120 à 310", 400, 60),
    { ...tool("m-grep", "Grep", "MOD10A1|MCD43A3", "7 occurrences", 200, 56), input: { pattern: "MOD10A1|MCD43A3", path: "manuscrit" } } as AgentEvent,
    { kind: "text", text: "La section décrit le filtrage des pixels nuageux mais ne dit pas quel seuil de qualité est retenu (QA ≤ 1 ou QA ≤ 2). La correction de pente est annoncée sans référence.", ts: ts(50) } as AgentEvent,
    tool("m-read2", "Read", "analysis/masque_qa.py", "84 lignes", 300, 44),
    { kind: "text", text: "Le script garde QA ≤ 1 : la phrase peut le dire explicitement. Je vérifie maintenant la troisième étape, l'agrégation journalière.", ts: ts(36) } as AgentEvent,
    { ...tool("m-read3", "Read", "analysis/agregation.py", "", 0, 32), status: "running" } as AgentEvent,
  ]],
  ["fig", [
    { ...tool("f-grep", "Grep", "includegraphics", "6 figures citées", 200, 62), input: { pattern: "includegraphics", path: "manuscrit/chapitre2.tex" } } as AgentEvent,
    { ...tool("f-glob", "Glob", "figures/ch2/*.pdf", "6 fichiers", 100, 58), input: { pattern: "figures/ch2/*.pdf" } } as AgentEvent,
    { kind: "text", text: "Six figures dans figures/ch2/. Deux dépassent la colonne : **fig2_3.pdf** (9,1 cm) et **fig2_5.pdf** (10,2 cm).", ts: ts(48) } as AgentEvent,
  ]],
]);
const AGENTS_CLAUDE_START: AgentEvent[] = [
  { kind: "user", text: "Vérifie les figures du chapitre 2, relis la section Méthode et recalcule l'albédo moyen JJA.", ts: ts(70) } as AgentEvent,
  tool("sa-read", "Read", "manuscrit/chapitre2.tex", "412 lignes", 300, 68),
  { kind: "text", text: "Je confie les trois vérifications à des sous-agents, en parallèle.", ts: ts(66) } as AgentEvent,
  claudeAgent("fig", "Explore", "Repère les figures du chapitre 2", "running", 64),
  claudeAgent("meth", "general-purpose", "Relit la section Méthode", "running", 64),
  claudeAgent("calc", "general-purpose", "Recalcule l'albédo moyen JJA", "running", 64),
];
// Spécialistes délégués depuis le fil (panneau des agents, 2026-10-21).
const BENCH_LINKED_SPECIALISTS = [
  { id: "spec-red", provider: "Codex", title: "Mise à jour du manuscrit du ch. 2", paused: false, direction: "child" as const,
    specialiste: { nom: "Rédacteur corpus", nomCourt: "Rédacteur" }, running: true, since: ts(250) },
  { id: "spec-nat", provider: "Claude", title: "Figure supplémentaire (Nature Geoscience)", paused: false, direction: "child" as const,
    specialiste: { nom: "Nature Figures", nomCourt: "Nature" }, running: false, updatedAt: new Date(ts(1080)).toISOString() },
];
// #chatbench-specencours / #chatbench-specfini / #chatbench-specavant : le
// coordinateur envoie @Code, puis @Code rend son rapport (variante B « une
// seule voix », 2026-11-16). « specavant » rejoue l'ancien journal, où le
// texte du spécialiste était recopié dans le fil principal.
const SPEC_CODE = { id: "spec-code", provider: "Claude", title: "Code · Pondérations du panel", paused: false,
  direction: "child" as const, specialiste: { nom: "Code", nomCourt: "Code" }, delegated: true };
const SPEC_START: AgentEvent[] = [
  { kind: "user", text: "Vérifie la phrase sur la fin de saison et les pondérations du panel.", ts: ts(200) } as AgentEvent,
  { kind: "text", text: "Je demande à @Code, en lecture seule, de vérifier quelles pondérations le panel du modèle utilise vraiment (albédo, dépôt, climat, manteau).", ts: ts(196) } as AgentEvent,
  { kind: "agent_message", messageId: "spec-m1", direction: "sent", peerThreadId: "spec-code", peerProvider: "claude",
    peerTitle: SPEC_CODE.title, messageKind: "message", text: "Task delegated to you as the specialist Code", status: "delivered", ts: ts(195) } as AgentEvent,
  { kind: "done", ok: true, result: "ok", projectRoot: "/tmp/bench", filesChanged: [], usage: { context: 30000, output: 200, cost: null, turns: 1 }, ts: ts(194) } as AgentEvent,
];
const SPEC_REPORT = "VERDICT : la phrase est vraie pour l'essentiel, avec une nuance sur « closed the melt season ». Le pic de fumée (23–26 août) tombe exactement au début d'une période froide et neigeuse. Celle-ci n'a toutefois pas été continue : un court redoux suit, du 5 au 7 septembre.\n\nCHIFFRES (02-03, moyenne simple des 9 373 pixels retenus en 2018) :\n1. Neige et température.\n- 15–23 août : neige 0,5 mm au total, température moyenne 9,2 °C.\n- À partir du 24 août : 4,6 mm de neige ce jour-là, température 2,9 °C.\n\nCONTRÔLES :\n(a) Passage de contrôle avant changement : 47 fichiers identiques à l'octet.\n\nNON REFAIT :\n- La fenêtre du 15 septembre est relancée.";
const SPEC_END: AgentEvent[] = [
  { kind: "agent_message", messageId: "spec-m2", direction: "received", peerThreadId: "spec-code", peerProvider: "claude",
    peerTitle: SPEC_CODE.title, messageKind: "report", text: SPEC_REPORT, status: "delivered", ts: ts(11) } as AgentEvent,
  { kind: "agent_message", direction: "received", peerThreadId: "spec-code", peerProvider: "claude",
    text: `[Message d'un agent Atelier lié]\nSource : Claude — ${SPEC_CODE.title}\nRelation : enfant\nMessage :\n${SPEC_REPORT}\n[Fin du message lié]`, status: "delivering", ts: ts(10) } as unknown as AgentEvent,
  { kind: "text", text: "@Code confirme la phrase pour l'essentiel : le pic de fumée (23–26 août) tombe au début d'une période froide et neigeuse, mais un court redoux suit du 5 au 7 septembre. Je propose de remplacer « closed the melt season » par « largely ended the melt season ». Le panel pondère bien par l'aire de glace, comme le texte l'annonce.", ts: ts(4) } as AgentEvent,
  { kind: "done", ok: true, result: "ok", projectRoot: "/tmp/bench", filesChanged: [], usage: { context: 31000, output: 400, cost: null, turns: 1 }, ts: ts(3) } as AgentEvent,
];
// Ancien journal : la tâche envoyée était écrasée par la recopie du texte du
// spécialiste (même messageId), puis venaient le rapport et la remise.
const SPEC_AVANT: AgentEvent[] = [
  ...SPEC_START.slice(0, 2),
  { ...SPEC_START[2], direction: "received", messageKind: "report",
    text: "Je lis d'abord le contexte du parent pour cerner ce qui m'est demandé, en particulier le point [3] sur les pondérations du panel.\nCe script n'est pas dans le dépôt : il n'existe que sur le NAS. Je lance un job en lecture seule pour l'afficher." } as AgentEvent,
  SPEC_START[3],
  SPEC_END[0],
  { ...(SPEC_END[1] as object), peerThreadId: undefined, peerProvider: undefined } as unknown as AgentEvent,
  ...SPEC_END.slice(2),
];
// #chatbench-speclancer : @Code propose un calcul sur Narval (sa carte
// remonte sous sa rangée, variante A « Signature », 2026-11-16), et deux
// fils @Nature de la même demande rendent leur rapport (une seule rangée ;
// leur titre d'avant porte encore le chemin du projet, jamais affiché).
const SPEC_CODE_B = { ...SPEC_CODE, id: "spec-code-b", title: "Code · Version B′ : précipitation de Phelps seule" };
const SPEC_NAT = (id: string) => ({ id, provider: "Claude", title: "Nature · Projet : /Users/tofunori/Documents/Doctorat/Chapitre1",
  paused: false, direction: "child" as const, specialiste: { nom: "Nature Figures", nomCourt: "Nature" }, delegated: true });
const SPEC_LANCER: AgentEvent[] = [
  { kind: "user", text: "go pour le reste aussi", ts: ts(400) } as AgentEvent,
  { kind: "agent_message", messageId: "lancer-m1", direction: "sent", peerThreadId: "spec-code-b", peerProvider: "claude",
    messageKind: "message", text: "Task delegated to you as the specialist Code", status: "delivered", ts: ts(398) } as AgentEvent,
  { kind: "agent_message", messageId: "nat-m1", direction: "sent", peerThreadId: "spec-nat-a", peerProvider: "claude",
    messageKind: "message", text: "Task delegated to you as the specialist Nature", status: "delivered", ts: ts(397) } as AgentEvent,
  { kind: "agent_message", messageId: "nat-m2", direction: "sent", peerThreadId: "spec-nat-b", peerProvider: "claude",
    messageKind: "message", text: "Task delegated to you as the specialist Nature", status: "delivered", ts: ts(396) } as AgentEvent,
  { kind: "text", text: "J'envoie @Code préparer la version B′ et @Nature relire les deux sections.", ts: ts(395) } as AgentEvent,
  { kind: "done", ok: true, result: "ok", projectRoot: "/tmp/bench", filesChanged: [], usage: { context: 30000, output: 200, cost: null, turns: 1 }, ts: ts(394) } as AgentEvent,
  { kind: "compute_job", jobId: "6da58171073a", status: "proposed", forThreadId: "spec-code-b", forTitle: SPEC_CODE_B.title,
    job: { host: "narval", hostLabel: "Narval", label: "Durée des calculs d'octobre", workDir: "/scratch/tofunori/firework/oct",
      script: "#!/bin/bash\nsacct -S 2026-10-01 -E 2026-10-31 --format=JobID,Elapsed,NCPUS -P > durees.tsv\npython resume_durees.py durees.tsv",
      resources: { cpus: 1, mem: "2G", time: "0:15:00" }, estimate: { cpuHours: 0.25, wallHours: 0.25 },
      purpose: "Lire la durée des calculs d'octobre pour estimer le nouveau calcul." }, ts: ts(240) } as unknown as AgentEvent,
  { kind: "agent_message", messageId: "nat-r1", direction: "received", peerThreadId: "spec-nat-a", peerProvider: "claude",
    messageKind: "report", text: "Discussion : trois phrases trop longues.", status: "delivered", ts: ts(120) } as AgentEvent,
  { kind: "agent_message", messageId: "nat-r2", direction: "received", peerThreadId: "spec-nat-b", peerProvider: "claude",
    messageKind: "report", text: "Figure 4 : unités manquantes.", status: "delivered", ts: ts(36) } as AgentEvent,
  { kind: "text", text: "@Code a préparé la version B′ : un petit job en lecture seule sur Narval, juste sous sa rangée, attend ton clic. @Nature a relu les deux sections : trois phrases trop longues dans la discussion, une figure sans unités.", ts: ts(30) } as AgentEvent,
  { kind: "done", ok: true, result: "ok", projectRoot: "/tmp/bench", filesChanged: [], usage: { context: 31000, output: 400, cost: null, turns: 1 }, ts: ts(29) } as AgentEvent,
];
const SPEC_LINKED: Record<string, LinkedAgentSummary[]> = {
  specencours: [{ ...SPEC_CODE, running: true, since: ts(72), state: "running" }],
  specfini: [{ ...SPEC_CODE, running: false, state: "done" }],
  specavant: [{ ...SPEC_CODE, running: false, state: "done" }],
  speclancer: [{ ...SPEC_CODE_B, running: false, state: "waiting" }, { ...SPEC_NAT("spec-nat-a"), state: "done" }, { ...SPEC_NAT("spec-nat-b"), state: "done" }],
};
const AGENTS_CLAUDE: AgentEvent[] = [
  ...AGENTS_CLAUDE_START,
  claudeAgent("fig", "Explore", "Repère les figures du chapitre 2", "completed", 46, "Six figures dans figures/ch2/."),
  claudeAgent("meth", "general-purpose", "Relit la section Méthode", "running", 30, "Lit Chapitre2.tex, lignes 120 à 310"),
  claudeAgent("calc", "general-purpose", "Recalcule l'albédo moyen JJA", "running", 28, "Exécute python albedo_jja.py --region ouest"),
];
const AGENTS_CLAUDE_DONE: AgentEvent[] = [
  ...AGENTS_CLAUDE_START,
  claudeAgent("fig", "Explore", "Repère les figures du chapitre 2", "completed", 46, "Six figures dans figures/ch2/."),
  claudeAgent("calc", "general-purpose", "Recalcule l'albédo moyen JJA", "completed", 12, "Albédo moyen JJA 0,41."),
  claudeAgent("meth", "general-purpose", "Relit la section Méthode", "completed", 0, "Trois phrases ambiguës."),
  { kind: "text", text: "Deux figures dépassent la colonne et la section Méthode a trois passages à reprendre. Je commence par les figures.", ts: ts(0) } as AgentEvent,
  { kind: "done", ok: true, result: "ok", projectRoot: "/tmp/bench", filesChanged: [], usage: { context: 33000, output: 900, cost: null, turns: 1 }, ts: ts(0) } as AgentEvent,
];

const ACTIONS_CODEX: AgentEvent[] = [
  { kind: "user", text: "Lance les tests du pipeline d'albédo.", ts: ts(40) } as AgentEvent,
  bash("cx-ls", "ls tests/", null, "test_masque.py  test_pentes.py  test_regions.py", "completed", 36, { durationMs: 120, source: "codex" }),
  bash("cx-test", "pytest tests/ -q", null,
    ["tests/test_masque.py ........".padEnd(44) + "[ 34%]", "tests/test_pentes.py ..........".padEnd(44) + "[ 77%]", "tests/test_regions.py ..."].join("\n"),
    "inProgress", 18, { source: "codex" }),
];

// Relecteur (variante B, 2026-11-10) : deux tours relus. Le premier est tout
// vérifié, le second porte un échec, un avertissement et quatre vérifiées.
// Chaque événement porte l'identité de son tour : la ligne « Relecture » se
// range sous le tour qu'elle relit.
const inTurn = (turn: string, list: AgentEvent[]): AgentEvent[] => list.map((event, index) => ({
  ...event,
  meta: { schemaVersion: 1, eventId: `${turn}-${index}`, threadId: "bench-thread", turnId: turn,
    provider: "claude", sequence: index + 1, ts: (event as { ts?: number }).ts ?? NOW, durable: true, origin: "provider" },
} as AgentEvent));
const RELECTEUR: AgentEvent[] = [
  ...inTurn("turn-masque", [
    { kind: "user", text: "Applique le masque nuage à août 2023 et dis-moi ce qu'il retire.", ts: ts(900) } as AgentEvent,
    { kind: "text", text: "Le masque nuage retire 14 % des pixels d'août 2023 [cellule 27](atelier-cell:27). Je l'applique avant de recalculer les moyennes.", ts: ts(880) } as AgentEvent,
    { kind: "done", ok: true, result: "", projectRoot: "/tmp/bench", filesChanged: [], ts: ts(878) } as AgentEvent,
  ]),
  ...inTurn("turn-albedo", [
    { kind: "user", text: "Compare l'albédo d'août 2023 à la moyenne 2002–2022 sur la zone d'ablation. La baisse tient-elle après le filtre nuage ?", ts: ts(420) } as AgentEvent,
    { kind: "text", text: "Oui, la baisse tient. Après le filtre nuage, l'albédo moyen d'août 2023 sur la zone d'ablation est de **0,42** [cellule 29](atelier-cell:29), soit 0,09 sous la moyenne 2002–2022 [cellule 29](atelier-cell:29).\n\nC'est cohérent avec Williamson et Menounos (2021), qui attribuent l'essentiel de cette baisse au carbone noir déposé par les feux.\n\nLa figure 4 a été régénérée avec le nouveau masque ; elle sort de `fig4_feux.py`.", ts: ts(350) } as AgentEvent,
    { kind: "done", ok: true, result: "", projectRoot: "/tmp/bench", filesChanged: [], ts: ts(348) } as AgentEvent,
  ]),
];
const RELECTEUR_RIEN: AgentEvent[] = inTurn("turn-bonjour", [
  { kind: "user", text: "Bonjour !", ts: ts(60) } as AgentEvent,
  { kind: "text", text: "Bonjour Thierry. Dis-moi sur quoi tu veux travailler aujourd'hui.", ts: ts(55) } as AgentEvent,
  { kind: "done", ok: true, result: "", projectRoot: "/tmp/bench", filesChanged: [], ts: ts(54) } as AgentEvent,
]);
const verified = (id: string, category: string, claim: string, proof: string, evidenceIds: string[], cell?: number) =>
  ({ id, category, claim, outcome: "passed", proof, evidenceIds, cell });
/** Relectures telles que le serveur les projette (`reviewResult`). */
const RELECTEUR_REVIEWS: Record<string, Record<string, unknown>[]> = {
  relecteur: [
    { turnId: "turn-masque", reviewId: "rv-masque", status: "done", verdict: "ok", mode: "claims", claims: [
      verified("cell-cite-1", "number", "14 % [cellule 27]", "14 % figure dans la sortie de la cellule 27.", ["cell-27"], 27),
      verified("claim-1", "computed", "Le masque nuage est appliqué à août 2023", "La cellule 27 applique `masque_nuage` au mois d'août 2023.", ["cell-27"], 27),
      verified("claim-2", "number", "14 % des pixels sont retirés", "`pixels retirés : 14.0 %` dans la sortie de la cellule 27.", ["cell-27"], 27),
      verified("claim-3", "computed", "Le masque est appliqué avant les moyennes", "La cellule 28 recalcule les moyennes sur les pixels masqués.", ["cell-28"], 28),
      verified("claim-4", "conclusion", "Le filtre ne retire qu'une part mineure des pixels", "14 % retirés, 86 % conservés (cellule 27).", ["cell-27"], 27),
    ] },
    { turnId: "turn-albedo", reviewId: "rv-albedo", status: "done", verdict: "issues", mode: "claims",
      issues: [{ claim: "0,42 [cellule 29]", problem: "0,42 ne figure pas dans la sortie de la cellule 29 ; valeur la plus proche : 0,38.", severity: "review" }],
      claims: [
        { id: "cell-cite-1", category: "number", claim: "0,42 [cellule 29]", outcome: "failed",
          proof: "0,42 ne figure pas dans la sortie de la cellule 29 ; valeur la plus proche : 0,38.", evidenceIds: ["cell-29"], cell: 29 },
        { id: "claim-1", category: "citation", outcome: "inconclusive",
          claim: "Williamson et Menounos (2021) attribuent l'essentiel de cette baisse au carbone noir",
          proof: "Williamson et Menounos 2021, p. 4 : le passage relie la baisse d'albédo à la profondeur optique des aérosols et à la température de l'air. La part du carbone noir n'y est pas chiffrée.",
          evidenceIds: ["article:williamson2021"] },
        verified("claim-2", "figure", "La figure 4 a été régénérée avec le nouveau masque", "fig4_feux.png sort de fig4_feux.py, exécuté à 14:05.", ["file:figures/fig4_feux.py", "cell-30"], 30),
        verified("cell-cite-2", "number", "0,09 [cellule 29]", "0,09 figure dans la sortie de la cellule 29.", ["cell-29"], 29),
        verified("claim-3", "computed", "L'albédo moyen est calculé après le filtre nuage", "La cellule 29 moyenne les pixels gardés par le masque de la cellule 27.", ["cell-29"], 29),
        verified("claim-4", "conclusion", "La baisse tient après le filtre nuage", "Écart de −0,13 après masque (cellule 29), du même signe qu'avant.", ["cell-29"], 29),
      ] },
  ],
  encours: [
    { turnId: "turn-masque", reviewId: "rv-masque", status: "done", verdict: "ok", mode: "claims", claims: [
      verified("claim-1", "number", "14 % des pixels sont retirés", "`pixels retirés : 14.0 %` dans la sortie de la cellule 27.", ["cell-27"], 27),
    ] },
    { turnId: "turn-albedo", reviewId: "rv-albedo-run", status: "running", mode: "claims" },
  ],
  rien: [
    { turnId: "turn-bonjour", reviewId: "rv-bonjour", status: "done", verdict: "inconclusive", mode: "claims", claims: [],
      limitations: ["no-verifiable-claim"], text: "Aucune affirmation vérifiable n'a été relevée dans la réponse." },
  ],
};

type BenchState = {
  events: AgentEvent[];
  workingSince: number | null;
  attachments: typeof CONTEXTS_ATTACHMENTS | DraftAttachment[];
  usage: { context: number; output: number; cost: number | null; turns: number | null } | null;
  pins?: { index: number; label: string; anchor: string }[];
  queuedTurns?: QueuedTurn[];
  draftText?: string;
  liveContext?: LiveContext;
};

// Contexte vivant : l'œil du compositeur (2026-11-09, variante C) et la
// trace sous un message déjà envoyé.
const LIVE_CONTEXT: LiveContext = {
  path: "/Users/bench/Doctorat/Chapitre1/chapitre1.tex", name: "chapitre1.tex", kind: "tex",
  line: 23,
  comments: [{ line: 30, text: "Préciser la région" }, { line: 41, text: "Source ?" }],
};
const LIVE_CONTEXT_EVENTS = [
  { kind: "user", text: "Ce passage est-il cohérent avec la figure 3 ?", ts: ts(120),
    liveContext: { path: LIVE_CONTEXT.path, name: "chapitre1.tex", line: 23 } },
  { kind: "text", text: "Oui : la baisse de 0,04 correspond à la pente montrée en figure 3, panneau b.", ts: ts(110) },
] as AgentEvent[];


// Fichiers modifiés dans le fil (refonte 2026-10-18) : une édition à extrait,
// un fichier créé, une édition sans extrait, au milieu des autres lignes.
const COMPARER_PY = [
  '"""Compare deux sorties de controle.py tableau par tableau. Usage : python comparer.py a.npz b.npz.',
  "Écrit sur la sortie standard, pour chaque tableau, « identique » ou l'écart maximal.",
  "",
  "Les log-densités (clés logp_*) sont comparées à une tolérance relative de 1e-13.",
  'Tout le reste doit être identique au bit près."""',
  "import sys",
  "",
  "import numpy as np",
  "",
  "TOLERANCE_LOGP = 1e-13",
  "",
  "a, b = np.load(sys.argv[1]), np.load(sys.argv[2])",
  'assert sorted(a.files) == sorted(b.files), f"clés différentes : {set(a.files) ^ set(b.files)}"',
  "ecart = 0",
  "for cle in sorted(a.files):",
  "    x, y = a[cle], b[cle]",
  "",
].join("\n");
const EDITS: AgentEvent[] = [
  { kind: "user", text: "Ajoute un script qui compare les deux sorties.", ts: ts(80) } as AgentEvent,
  { kind: "started", ts: ts(79) } as AgentEvent,
  tool("e1", "Bash", "PY=/Users/thierry/.claude-science/conda/envs/pymc-albedo/bin/python controle.py", "ok", 8300, 75),
  { kind: "tool_update", id: "e2", name: "Edit", output: "", status: "completed", durationMs: 120, ts: ts(70) } as AgentEvent,
  { kind: "edit", projectRoot: "/tmp/bench", ts: ts(70), files: [{
    path: "build/controle_bayes_mv_lib/controle.py", add: null, del: null,
    oldText: 'for nom, f in modeles.items():\n    idata = f(donnees, seed=SEED)\n    np.savez(sortie / f"{nom}.npz", **extraire(idata))\n    print(nom, "ok")\n',
    newText: 'for nom, f in modeles.items():\n    idata = f(donnees, seed=SEED)\n    tableaux = extraire(idata, logp=True)\n    np.savez_compressed(sortie / f"{nom}.npz", **tableaux)\n    print(nom, "ok")\n',
  }] } as AgentEvent,
  { kind: "tool_update", id: "e3", name: "Write", output: "", status: "completed", durationMs: 90, ts: ts(60) } as AgentEvent,
  { kind: "edit", projectRoot: "/tmp/bench", ts: ts(60), files: [{
    path: "build/controle_bayes_mv_lib/comparer.py", add: null, del: null, newText: COMPARER_PY,
  }] } as AgentEvent,
  { kind: "tool_update", id: "e4", name: "Edit", output: "", status: "completed", durationMs: 80, ts: ts(50) } as AgentEvent,
  { kind: "edit", projectRoot: "/tmp/bench", ts: ts(50), files: [{ path: "README.md", add: 6, del: 2 }] } as AgentEvent,
  { kind: "tool_update", id: "e5", name: "Bash", detail: "python comparer.py a.npz b.npz", output: "", status: "running", input: {}, source: null, ts: ts(40) } as AgentEvent,
];

// Figure annotée envoyée depuis la galerie (2026-10-20) : l'enveloppe reste
// dans le texte (agent, réédition) mais seule la carte s'affiche.
const FIGURE_ENVELOPE = `.fig_thumbs/annotation-previews/figS_snowpack_jun1_ts_provisoire_alaska_zones_RGI_annot_1792458432712055000.png
Annotations (badges numerotes sur l'image) :
1. est-ce que 2012 est reconnu pour une année neigeuse?
Figure source : /Users/tofunori/Documents/UTQR/Doctorat/Chapitre1-Albedo/figures/supp/figS_snowpack_jun1_ts_provisoire_alaska_zones_RGI.png
Version affichée : v1 (SHA-256 db6186444a4a25b0c4f18d1b789e564aca1ee38cc8f2adc8fd904a0f29981c1e). La pièce jointe correspond à cette version ; le fichier source peut avoir changé.`;
const FIGURE: AgentEvent[] = [
  { kind: "user", text: FIGURE_ENVELOPE, ts: ts(120),
    images: [{ name: "figS_snowpack_jun1_ts_provisoire_alaska_zones_RGI.png", src: FIGURE_THUMB,
      notes: [{ n: 1, text: "est-ce que 2012 est reconnu pour une année neigeuse?" }] }] } as AgentEvent,
  { kind: "text", text: "Oui : en Alaska, l'hiver 2011-2012 a laissé un manteau nettement supérieur à la normale au 1er juin.", ts: ts(110) } as AgentEvent,
  { kind: "user", text: `Compare avec les relevés SNOTEL avant de répondre.\n\n${FIGURE_ENVELOPE}`, ts: ts(60),
    images: [{ name: "figS_snowpack_jun1_ts_provisoire_alaska_zones_RGI.png", src: FIGURE_THUMB }] } as AgentEvent,
];

const STATES: Record<string, BenchState> = {
  annotations: {events: [
    {kind:"user",text:"Relis les résultats et les méthodes.",label:"results_en.tex · methods_en.tex",ts:ts(10)},
    {kind:"text",text:Array.from({length:10},(_,i)=>`### Passage ${i+1}\n\n${i===4||i===5 ? `In the other seven regions, forcing remains below 0.65~W~m $^{-2}$, although individual summers reach much higher values (${i+1}).` : `Observation ${i+1} : une phrase avec du **gras** et de l’*italique* à annoter.`}`).join("\n\n")},
  ] as AgentEvent[],workingSince:null,attachments:[],usage:null},
  firstmessage: { events: [], workingSince: null, attachments: [], usage: null },
  figure: { events: FIGURE, workingSince: null, attachments: [], usage: null },
  livestream: { events: [], workingSince: NOW, attachments: [], usage: { context: 21000, output: 300, cost: null, turns: 1 } },
  long: { events: LONG_TRANSCRIPT, workingSince: null, attachments: [], usage: null, pins: LONG_PINS },
  edits: { events: EDITS, workingSince: ts(80), attachments: [], usage: { context: 30000, output: 900, cost: null, turns: 1 } },
  rich: { events: RICH, workingSince: null, attachments: [], usage: { context: 84200, output: 8120, cost: 0.42, turns: 3 } },
  running: { events: RUNNING, workingSince: ts(272), attachments: [], usage: { context: 21000, output: 300, cost: null, turns: 1 } },
  stream: { events: STREAM, workingSince: ts(30), attachments: [], usage: { context: 18500, output: 420, cost: null, turns: 1 } },
  activityparity: { events: ACTIVITY_PARITY, workingSince: ts(36), attachments: [], usage: { context: 16200, output: 280, cost: null, turns: 1 } },
  slottransition: { events: SLOT_TRANSITION, workingSince: ts(24), attachments: [], usage: { context: 15100, output: 210, cost: null, turns: 1 } },
  thinking: { events: THINKING, workingSince: ts(20), attachments: [], usage: { context: 14000, output: 0, cost: null, turns: 1 } },
  cinqlectures: { events: CINQ_LECTURES, workingSince: ts(110), attachments: [], usage: null },
  ordrepensee: { events: THINKING_ORDER, workingSince: ts(30), attachments: [], usage: null },
  hermesreply: { events: HERMES_REPLY, workingSince: null, attachments: [], usage: { context: 96000, output: 4200, cost: 0.31, turns: 1 } },
  longthinking: { events: LONG_THINKING, workingSince: ts(60), attachments: [], usage: { context: 15000, output: 0, cost: null, turns: 1 } },
  image: { events: IMAGE_VIEW, workingSince: ts(20), attachments: [], usage: { context: 14000, output: 0, cost: null, turns: 1 } },
  agents: { events: AGENTS, workingSince: ts(32), attachments: [], usage: { context: 22000, output: 420, cost: null, turns: 1 } },
  error: { events: ERROR, workingSince: null, attachments: [], usage: null },
  contexts: { events: MARKDOWN.slice(0, 1), workingSince: null, attachments: CONTEXTS_ATTACHMENTS, usage: null },
  word: { events: MARKDOWN.slice(0, 1), workingSince: null, attachments: WORD_ATTACHMENTS, usage: null },
  notes: { events: NOTES_EVENTS, workingSince: null, attachments: NOTES_ATTACHMENTS, usage: null },
  unenote: { events: UNE_NOTE_EVENTS, workingSince: null, attachments: [], usage: null },
  septnotes: { events: NOTES_EVENTS, workingSince: null, attachments: noteAttachments(SEPT_NOTES), usage: null },
  fichiers: { events: NOTES_EVENTS, workingSince: null, usage: null,
    attachments: [...noteAttachments(NOTES.slice(0, 1)), fileAttachment(NOTES_PDF), pastedTextAttachment("Collage 1", "a\nb\nc"), FIGURE_ANNOTEE, FIGURE_JOINTE] },
  partout: { events: MARKDOWN.slice(0, 1), workingSince: null, attachments: PARTOUT_ATTACHMENTS, usage: null },
  annotes: { events: ANNOTES_EVENTS, workingSince: null, attachments: [], usage: null },
  proposer: { events: WORD_REPLY_EVENTS, workingSince: null, attachments: [], usage: null },
  regarde: { events: LIVE_CONTEXT_EVENTS, workingSince: null, attachments: [], usage: null, liveContext: LIVE_CONTEXT },
  markdown: { events: MARKDOWN, workingSince: null, attachments: [], usage: null },
  typeset: { events: TYPESET, workingSince: null, attachments: [], usage: null },
  proposal: { events: PROPOSAL, workingSince: null, attachments: [], usage: null },
  revision: { events: REVISION, workingSince: null, attachments: [], usage: null },
  epure: { events: EPURE, workingSince: null, attachments: [], usage: null },
  specencours: { events: SPEC_START, workingSince: null, attachments: [], usage: null },
  specfini: { events: [...SPEC_START, ...SPEC_END], workingSince: null, attachments: [], usage: null },
  specavant: { events: SPEC_AVANT, workingSince: null, attachments: [], usage: null },
  speclancer: { events: SPEC_LANCER, workingSince: null, attachments: [], usage: null },
  actionsclaude: { events: ACTIONS_CLAUDE, workingSince: ts(58), attachments: [], usage: { context: 31000, output: 640, cost: null, turns: 1 } },
  actionscodex: { events: ACTIONS_CODEX, workingSince: ts(40), attachments: [], usage: { context: 19000, output: 220, cost: null, turns: 1 } },
  claudeagents: { events: AGENTS_CLAUDE, workingSince: ts(70), attachments: [], usage: { context: 26000, output: 300, cost: null, turns: 1 } },
  finagents: { events: AGENTS_CLAUDE_DONE, workingSince: null, attachments: [], usage: { context: 33000, output: 900, cost: null, turns: 1 } },
  questions: { events: QUESTIONS, workingSince: ts(40), attachments: [], usage: null },
  reponses: { events: QUESTIONS_ANSWERED, workingSince: null, attachments: [], usage: null },
  approbation: { events: APPROVAL, workingSince: ts(50), attachments: [], usage: null },
  approuvees: { events: APPROVED, workingSince: null, attachments: [], usage: null },
  calcul: { events: CALCUL, workingSince: null, attachments: [], usage: null },
  calmes: { events: CALMES, workingSince: ts(600), attachments: [], usage: { context: 48000, output: 1900, cost: null, turns: 1 } },
  arretnet: { events: ARRET_NET, workingSince: null, attachments: [], usage: { context: 52000, output: 2100, cost: null, turns: 1 } },
  outilsrecus: { events: OUTILS_RECUS, workingSince: ts(1973), attachments: [], usage: { context: 61000, output: 2400, cost: null, turns: 1 } },
  cli: { events: CLI_EVENTS, workingSince: ts(40), attachments: [], usage: { context: 24000, output: 520, cost: null, turns: 1 } },
  overflow: { events: NO_HORIZONTAL_SCROLL, workingSince: null, attachments: [], usage: null },
  marge: { events: MARGE, workingSince: null, attachments: [], usage: null },
  revue: { events: REVUE, workingSince: null, attachments: [], usage: null },
  relecteur: { events: RELECTEUR, workingSince: null, attachments: [], usage: null, pins: [] },
  tables: { events: WIDE_TABLES, workingSince: null, attachments: [], usage: null },
  queue: {
    events: RUNNING, workingSince: ts(272), attachments: [],
    usage: { context: 21000, output: 300, cost: null, turns: 1 },
    queuedTurns: QUEUED_TURNS,
    draftText: "Ajoute aussi une vérification des unités.",
  },
  goal: {
    events: [...RICH, { kind: "goal", goal: {
      objective: "Reprendre l'analyse des tendances régionales et produire une figure 3 vérifiée pour le manuscrit",
      status: "blocked", tokenBudget: 120000, tokensUsed: 34800, timeUsedSeconds: 305,
    }, ts: ts(2) } as AgentEvent],
    workingSince: null, attachments: [], usage: { context: 84200, output: 8120, cost: 0.42, turns: 3 },
  },
};

export function ChatBench() {
  const hash = window.location.hash;
  const light = hash.includes("-light");
  const menuBench = hash.includes("-menus");
  const replay = hash.includes("-replay");
  const replayFixture = hash.includes("-replayclaude") ? claudeObservedLive
    : hash.includes("-replaycodex") ? codexObservedLive : codexComposite;
  const [replayCount, setReplayCount] = useState(1);
  // banc #chatbench-regarde : l'œil du contexte vivant (#chatbench-regarde-off
  // l'ouvre coupé, #chatbench-regarde-vide sans onglet ouvert)
  const [liveOn, setLiveOn] = useState(() => !hash.includes("-off"));
  const [replayReload, setReplayReload] = useState(false);
  const replayWire = replayFixture.events.slice(0, replayCount);
  const replayEvents = replayReload ? materializeHarnessHistory([...replayWire]) : reduceHarnessEvents([], replayWire);
  const replayFinished = replayWire.some(event => event.kind === "done" || event.kind === "error");
  const [menuConsigne, setMenuConsigne] = useState<ConsigneDuFil | null>(() => hash.includes("-specialiste")
    ? choisirSpecialiste(basculerConsigne(basculerConsigne(null, CONSIGNES_LIVREES[0]), CONSIGNES_LIVREES[3]), BENCH_SPECIALISTES[0])
    : null);
  const [menuKb, setMenuKb] = useState({ kbSourceIds: [] as string[], kbFullContent: [] as string[] });
  const key = Object.keys(STATES).find((k) => hash.includes(`-${k}`)) ?? "rich";
  const st = STATES[key];
  const [firstMessageEvents, setFirstMessageEvents] = useState<AgentEvent[]>([]);
  const [firstMessageWorkingSince, setFirstMessageWorkingSince] = useState<number | null>(null);
  const firstMessageStartedTimer = useRef<number | null>(null);
  const interactiveFirstMessage = key === "firstmessage";
  // Scénario vivant : un tick 80 ms recalcule les événements depuis le départ.
  const isLive = key === "livestream";
  const [liveElapsed, setLiveElapsed] = useState(0);
  useEffect(() => {
    if (!isLive) return;
    let id: number | undefined;
    const play = () => {
      window.clearInterval(id);
      const started = Date.now();
      // Boucle : le cycle recommence toutes les 27 s pour pouvoir observer le
      // scénario complet sans devoir recharger la page au bon moment.
      id = window.setInterval(() => setLiveElapsed((Date.now() - started) % 27000), 80);
    };
    // « -attente » : l'essai regarde l'attente aussi longtemps qu'il veut, puis
    // lance l'horloge lui-même.
    if (hash.includes("-attente")) window.addEventListener("chatbench-play", play);
    else play();
    return () => {
      window.clearInterval(id);
      window.removeEventListener("chatbench-play", play);
    };
  }, [isLive, hash]);
  // #chatbench-relecteur[-encours|-rien] : les relectures arrivent comme en
  // vrai, par l'événement que App relaie depuis le serveur.
  const relecture = key !== "relecteur" ? null : hash.includes("-encours") ? "encours" : hash.includes("-rien") ? "rien" : "relecteur";
  useEffect(() => {
    if (!relecture) return;
    for (const detail of RELECTEUR_REVIEWS[relecture]) {
      window.dispatchEvent(new CustomEvent("review-result", { detail: { type: "reviewResult", threadId: "bench-thread", ...detail } }));
    }
  }, [relecture]);
  const activeState = relecture === "rien" ? { ...st, events: RELECTEUR_RIEN }
    : replay
    ? { ...st, events: replayEvents, workingSince: replayFinished && !hash.includes('-stale') ? null : NOW }
    : interactiveFirstMessage
    ? { ...st, events: firstMessageEvents, workingSince: firstMessageWorkingSince }
    : isLive
    ? { ...st, events: liveEventsAt(liveElapsed) }
    : st;

  // #chatbench-revue : la barre de la revue un par un, sur le commentaire 3.
  useEffect(() => {
    if (key !== "revue") return;
    setReviewSession({ threadId: "bench-thread", source: window, origin: window.location.origin, nonce: "bench", mode: "open",
      current: { ...REVUE_2, path: "/tmp/bench/main.tex", id: "rv-bench-3" }, pending: false });
    return () => setReviewSession(null);
  }, [key]);
  useEffect(() => {
    if (light) document.documentElement.setAttribute("data-theme", "light");
    return () => document.documentElement.removeAttribute("data-theme");
  }, [light]);
  useEffect(() => () => {
    if (firstMessageStartedTimer.current != null) window.clearTimeout(firstMessageStartedTimer.current);
  }, []);

  // Les pièces jointes vivent pour vrai : on les retire et on retouche une note.
  const [drafts, setDrafts] = useState<DraftAttachment[]>(activeState.attachments);

  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "var(--bg)", color: "var(--text-primary)" }}>
      {replay && <div style={{ padding: 8, display: "flex", gap: 12, alignItems: "center", fontSize: 13 }}>
        <span>{replayFixture.provider} · {replayFixture.provenance === "observed" ? "Capture anonymisée" : "Scénario composé"}</span>
        <label>Étape <select aria-label="Étape du replay" value={replayCount} onChange={event => { setReplayCount(Number(event.target.value)); setReplayReload(false); }}>
          {replayFixture.events.map((event, index) => <option key={index} value={index + 1}>{index + 1} · {event.kind}{"status" in event ? ` · ${event.status}` : ""}</option>)}
        </select></label>
        <Button onClick={() => setReplayReload(true)}>Recharger l’historique</Button>
      </div>}
      <Chat
        events={activeState.events}
        workingSince={activeState.workingSince}
        commands={[{ name: "recherche", source: "user" }]}
        files={[]} recentFiles={[]} zoteroItems={[]}
        injectText={null} onInjected={noop}
        draftText={st.draftText}
        queuedTurns={st.queuedTurns}
        onSteerQueued={noop}
        onEditQueued={noop}
        onRemoveQueued={noop}
        onReorderQueued={noop}
        attachments={drafts}
        onRemoveAttachment={(index) => setDrafts((all) => all.filter((_, i) => i !== index))}
        onEditNote={(index, note) => setDrafts((all) => all.map((entry, i) => (i === index ? retouched(entry, note) : entry)))}
        liveContext={st.liveContext ? {
          context: hash.includes("-vide") ? null : st.liveContext, on: liveOn, onToggle: setLiveOn, projectRoot: "/Users/bench/Doctorat",
        } : undefined}
        onQuote={noop}
        threadId="bench-thread"
        threadTitle="Validation W&M — régions ouest"
        threadProvider={replay ? replayFixture.provider : (menuBench && hash.includes("-codex")) || key === "goal" || key === "agents" || key === "actionscodex" ? "codex" : "claude"}
        onPasteImage={noop} onPasteText={noop} onStop={noop}
        layout="chat" onToggleExpand={noop}
        usage={activeState.usage}
        onRevert={noop} onFork={noop} onEditSend={noop}
        onNewChat={noop} onOpenProject={noop}
        highlights={[]}
        consigneDuFil={menuBench ? menuConsigne : undefined}
        onChoisirConsigne={menuBench ? setMenuConsigne : undefined}
        onKbChange={menuBench ? setMenuKb : undefined}
        kbSourceIds={menuKb.kbSourceIds}
        kbFullContent={menuKb.kbFullContent}
        defaults={{ consignes: menuBench ? CONSIGNES_LIVREES : undefined, specialistes: menuBench ? BENCH_SPECIALISTES : undefined, defaultProvider: "claude", defaultModel: {}, defaultEffort: {}, defaultPermissionMode: "acceptEdits" }}
        providers={PROVIDERS}
        // une épingle figée : le banc doit montrer les DEUX intensités de la
        // marge (repère de prompt éteint, épingle accentuée et nommée)
        pins={activeState.pins ?? BENCH_PINS} onStylePin={noop} onTogglePin={noop}
        disabled={false}
        onSubmit={interactiveFirstMessage ? (prompt) => {
          setFirstMessageEvents([{ kind: "user", text: prompt, ts: Date.now() } as AgentEvent]);
          setFirstMessageWorkingSince(Date.now());
          firstMessageStartedTimer.current = window.setTimeout(() => {
            setFirstMessageEvents((current) => [...current, { kind: "started", ts: Date.now() } as AgentEvent]);
          }, 250);
        } : noop}
        onGoal={noop}
        eventsByThreadId={key === "claudeagents" || key === "finagents" ? AGENT_TRANSCRIPTS : undefined}
        linkedAgents={SPEC_LINKED[key] ?? (key === "claudeagents" || key === "finagents" ? BENCH_LINKED_SPECIALISTS : undefined)}
        onOpenLinkedAgent={noop}
      />
    </div>
  );
}
