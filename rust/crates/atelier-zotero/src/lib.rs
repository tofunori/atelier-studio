//! La bibliothèque Zotero vue par Atelier : une seule lecture, pour l'app, la
//! galerie, l'iPhone, l'agent et le serveur d'annotations. Rien n'est jamais
//! écrit chez Zotero.

pub mod ancien;
pub mod annots;
pub mod biblio;
pub mod catalogue;
pub mod champs;
pub mod cherche;
pub mod citees;
pub mod copie;
#[cfg(any(test, feature = "essai"))]
pub mod essai;
pub mod index;
pub mod marques;
pub mod mots;
pub mod nettoie;
pub mod parallele;
pub mod reference;
pub mod reponse;
pub mod retrouver;
pub mod tapees;

pub use ancien::ZoteroItem;
pub use biblio::{Biblio, Etat};
pub use catalogue::{Catalogue, Collection, Notice, Piece};
pub use copie::Erreur;
