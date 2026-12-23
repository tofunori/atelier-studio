import type { DeliveryStatus } from "../hooks/useDeliveryReceipts";
import { t } from "../lib/i18n";

/** Région live invisible : annonce aux lecteurs d'écran l'état du dernier
 * envoi du fil actif (reçus de livraison). */
export function DeliveryStatusAnnouncer({ status }: { status: DeliveryStatus }) {
  return (
    <div className="sr-only" aria-live="polite" data-delivery-status={status}>
      {t(`delivery.${status}`)}
    </div>
  );
}
