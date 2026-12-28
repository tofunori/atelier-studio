// Classer depuis la surface : demander à Zotero, retenir où, et faire poser
// l'extension la première fois.
import { useEffect, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { showError, showUndo } from "../ui/toast";
import { strings } from "./biblioModel";
import type { ExtensionNeeded } from "./ExtensionSetup";
import { rememberPlace } from "./filing";
import { withChildren, type Folder } from "./places";
import { ask, createCollection, fileItem, trashCollections, type Filed } from "./store";
import type { LibraryItem } from "./types";

const LOOK = 1500;

export type Filing = {
  file: (item: LibraryItem, folder: Folder, on: boolean) => Promise<Filed>;
  /** Une collection neuve, avec cet article dedans ; sans `parent`, au premier niveau. */
  create: (item: LibraryItem, name: string, parent?: Folder) => Promise<Filed>;
  /** À la corbeille de Zotero, avec ce qu'elle contient de collections. */
  trash: (folder: Folder) => Promise<Filed>;
};

/** Ce que Zotero a refusé, en une phrase ; rien si une fenêtre prend la suite. */
export function refusalOf({ error }: Filed, gesture: "file" | "create" | "trash"): string | null {
  const s = strings();
  if (!error || error === "extension") return null;
  return error === "read-only" ? s.readOnlyGroup : error === "zotero-off" ? s.openFirst[gesture] : s.notDone[gesture];
}

async function trash(folder: Folder): Promise<Filed> {
  const { error, restore } = await trashCollections(withChildren(folder).map(({ collection }) => collection!));
  if (restore) {
    void showUndo(strings().trashed(folder.name), () => void restore().then((back) => {
      if (back.error) void showError(strings().restoreFailed);
    }));
  }
  return { error };
}

export function useFiling(): { filing: Filing; setup: ExtensionNeeded | null } {
  /** Ce qu'on fera une fois l'extension posée. `waiting` : on la guette. */
  const [setup, setSetup] = useState<{ gesture: () => Promise<Filed>; waiting?: boolean } | null>(null);

  async function run(ask: () => Promise<Filed>, added: boolean) {
    const gesture = async () => {
      const filed = await ask();
      if (added && filed.collection) rememberPlace(`collection:${filed.collection}`);
      return filed;
    };
    const filed = await gesture();
    if (filed.error === "extension") setSetup({ gesture });
    return filed;
  }
  const filing: Filing = {
    file: (item, folder, on) => run(() => fileItem(item, folder.collection!, on), on),
    create: (item, name, parent) => run(() => createCollection(item, name, parent?.collection), true),
    trash: (folder) => run(() => trash(folder), false),
  };

  async function show() {
    const { file } = await ask({ type: "zoteroFile", setup: true });
    if (file) await revealItemInDir(file).catch(() => {});
    setSetup((now) => now && { ...now, waiting: true });
  }
  useEffect(() => {
    if (!setup?.waiting) return;
    let current = true;
    let timer: number | undefined;
    const look = async () => {
      const { ok } = await ask({ type: "zoteroFile", ready: true });
      if (!current) return;
      if (!ok) return void (timer = window.setTimeout(look, LOOK));
      setSetup(null);
      const { error } = await setup.gesture();
      if (error) void showError(strings().gestureFailed);
    };
    void look();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [setup]);

  return {
    filing,
    setup: setup && { why: strings().setupToFile, waiting: !!setup.waiting, onShow: () => void show(), onClose: () => setSetup(null) },
  };
}
