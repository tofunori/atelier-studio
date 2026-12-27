import * as React from "react"
import { flushSync } from "react-dom"
import { Search, X } from "lucide-react"

import { Button } from "@/components/shadcn/button"
import { Tooltip } from "@/components/ui/Tooltip"

type GallerySearchProps = {
  value: string
  onChange: (value: string) => void
  /** On cherche : dans un panneau étroit, le champ prend alors toute la barre. */
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** Un menu ouvert, une question ou une figure en grand gardent leur clavier. */
function keyboardTaken(target: HTMLElement | null) {
  return document.getElementById("lb")?.classList.contains("show") === true
    || target?.closest('[role="menu"],[role="alertdialog"],[role="listbox"]:not(#grid)') != null
}

/**
 * La recherche de la Galerie : un champ posé dans la barre, le `.doc-field` des
 * documents. Quand le panneau est trop étroit pour lui (styles.css), il laisse
 * sa place à une loupe, qui l'ouvre sur toute la barre.
 */
export function GallerySearch({ value, onChange, open, onOpenChange }: GallerySearchProps) {
  const inputRef = React.useRef<HTMLInputElement>(null)
  const triggerRef = React.useRef<HTMLButtonElement>(null)

  // Le champ étroit n'est affiché qu'une fois ouvert : le focus vient après.
  const enter = () => {
    flushSync(() => onOpenChange(true))
    inputRef.current?.focus()
    inputRef.current?.select()
  }
  const leave = () => {
    flushSync(() => onOpenChange(false))
    triggerRef.current?.focus()
    if (document.activeElement === inputRef.current) inputRef.current?.blur()
  }
  const clearOrLeave = () => {
    if (!value) return leave()
    onChange("")
    inputRef.current?.focus()
  }

  const enterRef = React.useRef(enter)
  enterRef.current = enter
  React.useEffect(() => {
    const onSlash = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return
      if (target?.matches("input, textarea, select") || target?.isContentEditable || keyboardTaken(target)) return
      event.preventDefault()
      enterRef.current()
    }
    document.addEventListener("keydown", onSlash)
    return () => document.removeEventListener("keydown", onSlash)
  }, [])

  return (
    <div
      className="gallery-search"
      role="search"
      data-gallery-command-group="search"
      onFocus={(event) => { if (event.target === inputRef.current) onOpenChange(true) }}
      onBlur={(event) => {
        // Une autre fenêtre passe devant : le champ garde sa place et son curseur.
        if (document.activeElement === event.target || event.currentTarget.contains(event.relatedTarget)) return
        onOpenChange(false)
      }}
    >
      <Tooltip label={value ? "Modifier la recherche" : "Rechercher (/)"}>
        <Button
          ref={triggerRef}
          className="gallery-search-trigger"
          variant="ghost"
          size="icon-sm"
          data-gallery-command="search-trigger"
          data-gallery-active={value ? "true" : undefined}
          aria-label={value ? `Rechercher : ${value}` : "Rechercher"}
          onClick={enter}
        >
          <Search />
        </Button>
      </Tooltip>
      <div className="gallery-search-field">
        <input
          ref={inputRef}
          className="doc-field"
          type="search"
          data-gallery-command="search"
          aria-label="Rechercher des fichiers"
          placeholder="Nom ou dossier…"
          spellCheck={false}
          autoComplete="off"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return
            event.preventDefault()
            event.stopPropagation()
            clearOrLeave()
          }}
        />
        {/* Pas `:focus` : WebKit cesse de le reconnaître quand la fenêtre passe derrière. */}
        {!value && !open && <kbd className="gallery-search-key" aria-hidden="true">/</kbd>}
        {(value || open) && (
          <Button
            className="gallery-search-clear"
            variant="ghost"
            size="icon-xs"
            data-empty={value ? undefined : ""}
            aria-label={value ? "Effacer la recherche" : "Fermer la recherche"}
            onMouseDown={(event) => event.preventDefault()}
            onClick={clearOrLeave}
          >
            <X />
          </Button>
        )}
      </div>
    </div>
  )
}
