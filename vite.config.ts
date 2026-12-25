import { defineConfig } from "vite";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { resolveBuildIdentity } from "./scripts/build-identity.mts";

const host = process.env.TAURI_DEV_HOST;

type ModuleInfoGetter = (id: string) => { importers: readonly string[] } | null;

/** Vrai si le module highlight.js est importé, directement ou via d'autres
 * modules highlight.js, par le rendu Markdown du chat (chemin critique). */
function reachedFromChatMarkdown(id: string, getModuleInfo: ModuleInfoGetter, seen = new Set<string>()): boolean {
  if (seen.has(id)) return false;
  seen.add(id);
  return (getModuleInfo(id)?.importers ?? []).some((importer) =>
    importer.endsWith("/src/components/chat/md.tsx")
    || (importer.includes("/node_modules/highlight.js/") && reachedFromChatMarkdown(importer, getModuleInfo, seen)));
}

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), tailwindcss()],

  // Commit court et date du build, affichés à côté de la version dans
  // Réglages (src/lib/buildIdentity.ts) ; « inconnu » si git manque.
  define: {
    __ATELIER_BUILD__: JSON.stringify(resolveBuildIdentity({ cwd: __dirname })),
  },

  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },

  build: {
    rollupOptions: {
      output: {
        // Base UI is shared by the migrated primitives. Keep it in its own
        // cacheable chunk so the application entry remains within Atelier's
        // 950 KB critical-path budget as the migration grows.
        manualChunks(id: string, { getModuleInfo }: { getModuleInfo: ModuleInfoGetter }) {
          // Shared palette data is cacheable independently from application code.
          if (id.endsWith("/src/lib/themes.ts")) return "themes";
          // garde-fou de contraste des palettes : n'est appelé que par themes.ts
          if (id.endsWith("/src/lib/contrast.ts")) return "themes";
          // Dictionnaires fr/en (~190 KB de source) : données, comme les
          // thèmes — leur croissance ne doit pas se lire comme du code d'entrée.
          if (id.endsWith("/src/lib/i18n.ts")) return "i18n";
          if (id.includes("/node_modules/@base-ui/react/")) return "base-ui";
          if (id.includes("/node_modules/@tauri-apps/")) return "tauri-vendor";
          if (id.includes("/node_modules/lucide-react/")) return "icons-vendor";
          if (id.includes("/node_modules/react-resizable-panels/")) return "panels-vendor";
          // tailwind-merge (~27 KB minifiés, sans dépendance) : chargé au
          // démarrage comme les autres vendors, mais hors du budget d'entrée,
          // qui ne doit compter que le code applicatif (2026-11-24 : l'entrée
          // était à 40 octets de son plafond).
          if (id.includes("/node_modules/tailwind-merge/")) return "twmerge-vendor";
          if (
            id.includes("/node_modules/react/")
            || id.includes("/node_modules/react-dom/")
            || id.includes("/node_modules/scheduler/")
          ) return "react-vendor";
          if (id.includes("/node_modules/@legendapp/list/")) return "virtual-list";
          // L'analyseur du Markdown (noyau de micromark), même traitement :
          // chargé au démarrage, hors du budget d'entrée (2026-12-25 :
          // l'entrée était à 1 Ko de son plafond). Ses extensions restent où
          // elles sont : celle des formules se charge à la demande.
          if (/\/node_modules\/micromark(?:-core-commonmark|-util-[a-z0-9-]+|-factory-[a-z-]+)?\//.test(id)) return "markdown-vendor";
          // highlight.js du chat (noyau + 18 langages de chat/md.tsx) : même
          // traitement que les autres vendors pour garder l'entrée sous son
          // budget. Seulement ce que md.tsx atteint : les autres langages de
          // `lib/common` (vue diff, chargée à la demande) restent paresseux.
          if (id.includes("/node_modules/highlight.js/") && reachedFromChatMarkdown(id, getModuleInfo)) {
            return "hljs-vendor";
          }
        },
      },
    },
  },
}));
