//! The lead value model (13.12.2026): a logistic regression that learns which leads answer a letter. Plain batch
//! gradient descent with an L2 penalty and a weight for the rare positive class, deterministic, no dependencies.
//! A line-by-line twin of src/modules/agents/lead-value.ts (`fitTs`, `scoreTs`): the same arithmetic in the same order.

use crate::{set_out, take};

fn sigmoid(z: f64) -> f64 {
    1.0 / (1.0 + (-z).exp())
}

/// Fit: `x` rows×cols row-major, `y` 0/1 per row. Returns cols+1 weights (the bias first) in the out buffer.
pub fn fit(x: &[f64], y: &[f64], cols: usize, l2: f64, iters: usize, lr: f64, pos_weight: f64) -> Vec<f64> {
    let rows = y.len();
    let mut w = vec![0.0f64; cols + 1];
    if rows == 0 || cols == 0 || x.len() < rows * cols {
        return w;
    }
    let mut grad = vec![0.0f64; cols + 1];
    for _ in 0..iters {
        for g in grad.iter_mut() {
            *g = 0.0;
        }
        for i in 0..rows {
            let row = &x[i * cols..(i + 1) * cols];
            let mut z = w[0];
            for j in 0..cols {
                z += w[j + 1] * row[j];
            }
            let weight = if y[i] > 0.5 { pos_weight } else { 1.0 };
            let e = (sigmoid(z) - y[i]) * weight;
            grad[0] += e;
            for j in 0..cols {
                grad[j + 1] += e * row[j];
            }
        }
        for j in 0..=cols {
            let mut g = grad[j] / rows as f64;
            if j > 0 {
                g += l2 * w[j];
            }
            w[j] -= lr * g;
        }
    }
    w
}

/// Score: the probability of each row under the weights `w` (bias first).
pub fn score(w: &[f64], x: &[f64], cols: usize) -> Vec<f64> {
    if cols == 0 || w.len() < cols + 1 {
        return Vec::new();
    }
    let rows = x.len() / cols;
    let mut out = Vec::with_capacity(rows);
    for i in 0..rows {
        let row = &x[i * cols..(i + 1) * cols];
        let mut z = w[0];
        for j in 0..cols {
            z += w[j + 1] * row[j];
        }
        out.push(sigmoid(z));
    }
    out
}

/// # Safety
/// `x`/`y` are buffers from `alloc` of the given lengths; the call takes them.
#[no_mangle]
pub unsafe extern "C" fn value_fit(x: *mut f64, x_len: usize, y: *mut f64, y_len: usize, cols: usize, l2: f64, iters: usize, lr: f64, pos_weight: f64) -> usize {
    let xs = take(x, x_len);
    let ys = take(y, y_len);
    set_out(fit(&xs, &ys, cols, l2, iters, lr, pos_weight))
}

/// # Safety
/// `w`/`x` are buffers from `alloc` of the given lengths; the call takes them.
#[no_mangle]
pub unsafe extern "C" fn value_score(w: *mut f64, w_len: usize, x: *mut f64, x_len: usize, cols: usize) -> usize {
    let ws = take(w, w_len);
    let xs = take(x, x_len);
    set_out(score(&ws, &xs, cols))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn learns_a_separable_feature() {
        // feature 0 decides the answer, feature 1 is noise
        let x = vec![1.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0];
        let y = vec![1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
        let w = fit(&x, &y, 2, 0.01, 2000, 0.5, 1.0);
        assert!(w[1] > 1.0, "the deciding feature gets a strong weight: {w:?}");
        let p = score(&w, &[1.0, 0.0, 0.0, 0.0], 2);
        assert!(p[0] > 0.7 && p[1] < 0.3, "{p:?}");
    }

    #[test]
    fn empty_input_gives_zero_weights() {
        assert_eq!(fit(&[], &[], 3, 0.1, 10, 0.1, 1.0), vec![0.0; 4]);
        assert!(score(&[0.0], &[1.0], 0).is_empty());
    }
}
