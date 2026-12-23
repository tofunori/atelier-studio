// HarnessInteraction (plan 025, step 5) : ce que l'agent demande en cours de
// tour. Questions, serveur MCP (formulaire, lien ou simple accord) : une même
// carte sans cadre ; les autorisations passent par ApprovalCard (lazy). La
// réponse part par CustomEvent "interaction-answer" (App l'envoie en WS
// `interactionResponse`).
//
// Sécurité (contrat AGENT_HARNESS_CONTRACT.md) :
//  - champ secret → input type=password ; la valeur circule UNIQUEMENT dans la
//    réponse, jamais dans le DOM après envoi ni dans answerSummary ;
//  - mode URL : on affiche seulement le domaine et on émet accept/decline —
//    JAMAIS de window.open ici, le sidecar/l'OS gère l'ouverture.
import { lazy, Suspense, useEffect, useState } from "react";
import type { AgentEvent, InteractionResponse } from "../../lib/ws";
import { t } from "../../lib/i18n";
import { requestTitle } from "../../lib/requestText";
import { sendInteractionAnswer } from "./interactionAnswer";
import { Input } from "../shadcn/input";
import { Field, FieldLabel, FieldTitle } from "../shadcn/field";
import { Button, RowButton } from "../ui";
import "./HarnessInteraction.css";

import { CircleCheckIcon, CircleQuestionMarkIcon, CircleXIcon, LucideCheck } from "lucide-react";
// Carte d'approbation (variante C compacte) : chunk à part, budget d'entrée plein.
const ApprovalCard = lazy(() => import("./ApprovalCard"));

export type InteractionEvent = Extract<AgentEvent, { kind: "interaction" }>;

/** Sentinelle locale du choix « Autre » — jamais envoyée telle quelle. */
const OTHER = "__other__";

/** « (Recommended) » que Claude colle au libellé : retiré du texte, rendu en
 *  pastille. La valeur RENVOYÉE reste le libellé d'origine. */
const RECOMMENDED = /\s*\((?:recommended|recommandée?)\)\s*$/i;
const splitRecommended = (label: string) => {
  const clean = label.replace(RECOMMENDED, "");
  return { label: clean || label, recommended: clean !== label };
};

/** answerSummary « En-tête: réponse · En-tête: réponse » → paires, sinon null. */
const summaryPairs = (summary: string) => {
  const pairs = summary.split(" · ").map((part) => {
    const at = part.indexOf(": ");
    return at > 0 ? { k: part.slice(0, at), v: part.slice(at + 2).replace(RECOMMENDED, "") } : null;
  });
  return pairs.every(Boolean) ? (pairs as { k: string; v: string }[]) : null;
};

const CheckIcon = () => (
  <LucideCheck size={12} className="int-choice-check" />
);

type CardProps = { event: InteractionEvent; threadId: string | null };

export function HarnessInteraction(props: CardProps) {
  return props.event.interactionType === "approval"
    ? <Suspense fallback={<div className="int-card" />}><ApprovalCard {...props} /></Suspense>
    : <InteractionCard {...props} />;
}

function InteractionCard({ event: e, threadId }: CardProps) {
  // fige la carte dès l'envoi (optimiste, avant l'état final ré-émis par le
  // sidecar) : pas de double envoi, et toute valeur secrète quitte le DOM
  const [sent, setSent] = useState<"answered" | "declined" | null>(null);
  // fieldId → label d'option choisi, OTHER, ou texte tapé (champ libre)
  const [values, setValues] = useState<Record<string, string>>({});
  // fieldId → texte libre du choix « Autre »
  const [others, setOthers] = useState<Record<string, string>>({});
  // fieldId → options cochées (question à choix multiples)
  const [checked, setChecked] = useState<Record<string, string[]>>({});

  // question affichée : une seule à la fois, onglets quand il y en a plusieurs
  const [step, setStep] = useState(0);

  const final = sent != null || e.state !== "pending";
  const fields = e.fields ?? [];
  // formulaire (questions de l'agent, MCP) : une question à la fois ; sinon un
  // serveur MCP demande un accord, au besoin pour ouvrir un lien
  const form = fields.length > 0;
  const asked = e.interactionType === "user_input";
  const link = form ? "" : e.urlDomain;
  const stepped = form && fields.length > 1;
  const current = form ? fields[Math.min(step, fields.length - 1)] : undefined;
  const last = step >= fields.length - 1;

  const answer = (response: InteractionResponse, state: "answered" | "declined" = "answered") => {
    sendInteractionAnswer(e, threadId, response);
    setSent(state);
  };
  const collect = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const f of fields) {
      if (f.multiSelect) {
        const picked = (checked[f.id] ?? []).map((v) => v === OTHER ? (others[f.id] ?? "").trim() : v);
        out[f.id] = picked.filter(Boolean).join(", ");
        continue;
      }
      const v = values[f.id] ?? "";
      out[f.id] = v === OTHER ? (others[f.id] ?? "") : v;
    }
    return out;
  };
  const toggle = (fieldId: string, value: string) => setChecked((current) => {
    const list = current[fieldId] ?? [];
    return { ...current, [fieldId]: list.includes(value) ? list.filter((v) => v !== value) : [...list, value] };
  });
  type QField = NonNullable<InteractionEvent["fields"]>[number];
  const rowsOf = (f: QField) => f.options?.length
    ? [...f.options.map((o) => ({ value: o.value ?? o.label, label: o.label, description: o.description })),
      ...(f.allowOther ? [{ value: OTHER, label: t("interaction.other"), description: undefined }] : [])]
    : [];
  const isPicked = (f: QField, value: string) =>
    f.multiSelect ? (checked[f.id] ?? []).includes(value) : values[f.id] === value;
  const pick = (f: QField, value: string) => {
    if (f.multiSelect) toggle(f.id, value);
    else setValues((v) => ({ ...v, [f.id]: value }));
  };
  const accept = () => answer(asked ? { answers: collect() } : { action: "accept", ...(form ? { content: collect() } : {}) });
  const decline = () => answer(asked ? { answers: {} } : { action: "decline" }, "declined");
  const advance = () => (form && !last ? setStep(step + 1) : accept());
  // Clavier (comme le terminal) : 1–n choisit dans la question affichée,
  // Entrée passe à la suivante puis envoie. Seule la DERNIÈRE carte en
  // attente écoute ; jamais pendant la frappe dans un champ.
  useEffect(() => {
    if (final || !form || !current) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const target = event.target;
      if (target instanceof Element && target.matches("input, textarea, select, button, [contenteditable=true]")) return;
      const pendingCards = [...document.querySelectorAll<HTMLElement>('.int-card[data-form-pending="true"]')];
      if (pendingCards[pendingCards.length - 1]?.dataset.requestId !== e.requestId) return;
      if (event.key === "Enter") {
        event.preventDefault();
        advance();
        return;
      }
      const row = rowsOf(current)[Number.parseInt(event.key, 10) - 1];
      if (!row) return;
      event.preventDefault();
      pick(current, row.value);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (final) {
    // Repli en une ligne : le verdict et ce qui en reste, rien d'éditable. Des
    // questions laissées sans réponse reviennent du serveur avec un résumé vide.
    const summary = e.answerSummary ?? "";
    const expired = e.state === "expired";
    const declined = sent === "declined" || e.state === "declined" || summary === "refusé"
      || (form && e.answerSummary === "");
    const pairs = form && summary ? summaryPairs(summary) : null;
    const rest = form ? summary.replace(RECOMMENDED, "") : e.urlDomain || e.detail;
    return (
      <div className="int-card is-final" data-request-id={e.requestId}>
        <div className="int-answered" role="status">
          {declined || expired ? <CircleXIcon size={14} /> : <CircleCheckIcon size={14} />}
          <span className="int-answered-title">
            {t(expired ? "interaction.expired-title" : declined ? "interaction.declined-title"
              : form ? "interaction.answered-title" : "interaction.accepted-title")}
          </span>
          {pairs ? pairs.map((pair, index) => (
            <span key={index} className="int-answered-pair"><span className="int-answered-key">{pair.k}</span>{pair.v}</span>
          )) : rest ? <span className="int-answered-pair">{rest}</span> : null}
        </div>
      </div>
    );
  }

  return (
    <div
      className="int-card"
      data-form-pending={form ? "true" : undefined}
      data-request-id={e.requestId}
    >
      <div className="int-head">
        <CircleQuestionMarkIcon size={14} />
        <span className="int-title">{requestTitle(e.title)}</span>
        {stepped ? (
          <span className="int-steps" role="tablist" aria-label={t("interaction.questions")}>
            {fields.map((f, index) => (
              <RowButton
                key={f.id}
                role="tab"
                aria-selected={index === step}
                className={`int-step${index === step ? " is-current" : ""}`}
                onClick={() => setStep(index)}
              >
                {f.header || String(index + 1)}
              </RowButton>
            ))}
          </span>
        ) : null}
      </div>
      {e.forTitle ? <div className="int-for">{t("interaction.for-linked", { title: e.forTitle })}</div> : null}
      {e.detail ? <div className="int-detail">{e.detail}</div> : null}
      {e.reason ? <div className="int-reason">{e.reason}</div> : null}
      {link ? <div className="int-domain">{t("interaction.url-ask", { domain: link })}</div> : null}
      {current ? (() => {
        const f = current;
        const qid = `int-q-${e.requestId}-${f.id}`;
        const inputId = `int-input-${e.requestId}-${f.id}`;
        const rows = rowsOf(f);
        return (
          <Field key={f.id} className="int-field">
            {f.header && !stepped ? <FieldTitle className="int-field-header">{f.header}</FieldTitle> : null}
            {rows.length ? (
              <>
                <FieldTitle className="int-q" id={qid}>{f.question}</FieldTitle>
                <div className="int-choices" role={f.multiSelect ? "group" : "radiogroup"} aria-labelledby={qid}>
                  {rows.map((o, index) => {
                    const on = isPicked(f, o.value);
                    const shown = o.value === OTHER ? { label: o.label, recommended: false } : splitRecommended(o.label);
                    return (
                      <RowButton
                        key={o.value}
                        className={`int-choice${on ? " is-selected" : ""}${o.value === OTHER ? " is-other" : ""}`}
                        role={f.multiSelect ? "checkbox" : "radio"}
                        aria-checked={on}
                        aria-label={shown.label}
                        onClick={() => pick(f, o.value)}
                      >
                        <kbd aria-hidden="true">{index + 1}</kbd>
                        <span className="int-choice-body">
                          <span className="int-choice-label">
                            {o.value === OTHER ? t("interaction.other-row") : shown.label}
                            {shown.recommended ? <span className="int-rec">{t("interaction.recommended")}</span> : null}
                          </span>
                          {o.description ? <span className="int-choice-desc">{o.description}</span> : null}
                        </span>
                        {on ? <CheckIcon /> : null}
                      </RowButton>
                    );
                  })}
                  {isPicked(f, OTHER) ? (
                    <Input
                      autoFocus
                      className="int-input int-other-input"
                      type={f.secret ? "password" : "text"}
                      value={others[f.id] ?? ""}
                      placeholder={t("interaction.other-placeholder")}
                      aria-label={t("interaction.other-placeholder")}
                      onChange={(ev) => setOthers((v) => ({ ...v, [f.id]: ev.target.value }))}
                      onKeyDown={(ev) => { if (ev.key === "Enter") { ev.preventDefault(); advance(); } }}
                    />
                  ) : null}
                </div>
              </>
            ) : (
              <>
                <FieldLabel className="int-q" id={qid} htmlFor={inputId}>{f.question}</FieldLabel>
                <Input
                  id={inputId}
                  className="int-input"
                  type={f.secret ? "password" : "text"}
                  value={values[f.id] ?? ""}
                  placeholder={t("interaction.answer-placeholder")}
                  aria-labelledby={qid}
                  onChange={(ev) => setValues((v) => ({ ...v, [f.id]: ev.target.value }))}
                  onKeyDown={(ev) => { if (ev.key === "Enter") { ev.preventDefault(); advance(); } }}
                />
              </>
            )}
          </Field>
        );
      })() : null}
      {/* « Ouvrir » n'ouvre RIEN ici : l'accord part au serveur, qui gère. */}
      <div className="int-foot">
        {stepped ? <span className="int-progress">{`${step + 1} / ${fields.length}`}</span> : null}
        <Button variant="ghost" onClick={decline}>{t(form || asked ? "interaction.cancel" : "interaction.deny")}</Button>
        <Button variant="primary" onClick={advance}>
          {t(form && !last ? "interaction.next" : form || asked ? "interaction.submit"
            : link ? "interaction.open" : "interaction.accept")}
        </Button>
      </div>
    </div>
  );
}
