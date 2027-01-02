//! Protected paths, trash and action journal for Bayterek.
//!
//! Every operation that moves user files goes through this crate. It never
//! deletes them.

mod changes;
mod copy;
mod directory;
mod failure;
mod files;
mod journal;
mod place;
mod protected;
mod store;

pub use changes::{Change, ChangeKind};
pub use copy::Progress;
pub use failure::Failure;
pub use files::{Seen, locked};
pub use journal::{Action, ActionKind, ActionState};
pub use place::{UserFolder, user_folders};
pub use protected::{PathError, Target, check_path};
pub use store::{Store, changes, history};
