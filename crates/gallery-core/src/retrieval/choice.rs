//! Which search model is in use, which one search is switching to, and which models are waiting
//! to be deleted (model-switching-plan.md §2).
//!
//! ```text
//! <config>/kova/search-model
//!
//! kova-search-model 1
//! active siglip2-base-224
//! incoming embeddinggemma2      only while switching
//! remove siglip2-base-224       only between a switch's commit and its cleanup
//! ```
//!
//! The file records a user decision, so it lives beside the folder list, outside the disposable
//! catalog, and is replaced atomically. It is also the switch's journal: a model's files and
//! vectors are deleted only after a `remove` line names it, and the line goes only once they are
//! gone, so a crash at any point either keeps the old state or finishes the cleanup at the next
//! start. Nothing is ever deleted because of what happens to be on disk.

use std::path::{Path, PathBuf};

use super::models::ModelSpec;
use crate::error::{CoreError, CoreResult};

const HEADER: &str = "kova-search-model 1";

/// The saved choice. Every spec is one the service offers.
#[derive(Debug, Clone, PartialEq)]
pub struct ModelChoice {
    /// The model whose index answers searches.
    pub active: &'static ModelSpec,
    /// The model being prepared to replace it, while switching.
    pub incoming: Option<&'static ModelSpec>,
    /// Models whose files and vectors are still to be deleted.
    pub remove: Vec<&'static ModelSpec>,
}

impl ModelChoice {
    pub fn new(active: &'static ModelSpec) -> Self {
        Self {
            active,
            incoming: None,
            remove: Vec::new(),
        }
    }

    /// `<config>/kova/search-model`, beside the folder list `folders`.
    pub fn file_beside(folders: &Path) -> PathBuf {
        folders.with_file_name("search-model")
    }

    /// Read the choice. A missing file is `default`, untouched. A damaged file, or one naming a
    /// model Kova does not offer, is an error: the caller must then delete nothing.
    pub fn load(
        file: &Path,
        offered: &[&'static ModelSpec],
        default: &'static ModelSpec,
    ) -> CoreResult<Self> {
        match std::fs::read_to_string(file) {
            Ok(text) => parse(&text, offered).ok_or_else(damaged),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::new(default)),
            Err(e) if e.kind() == std::io::ErrorKind::InvalidData => Err(damaged()),
            Err(e) => Err(e.into()),
        }
    }

    /// Replace the file atomically: a crash leaves the old choice or the new one.
    pub fn save(&self, file: &Path) -> CoreResult<()> {
        let mut text = format!("{HEADER}\nactive {}\n", self.active.id);
        if let Some(incoming) = self.incoming {
            text.push_str(&format!("incoming {}\n", incoming.id));
        }
        for spec in &self.remove {
            text.push_str(&format!("remove {}\n", spec.id));
        }
        let parent = file
            .parent()
            .ok_or_else(|| CoreError::InvalidPath("preferences file has no folder".into()))?;
        std::fs::create_dir_all(parent)?;
        let mut temp_name = file.file_name().unwrap_or_default().to_owned();
        temp_name.push(format!(".{}.tmp", std::process::id()));
        let temp = parent.join(temp_name);
        let written = (|| -> std::io::Result<()> {
            use std::io::Write;
            let mut out = std::fs::File::create(&temp)?;
            out.write_all(text.as_bytes())?;
            out.sync_all()?;
            std::fs::rename(&temp, file)?;
            crate::save::sync_directory(parent);
            Ok(())
        })();
        if written.is_err() {
            let _ = std::fs::remove_file(&temp);
        }
        Ok(written?)
    }

    /// Queue `spec` for deletion, once.
    pub fn queue_removal(&mut self, spec: &'static ModelSpec) {
        if !self.remove.iter().any(|s| s.id == spec.id) {
            self.remove.push(spec);
        }
    }
}

fn damaged() -> CoreError {
    CoreError::SearchUnavailable(
        "AI Search's model setting is damaged. Choose a model in Settings.".into(),
    )
}

fn parse(text: &str, offered: &[&'static ModelSpec]) -> Option<ModelChoice> {
    let mut lines = text.lines();
    if lines.next()? != HEADER {
        return None;
    }
    let find = |id: &str| offered.iter().copied().find(|s| s.id == id);
    let mut active = None;
    let mut incoming = None;
    let mut remove: Vec<&'static ModelSpec> = Vec::new();
    for line in lines {
        let (key, id) = line.split_once(' ')?;
        let spec = find(id)?;
        match key {
            "active" if active.is_none() => active = Some(spec),
            "incoming" if incoming.is_none() => incoming = Some(spec),
            "remove" if !remove.iter().any(|s| s.id == spec.id) => remove.push(spec),
            _ => return None,
        }
    }
    let active = active?;
    let in_use = |spec: &ModelSpec| {
        spec.id == active.id || incoming.is_some_and(|i: &ModelSpec| i.id == spec.id)
    };
    if incoming.is_some_and(|i| i.id == active.id) || remove.iter().any(|s| in_use(s)) {
        return None;
    }
    Some(ModelChoice {
        active,
        incoming,
        remove,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::retrieval::models::MODELS;

    fn spec(id: &'static str) -> &'static ModelSpec {
        Box::leak(Box::new(ModelSpec { id, ..MODELS[0] }))
    }

    #[test]
    fn a_missing_file_is_the_default_and_a_saved_choice_reads_back() {
        let dir = tempfile::tempdir().unwrap();
        let file = ModelChoice::file_beside(&dir.path().join("search-folders"));
        let (a, b, c) = (spec("a"), spec("b"), spec("c"));
        let offered = [a, b, c];
        assert_eq!(
            ModelChoice::load(&file, &offered, a).unwrap(),
            ModelChoice::new(a)
        );
        assert!(!file.exists(), "reading never writes");

        let choice = ModelChoice {
            active: b,
            incoming: Some(c),
            remove: vec![a],
        };
        choice.save(&file).unwrap();
        assert_eq!(ModelChoice::load(&file, &offered, a).unwrap(), choice);
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "kova-search-model 1\nactive b\nincoming c\nremove a\n"
        );
        // No temporary file is left behind.
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_damaged_or_contradictory_file_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("search-model");
        let (a, b) = (spec("a"), spec("b"));
        let offered = [a, b];
        for text in [
            "",
            "kova-search-model 2\nactive a\n",
            "kova-search-model 1\n",
            "kova-search-model 1\nactive a\nactive b\n",
            "kova-search-model 1\nactive unknown\n",
            "kova-search-model 1\nactive a\nincoming a\n",
            "kova-search-model 1\nactive a\nremove a\n",
            "kova-search-model 1\nactive a\nincoming b\nremove b\n",
            "kova-search-model 1\nactive a\nwhatever b\n",
            "kova-search-model 1\nactive  a\n",
        ] {
            std::fs::write(&file, text).unwrap();
            let error = ModelChoice::load(&file, &offered, a).unwrap_err();
            assert!(
                matches!(error, CoreError::SearchUnavailable(_)),
                "{text:?}: {error:?}"
            );
        }
        std::fs::write(&file, [0xff, 0xfe]).unwrap();
        assert!(ModelChoice::load(&file, &offered, a).is_err());
    }

    #[test]
    fn removals_are_queued_once() {
        let (a, b) = (spec("a"), spec("b"));
        let mut choice = ModelChoice::new(a);
        choice.queue_removal(b);
        choice.queue_removal(b);
        assert_eq!(choice.remove.len(), 1);
    }
}
