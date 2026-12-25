// Aperçus d'images de l'app. Un clic sur n'importe lequel ouvre la même
// visionneuse, sur les images du même ensemble (lib/pictures).
import { useContext, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from "react";
import { ImageIcon, ImageOffIcon, Maximize2Icon } from "lucide-react";
import { useLocalImage } from "../hooks/useLocalImage";
import { t } from "../lib/i18n";
import { declarePicture, openPicture, type Picture } from "../lib/pictures";
import { MdThreadContext } from "./chat/mdThread";
import { Tile } from "./Tile";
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

/** Image jointe au message qu'on écrit. `words` : ce qu'on en a noté, à côté.
 *  `lost` : la tuile à montrer quand l'image ne se lit plus. */
export function PictureTile({ picture, onRemove, words, lost, ...rest }: Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  picture: Picture;
  onRemove: () => void;
  words?: ReactNode;
  lost?: ReactNode;
}) {
  const { url, failed, broken } = useLocalImage(picture.path, picture.src);
  if (failed && lost) return lost;
  const body = (
    <>
      <span className="tile-thumb">
        {url ? <img src={url} alt="" draggable={false} onError={broken} />
          : failed ? <ImageIcon size={16} aria-hidden="true" /> : null}
      </span>
      {words}
    </>
  );
  return (
    <Tile title={picture.name} {...rest} name={picture.name} className="is-picture" onRemove={onRemove}>
      {url ? <PictureButton picture={picture} className="tile-main">{body}</PictureButton>
        : <span className="tile-main">{body}</span>}
    </Tile>
  );
}
