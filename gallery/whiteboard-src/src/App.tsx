import {createWorkspaceSave} from '../../src/studio/core/workspace_save.ts'
import React, { useCallback, useState } from 'react'
import {
  Tldraw,
  DefaultFontStyle,
  type TLGeoShapeProps,
  type TLArrowShapeProps,
  getSnapshot,
  loadSnapshot,
  createShapeId,
  createBindingId,
  AssetRecordType,
  toRichText,
} from 'tldraw'
import 'tldraw/tldraw.css'
import { getAssetUrlsByImport } from '@tldraw/assets/imports.vite'
import './atelier.css'

// Icônes, polices et traductions embarquées (GAP-07) : rien ne vient de
// cdn.tldraw.com, le tableau reste entier hors connexion.
const assetUrls = getAssetUrlsByImport()
// Texte des formes en sans-serif sobre plutôt qu'en écriture manuscrite.
DefaultFontStyle.setDefaultValue('sans')

// Statut du tableau (GAP-05) : capsule sobre ; « nouvel essai » tourne en
// silence, seul un état qui demande un choix porte le point d'erreur.
type Notice = { text: string; busy?: boolean; error?: boolean; action?: { label: string; run: () => void } }

const POLL_MS = 1000
const LOAD_RETRY_MS = 3000

// Garde anti-écrasement (audit du 2026-10-18, problème 6) : le tableau reste
// en lecture seule et rien n'est enregistré avant un chargement réussi ;
// chaque sauvegarde porte la version chargée (`base`) et le serveur refuse
// (409) d'écraser un tableau changé ailleurs (autre fenêtre) depuis.
export default function App() {
  const [notice, setNotice] = useState<Notice | null>(null)

  const handleMount = useCallback((editor) => {
    let disposed = false
    // string-id -> TLShapeId mapping so arrows can reference earlier shapes
    const idMap = new Map()
    const resolveId = (str) => {
      if (!str) return undefined
      if (!idMap.has(str)) idMap.set(str, createShapeId())
      return idMap.get(str)
    }

    // ---- 1. Initial load ----
    let loaded = false
    const stop = new AbortController()
    let retry: number | undefined
    let autosave: ReturnType<typeof createWorkspaceSave> | undefined
    const say = (text: string | null, options: Omit<Notice, 'text'> = {}) => {
      setNotice(text == null ? null : { text, ...options })
    }
    // Thème d'Atelier (GAP-02) : le pont atelier_theme.js pose color-scheme
    // sur la racine ; hors d'Atelier (aucun thème reçu), tldraw suit le système.
    const syncTheme = () => {
      const root = document.documentElement
      const colorScheme = root.dataset.atelierTheme
        ? (root.style.colorScheme === 'light' ? 'light' : 'dark')
        : 'system'
      if (editor.user.getUserPreferences().colorScheme !== colorScheme) {
        editor.user.updateUserPreferences({ colorScheme })
      }
    }
    syncTheme()
    window.addEventListener('atelier-theme-applied', syncTheme)
    editor.updateInstanceState({ isReadonly: true })
    const load = () => {
      fetch('/board/load', { signal: stop.signal })
        .then((r) => {
          if (r.status === 422) {
            if (!disposed) say('Tableau illisible. Le fichier reste intact.', { error: true })
            return null
          }
          if (!r.ok) throw new Error('bad status ' + r.status)
          return r.json()
        })
        .then((data) => {
          if (disposed || data === null) return
          if (!data || typeof data.version !== 'string' || !data.version || !('snapshot' in data)) {
            throw new Error('réponse sans tableau ou version')
          }
          if (data.snapshot) {
            try {
              loadSnapshot(editor.store, data.snapshot)
            } catch (e) {
              // illisible pour tldraw : on n'écrase pas le fichier avec un
              // tableau vide, il reste en lecture seule
              console.warn('load_snapshot failed', e)
              say('Tableau illisible : rien ne sera enregistré par-dessus.', { error: true })
              return
            }
          }
          autosave = createWorkspaceSave({
            kind: 'board', version: data.version, notice: say,
            read: () => ({snapshot: getSnapshot(editor.store)}),
          })
          loaded = true
          // /board/poll vide la file. Une commande reçue avant loadSnapshot
          // serait appliquée à un tableau provisoire, puis perdue.
          pollTimer = setTimeout(poll, POLL_MS)
          editor.updateInstanceState({ isReadonly: false })
          say(null)
        })
        .catch((e) => {
          if (disposed) return
          console.warn('board/load failed', e)
          say('Tableau non chargé, nouvel essai…', { busy: true })
          retry = window.setTimeout(load, LOAD_RETRY_MS)
        })
    }
    const unlisten = editor.store.listen(
      () => { if (loaded) autosave?.changed() },
      { scope: 'document' }
    )

    // ---- 2. Command polling ----
    const freeSpot = (w, h) => {
      const c = editor.getViewportPageBounds().center
      return { x: c.x - w / 2, y: c.y - h / 2 }
    }

    const runCommand = async (cmd) => {
      switch (cmd.type) {
        case 'add_image': {
          const dims = await new Promise<{w: number; h: number}>((resolve) => {
            const img = new Image()
            img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight })
            img.onerror = () => resolve({ w: 300, h: 200 })
            img.src = cmd.url
          })
          let { w, h } = dims
          const longest = Math.max(w, h)
          if (longest > 600) {
            const s = 600 / longest
            w = Math.round(w * s)
            h = Math.round(h * s)
          }
          const assetId = AssetRecordType.createId()
          editor.createAssets([
            {
              id: assetId,
              type: 'image',
              typeName: 'asset',
              props: {
                name: 'image',
                src: cmd.url,
                w,
                h,
                mimeType: 'image/png',
                isAnimated: false,
              },
              meta: {},
            },
          ])
          const pos = freeSpot(w, h)
          editor.createShape({
            type: 'image',
            x: pos.x,
            y: pos.y,
            props: { assetId, w, h },
          })
          break
        }
        case 'create_rectangle':
        case 'create_ellipse': {
          const geo = cmd.type === 'create_rectangle' ? 'rectangle' : 'ellipse'
          const id = cmd.id ? resolveId(cmd.id) : createShapeId()
          const props: Partial<TLGeoShapeProps> = {
            geo,
            w: cmd.w ?? 200,
            h: cmd.h ?? 120,
            color: cmd.color || 'black',
          }
          if (cmd.label) props.richText = toRichText(String(cmd.label))
          editor.createShape({
            id,
            type: 'geo',
            x: cmd.x ?? 0,
            y: cmd.y ?? 0,
            props,
          })
          break
        }
        case 'create_text': {
          const id = cmd.id ? resolveId(cmd.id) : createShapeId()
          const size = ['s', 'm', 'l', 'xl'].includes(cmd.size) ? cmd.size : 'm'
          editor.createShape({
            id,
            type: 'text',
            x: cmd.x ?? 0,
            y: cmd.y ?? 0,
            props: {
              richText: toRichText(String(cmd.text ?? '')),
              size,
              color: cmd.color || 'black',
            },
          })
          break
        }
        case 'create_arrow': {
          const id = cmd.id ? resolveId(cmd.id) : createShapeId()
          const props: Partial<TLArrowShapeProps> = { color: cmd.color || 'black' }
          const hasEndpoints =
            cmd.fromX != null && cmd.fromY != null && cmd.toX != null && cmd.toY != null
          if (hasEndpoints) {
            props.start = { x: cmd.fromX, y: cmd.fromY }
            props.end = { x: cmd.toX, y: cmd.toY }
          }
          if (cmd.label) props.text = String(cmd.label)   // arrow labels are plain text in the schema
          editor.createShape({ id, type: 'arrow', x: 0, y: 0, props })
          // Bind to shapes when fromId/toId given
          const fromId = cmd.fromId ? resolveId(cmd.fromId) : undefined
          const toId = cmd.toId ? resolveId(cmd.toId) : undefined
          const bindings = []
          if (fromId && editor.getShape(fromId)) {
            bindings.push({
              id: createBindingId(),
              type: 'arrow',
              fromId: id,
              toId: fromId,
              props: {
                terminal: 'start',
                normalizedAnchor: { x: 0.5, y: 0.5 },
                isExact: false,
                isPrecise: false,
                snap: 'none',
              },
            })
          }
          if (toId && editor.getShape(toId)) {
            bindings.push({
              id: createBindingId(),
              type: 'arrow',
              fromId: id,
              toId: toId,
              props: {
                terminal: 'end',
                normalizedAnchor: { x: 0.5, y: 0.5 },
                isExact: false,
                isPrecise: false,
                snap: 'none',
              },
            })
          }
          if (bindings.length) editor.createBindings(bindings)
          break
        }
        case 'clear_canvas': {
          const ids = Array.from(editor.getCurrentPageShapeIds())
          if (ids.length) editor.deleteShapes(ids)
          break
        }
        case 'zoom_to_fit': {
          editor.zoomToFit()
          break
        }
        case 'load_snapshot': {
          if (cmd.snapshot) loadSnapshot(editor.store, cmd.snapshot)
          break
        }
        case 'export_png': {
          const ids = Array.from(editor.getCurrentPageShapeIds())
          if (!ids.length) break
          const { blob } = await editor.toImage(ids, { format: 'png', background: true })
          const url = URL.createObjectURL(blob)
          const a = document.createElement('a')
          a.href = url
          a.download = (cmd.filename || 'whiteboard') + '.png'
          document.body.appendChild(a)
          a.click()
          a.remove()
          URL.revokeObjectURL(url)
          break
        }
        default:
          console.warn('Unknown command type:', cmd.type)
      }
    }

    let pollTimer = null
    const poll = () => {
      fetch('/board/poll', { signal: stop.signal })
        .then((r) => r.json())
        .then(async (data) => {
          const commands = (data && data.commands) || []
          for (const cmd of commands) {
            if (disposed) return
            try {
              await runCommand(cmd)
            } catch (e) {
              console.warn('command failed', cmd, e)
            }
          }
        })
        .catch((e) => { if (!disposed) console.warn('board/poll failed', e) })
        .finally(() => {
          if (!disposed) pollTimer = setTimeout(poll, POLL_MS)
        })
    }
    load()

    // ---- cleanup ----
    return () => {
      disposed = true
      stop.abort()
      window.clearTimeout(retry)
      window.removeEventListener('atelier-theme-applied', syncTheme)
      autosave?.dispose()
      if (pollTimer) clearTimeout(pollTimer)
      unlisten()
    }
  }, [])

  return (
    <div style={{ position: 'fixed', inset: 0 }}>
      <Tldraw onMount={handleMount} assetUrls={assetUrls} />
      {notice && (
        <div className={'wb-notice' + (notice.error ? ' error' : '')} role="status" aria-live="polite">
          {notice.busy && (
            <svg className="wb-spin" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden="true">
              <path d="M8 2a6 6 0 1 0 6 6" />
            </svg>
          )}
          {notice.error && <span className="wb-dot" />}
          <span className="wb-text">{notice.text}</span>
          {notice.action && (
            <button type="button" className="wb-act" onClick={notice.action.run}>{notice.action.label}</button>
          )}
        </div>
      )}
    </div>
  )
}
