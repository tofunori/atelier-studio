//! Centre de notifications du Mac (`UNUserNotificationCenter`) : l'envoi, et
//! surtout le clic, que macOS ne rend qu'au délégué du centre.
//!
//! La permission est demandée au lancement par `macos_badge_permission`
//! (bannières, pastille du Dock et son, en une seule question).

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread, DefinedClass};
use objc2_foundation::{ns_string, NSDictionary, NSError, NSString, NSUUID};
use objc2_user_notifications::{
    UNMutableNotificationContent, UNNotification, UNNotificationDefaultActionIdentifier,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
    UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};

/// Reçoit la cible de la notification cliquée, sur un fil quelconque.
pub type OnClick = Box<dyn Fn(String) + Send + Sync + 'static>;

pub struct Ivars {
    on_click: OnClick,
}

define_class!(
    // SAFETY: NSObject n'impose rien de plus à une sous-classe ; on ne
    // surcharge pas `dealloc`.
    #[unsafe(super(NSObject))]
    #[name = "AtelierNotificationDelegate"]
    #[ivars = Ivars]
    pub struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        /// Atelier est devant (bouton « Tester » des réglages) : sans cette
        /// réponse, macOS range la notification sans rien montrer.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            completion: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            completion
                .call((UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            completion: &DynBlock<dyn Fn()>,
        ) {
            // Une panique ne doit jamais traverser la frontière Objective-C :
            // elle ferait avorter l'app entière.
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                if let Some(target) = clicked_target(response) {
                    (self.ivars().on_click)(target);
                }
            }));
            completion.call(());
        }
    }
);

impl Delegate {
    fn new(on_click: OnClick) -> Retained<Self> {
        let this = Self::alloc().set_ivars(Ivars { on_click });
        // SAFETY: `init` de NSObject, sur une instance tout juste allouée.
        unsafe { msg_send![super(this), init] }
    }
}

/// Cible portée par la notification, si la réponse est bien un clic (et non
/// un rejet).
fn clicked_target(response: &UNNotificationResponse) -> Option<String> {
    // SAFETY: constante du framework, valable toute la vie du processus.
    if *response.actionIdentifier() != *unsafe { UNNotificationDefaultActionIdentifier } {
        return None;
    }
    let info = response.notification().request().content().userInfo();
    let target = info
        .objectForKey(ns_string!("target"))
        .and_then(|value| value.downcast::<NSString>().ok());
    Some(target.map(|value| value.to_string()).unwrap_or_default())
}

/// Branche le délégué. À appeler une fois, dans le `setup` de Tauri.
pub fn install(on_click: OnClick) {
    let delegate = Delegate::new(on_click);
    UNUserNotificationCenter::currentNotificationCenter()
        .setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    // Le centre ne retient pas son délégué : il doit vivre autant que l'app.
    std::mem::forget(delegate);
}

/// Envoie tout de suite. `done` reçoit la réponse de macOS, sur un fil
/// quelconque ; un refus dans Réglages Système y arrive comme une erreur.
pub fn send(
    title: &str,
    body: &str,
    target: &str,
    done: impl Fn(Result<(), String>) + Send + 'static,
) {
    let target = NSString::from_str(target);
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(title));
    content.setBody(&NSString::from_str(body));
    // Les notifications d'un même fil se rangent en une seule pile.
    content.setThreadIdentifier(&target);
    let info = NSDictionary::from_slices(&[ns_string!("target")], &[&*target]);
    // SAFETY: une clé et une valeur NSString, comme l'exige un `userInfo`.
    unsafe { content.setUserInfo(info.cast_unchecked()) };
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
        &NSUUID::new().UUIDString(),
        &content,
        None,
    );
    let answer = RcBlock::new(move |error: *mut NSError| {
        // SAFETY: nul, ou une erreur valable le temps de l'appel.
        done(match unsafe { error.as_ref() } {
            Some(error) => Err(error.localizedDescription().to_string()),
            None => Ok(()),
        });
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .addNotificationRequest_withCompletionHandler(&request, Some(&answer));
}
