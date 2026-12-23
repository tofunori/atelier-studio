// L'espace insécable du français. Les textes s'écrivent avec une espace
// ordinaire ; c'est ici, et nulle part ailleurs, qu'elle devient insécable :
// un « : », un « ? » ou un « » » ne part jamais seul à la ligne suivante.

export const frenchSpaces = (text: string): string =>
  text.replace(/ (?=[:;?!»%])/g, "\u00a0").replace(/« /g, "«\u00a0");

/** Les textes français d'une surface qui garde les siens dans son propre
 *  fichier : chaque phrase, et chaque phrase composée, y passe. */
export function french<T extends object>(texts: T): T {
  const pass = (value: unknown): unknown => {
    if (typeof value === "string") return frenchSpaces(value);
    if (typeof value === "function") return (...args: unknown[]) => pass(value(...args));
    if (Array.isArray(value)) return value.map(pass);
    if (value && typeof value === "object") return french(value);
    return value;
  };
  return Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, pass(value)])) as T;
}
