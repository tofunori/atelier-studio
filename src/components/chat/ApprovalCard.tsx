// Carte d'approbation (variante C « compacte », choisie le 2026-11-09) :
// en attente = deux lignes (action + commande sur une ligne, puis raison et
// actions) ; répondue = une ligne dans l'historique (verdict + règle retenue),
// dépliable. Chargée à part (lazy depuis HarnessInteraction) : le budget
// d'entrée est plein.
//
// Réponses : choix dynamiques (Claude, Kimi) = optionId OPAQUE, dans l'ordre
// du provider, touche n = n-ième choix ; sans choix (Codex) = les quatre
// réponses fixes 1 autoriser · 2 toujours (session) · 3 refuser · 4 arrêter.
//
// « Un clic par chat » (2026-12-23) : un outil d'Atelier qui lit ou affiche se
// permet d'abord pour tout le chat, et le bouton le dit. Sous « Autoriser ▾ »,
// chaque choix dit jusqu'où il va.
import { Fragment, lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import type { InteractionResponse } from "../../lib/ws";
import { t } from "../../lib/i18n";
import { Input } from "../shadcn/input";
import { Button, RowButton } from "../ui";
import { LazyDropdownMenu, type LazyDropdownMenuItem } from "../ui/LazyDropdownMenu";
import type { InteractionEvent } from "./HarnessInteraction";
import { sendInteractionAnswer } from "./interactionAnswer";
import { commandLines } from "./commandLines";
import { AgentProse } from "./md";
import { DROP, EDIT, homePaths, MESSAGE, MORE, NOTES, PACKAGES, PYTHON, requestTitle, RUN, WORD } from "../../lib/requestText";
import { approvalDetail, approvalReasons, approvalWords, keptWhere, quoted, withoutYes } from "./approvalWords";
import "./ApprovalCard.css";

import { BanIcon, ChevronDownIcon, ChevronUpIcon, InfoIcon, PencilIcon, ShieldCheckIcon, SquareTerminalIcon } from "lucide-react";
const AtelierDiffView = lazy(() => import("../AtelierDiffView"));

type Kind = "allow_once" | "allow_always" | "reject_once" | "reject_always";
type Opt = { key: string; label: string; scope?: string; kind: Kind; stop: boolean; respond: (message?: string) => InteractionResponse };

/** Le « toujours » qu'Atelier garde lui-même, pour ce chat (outil_mcp.rs). */
const IN_THIS_CHAT = "atelier_always";

/** Ce que montre la carte : son icône, son verdict, ce qui sépare ses lignes une
 *  fois sur une seule, et celles qui n'y disent rien (un commentaire du code). */
type Look = { icon: typeof PencilIcon; verdict: "cmd" | "edit" | "req"; join: string; skip?: RegExp };
const OTHER: Look = { icon: ShieldCheckIcon, verdict: "req", join: " · " };
const LIST: Look = { ...OTHER, join: ", " };
const LOOKS = new Map<string, Look>([
  [RUN, { icon: SquareTerminalIcon, verdict: "cmd", join: " " }],
  [PYTHON, { icon: SquareTerminalIcon, verdict: "req", join: "; ", skip: /^#/ }],
  [EDIT, { icon: PencilIcon, verdict: "edit", join: ", " }],
  [WORD, { icon: PencilIcon, verdict: "edit", join: " · " }],
  [NOTES, { icon: PencilIcon, verdict: "edit", join: " · " }],
  [MORE, LIST],
  [PACKAGES, LIST],
  [DROP, LIST],
  [MESSAGE, { ...OTHER, join: " " }],
]);
const lookOf = (e: InteractionEvent) => LOOKS.get(e.title) ?? OTHER;
const oneLine = (detail: string, { join, skip }: Look) =>
  detail.split("\n").map((line) => line.trim()).filter((line) => line && !skip?.test(line)).join(join);

const Chevron = ({ open }: { open?: boolean }) => (
  open ? <ChevronUpIcon className="appr-chev" size={12} /> : <ChevronDownIcon className="appr-chev" size={12} />
);

function CommandBlock({ lines, command }: { lines: string[]; command: boolean }) {
  return (
    <div className="appr-code">
      {lines.map((line, index) => {
        if (!command) return <div key={index} className="appr-code-line">{line}</div>;
        const at = line.search(/\s/);
        return (
          <div key={index} className="appr-code-line">
            <span className="appr-prog">{at < 0 ? line : line.slice(0, at)}</span>{at < 0 ? "" : line.slice(at)}
          </div>
        );
      })}
    </div>
  );
}

/** Choix proposés : dynamiques (Claude, Kimi : optionId OPAQUE, ordre du
 *  provider) ou les quatre réponses fixes de Codex. */
function buildOptions(e: InteractionEvent): Opt[] {
  return e.choices?.length
    ? e.choices.map((c, index) => {
      const reject = c.kind === "reject_once" || c.kind === "reject_always";
      return {
        key: c.optionId,
        label: c.label,
        scope: c.description,
        kind: c.kind ?? (reject ? "reject_once" : index === 0 ? "allow_once" : "allow_always"),
        stop: !!c.cancelTurn || c.kind === "reject_always",
        respond: (message?: string) => ({
          optionId: c.optionId,
          ...(c.cancelTurn ? { cancelTurn: true } : {}),
          ...(message && e.feedback && reject ? { message } : {}),
        }),
      };
    })
    : [
      { key: "1", label: t("interaction.allow-once"), kind: "allow_once", stop: false, respond: () => ({ allow: true, scope: "once" }) },
      { key: "2", label: t("interaction.allow-session"), scope: t("interaction.allow-session-desc"), kind: "allow_always", stop: false, respond: () => ({ allow: true, scope: "session" }) },
      { key: "3", label: t("interaction.deny"), kind: "reject_once", stop: false, respond: () => ({ allow: false, scope: "once" }) },
      { key: "4", label: t("interaction.cancel-turn"), kind: "reject_always", stop: true, respond: () => ({ allow: false, scope: "once", cancelTurn: true }) },
    ];
}

const isReject = (o: Opt) => o.kind === "reject_once" || o.kind === "reject_always";

type Done = { key: string; message?: string };

/** Le serveur garde les 80 premiers caractères du choix. */
const kept = (o: Opt) => o.label.slice(0, 80);

/** Ce qui suit le choix dans le résumé : une consigne entre guillemets, un
 *  tour arrêté ; jamais ce que le verdict dit déjà. */
const said = (part: string) => {
  if (/^(autorisé une fois|refusé)$/i.test(part)) return "";
  const message = /^« (.*) »$/.exec(part)?.[1];
  return message != null ? quoted(message) : approvalWords(part);
};

/** Verdict d'une carte répondue : autorisée ou non, et ce qui mérite d'être
 *  gardé (règle retenue et où elle vaut, consigne, tour arrêté) — jamais une
 *  redite. */
function verdictOf(e: InteractionEvent, opts: Opt[], done: Done | null) {
  const primary = opts.find((o) => !isReject(o));
  const firstReject = opts.find((o) => isReject(o) && !o.stop) ?? opts.find(isReject);
  const local = e.state === "pending" ? done : null;
  const summary = local ? "" : e.answerSummary ?? "";
  const picked = local ? opts.find((o) => o.key === local.key)
    : e.state === "answered"
      ? opts.filter((o) => summary.startsWith(kept(o))).sort((a, b) => b.label.length - a.label.length)[0]
      : undefined;
  const allowed = local || e.state === "answered"
    ? picked ? !isReject(picked) : /^(autoris|toujours|oui|allow)/i.test(summary)
    : false;
  const rest = local ? (local.message ? quoted(local.message) : "")
    : (picked ? summary.slice(kept(picked).length) : summary).split(" · ").map(said).filter(Boolean).join(" · ");
  const once = picked?.kind === "allow_once" && (picked === primary || primary?.key === IN_THIS_CHAT);
  const plain = !picked || once || picked === firstReject || picked.stop;
  const rule = plain ? "" : `${withoutYes(picked.label, false)} ${keptWhere(picked.scope)}`.trim();
  const sub = [rule, rest].filter(Boolean).join(" · ");
  const label = e.state === "expired" ? t("interaction.expired-title")
    : t(`interaction.${lookOf(e).verdict}-${allowed ? "allowed" : "denied"}`);
  return { allowed, label, sub };
}

/** L'avant et l'après de chaque fichier, à lire avant de répondre et à relire après. */
function Preview({ e }: { e: InteractionEvent }) {
  const files = [e.preview ?? []].flat();
  if (!files.length) return null;
  return (
    <div className="int-preview">
      <Suspense fallback={<span className="muted">{t("action.loading")}</span>}>
        {files.map((file) => (
          <Fragment key={file.path}>
            {files.length > 1 ? <div className="int-preview-file">{homePaths(file.path)}</div> : null}
            <AtelierDiffView before={file.oldText} after={file.newText} path={file.path} compact />
          </Fragment>
        ))}
      </Suspense>
    </div>
  );
}

/** Carte répondue : une ligne dans l'historique, dépliable. */
function DoneLine({ e, lines, verdict }: { e: InteractionEvent; lines: string[]; verdict: ReturnType<typeof verdictOf> }) {
  const [open, setOpen] = useState(false);
  const body = lines.length > 0 || !!e.markdown;
  return (
    <div className={`int-card appr is-done${verdict.allowed ? (e.markdown ? "" : " is-quiet") : " is-denied"}`} data-request-id={e.requestId}>
      <RowButton className="appr-done" aria-expanded={body ? open : undefined} disabled={!body} onClick={() => setOpen(!open)}>
        {verdict.allowed ? <ShieldCheckIcon className="appr-ico" size={14} /> : <BanIcon className="appr-ico" size={14} />}
        <span className="appr-verdict">{verdict.label}</span>
        {verdict.sub ? <span className="appr-sub">{verdict.sub}</span> : null}
        {body ? <Chevron open={open} /> : null}
      </RowButton>
      {open && lines.length ? <CommandBlock lines={lines} command={e.title === RUN} /> : null}
      {open ? <Preview e={e} /> : null}
      {open && e.markdown ? (
        <div className="int-plan chat-md is-final">
          <AgentProse text={e.markdown} />
        </div>
      ) : null}
    </div>
  );
}

/** Ligne 1 : action + commande (ou fichiers) sur une ligne ; le chevron la déplie. */
function CommandHead({ e, detail, lines }: { e: InteractionEvent; detail: string; lines: string[] }) {
  const [open, setOpen] = useState(false);
  const long = lines.length > 1 || detail.length > 72;
  const look = lookOf(e);
  const command = long ? (
    <RowButton className="appr-cmd" aria-expanded={open} aria-label={t("interaction.show-all")} onClick={() => setOpen(!open)}>
      <code>{open ? "" : oneLine(detail, look) || detail}</code>
      <Chevron open={open} />
    </RowButton>
  ) : <code className="appr-cmd">{detail}</code>;
  return (
    <>
      <div className="appr-l1">
        <look.icon className="appr-ico" size={14} />
        <span className="appr-title">{requestTitle(e.title)}</span>
        {detail ? command : null}
      </div>
      {open && long ? <CommandBlock lines={lines} command={e.title === RUN} /> : null}
    </>
  );
}

/** Contexte facultatif : fil lié, plan à valider, aperçu de chaque fichier. */
function Context({ e }: { e: InteractionEvent }) {
  return (
    <>
      {e.forTitle ? <div className="int-for">{t("interaction.for-linked", { title: e.forTitle })}</div> : null}
      {e.markdown ? (
        <div className="int-plan chat-md">
          <AgentProse text={e.markdown} />
        </div>
      ) : null}
      <Preview e={e} />
    </>
  );
}

/** Ligne 2 à droite : « Refuser ▾ » (refus, consigne, arrêt) et « Autoriser »
 *  en relief, les autorisations durables sous son chevron. « Autoriser dans ce
 *  chat » s'y relit avec ce qu'il permet, au-dessus de « Cette fois seulement ». */
function Actions({ e, opts, run, onConsigne }: {
  e: InteractionEvent;
  opts: Opt[];
  run: (o: Opt) => void;
  onConsigne: (() => void) | null;
}) {
  const [menu, setMenu] = useState<"" | "deny" | "allow">("");
  const primary = opts.find((o) => !isReject(o));
  const chatWide = primary?.key === IN_THIS_CHAT;
  const allows = opts.filter((o) => !isReject(o) && (chatWide || o !== primary));
  const rejects = opts.filter(isReject);
  const keyOf = (o: Opt) => opts.indexOf(o) + 1;
  const allowRow = (o: Opt): ReactNode => {
    const label = withoutYes(o.label);
    if (!o.scope) return label;
    const scope = approvalReasons(o.scope);
    if (chatWide && o.kind === "allow_once") return scope;
    return <span className="appr-choice">{label}<span className="appr-scope">{scope}</span></span>;
  };
  const item = (o: Opt, label: ReactNode, separatorBefore = false): LazyDropdownMenuItem => ({
    key: o.key,
    label: <>{label}<span className="appr-key">{keyOf(o)}</span></>,
    onSelect: () => run(o),
    destructive: o.stop,
    separatorBefore,
  });
  const denyItems: LazyDropdownMenuItem[] = [
    ...rejects.filter((o) => !o.stop).map((o) => item(o, approvalWords(o.label))),
    ...(onConsigne ? [{ key: "consigne", label: t("interaction.feedback-open"), onSelect: onConsigne }] : []),
    ...rejects.filter((o) => o.stop).map((o, index) => item(o, approvalWords(o.label), index === 0)),
  ];
  return (
    <span className="appr-actions">
      {denyItems.length ? (
        <LazyDropdownMenu
          open={menu === "deny"}
          onOpenChange={(next) => setMenu(next ? "deny" : "")}
          align="end"
          label={t("interaction.deny")}
          items={denyItems}
          trigger={(
            <Button variant="ghost" className="appr-deny" aria-haspopup="menu">
              {t("interaction.deny")}<Chevron />
            </Button>
          )}
        />
      ) : null}
      {primary ? (
        <span className="appr-split">
          <Button
            variant="primary"
            className="appr-allow"
            aria-label={chatWide ? undefined : approvalWords(primary.label)}
            title={chatWide && primary.scope ? approvalReasons(primary.scope) : undefined}
            onClick={() => run(primary)}
          >
            {chatWide ? t("interaction.allow-chat") : e.choices?.length ? withoutYes(primary.label) : t("interaction.allow")}
            <kbd aria-hidden="true">{keyOf(primary)}</kbd>
          </Button>
          {allows.length ? (
            <LazyDropdownMenu
              open={menu === "allow"}
              onOpenChange={(next) => setMenu(next ? "allow" : "")}
              align="end"
              label={t("interaction.more-allow")}
              className="appr-more"
              items={allows.map((o) => item(o, allowRow(o)))}
              trigger={(
                <Button variant="primary" className="appr-allow-more" aria-label={t("interaction.more-allow")} aria-haspopup="menu">
                  <Chevron />
                </Button>
              )}
            />
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

/** Consigne de refus, ouverte à la demande : Entrée refuse avec elle (comme
 *  le terminal), Échap la referme. */
function Consigne({ onSend, onClose }: { onSend: (message: string) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  return (
    <div className="appr-consigne">
      <Input
        autoFocus
        className="int-input int-feedback"
        value={text}
        placeholder={t("interaction.feedback-placeholder")}
        aria-label={t("interaction.feedback-placeholder")}
        onChange={(ev) => setText(ev.target.value)}
        onKeyDown={(ev) => {
          if (ev.key === "Enter") {
            ev.preventDefault();
            if (text.trim()) onSend(text.trim());
          } else if (ev.key === "Escape") {
            ev.preventDefault();
            onClose();
          }
        }}
      />
      <span className="appr-hint">{t("interaction.feedback-hint")}</span>
    </div>
  );
}

export default function ApprovalCard({ event: e, threadId }: { event: InteractionEvent; threadId: string | null }) {
  // choix envoyé : la carte se replie aussitôt (optimiste), avant l'état
  // final ré-émis par le serveur — pas de double envoi.
  const [done, setDone] = useState<Done | null>(null);
  // consigne de refus : le champ ne s'ouvre qu'à la demande
  const [consigne, setConsigne] = useState(false);
  const final = !!done || e.state !== "pending";
  const opts = buildOptions(e);
  const run = (o: Opt, message?: string) => {
    if (sendInteractionAnswer(e, threadId, o.respond(message))) setDone({ key: o.key, message });
  };
  const firstReject = opts.find((o) => isReject(o) && !o.stop) ?? opts.find(isReject);

  // Clavier (comme le terminal) : seule la DERNIÈRE carte en attente écoute,
  // jamais pendant la frappe dans un champ.
  useEffect(() => {
    if (final) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const target = event.target;
      if (target instanceof Element && target.matches("input, textarea, select, [contenteditable=true]")) return;
      const pendingCards = [...document.querySelectorAll<HTMLElement>('.int-card[data-approval-pending="true"]')];
      if (pendingCards[pendingCards.length - 1]?.dataset.requestId !== e.requestId) return;
      const opt = opts[Number.parseInt(event.key, 10) - 1];
      if (!opt) return;
      event.preventDefault();
      run(opt);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // du code se lit tel qu'il sera exécuté : « ~ » n'y veut pas dire la même chose
  const said = e.title === PYTHON ? e.detail ?? "" : homePaths(e.detail ?? "");
  const detail = approvalDetail(e.title, said);
  const lines = !detail ? [] : e.title === RUN ? commandLines(detail) : detail.split("\n");
  const reason = approvalReasons(homePaths(e.reason ?? ""));
  if (final) return <DoneLine e={e} lines={lines} verdict={verdictOf(e, opts, done)} />;

  return (
    <div className="int-card appr" data-approval-pending="true" data-request-id={e.requestId}>
      <CommandHead e={e} detail={detail} lines={lines} />
      <Context e={e} />
      <div className="appr-l2">
        {reason ? (
          <span className="appr-reason" title={reason}>
            <InfoIcon size={12} />
            <span>{reason}</span>
          </span>
        ) : null}
        <Actions e={e} opts={opts} run={run} onConsigne={e.feedback && firstReject ? () => setConsigne(true) : null} />
      </div>
      {consigne && firstReject ? (
        <Consigne onSend={(message) => run(firstReject, message)} onClose={() => setConsigne(false)} />
      ) : null}
    </div>
  );
}
