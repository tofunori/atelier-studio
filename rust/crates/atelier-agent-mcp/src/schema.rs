//! Tool schema for `atelier_sessions`.

use serde_json::{json, Value};

pub const TOOL_NAME: &str = "atelier_sessions";

pub fn tool_definition() -> Value {
    json!({
        "name": TOOL_NAME,
        "description": "Inspect and coordinate Atelier linked-agent sessions, start parallel working threads (action=start_thread), read, delegate to or propose the user's specialists (action=specialists, action=delegate, action=propose_specialist), and search or propose project notes (action=memories, action=propose_memory). Use action=help for details.",
        "inputSchema": {
            "type": "object",
            "required": ["action"],
            "properties": {
                "action": {
                    "type": "string",
                    "enum": [
                        "help",
                        "current",
                        "list",
                        "inspect",
                        "read_context",
                        "wait",
                        "send_message",
                        "report_to_parent",
                        "specialists",
                        "delegate",
                        "start_thread",
                        "propose_specialist",
                        "memories",
                        "propose_memory"
                    ]
                },
                "targetThreadId": { "type": "string" },
                "requestId": { "type": "string" },
                "afterSequence": { "type": ["integer", "null"] },
                "beforeSequence": { "type": ["integer", "null"] },
                "limit": { "type": "integer" },
                "includeTools": { "type": "boolean" },
                "text": { "type": ["string", "null"] },
                "report": { "type": ["object", "null"] },
                "timeoutMs": { "type": "integer" },
                "traceId": { "type": "string" },
                "hop": { "type": "integer" },
                "specialist": { "type": "string", "description": "delegate: nomCourt, name or id of the specialist (from action specialists)" },
                "task": { "type": "string", "description": "delegate, start_thread: the sub-task, self-contained (the thread does not see this conversation)" },
                "title": { "type": "string", "description": "start_thread: short title shown to the user, e.g. \"Résumé · resserrer\"" },
                "provider": { "type": "string", "enum": ["claude", "codex"], "description": "start_thread: agent of the new thread (default: same as this conversation)" },
                "nom": { "type": "string", "description": "propose_specialist: full name" },
                "nomCourt": { "type": "string", "description": "propose_specialist: one word, used in the composer and as @mention" },
                "role": { "type": "string", "description": "propose_specialist: when to use this specialist, 1-2 sentences" },
                "instructions": { "type": "string", "description": "propose_specialist: standing instructions for conversations carrying it" },
                "skills": { "type": "array", "items": { "type": "string" } },
                "connecteurs": { "type": "array", "items": { "type": "string" } },
                "replaceId": { "type": "string", "description": "propose_specialist: id of the profile to change (from action specialists); propose_memory: id of the note it corrects (from action memories)" },
                "query": { "type": "string", "description": "memories: words to look for in the project notes (empty = most recent)" }
            },
            "additionalProperties": false
        }
    })
}

pub const WIDGET_TOOL_NAME: &str = "atelier_widget";

pub fn widget_tool_definition() -> Value {
    json!({
        "name": WIDGET_TOOL_NAME,
        "description": "Affiche un panneau interactif (curseur, graphique, calculateur) \
    DANS le fil du chat. Si l'utilisateur demande un widget, un panneau ou une visualisation \
    interactive : appelle CET outil — jamais de fichier HTML sur disque, jamais de \
    navigateur. Première utilisation dans cette session : appelle d'abord \
    atelier_widget_guide pour le mode d'emploi complet (formes, thème, mécanique). Passe un FRAGMENT compact (sans <html>/<head>/<body>), autonome : aucun \
    réseau ni bibliothèque, calcul en JS local, données en dur, couleurs via les variables \
    CSS injectées (--fg, --muted, --border, --accent).",
        "inputSchema": {
            "type": "object",
            "required": ["html", "title", "height"],
            "properties": {
                "html": { "type": "string", "description": "Contenu de la page" },
                "title": { "type": "string", "description": "Titre court affiché dans la barre (80 caractères max)" },
                "height": { "type": "integer", "description": "Hauteur du panneau en pixels, de 120 à 900" }
            },
            "additionalProperties": false
        }
    })
}

pub const WIDGET_GUIDE_TOOL_NAME: &str = "atelier_widget_guide";

/// Mode d'emploi copieux, chargé UNIQUEMENT quand l'agent va écrire un widget
/// (patron « read_me » de Claude Desktop) : la description d'atelier_widget
/// reste courte à chaque tour, le guide ne coûte que lors de l'usage réel.
/// Servi localement par le shim — aucun aller-retour vers le pont.
pub fn widget_guide_tool_definition() -> Value {
    json!({
        "name": WIDGET_GUIDE_TOOL_NAME,
        "description": "Mode d'emploi d'atelier_widget : structure du fragment, thème, \
    fonctions du pont, exemple complet à calquer. À appeler une fois avant d'écrire \
    ton premier widget de la session.",
        "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
    })
}

pub fn widget_guide_text() -> Value {
    json!({
        "manuel": include_str!("widget_guide_manuel.md"),
        "regles": [
            "Un widget = un FRAGMENT HTML compact inclus dans le fil du chat. JAMAIS de fichier sur disque, JAMAIS d'ouverture de navigateur, JAMAIS de page complète (<html>/<head>/<body> interdits).",
            "Autonome : aucun fetch/XHR, aucun CDN, aucune bibliothèque, aucune police distante. Tout le calcul en JS local, les données écrites en dur dans le fragment.",
            "Sobre mais VIVANT : ~100-150 lignes. Un panneau, pas une application — mais un panneau qu'on a envie de manipuler.",
            "height obligatoire (120-900 px) : compte ~40 px par rangée de contrôles, ~90-150 px par graphique. Un contenu qui dépasse scrolle DANS le panneau."
        ],
        "theme": [
            "Les couleurs viennent des variables CSS injectées par l'hôte : var(--fg) texte, var(--fg2) secondaire, var(--muted) libellés, var(--border) traits, var(--accent) LA seule couleur d'accent, var(--bg-card) fond de carte.",
            "Donne toujours un repli : var(--accent, #e77f3e). N'invente AUCUNE autre palette. Fond transparent (l'hôte peint derrière).",
            "Tailles de texte : 10-13 px. Chiffres alignés : font-variant-numeric: tabular-nums."
        ],
        "pont": {
            "sendPrompt": "sendPrompt(texte) — propose un message dans le composeur du chat ; l'utilisateur le valide lui-même, rien ne part tout seul. Pour un bouton « explique ce panneau », « refais avec ν=8 ».",
            "saveState": "saveState(objet) — mémorise l'état (≤ 4 Ko JSON) pour qu'il survive au défilement du fil. Appelle-le à chaque changement de contrôle.",
            "onRestore": "window.onRestore = (etat) => {...} — reçoit l'état mémorisé quand le panneau remonte. etat peut être undefined : repars alors des valeurs par défaut."
        },
        "exemple": "<div style=\"display:flex;flex-direction:column;gap:12px;font-size:13px\">\n<div style=\"display:flex;align-items:center;gap:12px\">\n<span style=\"font-size:11px;color:var(--muted,#90969d)\">paramètre k</span>\n<input id=\"k\" type=\"range\" min=\"1\" max=\"10\" value=\"3\" style=\"flex:1;accent-color:var(--accent,#e77f3e)\">\n<b id=\"kv\" style=\"font-variant-numeric:tabular-nums\">3</b>\n</div>\n<div><span style=\"font-size:10px;color:var(--muted,#90969d)\">résultat</span>\n<div id=\"out\" style=\"font-size:15px;font-weight:600;color:var(--accent,#e77f3e)\">—</div></div>\n<svg viewBox=\"0 0 400 80\" style=\"width:100%\"><path id=\"c\" fill=\"none\" stroke=\"var(--accent,#e77f3e)\" stroke-width=\"1.5\"/></svg>\n</div>\n<script>\nvar k=document.getElementById(\"k\");\nfunction f(){var v=+k.value;document.getElementById(\"kv\").textContent=v;\ndocument.getElementById(\"out\").textContent=(v*v)+\" unités\";\nvar d=\"\";for(var i=0;i<=100;i++){var x=i/100*10;d+=(i?\"L\":\"M\")+(i*4)+\" \"+(75-70*(x*x)/100).toFixed(1)+\" \";}\ndocument.getElementById(\"c\").setAttribute(\"d\",d);\nif(window.saveState)saveState({k:v});}\nwindow.onRestore=function(s){if(s&&s.k)k.value=s.k;f();};\nk.addEventListener(\"input\",f);f();\n</script>",
        "creativite": [
            "NE COPIE PAS l'exemple tel quel : c'est un squelette de mécanique, pas un gabarit visuel. Choisis la FORME selon la question — deux widgets d'affilée ne doivent pas se ressembler.",
            "Demande-toi d'abord : qu'est-ce que l'utilisateur doit COMPRENDRE en manipulant ? Puis choisis la forme qui rend cette chose tangible, pas celle que tu sais déjà coder.",
            "Un <canvas> est permis et souvent plus vivant qu'un SVG : simulation animée (requestAnimationFrame), champ de particules, tirages aléatoires qui s'accumulent, carte de chaleur dessinée pixel par pixel.",
            "Anime quand le TEMPS porte du sens (convergence, échantillonnage, trajectoire) : un bouton lancer/pause et une boucle requestAnimationFrame valent mieux qu'une courbe figée. Respecte prefers-reduced-motion.",
            "Varie les contrôles : boutons radio pour comparer des scénarios, cases à cocher pour superposer des couches, un clic direct SUR le graphique (position de la souris = paramètre), un champ nombre, pas seulement des curseurs.",
            "Le manuel contient une section « Interactions avancées » (nombre glissable dans la phrase, trace-ta-prédiction, point glissable sur la courbe, brush de plage, petits multiples, équation colorée) : pioche-y pour élever une forme de base.",
            "Utilise sendPrompt pour prolonger la conversation : un bouton « pourquoi ce creux ? » ou « refais avec mes données » rend le panneau conversationnel."
        ],
        "formes": {
            "comparateur": "2-3 boutons radio (scénarios) qui redessinent la même figure — superpose l'ancien tracé en pointillé var(--muted) pour voir le delta.",
            "simulation": "canvas + boucle requestAnimationFrame : des tirages s'accumulent (histogramme qui se remplit, marche aléatoire, pluie de points sous une densité), boutons lancer/pause/réinitialiser.",
            "exploration_2d": "la souris survole le graphique et une lecture suit (crosshair + valeurs), ou un clic pose un point ; le paramètre EST la position.",
            "avant_apres": "une case à cocher bascule entre deux états de la même figure (avec/sans correction, prior/posterior) — transition opacity 140ms.",
            "table_vivante": "petit tableau dont une colonne se recalcule selon un contrôle ; la ligne max/min se surligne var(--accent) automatiquement.",
            "quiz_estimation": "l'utilisateur devine (curseur) PUIS le vrai résultat se révèle à côté de sa réponse — mémorable pour l'intuition.",
            "multi_panneaux": "2-3 petits panneaux liés au même contrôle (la loi, le poids, la conséquence) — c'est la forme du panneau Claude Desktop classique.",
            "formulaire": "3-5 champs (select, cases, nombre) et UN bouton qui compose une demande claire via sendPrompt — l'utilisateur valide dans le composeur. Pour paramétrer une analyse sans taper.",
            "maquette": "proposition d'interface statique-cliquable dans les jetons du thème — montrer une UI en vrai plutôt qu'en prose ; un seul écran.",
            "art_generatif": "canvas animé sobre (accent + gris), seed affiché + bouton régénérer, pause par défaut si prefers-reduced-motion — pour illustrer bruit, champs, attracteurs."
        },
        "appel": "atelier_widget avec { html: <le fragment>, title: <titre court, 80 car. max>, height: <120-900> }. Ne recopie pas le HTML dans ta réponse ensuite : le panneau est déjà affiché."
    })
}

pub const PYTHON_TOOL_NAME: &str = "atelier_python";

/// Noyau Python persistant du fil (chantier 5). Toujours listé — la liste
/// d'outils est figée à l'ouverture de la session — mais il ne s'exécute que
/// si l'utilisateur a allumé le noyau pour le fil ; sinon le pont répond
/// `kernel_disabled` et l'agent garde son shell.
pub fn python_tool_definition() -> Value {
    json!({
        "name": PYTHON_TOOL_NAME,
        "description": "Persistent Python kernel of this conversation (a notebook: variables and loaded data \
    stay in memory between calls; every cell is logged). Only works when the user turned it on; otherwise \
    use your shell. Actions: run (code, purpose), wait, variables, interrupt, restart, envs, status, add / \
    remove / packages (env packages: never pip or conda yourself). Cite a number a cell printed with its \
    citeAs link. Open matplotlib figures come back as images in the result: look at them.",
        "inputSchema": {
            "type": "object",
            "required": ["action"],
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["run", "wait", "variables", "interrupt", "restart", "envs", "status", "add", "remove", "packages"]
                },
                "code": { "type": "string", "description": "Python code of the cell (run). The value of a last bare expression is returned." },
                "purpose": { "type": "string", "description": "What this cell does, one short sentence in the user's language (run). It titles the cell in the user's notebook." },
                "cell": { "type": "integer", "description": "Cell number (wait)" },
                "env": { "type": "string", "description": "Env name from action envs, or an absolute path (run, restart). Omit it to use the default env." },
                "packages": { "type": "array", "items": { "type": "string" }, "description": "Package names (add, remove), conda-forge by default, e.g. [\"xarray\", \"numpy>=2.1\"]. Names only: no option, path or URL." },
                "pypi": { "type": "boolean", "description": "The packages come from PyPI (add, remove). Only for a package conda-forge does not have." },
                "waitSeconds": { "type": "integer", "description": "Max seconds to wait before returning status running (default 45, max 50)" }
            },
            "additionalProperties": false
        }
    })
}

pub const COMPUTE_TOOL_NAME: &str = "atelier_compute";

/// Calculs sur le Mac, le NAS, Narval ou Rorqual (chantier 4 du plan
/// rattrapage-claude-science). L'outil ne lance RIEN lui-même : il propose,
/// et l'utilisateur clique Lancer sur la carte du fil.
pub fn compute_tool_definition() -> Value {
    json!({
        "name": COMPUTE_TOOL_NAME,
        "description": "Run a computation on the user's Mac, NAS, or the Narval / Rorqual \
    clusters. Use this instead of running sbatch, nohup or long jobs over ssh yourself. \
    Steps: action=hosts (what is configured), then action=host for the notes of the host \
    you target (resources, venvs, pitfalls, quotas: read them before writing the script), \
    then action=propose_job. propose_job shows the user a card with the host, the script \
    and the estimated cost; nothing runs until they click Launch. The job then appears in \
    the Calculs tab and the card updates when it ends. action=job_status gives the state \
    and the log tail. Nothing is ever deleted on a host; cancelling is the user's click.",
        "inputSchema": {
            "type": "object",
            "required": ["action"],
            "properties": {
                "action": { "type": "string", "enum": ["hosts", "host", "propose_job", "job_status"] },
                "host": { "type": "string", "enum": ["mac", "nas", "narval", "rorqual"] },
                "label": { "type": "string", "description": "Short name of the job (80 chars max)" },
                "purpose": { "type": "string", "description": "One sentence for the user: why this job" },
                "workDir": { "type": "string", "description": "Absolute directory the script runs in (on the clusters: under /home, /project or /scratch)" },
                "script": { "type": "string", "description": "Bash script body, 64 KB max. No #SBATCH lines needed: resources go in resources" },
                "resources": {
                    "type": "object",
                    "description": "Clusters only. time is required (Slurm format, e.g. 2:00:00)",
                    "properties": {
                        "cpus": { "type": "integer" },
                        "gpus": { "type": "integer" },
                        "mem": { "type": "string", "description": "e.g. 16G" },
                        "time": { "type": "string" },
                        "account": { "type": "string" },
                        "partition": { "type": "string" }
                    },
                    "additionalProperties": false
                },
                "jobId": { "type": "string", "description": "job_status: one job (omit for this conversation's recent jobs)" }
            },
            "additionalProperties": false
        }
    })
}

pub const DOCX_TOOL_NAME: &str = "atelier_docx";
const DOCX_ACTIONS: [&str; 30] = [
    "read", "images", "review_progress", "edit", "equation", "insert_equation", "insert_paragraph", "join", "split", "comment", "edit_comment", "withdraw_comment", "reply", "draft_reply", "checked", "format", "link",
    "insert_note", "insert_figure", "insert_table", "caption", "replace_figure", "delete_figure", "move_figure", "insert_row", "delete_row", "delete_table", "cite_search", "cite", "bibliography",
];

/// Documents Word du projet (panneau .docx). Les retouches de l'agent sont
/// toujours des suivis de modifications ; suivis et commentaires sont signés
/// du nom de l'utilisateur : il accepte ou refuse ; l'outil n'expose aucune décision.
pub fn docx_tool_definition() -> Value {
    json!({
        "name": DOCX_TOOL_NAME,
        "description": "Read and edit a project Word .docx WITHOUT breaking it (never unzip or rewrite it \
    yourself). read: p0…, notes n1.p0…, header1.p0…, tracked [+ins+]#id [-del-]#id, comments c1…. \
    images: figures, charts, text boxes as shown. Writes are tracked changes or comments in the \
    user's name; only the user decides. find = exact current text (+paragraph or \
    occurrence). insert_note/insert_figure/cite/split: after find. caption: a figure or table; \
    {renvoi p14 : Figure 2} in a text cites it. cite: Zotero, keys \
    from cite_search; bibliography: add/refresh. *_row/delete_table: by a cell. join: p8 into \
    p7. equation N/insert_equation: latex. replace_/delete_/move_figure: \
    image N. edit_/withdraw_comment: yours or the user's. draft_reply: the user \
    sends it. review_progress: reviewer comments then vs now.",
        "inputSchema": {
            "type": "object",
            "required": ["action", "path"],
            "properties": {
                "action": { "type": "string", "enum": DOCX_ACTIONS },
                "path": { "type": "string", "description": "Path of the .docx, relative to the project or absolute" },
                "from": { "type": "integer", "description": "read / images / format (whole paragraphs, list): first paragraph number" },
                "to": { "type": "integer", "description": "read / images / format (whole paragraphs, list): last paragraph number" },
                "start": { "type": "integer", "description": "images: resume at figure N (4 per call); review_progress: at comment N (40 per call)" },
                "author": { "type": "string", "description": "review_progress: the reviewer (name or initials); default every author but the user" },
                "since": { "type": "string", "description": "review_progress: a copy of the file as received, if Atelier kept none" },
                "paragraph": { "type": "string", "description": "p12 (from read); images: only this paragraph's figures; optional for edit/comment/format/split when find is unique; join: the second paragraph (p8 joins p7); move_figure: the paragraph holding the figure alone, its caption follows, tracked as one change; caption: the figure's, a cell of the table, or the caption itself to change its label or side" },
                "find": { "type": "string", "description": "Exact current text to replace, comment, format or link; split: text just before the cut" },
                "occurrence": { "type": "integer", "description": "1-based, when find appears several times" },
                "with": { "type": "string", "description": "edit: replacement text (empty = delete); the {renvoi p14 : Figure 2}, numbers and citations of find that you keep in it stay live" },
                "equation": { "type": "integer", "description": "equation: N of {équation N : …} in the paragraph (1 if alone); Word equations are objects, never edit them with edit" },
                "latex": { "type": "string", "description": "equation / insert_equation: the whole equation in LaTeX (\\alpha_{rzt}, \\tau^{a}_{z}, \\frac, \\sum, \\left(…\\right)); only what changes is tracked" },
                "display": { "type": "boolean", "description": "insert_equation: alone and centred in a new paragraph after paragraph, instead of inline after find" },
                "numbered": { "type": "boolean", "description": "insert_equation / equation: alone on its line, with its number (Word counts it)" },
                "after": { "type": "string", "description": "insert_paragraph / insert_table / bibliography / move_figure, or insert_figure alone on its line: goes after this paragraph (p12); bibliography defaults to the end" },
                "rows": { "type": "array", "items": { "type": "array", "items": { "type": "string" } }, "description": "insert_table: its rows, header first, each the list of its cells" },
                "caption": { "type": "string", "description": "insert_figure / insert_table: what its caption says, without « Figure 2. »" },
                "label": { "type": "string", "description": "caption: its first word, when not Figure or Table (Map, Box…)" },
                "before": { "type": "string", "description": "move_figure: goes in front of this paragraph (p12), instead of after" },
                "text": { "type": "string", "description": "insert_paragraph / comment / insert_note: the text ({renvoi p14 : Figure 2} cites caption p14 of read, live; so do Fig. 2 or 2 alone); caption: what it says, without « Figure 2. »; edit_comment: the whole corrected comment, same voice and length as the user's; reply / draft_reply: written as the user to the comment's author, in the language of that comment, one or two short natural sentences in the user's own voice (the one <atelier-docx> describes, else the tone of their earlier replies in the document); no list, bold, greeting, signature or rewritten passage (show a correction in your chat answer first); insert_figure / replace_figure: alt text (replace_figure keeps the old one by default); link: what the link shows, if it changes" },
                "url": { "type": "string", "description": "link: where the passage leads: a web address, a DOI or an e-mail; \"\" removes the link" },
                "figure": { "type": "string", "description": "insert_figure / replace_figure: PNG/JPEG/GIF/PDF path in the project (PDF: page 1)" },
                "image": { "type": "integer", "description": "replace_figure / delete_figure / caption: N of {image N : …} in the paragraph (1 if alone); the new figure keeps the old one's place, width and paragraph style" },
                "above": { "type": "boolean", "description": "insert_row: above instead of below; caption: above or below what it names (as the others by default)" },
                "comment": { "type": "integer", "description": "reply / draft_reply / edit_comment / withdraw_comment / checked: comment number (c3 → 3)" },
                "again": { "type": "boolean", "description": "comment: a second, different comment on a passage you already commented" },
                "bold": { "type": "boolean" }, "italic": { "type": "boolean" }, "underline": { "type": "boolean" },
                "strike": { "type": "boolean" }, "superscript": { "type": "boolean" }, "subscript": { "type": "boolean" },
                "font": { "type": "string" },
                "size": { "type": "number", "description": "points" },
                "highlight": { "type": "string", "description": "yellow, green, cyan, magenta…; none removes" },
                "color": { "type": "string", "description": "text colour, RRGGBB; auto removes" },
                "clear": { "type": "boolean", "description": "format: the passage goes back to its paragraph's own look, first" },
                "style": { "type": "string", "description": "format: paragraph style id; bibliography: citation style installed in Zotero (apa, ieee, the-cryosphere…), restyles every citation" },
                "align": { "type": "string", "enum": ["left", "center", "right", "both"] },
                "indent_left": { "type": "number", "description": "format, whole paragraphs, points; so are the next four (first_line below 0 = hanging)" },
                "indent_right": { "type": "number" }, "first_line": { "type": "number" },
                "space_before": { "type": "number" }, "space_after": { "type": "number" },
                "line_spacing": { "type": "number", "description": "format: 1, 1.5, 2…" },
                "list": { "type": "string", "enum": ["bullet", "number", "off", "in", "out", "restart", "continue", "decimal", "letter", "roman", "disc", "circle", "square", "dash", "outline", "legal", "mixed"], "description": "format: Word list of the whole paragraph, or of paragraphs from..to: bullets, numbers (continue the list just above), none, one level deeper or shallower, numbers from 1 again or on from the previous list; or how its numbers and bullets look (outline 1. a. i., legal 1 1.1 1.1.1, mixed • – •). Word writes the numbers: never type them" },
                "query": { "type": "string", "description": "cite_search: author, year or title words, searched in the user's Zotero" },
                "limit": { "type": "integer", "description": "cite_search: at most N items (8)" },
                "keys": { "type": "array", "items": { "type": "string" }, "description": "cite: Zotero item keys from cite_search, in citation order; with citation, [] removes it" },
                "locator": { "type": "string", "description": "cite: page(s) of the first key (12, 3-4)" },
                "citation": { "type": "string", "description": "cite: id of an existing citation ({citation id : …} in read) to change instead of adding one" },
                "revision": { "type": "string", "description": "From read: refuse the edit if the file changed since" }
            },
            "additionalProperties": false
        }
    })
}

pub const REVISION_TOOL_NAME: &str = "atelier_revision";
const REVISION_ACTIONS: [&str; 2] = ["propose", "ask"];

/// Rondes d'annotations de l'éditeur LaTeX : l'agent répond à chaque note
/// sur place, sans toucher au fichier. L'utilisateur accepte ou rejette.
pub fn revision_tool_definition() -> Value {
    json!({
        "name": REVISION_TOOL_NAME,
        "description": "Answer one note of an Atelier annotation round (the user asked « Réviser avec l'agent » \
    on a LaTeX file). NEVER edit the file yourself during a round: the user reviews each answer in place and \
    accepts or rejects it. propose: text = the rewritten passage that replaces EXACTLY the quoted passage \
    (same LaTeX conventions, keep \\cite/\\ref keys), reason = one short sentence in the user's language. \
    ask: question = what you need to know (short), when you cannot answer the note without guessing. \
    Call once per note; path, round and note come from the round request.",
        "inputSchema": {
            "type": "object",
            "required": ["action", "path", "round", "note"],
            "properties": {
                "action": { "type": "string", "enum": REVISION_ACTIONS },
                "path": { "type": "string", "description": "Absolute path of the file, as given in the round request" },
                "round": { "type": "string", "description": "Round id from the request (r…)" },
                "note": { "type": "string", "description": "Note id from the request (between brackets)" },
                "text": { "type": "string", "description": "propose: replacement for the quoted passage" },
                "reason": { "type": "string", "description": "propose: why, one sentence" },
                "question": { "type": "string", "description": "ask: the question for the user" }
            },
            "additionalProperties": false
        }
    })
}

pub const ANNOTATE_TOOL_NAME: &str = "atelier_annotate";
const ANNOTATE_ACTIONS: [&str; 6] = ["note", "reply", "list", "assess", "remove", "pages"];

/// L'agent pose ses propres notes, comme un relecteur dans les commentaires
/// d'un document partagé : dans un fichier texte (.tex) ou un PDF. Il ne
/// modifie jamais le fichier ; l'utilisateur garde, résout ou accepte.
pub fn annotate_tool_definition() -> Value {
    json!({
        "name": ANNOTATE_TOOL_NAME,
        "description": "Leave your own review notes on a passage, shown in place in Atelier like comments in a \
    shared document: in a text file opened in the LaTeX editor (.tex) or in a PDF (compiled thesis, project PDF, \
    Zotero article). Use it when the user asks you to annotate, comment, review or explain passages. NEVER edits the \
    file. note: quote = passage copied verbatim, comment = your note in the user's language; optional text = \
    rewritten passage (text files, accepted or rejected by the user); several at once with notes = [{quote, comment, \
    text?, line?, page?}]. reply: answer in the thread of your note or of an imported reviewer comment (id), \
    optional suggestion = rewrite. assess: on a reviewer comment whose passage changed, settled = true if the \
    user's edit already answers it, reason = one sentence. list: your notes and reviewer comments under \
    discussion. remove: your own notes only. pages: see PDF pages as images (page to to, 4 max) to check \
    figures, tables and equations; read-only.",
        "inputSchema": {
            "type": "object",
            "required": ["action", "path"],
            "properties": {
                "action": { "type": "string", "enum": ANNOTATE_ACTIONS },
                "path": { "type": "string", "description": "File to annotate: absolute, relative to the project, or zotero/<key>/<file>.pdf" },
                "quote": { "type": "string", "description": "note: exact passage to anchor the note on" },
                "comment": { "type": "string", "description": "note: what you want to say, short" },
                "text": { "type": "string", "description": "note: rewritten passage (text files); reply: your answer" },
                "reason": { "type": "string", "description": "note: why the rewrite; assess: why settled or not; one sentence" },
                "line": { "type": "integer", "description": "note: line hint (1-based) when the quote occurs several times" },
                "page": { "type": "integer", "description": "note: PDF page hint when the quote occurs several times; pages: first page (1-based)" },
                "to": { "type": "integer", "description": "pages: last page (4 per call)" },
                "style": { "type": "string", "enum": ["surligner", "souligner"], "description": "note in a PDF" },
                "color": { "type": "string", "enum": ["jaune", "vert", "bleu", "rose", "orange", "violet"], "description": "note in a PDF" },
                "notes": { "type": "array", "items": { "type": "object" }, "description": "note: several notes, each {quote, comment, text?, reason?, line?, page?}" },
                "id": { "type": "string", "description": "reply/assess/remove: id of a note" },
                "ids": { "type": "array", "items": { "type": "string" }, "description": "remove: several ids" },
                "suggestion": { "type": "string", "description": "reply: new rewrite of the passage (text files)" },
                "settled": { "type": "boolean", "description": "assess: the reviewer's point is already settled by the current text" }
            },
            "additionalProperties": false
        }
    })
}

pub const NOTEBOOK_TOOL_NAME: &str = "atelier_notebook";
const NOTEBOOK_ACTIONS: [&str; 6] = [
    "read",
    "neighborhood",
    "propose_edit",
    "propose_insert",
    "withdraw_proposal",
    "kernels",
];

/// Cahiers Jupyter `.ipynb` du projet : lecture intégrale sans base64, analyse
/// amont/aval des imports et variables, et propositions de révision inline par
/// cellule (l'utilisateur accepte et exécute lui-même dans le panneau).
pub fn notebook_tool_definition() -> Value {
    json!({
        "name": NOTEBOOK_TOOL_NAME,
        "description": "Read and propose cell edits on a project Jupyter .ipynb notebook WITHOUT reading or rewriting raw .ipynb JSON yourself. \
    read: base64-stripped full notebook (all cells 1..N, importsInNotebook, outOfOrderCells, live kernel variables). \
    neighborhood: upstream imports/definitions before cell and downstream consumers after cell. \
    propose_edit / propose_insert: show an inline cell diff in Atelier (never re-import libraries already imported upstream; preserve symbols read by downstream cells); only the user accepts/runs. \
    withdraw_proposal: remove your own unaccepted proposal. kernels: available ZMQ kernelspecs and Python envs.",
        "inputSchema": {
            "type": "object",
            "required": ["action", "path"],
            "properties": {
                "action": { "type": "string", "enum": NOTEBOOK_ACTIONS },
                "path": { "type": "string", "description": "Path of the .ipynb, relative to the project or absolute" },
                "from": { "type": "integer", "description": "read: first cell number (1-based, omit to read from 1)" },
                "to": { "type": "integer", "description": "read: last cell number (1-based, omit to read all cells)" },
                "includeOutputs": { "type": "boolean", "description": "read: include compact outputs summary (default true)" },
                "cell": { "type": "string", "description": "neighborhood / propose_edit: 1-based cell number (e.g. \"2\") or cell id" },
                "after": { "type": "string", "description": "propose_insert: 1-based cell number or cell id to insert after (empty/\"0\" = top of notebook)" },
                "cellType": { "type": "string", "enum": ["code", "markdown"], "description": "propose_insert: cell type (default code)" },
                "code": { "type": "string", "description": "propose_edit / propose_insert: full source of the cell" },
                "purpose": { "type": "string", "description": "propose_edit / propose_insert: short 1-sentence summary in the user's language" },
                "proposalId": { "type": "string", "description": "withdraw_proposal: id returned by propose_edit / propose_insert" },
                "revision": { "type": "string", "description": "From read: refuse if the notebook changed since" }
            },
            "additionalProperties": false
        }
    })
}

pub const LIBRARY_TOOL_NAME: &str = "atelier_library";
const LIBRARY_ACTIONS: [&str; 4] = ["search", "passages", "read", "annotations"];

/// La bibliothèque Zotero de l'utilisateur, en lecture seule. Envoyé à chaque
/// tour : court.
pub fn library_tool_definition() -> Value {
    json!({
        "name": LIBRARY_TOOL_NAME,
        "description": "The user's Zotero library: find an article, read its PDF, quote it exactly. Read-only. \
    Use it whenever the user mentions an article, an author and year, or needs a reference; never ask them to attach \
    or open a PDF. search: articles by author, title, topic or words of the full text (in = where it matched; words = \
    only scattered words). passages: exact passages with page and markdownLink, in one article, or in the whole \
    library without article. read: the text page by page; next = where to continue. annotations: the user's \
    highlights and notes in one article or, without article, in all of them in one call: never loop over articles. \
    \"What did I note for the discussion?\": notesOnly without query, then keep what fits by meaning. claude: true = \
    written by Claude, not the user. Several candidates: call again with the right key. key is also the one atelier_docx \
    action=cite expects. retracted: say so. Reproduce markdownLink exactly, alone in its paragraph; never invent a \
    quote, a page or a link.",
        "inputSchema": {
            "type": "object",
            "required": ["action"],
            "properties": {
                "action": { "type": "string", "enum": LIBRARY_ACTIONS },
                "query": { "type": "string", "description": "search / passages / annotations: words in the articles' language, usually English; \"…\" = exact phrase. annotations: any word counts, best first; add the user's language, they write notes in it" },
                "article": { "type": "string", "description": "passages / read / annotations: key, DOI, \"Solberg et al. 2022\" or title words" },
                "pages": { "type": "string", "description": "read: \"5\", \"3-7\" or \"12-\" (default all)" },
                "notesOnly": { "type": "boolean", "description": "annotations: only those with a written note" },
                "limit": { "type": "integer", "description": "search: 10 by default, 25 max; passages: 5, 10 max; annotations without article: 40, 200 max" }
            },
            "additionalProperties": false
        }
    })
}

/// Ce que `tools/list` sert, dans l'ordre.
pub fn all_tool_definitions() -> Vec<Value> {
    vec![
        tool_definition(),
        widget_tool_definition(),
        widget_guide_tool_definition(),
        python_tool_definition(),
        compute_tool_definition(),
        docx_tool_definition(),
        notebook_tool_definition(),
        revision_tool_definition(),
        annotate_tool_definition(),
        library_tool_definition(),
    ]
}

/// Traduit un `tools/call` en couple (action, arguments) pour le pont.
/// `atelier_sessions` porte son action dans ses arguments ; `atelier_widget`
/// est un outil plat dont l'action est fixe.
/// Refus d'un appel que [`bridge_call_for`] ne route pas. Un outil connu
/// appelé avec une action qu'il n'a pas le dit avec la liste de ses actions :
/// « unknown tool » faisait croire à l'agent que tout l'outil avait disparu
/// (2026-11-14, `atelier_docx` appelé avec action=image).
pub fn refusal_for(tool_name: &str, args: &Value) -> String {
    if tool_name == TOOL_NAME || tool_name == PYTHON_TOOL_NAME {
        return "missing_action".into();
    }
    let actions = all_tool_definitions()
        .into_iter()
        .find(|t| t["name"] == tool_name)
        .and_then(|t| t.pointer("/inputSchema/properties/action/enum").cloned());
    match actions {
        Some(Value::Array(list)) => {
            let list: Vec<&str> = list.iter().filter_map(Value::as_str).collect();
            let asked = args.get("action").and_then(Value::as_str).unwrap_or("");
            format!("{tool_name} has no action \"{asked}\"; its actions are: {}", list.join(", "))
        }
        _ => format!("unknown tool: {tool_name}"),
    }
}

pub fn bridge_call_for(tool_name: &str, args: &Value) -> Option<(String, Value)> {
    match tool_name {
        WIDGET_TOOL_NAME => Some(("show_widget".to_string(), args.clone())),
        PYTHON_TOOL_NAME => {
            let action = args
                .get("action")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())?;
            Some((format!("kernel_{action}"), args.clone()))
        }
        COMPUTE_TOOL_NAME => {
            let action = args.get("action").and_then(|v| v.as_str())?;
            matches!(action, "hosts" | "host" | "propose_job" | "job_status")
                .then(|| (format!("compute_{action}"), args.clone()))
        }
        DOCX_TOOL_NAME => {
            let action = args.get("action").and_then(|v| v.as_str())?;
            DOCX_ACTIONS.contains(&action).then(|| (format!("docx_{action}"), args.clone()))
        }
        NOTEBOOK_TOOL_NAME => {
            let action = args.get("action").and_then(|v| v.as_str())?;
            NOTEBOOK_ACTIONS
                .contains(&action)
                .then(|| (format!("notebook_{action}"), args.clone()))
        }
        REVISION_TOOL_NAME => {
            let action = args.get("action").and_then(|v| v.as_str())?;
            REVISION_ACTIONS.contains(&action).then(|| (format!("revision_{action}"), args.clone()))
        }
        ANNOTATE_TOOL_NAME => {
            let action = args.get("action").and_then(|v| v.as_str())?;
            ANNOTATE_ACTIONS.contains(&action).then(|| (format!("annotate_{action}"), args.clone()))
        }
        LIBRARY_TOOL_NAME => {
            let action = args.get("action").and_then(|v| v.as_str())?;
            LIBRARY_ACTIONS.contains(&action).then(|| (format!("library_{action}"), args.clone()))
        }
        TOOL_NAME => {
            let action = args
                .get("action")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())?;
            Some((action.to_string(), args.clone()))
        }
        _ => None,
    }
}

pub fn help_text() -> Value {
    json!({
        "tool": TOOL_NAME,
        "actions": {
            "help": "This document",
            "current": "Caller identity, parent, children, limits",
            "list": "Directly related threads",
            "inspect": "Metadata + small recent projection (targetThreadId)",
            "read_context": "Paginated projection (targetThreadId, afterSequence/beforeSequence, limit)",
            "wait": "Wait for status/sequence change (timeoutMs max 60000)",
            "send_message": "Queue semantic message (targetThreadId, text, requestId required)",
            "report_to_parent": "Queue structured report to parent (requestId, report/text)",
            "specialists": "The user's specialist profiles (Settings › Specialists), full text",
            "delegate": "Hand a sub-task to one of the user's specialists (specialist, task). It runs in a linked conversation beside this one, at most 3 at once, and reports back with report_to_parent; follow it with wait/read_context",
            "start_thread": "Start a new working thread for one self-contained task (task, title, provider). Use it when the user hands you several independent tasks at once (e.g. several passages to revise) so they run in parallel: one thread per task, at most 3 working at once. Each thread proposes text changes as notes in the editor instead of rewriting files, and reports back with report_to_parent, which wakes you; follow up with send_message",
            "propose_specialist": "Show a proposal card for a new or changed specialist (nom, nomCourt, role, instructions, skills, connecteurs, replaceId); saved only if the user clicks Keep",
            "memories": "Search the project notes Atelier keeps (query, limit)",
            "propose_memory": "Show a card proposing a durable project note (text; replaceId to correct one); saved only if the user clicks Keep"
        },
        "auth": "Caller is authenticated by process capability — never pass callerThreadId as authority",
        "scope": "Direct parent/children only, same project"
    })
}

#[cfg(test)]
mod contrat_typographique_du_manuel {
    const MANUEL: &str = include_str!("widget_guide_manuel.md");

    /// Le manuel est le seul endroit où la typographie des widgets se décide :
    /// l'agent écrit ce qu'il y lit. Il doit donc tenir l'échelle de l'app
    /// (10/11/12/13/15), sinon chaque panneau détonne — relevé le 2026-09-03,
    /// des tuiles en 17 px enseignées par l'exemple.
    #[test]
    fn le_manuel_ne_prescrit_que_les_tailles_du_systeme() {
        let permises = ["10", "11", "12", "13", "15"];
        let mut hors_echelle = Vec::new();
        for (i, ligne) in MANUEL.lines().enumerate() {
            for tag in ["font-size:", "font-size=\""] {
                let mut reste = ligne;
                while let Some(pos) = reste.find(tag) {
                    reste = &reste[pos + tag.len()..];
                    let valeur: String =
                        reste.chars().take_while(|c| c.is_ascii_digit()).collect();
                    // 1rem inherits the user's chat size; it is not a one-pixel font.
                    let inherits_chat = valeur == "1" && reste[valeur.len()..].starts_with("rem");
                    if !valeur.is_empty() && !inherits_chat && !permises.contains(&valeur.as_str()) {
                        hors_echelle.push(format!("ligne {} : {valeur} px", i + 1));
                    }
                }
            }
        }
        assert!(
            hors_echelle.is_empty(),
            "le manuel enseigne des tailles hors échelle : {hors_echelle:?}"
        );
    }

    /// Le panneau est FLUIDE : un `viewBox` fixe étiré par `width:100%`
    /// multiplie toute la figure, texte compris (grille de 400 dans un
    /// panneau de 740 → ×1,85). Les squelettes doivent mesurer, comme le
    /// canvas le fait déjà.
    #[test]
    fn aucun_squelette_netire_un_viewbox_fixe() {
        let coupables: Vec<&str> = MANUEL
            .lines()
            .filter(|l| l.contains("viewBox=\"0 0 ") && l.contains("width:100%"))
            .collect();
        assert!(
            coupables.is_empty(),
            "viewBox fixe étiré à 100 % — la figure entière arrive agrandie : {coupables:?}"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn widget_tool_declares_its_three_required_fields() {
        let def = widget_tool_definition();
        assert_eq!(def["name"], WIDGET_TOOL_NAME);
        let required = def["inputSchema"]["required"].as_array().unwrap();
        assert_eq!(required.len(), 3);
        for field in ["html", "title", "height"] {
            assert!(
                required.iter().any(|v| v == field),
                "champ requis manquant : {field}"
            );
        }
        assert_eq!(def["inputSchema"]["additionalProperties"], json!(false));
    }

    #[test]
    fn widget_tool_announces_the_three_bridge_functions() {
        // Sans ça, aucun LLM ne devine leur existence : tout le §G (le widget
        // propose un message) et tout le gel d'état du §E reposent sur des
        // fonctions que l'agent doit appeler dans SON html. Depuis le guide
        // (patron read_me de Desktop), c'est LUI qui les porte — la
        // description courte se contente d'y renvoyer.
        let guide = serde_json::to_string(&widget_guide_text()).unwrap();
        for f in ["sendPrompt(", "saveState(", "window.onRestore"] {
            assert!(guide.contains(f), "le guide n'annonce pas {f}");
        }
        let def = widget_tool_definition();
        let description = def["description"].as_str().unwrap();
        assert!(
            description.contains(WIDGET_GUIDE_TOOL_NAME),
            "la description doit renvoyer au guide"
        );
        // et elle reste courte : elle repart au modèle à chaque tour
        assert!(
            description.len() < 900,
            "description trop longue ({} octets) — elle est envoyée à chaque tour",
            description.len()
        );
    }

    #[test]
    fn widget_call_routes_to_show_widget_verbatim() {
        let args = json!({"html": "<p>x</p>", "title": "t", "height": 200});
        let (action, forwarded) = bridge_call_for(WIDGET_TOOL_NAME, &args).unwrap();
        assert_eq!(action, "show_widget");
        assert_eq!(forwarded, args, "les arguments passent tels quels au pont");
    }

    #[test]
    fn sessions_call_still_routes_by_its_action_field() {
        let args = json!({"action": "current"});
        let (action, _) = bridge_call_for(TOOL_NAME, &args).unwrap();
        assert_eq!(action, "current");
    }

    #[test]
    fn guide_is_served_locally_and_carries_the_antipatterns() {
        // Le guide ne passe JAMAIS par le pont : bridge_call_for l'ignore,
        // c'est server.rs qui le sert directement (comme le help de sessions).
        assert!(bridge_call_for(WIDGET_GUIDE_TOOL_NAME, &json!({})).is_none());
        let guide = serde_json::to_string(&widget_guide_text()).unwrap();
        // les interdictions qui ont fait échouer le premier test réel (GLM
        // écrivait dans /tmp puis lançait open) doivent être nommées
        for interdit in ["JAMAIS de fichier", "navigateur", "page complète", "CDN"] {
            assert!(guide.contains(interdit), "le guide n'interdit pas : {interdit}");
        }
        // l'exemple à calquer est un fragment, pas une page
        let exemple = widget_guide_text()["exemple"].as_str().unwrap().to_string();
        assert!(!exemple.contains("<html"), "l'exemple ne doit pas être une page");
        assert!(exemple.contains("saveState") && exemple.contains("onRestore"));
        assert!(exemple.contains("var(--accent"));
        // et le guide impose la variété : sans ça un petit modèle clone
        // l'exemple unique et tous les widgets se ressemblent (vu avec GLM)
        let creativite = serde_json::to_string(&widget_guide_text()["creativite"]).unwrap();
        assert!(creativite.contains("NE COPIE PAS"));
        let formes = widget_guide_text();
        let formes = formes["formes"].as_object().unwrap();
        assert!(formes.len() >= 5, "il faut une vraie bibliothèque de formes");
        // le manuel complet (patron read_me de Desktop) : copieux et structuré
        let manuel = widget_guide_text()["manuel"].as_str().unwrap().to_string();
        assert!(manuel.len() > 8_000, "le manuel doit être copieux ({} o)", manuel.len());
        for section in ["Budgets de complexité", "Lisibilité des graphiques",
                        "Accessibilité", "Anti-patterns", "Checklist",
                        "requestAnimationFrame", "tabular-nums", "var(--u-ok"] {
            assert!(manuel.contains(section), "manuel sans : {section}");
        }
    }

    #[test]
    fn tools_list_serves_every_tool_in_order() {
        let defs = all_tool_definitions();
        let names: Vec<String> = defs
            .iter()
            .map(|d| d["name"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(
            names,
            [
                TOOL_NAME,
                WIDGET_TOOL_NAME,
                WIDGET_GUIDE_TOOL_NAME,
                PYTHON_TOOL_NAME,
                COMPUTE_TOOL_NAME,
                DOCX_TOOL_NAME,
                NOTEBOOK_TOOL_NAME,
                REVISION_TOOL_NAME,
                ANNOTATE_TOOL_NAME,
                LIBRARY_TOOL_NAME
            ]
        );
    }

    #[test]
    fn notebook_actions_route_to_bridge_and_expose_no_user_decision() {
        for action in NOTEBOOK_ACTIONS {
            let (bridge, _) =
                bridge_call_for(NOTEBOOK_TOOL_NAME, &json!({"action": action, "path": "a.ipynb"}))
                    .unwrap();
            assert_eq!(bridge, format!("notebook_{action}"));
        }
        for forbidden in ["accept", "discard", "run", "overwrite", ""] {
            assert!(
                bridge_call_for(NOTEBOOK_TOOL_NAME, &json!({"action": forbidden})).is_none(),
                "{forbidden}"
            );
        }
        let d = notebook_tool_definition()["description"].as_str().unwrap().len();
        assert!(d < 800, "{d}");
    }

    #[test]
    fn python_call_routes_to_a_kernel_action_with_its_arguments() {
        let args = json!({"action": "run", "code": "x = 1", "env": "pymc-albedo"});
        let (action, forwarded) = bridge_call_for(PYTHON_TOOL_NAME, &args).unwrap();
        assert_eq!(action, "kernel_run");
        assert_eq!(forwarded["code"], "x = 1");
        assert!(bridge_call_for(PYTHON_TOOL_NAME, &json!({})).is_none());
        // Les paquets passent par l'outil, avec leur liste telle quelle.
        let args = json!({"action": "add", "packages": ["xarray", "numpy>=2.1"], "pypi": false});
        let (action, forwarded) = bridge_call_for(PYTHON_TOOL_NAME, &args).unwrap();
        assert_eq!(action, "kernel_add");
        assert_eq!(forwarded["packages"], json!(["xarray", "numpy>=2.1"]));
        // La description repart à chaque tour : elle reste courte.
        let def = python_tool_definition();
        assert!(def["description"].as_str().unwrap().len() < 500);
        // Elle dit que les figures reviennent en images, même à une session
        // ouverte avant que la consigne du noyau n'en parle.
        assert!(def["description"].as_str().unwrap().contains("come back as images"));
        let actions = def["inputSchema"]["properties"]["action"]["enum"].as_array().unwrap();
        for action in ["add", "remove", "packages"] {
            assert!(actions.contains(&json!(action)), "{action}");
        }
    }

    #[test]
    fn compute_actions_route_to_their_bridge_action_and_nothing_else() {
        for action in ["hosts", "host", "propose_job", "job_status"] {
            let (bridge, _) = bridge_call_for(COMPUTE_TOOL_NAME, &json!({"action": action})).unwrap();
            assert_eq!(bridge, format!("compute_{action}"));
        }
        // l'outil de calcul n'atteint aucune autre action du pont
        assert!(bridge_call_for(COMPUTE_TOOL_NAME, &json!({"action": "send_message"})).is_none());
        assert!(bridge_call_for(COMPUTE_TOOL_NAME, &json!({})).is_none());
    }

    #[test]
    fn docx_actions_route_to_their_bridge_action_and_no_decision_is_exposed() {
        for action in DOCX_ACTIONS {
            let (bridge, _) = bridge_call_for(DOCX_TOOL_NAME, &json!({"action": action, "path": "a.docx"})).unwrap();
            assert_eq!(bridge, format!("docx_{action}"));
        }
        for action in ["accept", "reject", "accept_all", "resolve", "delete_comment", "send_message"] {
            assert!(bridge_call_for(DOCX_TOOL_NAME, &json!({"action": action})).is_none(), "{action}");
        }
        let d = docx_tool_definition()["description"].as_str().unwrap().len(); assert!(d < 800, "{d}");
    }

    #[test]
    fn a_wrong_action_names_the_real_ones_instead_of_unknown_tool() {
        let e = refusal_for(DOCX_TOOL_NAME, &json!({"action": "image", "path": "a.docx"}));
        assert!(e.starts_with("atelier_docx has no action \"image\"") && e.contains("withdraw_comment") && e.contains("images"), "{e}");
        assert!(refusal_for(ANNOTATE_TOOL_NAME, &json!({"action": "see"})).contains("pages"));
        assert_eq!(refusal_for("atelier_nope", &json!({})), "unknown tool: atelier_nope");
        assert_eq!(refusal_for(TOOL_NAME, &json!({})), "missing_action");
    }

    #[test]
    fn revision_routes_only_answers_never_decisions() {
        for action in REVISION_ACTIONS {
            let (bridge, _) = bridge_call_for(REVISION_TOOL_NAME, &json!({"action": action})).unwrap();
            assert_eq!(bridge, format!("revision_{action}"));
        }
        for action in ["accept", "reject", "edit", ""] {
            assert!(bridge_call_for(REVISION_TOOL_NAME, &json!({"action": action})).is_none(), "{action}");
        }
        assert!(revision_tool_definition()["description"].as_str().unwrap().len() < 800);
    }

    #[test]
    fn annotate_routes_its_actions_and_nothing_that_decides() {
        for action in ANNOTATE_ACTIONS {
            let (bridge, _) = bridge_call_for(ANNOTATE_TOOL_NAME, &json!({"action": action, "path": "main.tex"})).unwrap();
            assert_eq!(bridge, format!("annotate_{action}"));
        }
        for action in ["accept", "resolve", "edit", "send_message", ""] {
            assert!(bridge_call_for(ANNOTATE_TOOL_NAME, &json!({"action": action})).is_none(), "{action}");
        }
        assert!(annotate_tool_definition()["description"].as_str().unwrap().len() < 1000);
    }

    #[test]
    fn library_only_reads_and_stays_short() {
        for action in LIBRARY_ACTIONS {
            let (bridge, args) = bridge_call_for(LIBRARY_TOOL_NAME, &json!({"action": action, "article": "Solberg 2022"})).unwrap();
            assert_eq!((bridge, &args["article"]), (format!("library_{action}"), &json!("Solberg 2022")));
        }
        for action in ["fav", "add", "delete", "cite", ""] {
            assert!(bridge_call_for(LIBRARY_TOOL_NAME, &json!({"action": action})).is_none(), "{action}");
        }
        // Le schéma part à chaque tour.
        let mots = library_tool_definition().to_string().split_whitespace().count();
        assert!(mots <= 300, "{mots}");
    }

    /// La carte d'accord d'une action, et l'accord « lire et afficher », se
    /// règlent sur cette table : une action nouvelle doit s'y ranger.
    #[test]
    fn chaque_action_dit_ce_qu_elle_peut_changer() {
        use atelier_protocol::outils_atelier::{portee, Portee, LECTEURS};
        let mut lecteurs = Vec::new();
        for def in all_tool_definitions() {
            let outil = def["name"].as_str().unwrap();
            let actions = def.pointer("/inputSchema/properties/action/enum").and_then(Value::as_array);
            let actions = actions.map_or(vec![""], |liste| liste.iter().filter_map(Value::as_str).collect());
            let que_lire = actions.iter().filter(|action| {
                portee(outil, action).unwrap_or_else(|| panic!("à ranger dans outils_atelier.rs : {outil} {action}")) == Portee::Lit
            });
            if que_lire.count() == actions.len() {
                lecteurs.push(outil.to_string());
            }
        }
        assert_eq!(lecteurs, LECTEURS);
        assert_eq!(portee(PYTHON_TOOL_NAME, "effacer"), None);
        assert_eq!(portee("rm_rf", ""), None);
    }

    #[test]
    fn unknown_tool_routes_nowhere() {
        assert!(bridge_call_for("rm_rf", &json!({})).is_none());
    }

    #[test]
    fn sessions_call_with_empty_action_routes_nowhere() {
        assert!(bridge_call_for(TOOL_NAME, &json!({"action": ""})).is_none());
    }

    #[test]
    fn sessions_call_with_missing_action_routes_nowhere() {
        assert!(bridge_call_for(TOOL_NAME, &json!({})).is_none());
    }
}
