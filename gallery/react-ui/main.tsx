import { GalleryViewSwitch, GalleryPresentation } from "./GalleryPresentation"
import { ProjectFolderMenu, type FolderMenuState } from "../../src/components/ProjectFolderMenu"
import * as React from "react"
import { createRoot } from "react-dom/client"
import {
  ArrowDownUp,
  Check,
  ChevronDown,
  Ellipsis,
  Filter,
  Folders,
  FolderTree,
  LayoutGrid,
  NotebookPen,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Star,
  Trash2,
  X,
} from "lucide-react"

import { Button } from "@/components/shadcn/button"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@/components/shadcn/alert-dialog"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/shadcn/dropdown-menu"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/shadcn/input-group"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/shadcn/popover"
import { Switch } from "@/components/shadcn/switch"
import { Separator } from "@/components/shadcn/separator"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/shadcn/sheet"
import { ToggleGroup, ToggleGroupItem } from "@/components/shadcn/toggle-group"
import { Spinner } from "@/components/shadcn/spinner"
import { Tooltip, TooltipProvider } from "@/components/ui/Tooltip"

import "./styles.css"

type LegacyOption = { value: string; label: string }
type LegacyMenuItem = { key: string; label: string; active: boolean; element: HTMLElement }
import type {GalleryFileType, GalleryFileTypePreset, GalleryFileTypeState, GalleryFileTypeAdapter, GalleryFolderNode, GallerySelectionState, GallerySelectionAdapter} from "../src/contracts/gallery"
type ConfirmRequest = { message: string; acceptLabel: string; resolve: (accepted: boolean) => void }
type ConfirmPresentation = {
  title: string
  description?: string
  acceptLabel: string
  destructive?: boolean
}

declare global {
  interface Window {
    __galleryConfirm?: (message: string, acceptLabel?: string) => Promise<boolean>
    __galleryFileTypes?: GalleryFileTypeAdapter
    __gallerySelection?: GallerySelectionAdapter
  }
}

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null

/** Les dossiers rattachés au projet, tenus par l'app hôte. Un seul dossier : il
 *  n'y a rien à choisir, la barre n'affiche pas de bouton et le menu « … » garde
 *  l'accès à leur gestion. */
function useProjectFolders() {
  const [state, setState] = React.useState<FolderMenuState | null>(null);
  const parentOrigin = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (window.parent === window) return;
    const receive = (event: MessageEvent) => {
      if (event.source !== window.parent || event.data?.type !== "atelier-folder-state") return;
      if (parentOrigin.current !== null && event.origin !== parentOrigin.current) return;
      const next = event.data.state;
      if (!next || !Array.isArray(next.folders) || typeof next.selected !== "string" || typeof next.label !== "string" || typeof next.manageLabel !== "string" || !next.folders.every((f: {path?: unknown; name?: unknown}) => f && typeof f.path === "string" && typeof f.name === "string")) return;
      parentOrigin.current = event.origin;
      setState(next);
    };
    window.addEventListener("message", receive);
    window.parent.postMessage({ type: "atelier-folder-ready" }, "*");
    return () => window.removeEventListener("message", receive);
  }, []);
  const send = (message: object) => { if (parentOrigin.current) window.parent.postMessage(message, parentOrigin.current === "null" ? "*" : parentOrigin.current); };
  return {
    state,
    several: (state?.folders.length ?? 0) > 1,
    select: (path: string) => send({ type: "atelier-folder-select", path }),
    manage: () => send({ type: "atelier-folder-manage" }),
  };
}

function clickLegacy(id: string) {
  get<HTMLElement>(id)?.click()
}

function selectOptions(id: string): LegacyOption[] {
  const select = get<HTMLSelectElement>(id)
  return select ? [...select.options].map((option) => ({ value: option.value, label: option.text })) : []
}

function setSelect(id: string, value: string) {
  const select = get<HTMLSelectElement>(id)
  if (!select) return
  select.value = value
  select.dispatchEvent(new Event("change", { bubbles: true }))
}

function legacyItems(menuId: string, selector: string): LegacyMenuItem[] {
  return [...document.querySelectorAll<HTMLElement>(`#${menuId} ${selector}`)].map((element, index) => ({
    key: element.dataset.pick ?? element.dataset.wfpick ?? element.dataset.rec ?? element.dataset.cat ?? element.dataset.fmt ?? String(index),
    label: (element instanceof HTMLInputElement ? element.closest("label")?.textContent : element.textContent)
      ?.replace(/\s+/g, " ").trim() || "Option",
    active: (element instanceof HTMLInputElement && element.checked)
      || element.classList.contains("on")
      || element.closest(".mi")?.classList.contains("on") === true,
    element,
  }))
}

function stripLegacyCount(label: string) {
  return label.replace(/\s+\d+$/, "").trim()
}

/** Bouton Dossier (2026-11-16) : le dossier montré, et un menu des dossiers
 *  de premier niveau avec leur nombre de fichiers. Le dossier choisi déplie ses
 *  sous-dossiers. Un dossier montre tout son contenu, formats compris. */
function GalleryFolderMenu({ state }: { state: GalleryFileTypeState }) {
  const tree = state.folderTree
  const current = state.folder ?? ""
  if (!tree || tree.folders.length === 0) return null
  const flat = tree.folders.flatMap(node => [node, ...node.children])
  const selected = flat.find(node => node.path === current)
  const openTop = tree.folders.find(node => current === node.path || current.startsWith(node.path + "/"))
  const pick = (path: string) => window.__galleryFileTypes?.setFolder?.(path)
  const item = (node: GalleryFolderNode, nested: boolean) => (
    <DropdownMenuCheckboxItem key={node.path} closeOnClick checked={current === node.path} onClick={() => pick(node.path)}
      className={nested ? "gallery-folder-item gallery-folder-sub" : "gallery-folder-item"} data-gallery-folder={node.path} title={node.path}>
      <span className="gallery-folder-name">{node.label}</span><span className="gallery-folder-count">{node.count}</span>
    </DropdownMenuCheckboxItem>
  )
  return (
    <DropdownMenu modal={false}>
      <Tooltip label={selected ? `Dossier : ${selected.path}` : "Dossiers"}>
        <DropdownMenuTrigger render={
          <Button variant="ghost" size="sm" data-gallery-command="folder" data-gallery-folder-active={selected ? "true" : undefined}
            aria-label={selected ? `Dossier ${selected.label}, ${selected.count} fichiers` : "Dossiers"}>
            <FolderTree data-icon="inline-start"/>
            <span className="gallery-folder-label">{selected ? selected.label : "Tout le projet"}</span>
            {selected && <span className="gallery-folder-count">{selected.count}</span>}
            <ChevronDown data-icon="inline-end"/>
          </Button>
        }/>
      </Tooltip>
      <DropdownMenuContent align="start" className="gallery-refined-menu gallery-folder-menu">
        <DropdownMenuGroup>
          <DropdownMenuCheckboxItem closeOnClick checked={!current} onClick={() => pick("")} className="gallery-folder-item" data-gallery-folder="">
            <span className="gallery-folder-name">Tout le projet</span><span className="gallery-folder-count">{tree.total}</span>
          </DropdownMenuCheckboxItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator/>
        <DropdownMenuGroup>
          {tree.folders.flatMap(node => [item(node, false), ...(openTop === node ? node.children.map(child => item(child, true)) : [])])}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function GalleryFileTypePanel({ state, folder, collectionItems }: {
  state: GalleryFileTypeState; folder: HTMLSelectElement | null; collectionItems: LegacyMenuItem[]
}) {
  const [expanded, setExpanded] = React.useState(false)
  const [query, setQuery] = React.useState("")
  const [saving, setSaving] = React.useState(false)
  const [name, setName] = React.useState("")
  const adapter = window.__galleryFileTypes
  const active = state.types.filter(type => type.active).map(type => type.key)
  // Un format actif reste visible dans la liste courte même s'il n'est pas
  // épinglé (JPG et Vidéo le sont par défaut) : sinon il filtre en silence
  // derrière « Plus… » et « LaTeX seul » affichait encore les vidéos. Il reste
  // affiché après avoir été décoché, jusqu'à la fermeture du panneau.
  const [revealed] = React.useState(() => new Set<string>())
  active.forEach(key => revealed.add(key))
  const pinned = new Set(state.pinned)
  const visibleTypes = state.types.filter(type => (expanded || pinned.has(type.key) || revealed.has(type.key))
    && (!query || type.label.toLowerCase().includes(query.toLowerCase())))
  const visible = new Set(visibleTypes.map(type => type.key))
  const statusNames: Record<string,string> = {"":"Tous",draft:"Brouillon",candidate:"Candidat",final:"Final",rejected:"Rejeté"}
  const workflow = legacyItems("wfMenu", "[data-wfpick]").map(item => ({...item,label:statusNames[item.key] ?? stripLegacyCount(item.label)}))
  const preset = state.presets.find(item => item.active && item.custom) ?? state.presets.find(item => item.active)
  const save = () => { if (name.trim()) { adapter?.savePreset(name.trim()); setSaving(false); setName("") } }
  return <>
    <PopoverHeader className="gallery-filter-panel-head">
      <PopoverTitle>Filtres</PopoverTitle>
      <Button variant="ghost" size="xs" onClick={() => adapter?.resetFilters()}>Réinitialiser</Button>
    </PopoverHeader>
    <PopoverDescription className="tw:sr-only">Formats, collections et statut des fichiers</PopoverDescription>
    <div className="gallery-filter-scroll gallery-compact-filters" data-gallery-file-type-panel>
      <div className="gallery-filter-field"><span>Vue enregistrée</span>
        <Select modal={false} value={preset?.id ?? "custom"} onValueChange={value => { if(typeof value === "string" && value !== "custom") adapter?.applyPreset(value) }}>
          <SelectTrigger size="sm" aria-label="Vue enregistrée"><SelectValue>{preset?.label || "Personnalisée"}</SelectValue></SelectTrigger>
          <SelectContent className="gallery-filter-select" align="end" alignItemWithTrigger={false} sideOffset={5}><SelectGroup><SelectItem value="custom">Personnalisée</SelectItem>{state.presets.map(item => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}</SelectGroup></SelectContent>
        </Select>
      </div>
      <div className="gallery-format-heading"><span>Formats</span><Button variant="ghost" size="xs" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "Moins" : "Plus…"}</Button></div>
      <ToggleGroup multiple value={active} onValueChange={values => {
        adapter?.setActive([...active.filter(key => !visible.has(key)), ...values.filter(key => visible.has(key))])
      }} className="gallery-format-chips" aria-label="Formats de fichiers">
        {visibleTypes.map(type =>
          <ToggleGroupItem key={type.key} value={type.key} size="sm" data-gallery-quick-type={type.key} data-gallery-file-type={type.key}>{type.label}</ToggleGroupItem>)}
      </ToggleGroup>
      {expanded && <><InputGroup><InputGroupInput aria-label="Rechercher un format" placeholder="Rechercher un format…" value={query} onChange={e => setQuery(e.target.value)}/></InputGroup>
        <details className="gallery-pin-types"><summary>Formats épinglés</summary><ToggleGroup multiple value={state.pinned} onValueChange={values => adapter?.setPinned(values)} className="gallery-format-chips" aria-label="Formats épinglés">{state.types.map(type => <ToggleGroupItem key={type.key} value={type.key} size="xs"><Star/>{type.label}</ToggleGroupItem>)}</ToggleGroup></details></>}
      <div className="gallery-filter-field"><span>Favoris seulement</span><Switch aria-label="Favoris seulement" checked={get("favChip")?.classList.contains("on") === true} onCheckedChange={() => clickLegacy("favChip")}/></div>
      {(state.archiveCount ?? 0) > 0 && <div className="gallery-filter-field"><span>Archives <span className="gallery-filter-hint">{state.archiveCount}</span></span><Switch aria-label="Afficher les archives" data-gallery-archives checked={state.archives === true} onCheckedChange={checked => adapter?.setArchives?.(checked)}/></div>}
      <div className="gallery-filter-field"><span>Statut</span><Select modal={false} value={workflow.find(item => item.active)?.key || ""} onValueChange={value => workflow.find(item => item.key === value)?.element.click()}><SelectTrigger size="sm" aria-label="Filtrer par statut"><SelectValue>{workflow.find(item => item.active)?.label || "Tous"}</SelectValue></SelectTrigger><SelectContent className="gallery-filter-select" align="end" alignItemWithTrigger={false} sideOffset={5}><SelectGroup>{workflow.map(item => <SelectItem key={item.key} value={item.key}>{item.label}</SelectItem>)}</SelectGroup></SelectContent></Select></div>
      <div className="gallery-filter-field"><span>Collection</span><Select modal={false} value={collectionItems.find(item => item.active)?.key || ""} onValueChange={value => { if(!value) get("collMenu")?.querySelector<HTMLElement>("[data-clear]")?.click(); else collectionItems.find(item => item.key === value)?.element.click() }}><SelectTrigger size="sm" aria-label="Filtrer par collection"><SelectValue>{stripLegacyCount(collectionItems.find(item => item.active)?.label || "Toutes")}</SelectValue></SelectTrigger><SelectContent className="gallery-filter-select" align="end" alignItemWithTrigger={false} sideOffset={5}><SelectGroup><SelectItem value="">Toutes</SelectItem>{collectionItems.map(item => <SelectItem key={item.key} value={item.key}>{stripLegacyCount(item.label)}</SelectItem>)}</SelectGroup></SelectContent></Select></div>
      <Separator/>
      {saving ? <InputGroup><InputGroupInput aria-label="Nom de la vue" placeholder="Nom de la vue…" value={name} onChange={e => setName(e.target.value)} onKeyDown={e => { if(e.key === "Enter") save(); if(e.key === "Escape") {e.stopPropagation();setSaving(false)} }} autoFocus/><InputGroupAddon align="inline-end"><InputGroupButton disabled={!name.trim()} onClick={save}>Enregistrer</InputGroupButton></InputGroupAddon></InputGroup> : <Button variant="ghost" size="sm" className="tw:justify-start" data-gallery-new-preset onClick={() => setSaving(true)}><Plus/>Enregistrer cette vue…</Button>}
      {preset?.custom && <Button variant="ghost" size="xs" onClick={() => adapter?.removePreset(preset.id)}><Trash2/>Supprimer cette vue</Button>}
    </div>
  </>
}

function presentConfirmation(request: ConfirmRequest): ConfirmPresentation {
  const singleTrash = request.message.match(/^Déplacer dans la corbeille \?\s+(.+)$/)
  if (singleTrash) {
    const path = singleTrash[1]
    const parts = path.split("/")
    const fileName = parts.pop() || path
    const folder = parts.join("/")
    return {
      title: `Déplacer « ${fileName} » dans la corbeille ?`,
      description: folder
        ? `Il quitte ${folder}. Vous pourrez le récupérer dans la corbeille.`
        : "Il quitte le projet. Vous pourrez le récupérer dans la corbeille.",
      acceptLabel: "Déplacer dans la corbeille",
      destructive: true,
    }
  }

  const bulkTrash = request.message.match(/^(\d+) fichier\(s\) → corbeille \?$/)
  if (bulkTrash) {
    const count = Number(bulkTrash[1])
    return {
      title: `Déplacer ${count} ${count === 1 ? "fichier" : "fichiers"} dans la corbeille ?`,
      description: `${count === 1 ? "Ce fichier quitte" : "Ces fichiers quittent"} le projet. Vous pourrez ${count === 1 ? "le" : "les"} récupérer dans la corbeille.`,
      acceptLabel: "Déplacer dans la corbeille",
      destructive: true,
    }
  }

  return {
    title: request.message,
    acceptLabel: request.acceptLabel,
    destructive: ["Delete", "Discard", "Supprimer", "Abandonner"].includes(request.acceptLabel),
  }
}

function GalleryToolbar() {
  const [, refresh] = React.useReducer((value) => value + 1, 0)
  const nestedEscapeRef = React.useRef(false)
  const filterTriggerRef = React.useRef<HTMLButtonElement>(null)
  const selectionMoreRef = React.useRef<HTMLButtonElement>(null)
  const [searchOpen, setSearchOpen] = React.useState(false)
  const [filtersOpen, setFiltersOpen] = React.useState(false)
  // État de l'export, rendu dans la barre (le bouton hérité #exportSel est masqué)
  const projectFolders = useProjectFolders()
  const projectFolderMenu = projectFolders.several && projectFolders.state
    ? <ProjectFolderMenu state={projectFolders.state} onSelect={projectFolders.select} onManage={projectFolders.manage}/>
    : null
  const [exportState, setExportState] = React.useState<{ kind: "idle" | "running" } | { kind: "done"; count: number; path: string } | { kind: "error"; error: string }>({ kind: "idle" })
  const exportTimer = React.useRef(0)
  React.useEffect(() => () => window.clearTimeout(exportTimer.current), [])
  const runExport = (mode: string) => {
    const adapter = window.__gallerySelection
    if (!adapter) return
    window.clearTimeout(exportTimer.current)
    setExportState({ kind: "running" })
    void adapter.exportTo(mode).then((result) => {
      setExportState(result.ok ? { kind: "done", count: result.count, path: result.path } : { kind: "error", error: result.error })
      exportTimer.current = window.setTimeout(() => setExportState({ kind: "idle" }), 6000)
    })
  }
  const search = get<HTMLInputElement>("q")?.value ?? ""
  const sort = get<HTMLSelectElement>("sort")
  const folder = get<HTMLSelectElement>("folder")
  const favorite = get<HTMLElement>("favChip")
  const rescanning = get<HTMLElement>("rescan")?.classList.contains("spinning") === true
  const collectionItems = legacyItems("collMenu", "[data-pick]")
  const recentItems = legacyItems("recMenu", "[data-rec]")
  const fileTypeState = window.__galleryFileTypes?.getState() ?? {
    projectName: "ce projet",
    types: legacyItems("fmtMenu", "input[data-fmt]").map((item) => ({
      key: item.key, label: stripLegacyCount(item.label), active: item.active, pinned: false,
    })),
    pinned: [], presets: [], summary: "Types de fichiers",
  }
  const selection = window.__gallerySelection?.getState() ?? { rels: [], imageCount: 0 }
  const activeFilterCount = document.querySelectorAll("#activeChips [data-fx]").length
  const favoriteActive = favorite?.classList.contains("on") === true
  const currentSort = sort?.value ?? "mtime"
  const sortKey = currentSort.replace(/_(asc|desc)$/, "")
  const sortDescending = currentSort.endsWith("_desc") || (["size", "mtime", "btime", "rating"].includes(sortKey) && !currentSort.endsWith("_asc"))
  const setSort = (key: string, descending: boolean) => setSelect("sort", ["size", "mtime", "btime", "rating"].includes(key) ? key + (descending ? "" : "_asc") : key + (descending ? "_desc" : ""))
  React.useEffect(() => {
    const update = () => refresh()
    const observer = new MutationObserver(update)
    const observed = [
      get<HTMLElement>("activeChips"),
      get<HTMLElement>("densitySeg"),
      get<HTMLElement>("favChip"),
      get<HTMLElement>("rescan"),
      get<HTMLElement>("fmtMenu"),
      get<HTMLElement>("collMenu"),
      get<HTMLElement>("wfMenu"),
      get<HTMLElement>("recMenu"),
      get<HTMLElement>("selBar"),
    ].filter((element): element is HTMLElement => Boolean(element))
    observed.forEach((element) => observer.observe(element, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true,
    }))
    const legacyInputs = [get<HTMLInputElement>("q"), get<HTMLSelectElement>("sort"), get<HTMLSelectElement>("folder")]
      .filter((element): element is HTMLInputElement | HTMLSelectElement => Boolean(element))
    legacyInputs.forEach((element) => {
      element.addEventListener("input", update)
      element.addEventListener("change", update)
    })
    window.addEventListener("atelier-gallery-file-types-change", update)
    window.addEventListener("atelier-gallery-selection-change", update)
    document.documentElement.classList.add("gallery-react-mounted")
    document.documentElement.dataset.galleryUi = "shadcn-react-v1"
    return () => {
      observer.disconnect()
      legacyInputs.forEach((element) => {
        element.removeEventListener("input", update)
        element.removeEventListener("change", update)
      })
      window.removeEventListener("atelier-gallery-file-types-change", update)
      window.removeEventListener("atelier-gallery-selection-change", update)
      document.documentElement.classList.remove("gallery-react-mounted")
    }
  }, [])

  React.useEffect(() => {
    if (selection.rels.length) {
      setSearchOpen(false)
      setFiltersOpen(false)
    }
  }, [selection.rels.length])


  React.useEffect(() => {
    if (!filtersOpen) return
    const closeFiltersOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") { nestedEscapeRef.current = false; return }
      if ([...document.querySelectorAll<HTMLElement>('[role="menu"], [role="listbox"]:not(#grid)')].some(el => el.getClientRects().length > 0)) {
        nestedEscapeRef.current = true
        return
      }
      nestedEscapeRef.current = false
      event.preventDefault()
      event.stopPropagation()
      setFiltersOpen(false)
      requestAnimationFrame(() => filterTriggerRef.current?.focus())
    }
    window.addEventListener("keydown", closeFiltersOnEscape, true)
    return () => window.removeEventListener("keydown", closeFiltersOnEscape, true)
  }, [filtersOpen])

  React.useEffect(() => {
    const openSearch = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const isEditable = target?.matches("input, textarea, select") || target?.isContentEditable
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || isEditable) return
      event.preventDefault()
      setFiltersOpen(false)
      setSearchOpen(true)
    }
    document.addEventListener("keydown", openSearch)
    return () => document.removeEventListener("keydown", openSearch)
  }, [])

  const updateSearch = (value: string) => {
    const input = get<HTMLInputElement>("q")
    if (!input) return
    input.value = value
    input.dispatchEvent(new Event("input", { bubbles: true }))
  }

  if (selection.rels.length) {
    const selectionAdapter = window.__gallerySelection
    return (
      <div className="gallery-command-bar gallery-selection-command-bar doc-bar" role="toolbar" aria-label="Actions des fichiers sélectionnés" data-gallery-toolbar-state="selection">
        <GalleryViewSwitch/>
        <span className="doc-sep" aria-hidden="true"/>
        <div className="gallery-selection-count" aria-live="polite">
          <span>{selection.rels.length}<span className="gallery-selection-word"> sélectionné{selection.rels.length > 1 ? "s" : ""}</span></span>
        </div>
        <div className="doc-gap" />
        {selection.rels.length === 1 && (
          <Button className="gallery-selection-inline doc-text" variant="ghost" size="sm" data-gallery-selection-action="open" onClick={() => selectionAdapter?.open()}>Ouvrir</Button>
        )}
        {selection.imageCount >= 2 && (
          <Button className="gallery-selection-inline doc-text" variant="ghost" size="sm" data-gallery-selection-action="compare" onClick={() => selectionAdapter?.compare()}>Comparer</Button>
        )}
        <Button className="gallery-selection-inline doc-text" variant="ghost" size="sm" data-gallery-selection-action="collect" title="Ajouter à une collection" onClick={(event) => { event.stopPropagation(); selectionAdapter?.collect(event.currentTarget) }}>Collecter</Button>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger render={
            <Button className="gallery-selection-inline doc-text" variant="ghost" size="sm" data-gallery-selection-action="export" disabled={exportState.kind === "running"} onClick={(event) => event.stopPropagation()}>
              {exportState.kind === "running" && <Spinner data-icon="inline-start" />}
              Exporter <ChevronDown data-icon="inline-end" />
            </Button>
          } />
          <DropdownMenuContent align="end" className="tw:w-52">
            {(selectionAdapter?.exportModes() ?? []).map(({ mode, label }) => (
              <DropdownMenuItem key={mode} data-exp={mode} onClick={(event) => { event.stopPropagation(); runExport(mode) }}>{label}</DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {exportState.kind === "done" && (
          <Tooltip label={exportState.path}>
            <span className="gallery-export-status" role="status" tabIndex={0}>
              <Check aria-hidden="true" />
              {exportState.count} {exportState.count > 1 ? "fichiers exportés" : "fichier exporté"}
            </span>
          </Tooltip>
        )}
        {exportState.kind === "error" && (
          <span className="gallery-export-status" data-state="error" role="status">Échec de l’export : {exportState.error}</span>
        )}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger render={<Button ref={selectionMoreRef} variant="ghost" size="icon-sm" aria-label="Autres actions de sélection"><Ellipsis /></Button>} />
          <DropdownMenuContent align="end" className="tw:w-48">
            {/* Repli étroit : les mêmes actions que les boutons, affichées
                seulement quand la barre n'a plus la place de les porter (CSS).
                Elles s'ancrent sur le déclencheur ⋯ — pas sur l'item de menu,
                qui disparaît avec le menu avant que la position soit lue. */}
            <DropdownMenuGroup className="gallery-selection-overflow">
              {selection.rels.length === 1 && (
                <DropdownMenuItem onClick={() => selectionAdapter?.open()}>Ouvrir</DropdownMenuItem>
              )}
              {selection.imageCount >= 2 && (
                <DropdownMenuItem onClick={() => selectionAdapter?.compare()}>Comparer</DropdownMenuItem>
              )}
              {/* stopPropagation comme sur les boutons de la barre : le clic
                  remonte sinon jusqu'au listener global de la galerie, qui
                  referme aussitôt le menu hérité qu'on vient d'ouvrir. */}
              <DropdownMenuItem onClick={(event) => { event.stopPropagation(); selectionMoreRef.current && selectionAdapter?.collect(selectionMoreRef.current) }}>Ajouter à une collection</DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>Exporter</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {(selectionAdapter?.exportModes() ?? []).map(({ mode, label }) => (
                    <DropdownMenuItem key={mode} onClick={(event) => { event.stopPropagation(); runExport(mode) }}>{label}</DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </DropdownMenuGroup>
            <DropdownMenuSeparator className="gallery-selection-overflow" />
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => selectionAdapter?.hide()}>Masquer la sélection</DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem variant="destructive" onClick={() => selectionAdapter?.delete()}>
                <Trash2 data-icon="inline-start" /> Déplacer dans la corbeille
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Tooltip label="Effacer la sélection (Échap)">
          <Button variant="ghost" size="icon-sm" aria-label="Effacer la sélection" data-gallery-selection-action="clear" onClick={() => selectionAdapter?.clear()}>
            <X />
          </Button>
        </Tooltip>
      </div>
    )
  }

  return (
    <div className="gallery-command-bar doc-bar" role="toolbar" aria-label="Commandes de la galerie" data-gallery-toolbar-state="normal">
      {/* à gauche : ce que je regarde, et comment */}
      <GalleryViewSwitch/>
      <span className="doc-sep" aria-hidden="true"/>
      <div className="gallery-command-group" data-gallery-group="filter" role="group" aria-label="Filtrer la galerie">
        {projectFolderMenu}
        <GalleryFolderMenu state={fileTypeState}/>
        <Popover open={filtersOpen} onOpenChange={(open, details) => {
          if (!open && details.reason === "escape-key" && nestedEscapeRef.current) return
          setFiltersOpen(open)
          if (open) setSearchOpen(false)
        }}>
          <PopoverTrigger
            render={
              <Button
                ref={filterTriggerRef}
                variant="ghost"
                size="sm"
                data-gallery-command="filters"
                data-gallery-active={activeFilterCount ? "true" : undefined}
                aria-label={activeFilterCount ? `Filtres, ${activeFilterCount} actifs` : "Filtres"}
              >
                <Filter data-icon="inline-start" />
                {activeFilterCount > 0 && <span className="gallery-filter-count">{activeFilterCount}</span>}
              </Button>
            }
          />
          <PopoverContent
            align="start"
            sideOffset={6}
            finalFocus={filterTriggerRef}
            className="gallery-filter-popover tw:w-[min(320px,calc(100vw-24px))] tw:gap-0 tw:p-0"
          >
            <GalleryFileTypePanel
              state={fileTypeState}
              folder={folder}
              collectionItems={collectionItems}
            />
          </PopoverContent>
        </Popover>
        <Tooltip label="Favoris"><Button variant="ghost" size="icon-sm" data-gallery-command="favorites" aria-label="Favoris" aria-pressed={favoriteActive} data-gallery-active={favoriteActive ? "true" : undefined} onClick={() => clickLegacy("favChip")}><Star fill={favoriteActive ? "currentColor" : "none"}/></Button></Tooltip>
      </div>

      <div className="doc-gap" />

      {/* à droite : chercher, ranger, tenir à jour */}
      <div className="gallery-command-group" data-gallery-group="display" role="group" aria-label="Rechercher et ranger">
        <Popover open={searchOpen} onOpenChange={(open) => {
          setSearchOpen(open)
          if (open) setFiltersOpen(false)
        }}>
          <Tooltip label={search ? "Modifier la recherche" : "Rechercher (/)"}>
            <PopoverTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  data-gallery-command="search-trigger"
                  data-gallery-active={search ? "true" : undefined}
                  aria-label={search ? `Rechercher: ${search}` : "Rechercher"}
                  aria-pressed={searchOpen}
                >
                  <Search />
                </Button>
              }
            />
          </Tooltip>
          <PopoverContent align="end" sideOffset={6} className="gallery-search-popover tw:gap-0 tw:p-2">
            <PopoverTitle className="tw:sr-only">Rechercher des fichiers</PopoverTitle>
            <PopoverDescription className="tw:sr-only">Rechercher par nom de fichier ou dossier</PopoverDescription>
            <InputGroup data-gallery-command-group="search">
              <InputGroupInput
                aria-label="Rechercher des fichiers"
                data-gallery-command="search"
                placeholder="Nom ou dossier…"
                value={search}
                onChange={(event) => updateSearch(event.target.value)}
                autoFocus
              />
              <InputGroupAddon align="inline-start" aria-hidden="true"><Search /></InputGroupAddon>
              {search && (
                <InputGroupAddon align="inline-end">
                  <InputGroupButton size="icon-xs" aria-label="Effacer la recherche" onClick={() => updateSearch("")}><X /></InputGroupButton>
                </InputGroupAddon>
              )}
            </InputGroup>
          </PopoverContent>
        </Popover>
        <DropdownMenu modal={false}>
          <Tooltip label="Trier"><DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" data-gallery-command="sort" aria-label="Trier"><ArrowDownUp/></Button>}/></Tooltip>
          <DropdownMenuContent align="end" className="gallery-refined-menu tw:w-48"><DropdownMenuGroup><DropdownMenuLabel>Trier par</DropdownMenuLabel>{[{value:"name",label:"Nom"},{value:"type",label:"Type"},{value:"mtime",label:"Modification"},{value:"btime",label:"Création"},{value:"size",label:"Taille"},{value:"status",label:"Statut"},{value:"rating",label:"Note"}].map(option => <DropdownMenuCheckboxItem key={option.value} checked={sortKey === option.value} onClick={() => setSort(option.value, sortDescending)}>{option.label}</DropdownMenuCheckboxItem>)}</DropdownMenuGroup><DropdownMenuSeparator/><DropdownMenuGroup><DropdownMenuCheckboxItem checked={!sortDescending} onClick={() => setSort(sortKey,false)}>Ordre croissant</DropdownMenuCheckboxItem><DropdownMenuCheckboxItem checked={sortDescending} onClick={() => setSort(sortKey,true)}>Ordre décroissant</DropdownMenuCheckboxItem></DropdownMenuGroup></DropdownMenuContent>
        </DropdownMenu>
        <GalleryPresentation/>
        <Tooltip label={rescanning ? "Actualisation…" : "Rescanner la galerie"}><Button variant="ghost" size="icon-sm" disabled={rescanning} onClick={() => clickLegacy("rescan")} data-gallery-command="rescan" aria-label="Rescanner la galerie">{rescanning ? <Spinner/> : <RefreshCw/>}</Button></Tooltip>
        <DropdownMenu modal={false}>
          <Tooltip label="Autres actions">
            <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" data-gallery-command="tools" aria-label="Autres actions"><Ellipsis /></Button>} />
          </Tooltip>
          <DropdownMenuContent align="end" className="gallery-refined-menu tw:w-48">
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => clickLegacy("viewChip")}><Settings data-icon="inline-start" /> Réglages de la galerie…</DropdownMenuItem>
              {projectFolders.state && !projectFolders.several && (
                <DropdownMenuItem onClick={() => requestAnimationFrame(projectFolders.manage)}><Folders data-icon="inline-start" /> {projectFolders.state.manageLabel}…</DropdownMenuItem>
              )}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => clickLegacy("boardChip")}><LayoutGrid data-icon="inline-start" /> Tableau blanc</DropdownMenuItem>
              <DropdownMenuItem onClick={() => clickLegacy("notesChip")}><NotebookPen data-icon="inline-start" /> Notes</DropdownMenuItem>
            </DropdownMenuGroup>
            {recentItems.length > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>Fichiers récents</DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      <DropdownMenuGroup>
                        {recentItems.map((item) => (
                          <DropdownMenuItem key={item.key} onClick={() => item.element.click()}>{item.label}</DropdownMenuItem>
                        ))}
                      </DropdownMenuGroup>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                </DropdownMenuGroup>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}

function GalleryConfirmDialog() {
  const [request, setRequest] = React.useState<ConfirmRequest | null>(null)
  const requestRef = React.useRef<ConfirmRequest | null>(null)

  const settle = React.useCallback((accepted: boolean) => {
    const current = requestRef.current
    if (!current) return
    requestRef.current = null
    setRequest(null)
    current.resolve(accepted)
  }, [])

  React.useEffect(() => {
    window.__galleryConfirm = (message, acceptLabel = "Supprimer") =>
      new Promise<boolean>((resolve) => {
        if (requestRef.current) requestRef.current.resolve(false)
        const next = { message, acceptLabel, resolve }
        requestRef.current = next
        setRequest(next)
      })
    return () => {
      delete window.__galleryConfirm
      if (requestRef.current) requestRef.current.resolve(false)
      requestRef.current = null
    }
  }, [])

  const presentation = request ? presentConfirmation(request) : null

  return (
    <AlertDialog open={Boolean(request)} onOpenChange={(nextOpen) => { if (!nextOpen) settle(false) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          {presentation?.destructive && (
            <AlertDialogMedia variant="destructive">
              <Trash2 />
            </AlertDialogMedia>
          )}
          <AlertDialogTitle>{presentation?.title}</AlertDialogTitle>
          {presentation?.description && (
            <AlertDialogDescription>{presentation.description}</AlertDialogDescription>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter variant="plain">
          <AlertDialogCancel variant="ghost" onClick={() => settle(false)}>Annuler</AlertDialogCancel>
          <AlertDialogAction
            variant={presentation?.destructive ? "destructive" : "default"}
            data-gallery-confirm="accept"
            onClick={() => settle(true)}
          >
            {presentation?.acceptLabel || "Supprimer"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function GalleryInspector() {
  const [open, setOpen] = React.useState(document.body.classList.contains("has-insp"))
  const [modal, setModal] = React.useState(() => window.matchMedia("(max-width: 800px)").matches)
  const [title, setTitle] = React.useState(get<HTMLElement>("inspTitle")?.textContent || "Informations")
  const legacyInspectorRef = React.useRef(get<HTMLElement>("inspector"))

  const attachLegacyBody = React.useCallback((host: HTMLDivElement | null) => {
    const legacyBody = get<HTMLElement>("inspBody")
    if (legacyBody && host) host.appendChild(legacyBody)
  }, [])

  React.useLayoutEffect(() => {
    return () => {
      const legacyBody = get<HTMLElement>("inspBody")
      if (legacyBody && legacyInspectorRef.current) legacyInspectorRef.current.appendChild(legacyBody)
    }
  }, [])

  React.useEffect(() => {
    const sync = () => {
      const embedded = document.documentElement.classList.contains("emb")
      setOpen(!embedded && document.body.classList.contains("has-insp"))
      setTitle(get<HTMLElement>("inspTitle")?.textContent || "Informations")
    }
    const observer = new MutationObserver(sync)
    observer.observe(document.body, { attributes: true, attributeFilter: ["class"] })
    const legacyTitle = get<HTMLElement>("inspTitle")
    if (legacyTitle) observer.observe(legacyTitle, { childList: true, characterData: true, subtree: true })
    sync()
    return () => observer.disconnect()
  }, [])

  React.useEffect(() => {
    const media = window.matchMedia("(max-width: 800px)")
    const sync = () => setModal(media.matches)
    media.addEventListener("change", sync)
    sync()
    return () => media.removeEventListener("change", sync)
  }, [])

  return (
    <Sheet
      modal={modal}
      open={open}
      onOpenChange={(nextOpen, details) => {
        if (!nextOpen && details.reason === "escape-key") {
          details.cancel()
          details.allowPropagation()
          return
        }
        if (!nextOpen && document.body.classList.contains("has-insp")) clickLegacy("inspClose")
      }}
    >
      <SheetContent
        side="right"
        layer={modal ? "modal" : "panel"}
        showOverlay={modal}
        className="tw:gap-0 tw:p-0"
        style={{ width: "300px", maxWidth: "calc(100vw - 16px)" }}
      >
        <SheetHeader className="tw:border-b tw:border-border tw:pr-12">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription className="tw:sr-only">Métadonnées du fichier et actions de la galerie</SheetDescription>
        </SheetHeader>
        <div ref={attachLegacyBody} className="tw:flex tw:min-h-0 tw:flex-1 tw:flex-col" />
      </SheetContent>
    </Sheet>
  )
}

const mount = document.getElementById("gallery-react-toolbar")
if (mount) {
  createRoot(mount).render(
    <TooltipProvider>
      <GalleryToolbar />
      <GalleryConfirmDialog />
      <GalleryInspector />
    </TooltipProvider>,
  )
}
