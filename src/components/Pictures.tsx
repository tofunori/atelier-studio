// Aperçus d'images de l'app. Un clic sur n'importe lequel ouvre la même
// visionneuse, sur les images du même ensemble (lib/pictures).
import { useContext, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from "react";
import { ImageIcon, ImageOffIcon, Maximize2Icon, XIcon } from "lucide-react";
import { useLocalImage } from "../hooks/useLocalImage";
import { t } from "../lib/i18n";
import { declarePicture, openPicture, type Picture } from "../lib/pictures";
import { MdThreadContext } from "./chat/mdThread";
import { IconButton, RowButton } from "./ui";
import "./Pictures.css";

/** Aperçu qui s'agrandit d'un clic. Dans un chat, un fichier peut ensuite se
 *  citer ou s'enregistrer ; `threadId: null` retire ces gestes. */
export function PictureButton({ picture, className, children, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & {
  picture: Picture;
  children: ReactNode;
}) {
  const chat = useContext(MdThreadContext);
  return (
    <RowButton
      aria-label={t("picture.enlarge-name", { name: picture.name })}
      {...rest}
      ref={(element) => { if (element) declarePicture(element, { threadId: chat, ...picture }); }}
      data-picture=""
      className={className ? `picture-button ${className}` : "picture-button"}
      onClick={(event) => openPicture(event.currentTarget)}
    >
      {children}
    </RowButton>
  );
}

/** Le même geste depuis la barre ou la légende d'une figure : il ouvre
 *  l'aperçu de sa <figure>. */
export function EnlargeButton({ size = "s" }: { size?: "s" | "m" }) {
  return (
    <IconButton size={size} label={t("picture.enlarge")} title={t("picture.enlarge")}
      onClick={(event) => {
        const thumb = event.currentTarget.closest("figure")?.querySelector<HTMLElement>("[data-picture]");
        if (thumb) openPicture(thumb);
      }}>
      <Maximize2Icon size={size === "m" ? 16 : 14} />
    </IconButton>
  );
}

function PictureThumb({ picture }: { picture: Picture }) {
  const { url, failed, broken } = useLocalImage(picture.path, picture.src);
  if (!url) return (
    <span className="picture-thumb" role={failed ? "img" : undefined} title={picture.name}
      aria-label={failed ? t("chat.image-unavailable", { name: picture.name }) : undefined}>
      {failed ? <ImageOffIcon size={16} aria-hidden="true" /> : null}
    </span>
  );
  return (
    <PictureButton picture={picture} className="picture-thumb" title={picture.name}>
      <img src={url} alt="" draggable={false} onError={broken} />
    </PictureButton>
  );
}

/** Rangée de vignettes. `whole` : une image seule se montre en entier. `end` : à
 *  droite, avec le message de l'utilisateur, dont elles partagent l'ensemble. */
export function PictureThumbs({ pictures, whole, end }: { pictures: Picture[]; whole?: boolean; end?: boolean }) {
  if (!pictures.length) return null;
  const className = `picture-thumbs${end ? " is-end" : ""}${whole && pictures.length === 1 ? " is-lone" : ""}`;
  return (
    <div className={className} data-pictures={end ? undefined : ""}>
      {pictures.map((picture, index) => <PictureThumb key={`${picture.path ?? picture.src}:${index}`} picture={picture} />)}
    </div>
  );
}

/** Image jointe au message qu'on écrit : une pilule, reconnue à sa vignette.
 *  `children` : le nom, abrégé comme dans les autres pilules. */
export function PicturePill({ picture, onRemove, children, ...rest }: HTMLAttributes<HTMLSpanElement> & {
  picture: Picture;
  onRemove: () => void;
}) {
  const { url, failed, broken } = useLocalImage(picture.path, picture.src);
  const remove = `${t("action.remove")} ${picture.name}`;
  const body = (
    <>
      <span className="context-pill-thumb">
        {url ? <img src={url} alt="" draggable={false} onError={broken} />
          : failed ? <ImageIcon className="context-pill-glyph" aria-hidden="true" /> : null}
      </span>
      <span className="chip-label">{children ?? picture.name}</span>
    </>
  );
  return (
    <span {...rest} className="chip context-pill picture-pill">
      {url ? <PictureButton picture={picture} className="context-pill-main">{body}</PictureButton>
        : <span className="context-pill-main">{body}</span>}
      <IconButton size="s" className="ghost" label={remove} title={remove} onClick={onRemove}>
        <XIcon className="context-pill-glyph" />
      </IconButton>
    </span>
  );
}
