//! Deterministic K-means and X-means in OKLab, ported from mnemee's palette worker.
//!
//! There is no randomness: initial centroids are chosen farthest-first from the first sample, so
//! the same samples always give the same clusters.

use super::oklab::Oklab;

/// Iteration cap; real palettes converge long before it.
const MAX_ITERATIONS: usize = 24;
/// Squared centroid movement below which K-means has converged.
const MOVEMENT_THRESHOLD: f32 = 1e-6;
/// Clusters smaller than this are not split: the information criterion means little for them.
const MIN_MEMBERS_TO_SPLIT: usize = 6;
/// A split must improve the information criterion by more than this to be kept.
const BIC_IMPROVEMENT: f64 = 1e-6;

#[derive(Debug, Clone)]
pub struct Clusters {
    pub centroids: Vec<Oklab>,
    pub labels: Vec<usize>,
}

/// The index of the centroid nearest to `sample`; the first on a tie.
pub fn nearest(sample: Oklab, centroids: &[Oklab]) -> usize {
    let mut best = 0;
    let mut best_distance = f32::INFINITY;
    for (index, centroid) in centroids.iter().enumerate() {
        let distance = sample.distance_squared(*centroid);
        if distance < best_distance {
            best = index;
            best_distance = distance;
        }
    }
    best
}

fn assign(samples: &[Oklab], centroids: &[Oklab]) -> Vec<usize> {
    samples
        .iter()
        .map(|sample| nearest(*sample, centroids))
        .collect()
}

/// `k` well-separated starting centroids: the first sample, then repeatedly the sample farthest
/// from every centroid chosen so far.
fn farthest_first(samples: &[Oklab], k: usize) -> Vec<Oklab> {
    let mut centroids = vec![samples[0]];
    let mut nearest_distance = vec![f32::INFINITY; samples.len()];
    while centroids.len() < k {
        let last = *centroids.last().expect("at least one centroid");
        let mut farthest = 0;
        let mut farthest_distance = -1.0;
        for (index, sample) in samples.iter().enumerate() {
            let distance = nearest_distance[index].min(sample.distance_squared(last));
            nearest_distance[index] = distance;
            if distance > farthest_distance {
                farthest = index;
                farthest_distance = distance;
            }
        }
        centroids.push(samples[farthest]);
    }
    centroids
}

/// Lloyd's K-means from `initial` centroids (farthest-first when `None`).
pub fn k_means(samples: &[Oklab], k: usize, initial: Option<Vec<Oklab>>) -> Clusters {
    let mut centroids = initial.unwrap_or_else(|| farthest_first(samples, k));
    let mut labels = assign(samples, &centroids);
    for _ in 0..MAX_ITERATIONS {
        // Sums in f64: thousands of f32 additions would drift.
        let mut sums = vec![[0f64; 4]; centroids.len()];
        for (sample, label) in samples.iter().zip(&labels) {
            let sum = &mut sums[*label];
            sum[0] += f64::from(sample.l);
            sum[1] += f64::from(sample.a);
            sum[2] += f64::from(sample.b);
            sum[3] += 1.0;
        }
        let next: Vec<Oklab> = sums
            .iter()
            .zip(&centroids)
            .map(|(sum, previous)| {
                if sum[3] == 0.0 {
                    *previous
                } else {
                    Oklab {
                        l: (sum[0] / sum[3]) as f32,
                        a: (sum[1] / sum[3]) as f32,
                        b: (sum[2] / sum[3]) as f32,
                    }
                }
            })
            .collect();
        let movement = centroids
            .iter()
            .zip(&next)
            .map(|(old, new)| old.distance_squared(*new))
            .fold(0.0, f32::max);
        centroids = next;
        labels = assign(samples, &centroids);
        if movement < MOVEMENT_THRESHOLD {
            break;
        }
    }
    Clusters { centroids, labels }
}

/// The Bayesian information criterion of a clustering (lower is better).
fn bic(samples: &[Oklab], centroids: &[Oklab], labels: &[usize]) -> f64 {
    let squared_error: f64 = samples
        .iter()
        .zip(labels)
        .map(|(sample, label)| f64::from(sample.distance_squared(centroids[*label])))
        .sum();
    if squared_error == 0.0 {
        return f64::NEG_INFINITY;
    }
    let n = samples.len() as f64;
    n * (squared_error / n).ln() + centroids.len() as f64 * 3.0 * n.ln()
}

/// X-means: start from two clusters and keep the single split that most improves the
/// information criterion, until none does or `max_k` is reached. A simple image gets fewer
/// colors than the maximum instead of redundant ones.
pub fn x_means(samples: &[Oklab], max_k: usize) -> Clusters {
    if samples.len() <= 1 {
        return Clusters {
            centroids: samples.to_vec(),
            labels: vec![0; samples.len()],
        };
    }
    let mut result = k_means(samples, 2.min(max_k), None);
    while result.centroids.len() < max_k {
        let mut best = bic(samples, &result.centroids, &result.labels);
        let mut replacement = None;
        for index in 0..result.centroids.len() {
            let members: Vec<Oklab> = samples
                .iter()
                .zip(&result.labels)
                .filter(|(_, label)| **label == index)
                .map(|(sample, _)| *sample)
                .collect();
            if members.len() < MIN_MEMBERS_TO_SPLIT {
                continue;
            }
            let split = k_means(&members, 2, None);
            let mut candidate = result.centroids.clone();
            candidate.remove(index);
            candidate.extend(split.centroids);
            let labels = assign(samples, &candidate);
            let score = bic(samples, &candidate, &labels);
            if score < best - BIC_IMPROVEMENT {
                best = score;
                replacement = Some(candidate);
            }
        }
        let Some(replacement) = replacement else {
            break;
        };
        result = k_means(samples, replacement.len(), Some(replacement));
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A small, deterministic spread around `center`.
    fn blob(center: Oklab, count: usize, spread: f32) -> Vec<Oklab> {
        (0..count)
            .map(|index| {
                let t = index as f32;
                Oklab {
                    l: center.l + spread * (t * 0.37).sin(),
                    a: center.a + spread * (t * 0.73).cos(),
                    b: center.b + spread * (t * 1.31).sin(),
                }
            })
            .collect()
    }

    #[test]
    fn x_means_stops_once_every_distinct_color_has_a_cluster() {
        let centers = [
            Oklab {
                l: 0.3,
                a: 0.1,
                b: 0.1,
            },
            Oklab {
                l: 0.8,
                a: -0.1,
                b: 0.05,
            },
            Oklab {
                l: 0.5,
                a: 0.0,
                b: -0.2,
            },
        ];
        let samples: Vec<Oklab> = centers.iter().flat_map(|c| vec![*c; 300]).collect();
        let mut found = x_means(&samples, 6).centroids;
        found.sort_by(|x, y| x.l.total_cmp(&y.l));
        assert_eq!(found, vec![centers[0], centers[2], centers[1]]);
    }

    #[test]
    fn noisy_colors_are_split_up_to_the_maximum() {
        // The information criterion rewards any split that halves a cluster's error, so real,
        // noisy colors use every cluster allowed. The palette's merge step, not X-means, is what
        // removes near-duplicates.
        let samples: Vec<Oklab> = blob(
            Oklab {
                l: 0.5,
                a: 0.1,
                b: 0.0,
            },
            900,
            0.01,
        );
        assert_eq!(x_means(&samples, 6).centroids.len(), 6);
    }

    #[test]
    fn a_single_color_is_never_split_further() {
        let color = Oklab {
            l: 0.5,
            a: 0.1,
            b: 0.0,
        };
        let samples = vec![color; 100];
        // X-means starts from two clusters; here both are the same color, and the palette merges
        // them afterwards. No split can improve a perfect fit, so it stops there.
        let clusters = x_means(&samples, 6);
        assert_eq!(clusters.centroids, vec![color, color]);
        assert_eq!(x_means(&samples[..1], 6).centroids, vec![color]);
    }

    #[test]
    fn the_same_samples_always_give_the_same_clusters() {
        let samples: Vec<Oklab> = blob(
            Oklab {
                l: 0.5,
                a: 0.0,
                b: 0.0,
            },
            2000,
            0.2,
        );
        let first = x_means(&samples, 6);
        let second = x_means(&samples, 6);
        assert_eq!(first.centroids, second.centroids);
        assert_eq!(first.labels, second.labels);
    }

    #[test]
    fn never_exceeds_the_maximum() {
        let samples: Vec<Oklab> = blob(
            Oklab {
                l: 0.5,
                a: 0.0,
                b: 0.0,
            },
            3000,
            0.3,
        );
        assert!(x_means(&samples, 4).centroids.len() <= 4);
    }
}
