//! S3X://REVERSE computing core: the heavy number work, in Rust.
//!
//! Loaded by the main process as WebAssembly (src/main/core). No dependencies, a plain C ABI: the host asks for a
//! buffer with `alloc`, writes numbers into it, hands it over, and reads results back out of linear memory.
//! The first piece is the pulse lab's backtest (`pulse`), a line-by-line port of src/modules/pulse/backtest.ts:
//! the same arithmetic in the same order, so both give the very same numbers (checked by the parity tests).
//! The second is the lead value model (`value`): a logistic regression over the leads that answered.
//! The third is the crypto lab's simulator (`crypto`), a line-by-line port of src/modules/pulse/crypto-sim.ts.
//! «Разведка» stands on three more: the world lists (`geo`), the light street tiles (`tile`), the satellites (`sky`).

pub mod crypto;
pub mod geo;
pub mod pulse;
pub mod sky;
pub mod tile;
pub mod value;

use std::cell::RefCell;

thread_local! {
    static OUT: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

/// A buffer of `n` f64 for the host to fill; ownership passes back with the call that takes it.
#[no_mangle]
pub extern "C" fn alloc(n: usize) -> *mut f64 {
    let mut v = vec![0.0f64; n.max(1)];
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// Give back a buffer from `alloc` that no call took.
///
/// # Safety
/// `p` and `n` must come from one `alloc(n)` call, not yet taken or freed.
#[no_mangle]
pub unsafe extern "C" fn dealloc(p: *mut f64, n: usize) {
    drop(Vec::from_raw_parts(p, n.max(1), n.max(1)));
}

/// Take ownership of a buffer the host filled.
///
/// # Safety
/// as for `dealloc`.
pub(crate) unsafe fn take(p: *mut f64, n: usize) -> Vec<f64> {
    let mut v = Vec::from_raw_parts(p, n.max(1), n.max(1));
    v.truncate(n);
    v
}

pub(crate) fn set_out(v: Vec<f64>) -> usize {
    let n = v.len();
    OUT.with(|o| *o.borrow_mut() = v);
    n
}

/// Where the last call's results are (read `n` f64 right after the call; the next call replaces them).
#[no_mangle]
pub extern "C" fn out_ptr() -> *const f64 {
    OUT.with(|o| o.borrow().as_ptr())
}

/// The ABI version: the host refuses a core it does not know.
#[no_mangle]
pub extern "C" fn version() -> u32 {
    1
}
