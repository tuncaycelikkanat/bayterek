//! Protected paths, trash and action journal for Bayterek.
//!
//! Every operation that moves user files goes through this crate. It never
//! deletes them.

mod protected;

pub use protected::{PathError, Target, check_path};
