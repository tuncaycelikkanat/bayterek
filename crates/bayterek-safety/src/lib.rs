//! Protected paths, trash and action journal for Bayterek.
//!
//! Every operation that moves user files goes through this crate. It never
//! deletes them.

mod directory;
mod failure;
mod journal;
mod protected;
mod store;

pub use failure::Failure;
pub use journal::{Action, ActionKind, ActionState};
pub use protected::{PathError, Target, check_path};
pub use store::{Store, history};
