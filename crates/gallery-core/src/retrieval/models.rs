//! The supported search models (local-retrieval.md §2.2): a short, tested list compiled into Kova.
//!
//! Each entry pins one repository revision and lists every file the runtime needs, with its size
//! and BLAKE3 hash. The installer downloads exactly these files from exactly these URLs; nothing
//! from the frontend ever becomes a URL. The sizes and hashes were taken from the files verified in
//! T1 against the repository's own SHA-256 records (`t1-results.md`).

/// Which runtime implementation runs a model. One per model family.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Family {
    /// SigLIP 2: 224 × 224 squash resize, two towers, `pooler_output`, L2-normalized.
    Siglip2,
    /// EmbeddingGemma 2: aspect-preserving patches through a vision encoder, then the text model
    /// (`sentence_embedding`). `soft_tokens` is the image budget; it changes the vectors, so it is
    /// part of the profile key.
    EmbeddingGemma2 { soft_tokens: usize },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Artifact {
    /// Path inside the repository and inside the installed folder (always `/`-separated).
    pub path: &'static str,
    pub size: u64,
    /// BLAKE3 of the whole file, lowercase hex.
    pub blake3: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ModelSpec {
    /// Stable id, used for folder names and settings.
    pub id: &'static str,
    /// The model's own name, shown wherever Kova names it ("SigLIP 2 Base").
    pub name: &'static str,
    /// Its trade-off in a few words, shown under the name when choosing.
    pub summary: &'static str,
    pub family: Family,
    /// Hugging Face repository.
    pub repository: &'static str,
    /// Full commit id: never a branch name.
    pub revision: &'static str,
    pub artifacts: &'static [Artifact],
    pub dims: usize,
    /// The lowest score (dot product of unit vectors) that counts as a close match for this
    /// model. Scores mean different things for each model, so every entry carries its own; a
    /// result below it is not shown. See docs/decisions.md (2026-12-10) for how it was measured.
    pub close_match_floor: f32,
    /// Everything that makes two vectors comparable. A different key is a different index.
    pub profile_key: &'static str,
    pub license: &'static str,
    pub attribution: &'static str,
}

impl ModelSpec {
    pub fn total_bytes(&self) -> u64 {
        self.artifacts.iter().map(|a| a.size).sum()
    }

    /// The download URL of one artifact, built only from this compiled-in entry.
    pub fn url(&self, artifact: &Artifact) -> String {
        format!(
            "https://huggingface.co/{}/resolve/{}/{}",
            self.repository, self.revision, artifact.path
        )
    }
}

pub const SIGLIP2_BASE: ModelSpec = ModelSpec {
    id: "siglip2-base-224",
    name: "SigLIP 2 Base",
    summary: "Quick to index; best with everyday photos",
    family: Family::Siglip2,
    repository: "onnx-community/siglip2-base-patch16-224-ONNX",
    revision: "dedd1e35000301332db9d8d769b3c0f9d5af72ad",
    artifacts: &[
        Artifact {
            path: "tokenizer.json",
            size: 34_363_039,
            blake3: "8a31cc8f07b9c073ae104d8c79302f5e325cd4e73df81cde2f7e07d05bf1bdab",
        },
        Artifact {
            path: "onnx/vision_model_quantized.onnx",
            size: 94_553_333,
            blake3: "b4bbf7e25fdeca342a1b72d77fb5fdba324d3065a3d1a2f6d0782e5a1c1652bb",
        },
        Artifact {
            path: "onnx/text_model_quantized.onnx",
            size: 283_438_275,
            blake3: "a5c20b92a1217d4001c0f499e48e57c7f1f95eec59510dea87d62953b4008833",
        },
    ],
    dims: 768,
    // Measured on a real library on 2026-12-10: clear matches scored 0.09–0.16, subjects not in
    // the library at most 0.051, the highest irrelevant photo 0.071. Re-check on a larger library.
    close_match_floor: 0.08,
    // model @ revision / weights / preprocessing version
    profile_key: "siglip2-base-224@dedd1e3/q8/pre1",
    license: "Apache-2.0",
    attribution: "SigLIP 2 by Google, ONNX export by the onnx-community on Hugging Face",
};

pub const EMBEDDINGGEMMA2: ModelSpec = ModelSpec {
    id: "embeddinggemma2",
    name: "EmbeddingGemma 2",
    summary: "Best with screenshots and text in photos; indexing takes hours",
    // 140 image tokens (decided 2026-12-10): as good as 280 on T1's photos at a third of the
    // time, and more screenshot text than 70.
    family: Family::EmbeddingGemma2 { soft_tokens: 140 },
    repository: "onnx-community/embeddinggemma-2-ONNX",
    revision: "daa72c51243991dfcaf9f9137d2c573d8f7790c0",
    // 8-bit text model and vision encoder. The audio encoder is never downloaded.
    artifacts: &[
        Artifact {
            path: "tokenizer.json",
            size: 32_170_510,
            blake3: "6b4990373a19d167397cba21d5531700b547a2f8fc832722a1d55b3fb16dfe6c",
        },
        Artifact {
            path: "onnx/vision_encoder_quantized.onnx",
            size: 162_495,
            blake3: "8e2eccdfb63b39ef30256b3fb9a0c29111700409b9d69c934680b7e18af9d1b9",
        },
        Artifact {
            path: "onnx/vision_encoder_quantized.onnx_data",
            size: 195_228_672,
            blake3: "af54ca0686196780cce09f6b37da8dfaf94f5cf4bb8197465486ef777299da7a",
        },
        Artifact {
            path: "onnx/model_quantized.onnx",
            size: 495_165,
            blake3: "70ca44ca5e587421bb2b365816e6054cc0bdd41bab92597909eaf172f09d1d1c",
        },
        Artifact {
            path: "onnx/model_quantized.onnx_data",
            size: 313_724_928,
            blake3: "3b3a3ea64a88b94b40db997584a7274c408183277eb222cfa8703d1714bf8f04",
        },
    ],
    // The export's own 768 values; T1 saw no loss at 512, but nothing to gain from cutting.
    dims: 768,
    // Measured on the same library on 2026-12-12: clear matches scored 0.67–0.77, subjects not in
    // the library at most 0.660 (always a screenshot). Short queries about people scored 0.62–0.63
    // and fall below it. Re-check on a larger library (docs/decisions.md, 2026-12-12).
    close_match_floor: 0.665,
    // model @ revision / weights / image tokens / preprocessing version
    profile_key: "embeddinggemma2@daa72c5/q8/t140/pre1",
    license: "Apache-2.0",
    attribution: "EmbeddingGemma 2 by Google, ONNX export by the onnx-community on Hugging Face",
};

/// Every model Kova can install, in the order setup offers them.
/// Every model Kova offers, in the order setup lists them; the first is the default.
pub const MODELS: &[ModelSpec] = &[SIGLIP2_BASE, EMBEDDINGGEMMA2];

pub fn by_id(id: &str) -> Option<&'static ModelSpec> {
    MODELS.iter().find(|m| m.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entries_are_pinned_and_complete() {
        for model in MODELS {
            assert_eq!(model.revision.len(), 40, "{}: full commit id", model.id);
            assert!(model.revision.bytes().all(|b| b.is_ascii_hexdigit()));
            assert!(!model.artifacts.is_empty());
            for artifact in model.artifacts {
                assert_eq!(artifact.blake3.len(), 64);
                assert!(artifact.size > 0);
                assert!(!artifact.path.starts_with('/') && !artifact.path.contains(".."));
                assert!(model.url(artifact).starts_with("https://huggingface.co/"));
            }
        }
        for model in MODELS {
            assert_eq!(by_id(model.id), Some(model));
        }
        assert_eq!(SIGLIP2_BASE.total_bytes(), 412_354_647);
        assert_eq!(EMBEDDINGGEMMA2.total_bytes(), 541_781_770);
    }
}
