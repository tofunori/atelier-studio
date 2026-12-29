/** Shared annotation UI for documents and React-hosted chat surfaces. */
export const annotationColors = [
  {name:"amber", label:"Jaune", value:"rgba(255,213,74,.40)"},
  {name:"green", label:"Vert", value:"rgba(120,220,140,.40)"},
  {name:"blue", label:"Bleu", value:"rgba(120,170,255,.40)"},
  {name:"red", label:"Rose", value:"rgba(255,140,160,.40)"},
] as const;
type AnnotationColor = {name: string; label: string; value: string};
/** Teintes du lecteur PDF : celles des éditeurs plus orange et violet. Même
 *  légende que le MCP atelier-annotations (`COLORS` de `highlight.rs`). */
export const pdfAnnotationColors: readonly AnnotationColor[] = [
  ...annotationColors,
  {name:"orange", label:"Orange", value:"rgba(255,160,80,.40)"},
  {name:"violet", label:"Violet", value:"rgba(185,150,255,.40)"},
];
const markIcons = {
  hl:'<path d="m9 11 8-8 4 4-8 8M9 11l4 4-3 3-4-4zM6 14l-3 6h6l1-2"/>',
  ul:'<path d="M6 3v8a6 6 0 0 0 12 0V3M4 21h16"/>',
  st:'<path d="M3 12h18M16.5 7.5C16 5.5 14.3 4 12 4 9.5 4 7.5 5.5 7.5 7.6c0 1.6 1 2.8 3 3.6M8 16.5c.6 2 2.3 3.5 4.3 3.5 2.6 0 4.3-1.6 4.3-3.6 0-.9-.3-1.7-.9-2.4"/>',
};
type MarkKind = "hl" | "ul" | "st";
const markLabels: Record<MarkKind, string> = {hl: "Surligner", ul: "Souligner", st: "Barrer"};
const selectionColors = new WeakMap<Document, string>();
/** Dessins partagés par la capsule et la barre du lecteur PDF (PDF-07) : la
 *  bulle ronde veut toujours dire « chat », le post-it plié « note ». Grille
 *  24, trait 1,5 ; la barre PDF les rend à 14 px avec un trait de 2,4. */
const chat = '<path d="M21 12c0 4.5-4 7.8-9 7.8-1.2 0-2.4-.15-3.45-.6L3.75 21l1.5-3.9C3.9 15.75 3 13.95 3 12c0-4.5 4-7.8 9-7.8S21 7.5 21 12z"/>';
export const annotationIcons = {
  hl: markIcons.hl,
  ul: markIcons.ul,
  st: markIcons.st,
  note: '<path d="M5 4h14v10l-5 5H5zM14 19v-5h5"/>',
  chat,
  ask: chat + '<path d="M9.7 9.8a2.3 2.3 0 1 1 3.3 2c-.6.3-1 .8-1 1.4v.4M12 16.3v.1"/>',
  code: '<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.2"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>',
} as const;
const icon24 = (body: string) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+body+'</svg>';
const escapeText = (text: string) => text.replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"})[c]!);
/** Les mots de l'annotation, les mêmes sur toutes les surfaces. Les boutons
 *  n'ont pas de texte : ces mots sont dans l'infobulle, avec leur touche. */
export const noteWords = {annotate: "Annoter", keep: "Garder la note", chat: "Joindre au chat", drop: "Supprimer la note"} as const;
const keepKeys = /Linux|Win/i.test(globalThis.navigator?.platform || "") ? "Ctrl+↵" : "⌘↵";
/** La boîte de note, unique : un champ d'une ligne qui grandit et deux
 *  sorties (Thierry 2026-12-23, « Une boîte, deux sorties »). Entrée ou la
 *  bulle joint la note à la boîte du chat, sans rien envoyer ; ⌘Entrée ou ✓ la
 *  garde sur le passage (touches inversées à sa demande, 2026-12-29). Échap et
 *  un clic à côté gardent ce qui est écrit : l'hôte le fait dans `onDismiss`.
 *  Avec une seule sortie, Entrée la prend. `note-enter` marque le bouton
 *  d'Entrée, qui garde un fond au repos.
 *  `kept` : la note existe déjà, la corbeille se montre. `mark` ajoute en tête
 *  surligner / souligner / barrer et les teintes d'un marquage existant (lecteur
 *  PDF). `heading` titre la boîte pour répondre à la note d'un agent. */
export function createNoteEditor(host: HTMLElement, options: {
  value?: string; onKeep?(value: string): void; onChat?(value: string): void;
  onDismiss?(value: string): void; onDelete?(): void; onChange?(value: string): void;
  kept?: boolean; placeholder?: string; label?: string; keepLabel?: string; chatLabel?: string;
  heading?: {title: string; meta?: string};
  mark?: {kind: string; color: string; colors: readonly AnnotationColor[]; onChange(kind: MarkKind, color: string): void};
}) {
  host.classList.add("atelier-note");
  const button = (className: string, icon: string, label: string, keys = "") => '<button type="button" class="'+className+'" title="'
    + escapeText(label)+(keys && " ("+keys+")")+'" aria-label="'+escapeText(label)+'">'+icon24(icon)+'</button>';
  const heading = options.heading
    ? '<div class="atelier-note-head"><span class="atelier-note-title">'+escapeText(options.heading.title)+'</span>'
      + (options.heading.meta ? '<span class="atelier-note-meta">'+escapeText(options.heading.meta)+'</span>' : '')+'</div>'
    : '';
  const mark = options.mark
    ? '<div class="atelier-mark-style" role="group" aria-label="Style du marquage">'
      + (["hl", "ul", "st"] as const).map(kind => '<button type="button" class="atelier-mark-kind" data-kind="'+kind+'" title="'
        + markLabels[kind] + '" aria-label="' + markLabels[kind] + '">'+icon24(markIcons[kind])+'</button>').join("")
      + '<span class="atelier-mark-gap"></span>'
      + options.mark.colors.map(c => '<button type="button" class="atelier-mark-swatch" data-color="'+c.value+'" title="'+c.label+'" aria-label="'
        + c.label + '" style="--annotation-color:'+c.value.replace(".40","1")+'"></button>').join("")
      + '</div>'
    : '';
  host.innerHTML = heading + mark + '<div class="atelier-note-row"><textarea class="atelier-note-input" aria-label="'
    + escapeText(options.label || "Note sur le passage")+'" placeholder="'+escapeText(options.placeholder || "Ta note…")+'" rows="1"></textarea>'
    + '<div class="atelier-note-actions">'
    + (options.onDelete ? button("delete-note", annotationIcons.trash, noteWords.drop) : '')
    + (options.onChat ? button("note-chat note-enter", annotationIcons.chat, options.chatLabel || noteWords.chat, "↵") : '')
    + (options.onKeep ? button(options.onChat ? "note-keep" : "note-keep note-enter", annotationIcons.check, options.keepLabel || noteWords.keep, options.onChat ? keepKeys : "↵") : '')
    + '</div></div><div class="annotation-status" role="status"></div>';
  const input = host.querySelector<HTMLTextAreaElement>("textarea.atelier-note-input")!;
  const status = host.querySelector<HTMLElement>(".annotation-status")!;
  const dropButton = host.querySelector<HTMLButtonElement>(".delete-note");
  /** La même boîte sert à la note suivante : son texte, et si elle existe déjà. */
  const setKept = (kept: boolean) => {if(dropButton) dropButton.hidden = !kept;};
  const load = (value: string, kept: boolean) => {
    input.value = value;
    status.textContent = "";
    setKept(kept);
  };
  load(options.value || "", options.kept ?? Boolean(options.value));
  // Largeur fixe (Thierry 2026-10-19) : un texte long passe à la ligne et
  // la bulle grandit en hauteur, jamais en largeur.
  let lastWidth = 0;
  const sizeHeight = () => {
    lastWidth = input.clientWidth;
    input.style.height="28px";
    const maxHeight = parseFloat(host.ownerDocument.defaultView?.getComputedStyle(input).maxHeight || "") || 248;
    input.style.height=Math.min(maxHeight,input.scrollHeight)+"px";
  };
  const fit = () => {sizeHeight();keepInView();};
  // Fenêtre ou panneau redimensionné : la hauteur suit la nouvelle largeur. Déjà
  // à la bonne hauteur, on n'y touche pas : la fiche dirait la sienne en retard.
  const view = host.ownerDocument.defaultView;
  if(view?.ResizeObserver) new view.ResizeObserver(() => {
    if(input.clientWidth && input.clientWidth!==lastWidth) sizeHeight();
  }).observe(input);
  // La bulle grandit vers la droite et vers le bas depuis la position choisie
  // par l'hôte : un décalage la ramène dans la fenêtre sans toucher left/top.
  const keepInView = () => {
    host.style.translate="";
    const rect=host.getBoundingClientRect();
    if(!rect.width)return;
    const view=host.ownerDocument.documentElement;
    const dx=Math.max(8-rect.left,Math.min(0,view.clientWidth-8-rect.right));
    const dy=Math.max(8-rect.top,Math.min(0,(host.ownerDocument.defaultView?.innerHeight || view.clientHeight)-8-rect.bottom));
    if(dx||dy)host.style.translate=`${Math.round(dx)}px ${Math.round(dy)}px`;
  };
  input.oninput = () => {status.textContent="";fit();options.onChange?.(input.value);};
  input.onkeydown = event => {
    event.stopPropagation();
    if(event.key==="Enter"&&!event.shiftKey&&!event.isComposing){
      event.preventDefault();
      const send = (event.metaKey||event.ctrlKey) && options.onKeep || options.onChat || options.onKeep;
      send?.(input.value);
    }
    if(event.key==="Escape"){event.preventDefault();options.onDismiss?.(input.value);}
  };
  host.querySelector<HTMLButtonElement>(".note-keep")?.addEventListener("click",()=>options.onKeep?.(input.value));
  host.querySelector<HTMLButtonElement>(".note-chat")?.addEventListener("click",()=>options.onChat?.(input.value));
  dropButton?.addEventListener("click",()=>options.onDelete?.());
  if(options.mark){
    const markOptions=options.mark;
    const asKind=(value: string|undefined): MarkKind|null=>value==="hl"||value==="ul"||value==="st"?value:null;
    let kind: MarkKind=asKind(markOptions.kind) || "hl", color=markOptions.color;
    const paint=()=>{
      host.querySelectorAll<HTMLButtonElement>(".atelier-mark-kind").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.kind===kind)));
      host.querySelectorAll<HTMLButtonElement>(".atelier-mark-swatch").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.color===color)));
    };
    host.querySelectorAll<HTMLButtonElement>(".atelier-mark-style button").forEach(button=>{
      button.onmousedown=e=>e.preventDefault();
      button.onclick=()=>{
        const nextKind=asKind(button.dataset.kind) || kind;
        const nextColor=button.dataset.color||color;
        if(nextKind===kind&&nextColor===color)return;
        kind=nextKind;color=nextColor;paint();markOptions.onChange(kind,color);
      };
    });
    paint();
  }
  return {input,status,fit,load,setKept,focus(){fit();input.focus({preventScroll:true});},busy(value:boolean){
    input.disabled=value;host.querySelectorAll("button").forEach(button=>button.disabled=value);
  }};
}
/** Une rangée de « ⋯ » : `sep` ouvre un groupe, `keys` se lit à droite. */
export type SelectionRow = {label: string; icon: string; act: string; keys?: string; sep?: boolean; run(): void};
/** La capsule d'une sélection : annoter, surligner ▾, et « ⋯ » pour le reste
 *  (souligner, barrer, coder, question rapide, joindre le passage seul). Une
 *  surface qui ne garde rien (noyau) montre directement ses gestes de chat. */
export function createSelectionActions(host: HTMLElement, options: {
  onAdd?(): void; onAnnotate?(): void; onAsk?(): void; onCode?(): void;
  onHighlight?(color: string): void; highlightColor?: string; colors?: readonly AnnotationColor[];
  /** Souligner / barrer (éditeur .docx). */
  onMark?(kind: "ul" | "st"): void; marks?: readonly ("ul" | "st")[];
  /** Les rangées de « ⋯ » quand la page a les siennes (lecteur PDF). */
  rows?: readonly SelectionRow[];
}) {
  host.classList.add("atelier-selection");host.replaceChildren();
  const doc=host.ownerDocument;
  const add=(label:string,html:string,action:()=>void,className="atelier-capsule",act="")=>{
    const button=doc.createElement("button");button.type="button";button.className=className;
    if(act)button.dataset.act=act;
    button.setAttribute("aria-label",label);button.title=label;button.innerHTML=html;
    button.onmousedown=e=>e.preventDefault();button.onclick=e=>{e.stopPropagation();action();};host.appendChild(button);return button;
  };
  /** Un volet de la capsule (teintes, « ⋯ ») : ouvert au clic, fermé par Échap,
   *  un choix ou la perte du clavier ; toujours entier dans la fenêtre. Il naît
   *  dessous, ou au-dessus quand la capsule est elle-même au-dessus du passage
   *  (`data-side="top"`, posé par qui la place) : jamais sur ce qu'on a choisi. */
  const flyout=(group:HTMLElement,toggle:HTMLButtonElement,panel:HTMLElement)=>{
    // Le clavier peut être resté dans le texte (Safari ne le donne pas à un
    // bouton cliqué) : ouvert, le volet écoute toute la page.
    let byKeys=false;
    const away=(event:Event)=>{if(!group.contains(event.target as Node))close();};
    const escape=(event:KeyboardEvent)=>{
      if(event.key!=="Escape")return;
      event.preventDefault();event.stopPropagation();
      const active=doc.activeElement as HTMLElement;
      if(group.contains(active)){if(byKeys)toggle.focus();else active.blur();}   // le clavier revient d'où il venait
      close();
    };
    const close=()=>{
      panel.hidden=true;toggle.setAttribute("aria-expanded","false");
      doc.removeEventListener("pointerdown",away,true);doc.removeEventListener("keydown",escape,true);
    };
    toggle.setAttribute("aria-expanded","false");panel.hidden=true;
    toggle.onclick=event=>{
      event.stopPropagation();
      if(!panel.hidden){close();return;}
      byKeys=event.detail===0;
      panel.hidden=false;toggle.setAttribute("aria-expanded","true");
      doc.addEventListener("pointerdown",away,true);doc.addEventListener("keydown",escape,true);
      panel.style.top="";panel.style.bottom="";panel.style.translate="0px 0";
      const rect=panel.getBoundingClientRect(), width=doc.documentElement.clientWidth, height=doc.defaultView?.innerHeight || Infinity;
      const under=rect.bottom<=height-8, over=group.getBoundingClientRect().top-rect.height-8>=8;
      panel.style.translate=`${Math.max(0,8-rect.left)-Math.max(0,rect.right-width+8)}px 0`;
      if(over&&(!under||toggle.closest<HTMLElement>("[data-side]")?.dataset.side==="top")){panel.style.top="auto";panel.style.bottom="calc(100% + 8px)";}
      if(byKeys)panel.querySelector("button")?.focus();
    };
    group.addEventListener("keydown",event=>{
      if(panel.hidden)return;
      const step=event.key==="ArrowDown"||event.key==="ArrowRight"?1:event.key==="ArrowUp"||event.key==="ArrowLeft"?-1:0;
      if(!step)return;
      event.preventDefault();event.stopPropagation();
      const items=[...panel.querySelectorAll("button")], at=items.indexOf(doc.activeElement as HTMLButtonElement);
      items[(at+step+items.length)%items.length]?.focus();
    });
    group.addEventListener("focusout",event=>{if(event.relatedTarget&&!group.contains(event.relatedTarget as Node))close();});
    return close;
  };
  const chevron='<path d="m7 10 5 5 5-5"/>';
  if(options.onAnnotate) add(noteWords.annotate,icon24(annotationIcons.note),options.onAnnotate,"atelier-capsule","annotate");
  if(options.onHighlight) {
    const colors=options.colors || annotationColors;
    let color=colors.find(c=>c.name===(selectionColors.get(doc) || options.highlightColor))?.name || "amber";
    const group=doc.createElement("div");group.className="atelier-highlight-actions";
    const mark=add("Surligner",icon24(markIcons.hl),()=>apply(color),"atelier-capsule","highlight");
    const toggle=add("Choisir la couleur du surlignage",icon24(chevron),()=>{},"atelier-capsule atelier-color-toggle");
    const palette=doc.createElement("div");palette.className="atelier-color-palette";
    palette.setAttribute("role","group");palette.setAttribute("aria-label","Couleur du surlignage");
    const close=flyout(group,toggle,palette);
    function paint(){
      const selected=colors.find(c=>c.name===color)!;
      mark.style.setProperty("--annotation-color",selected.value.replace(".40","1"));
      mark.title=`Surligner — ${selected.label}`;
      palette.querySelectorAll("button").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.color===color)));
    }
    function apply(name:string){color=name;selectionColors.set(doc,color);paint();close();options.onHighlight?.(color);}
    for(const entry of colors){
      const swatch=add(`Surligner en ${entry.label.toLowerCase()}`,"",()=>apply(entry.name),"atelier-swatch");
      swatch.dataset.color=entry.name;swatch.style.setProperty("--annotation-color",entry.value.replace(".40","1"));palette.append(swatch);
    }
    group.append(mark,toggle,palette);host.append(group);paint();
  }
  const rest: SelectionRow[] = [...options.rows || []];
  if(options.onMark) for(const kind of options.marks || ["ul"] as const) rest.push({label:markLabels[kind],icon:markIcons[kind],act:kind,run:()=>options.onMark?.(kind)});
  if(options.onCode) rest.push({label:"Coder",icon:annotationIcons.code,act:"code",run:options.onCode});
  if(options.onAsk) rest.push({label:"Question rapide",icon:annotationIcons.ask,act:"ask",run:options.onAsk});
  if(options.onAdd) rest.push({label:noteWords.chat,icon:annotationIcons.chat,act:"add",run:options.onAdd});
  if(!options.onAnnotate && !options.onHighlight) {
    for(const item of rest.reverse()) add(item.label,icon24(item.icon),item.run,"atelier-capsule",item.act);
    return;
  }
  if(!rest.length) return;
  // « ⋯ » porte l'état d'un ajout au chat (data-state busy / done / error),
  // que l'hôte pose pendant l'envoi : la capsule ne reste pas muette (PDF-05).
  const group=doc.createElement("div");group.className="atelier-more-actions";
  const more=add("Autres actions",icon24('<circle cx="5" cy="12" r=".9"/><circle cx="12" cy="12" r=".9"/><circle cx="19" cy="12" r=".9"/>')
    + '<svg class="atelier-capsule-done" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+annotationIcons.check+'</svg>',()=>{},"atelier-capsule","more");
  more.setAttribute("aria-haspopup","menu");
  const menu=doc.createElement("div");menu.className="atelier-more-menu";menu.setAttribute("role","menu");
  const close=flyout(group,more,menu);
  for(const item of rest){
    const row=add(item.label,icon24(item.icon)+"<span>"+item.label+"</span>"+(item.keys?"<kbd data-keys>"+item.keys+"</kbd>":""),()=>{close();item.run();},"atelier-more-row",item.act);
    row.setAttribute("role","menuitem");row.removeAttribute("title");
    if(item.sep)menu.append(Object.assign(doc.createElement("hr"),{className:"atelier-more-sep"}));
    menu.append(row);
  }
  group.append(more,menu);host.append(group);
}
export * from "./annotation_notes";
export {passageAt} from "./latex/sync_words";
