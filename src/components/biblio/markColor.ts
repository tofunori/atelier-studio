import type { CSSProperties } from "react";

/** La couleur d'un surlignage pour son filet : pleine, quand Atelier la garde
 *  à demi transparente (« rgba(120,170,255,.42) »). */
export function markStyle(color?: string): CSSProperties | undefined {
  const channels = color?.match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i);
  const mark = channels ? `rgb(${channels[1]} ${channels[2]} ${channels[3]})` : color;
  return mark ? { "--mark": mark } as CSSProperties : undefined;
}
