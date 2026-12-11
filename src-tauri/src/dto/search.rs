//! Payloads for local photo search: status, results and progress.

use std::path::PathBuf;

use gallery_core::MediaKind;
use gallery_core::retrieval::{
    AddOutcome, Coverage, CoverageKind, FolderState, Hit, InstallState, ModelProgress, ModelSpec,
    NameResults, Phase, Progress, Runtime, Snapshot, Stage, Status, UseOutcome, models,
};
use serde::Serialize;

use super::common::kind_str;

/// What the worker is doing. Sent as the `search-status` event and inside [`SearchStatusDto`].
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchActivityDto {
    /// unloaded | loading | ready | busy | unloading | failed
    pub runtime: &'static str,
    pub runtime_error: Option<String>,
    pub paused: bool,
    pub progress: Option<PassProgressDto>,
    pub last_error: Option<String>,
    /// The model searches use, and the one being prepared to replace it (ids).
    pub active_model: &'static str,
    pub incoming_model: Option<&'static str>,
    /// Switches completed since launch: a change means a new model now answers searches.
    pub switches: u64,
}

impl SearchActivityDto {
    /// Everything but the running counts.
    pub(crate) fn same_state(&self, other: &Self) -> bool {
        self.runtime == other.runtime
            && self.runtime_error == other.runtime_error
            && self.paused == other.paused
            && self.last_error == other.last_error
            && self.active_model == other.active_model
            && self.incoming_model == other.incoming_model
            && self.switches == other.switches
            && self.progress.as_ref().map(|p| (p.stage, p.model))
                == other.progress.as_ref().map(|p| (p.stage, p.model))
    }
}

impl From<&Status> for SearchActivityDto {
    fn from(status: &Status) -> Self {
        let (runtime, runtime_error) = match &status.runtime {
            Runtime::Unloaded => ("unloaded", None),
            Runtime::Loading => ("loading", None),
            Runtime::Ready => ("ready", None),
            Runtime::Busy => ("busy", None),
            Runtime::Unloading => ("unloading", None),
            Runtime::Failed(error) => ("failed", Some(error.clone())),
        };
        Self {
            runtime,
            runtime_error,
            paused: status.paused,
            progress: status.progress.map(|p| PassProgressDto {
                stage: match p.stage {
                    Stage::Checking => "checking",
                    Stage::Identifying => "identifying",
                    Stage::Embedding => "embedding",
                },
                model: p.model,
                model_name: models::by_id(p.model).map_or("", |m| m.name),
                ready: p.ready,
                total: p.total,
            }),
            last_error: status.last_error.clone(),
            active_model: status.active_model,
            incoming_model: status.incoming_model,
            switches: status.switches,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PassProgressDto {
    /// checking | identifying | embedding
    pub stage: &'static str,
    /// The model this stage prepares photos for (id and display name).
    pub model: &'static str,
    pub model_name: &'static str,
    pub ready: u64,
    pub total: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchModelDto {
    pub id: &'static str,
    pub name: &'static str,
    pub summary: &'static str,
    pub size_bytes: u64,
    pub license: &'static str,
    pub attribution: &'static str,
    /// absent | partial | installed | damaged
    pub state: &'static str,
    /// For `partial`: what a resumed download keeps.
    pub downloaded_bytes: u64,
    /// active (searches use it) | incoming (being prepared to replace it) | none
    pub role: &'static str,
    /// For the incoming model: how much of the library it has prepared.
    pub progress: Option<ModelProgressDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProgressDto {
    pub ready: u64,
    pub unusable: u64,
    pub total: u64,
}

impl From<ModelProgress> for ModelProgressDto {
    fn from(p: ModelProgress) -> Self {
        Self {
            ready: p.ready,
            unusable: p.unusable,
            total: p.total,
        }
    }
}

impl SearchModelDto {
    pub fn new(spec: &'static ModelSpec, state: InstallState, role: &'static str) -> Self {
        let (state, downloaded_bytes) = match state {
            InstallState::Absent => ("absent", 0),
            InstallState::Partial { downloaded } => ("partial", downloaded),
            InstallState::Installed { .. } => ("installed", 0),
            InstallState::Damaged => ("damaged", 0),
        };
        Self {
            id: spec.id,
            name: spec.name,
            summary: spec.summary,
            size_bytes: spec.total_bytes(),
            license: spec.license,
            attribution: spec.attribution,
            state,
            downloaded_bytes,
            role,
            progress: None,
        }
    }
}

/// What choosing a model did: unchanged | switched (at once) | switching (prepared in the
/// background; the current model answers until it is done).
pub fn use_outcome_str(outcome: UseOutcome) -> &'static str {
    match outcome {
        UseOutcome::Unchanged => "unchanged",
        UseOutcome::Switched => "switched",
        UseOutcome::Switching => "switching",
    }
}

/// Sent as `search-model-changed` when a switch completes.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelChangedDto {
    pub id: &'static str,
    pub name: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchFolderDto {
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderCoverageDto {
    pub path: String,
    /// ready | unavailable
    pub state: &'static str,
    pub last_complete_check_ms: Option<i64>,
    pub last_check_incomplete: bool,
    /// Photos found in the folder, those ready to search, and those that could not be prepared.
    pub photos: u64,
    pub ready: u64,
    pub unusable: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverageDto {
    /// full | partial | none: whether the scope's folders are all ready to search.
    pub kind: &'static str,
    /// Photos with a vector: what a search looks at.
    pub searched: u64,
    /// Photos still being prepared.
    pub waiting: u64,
    /// Photos that could not be prepared.
    pub unusable: u64,
    pub folders: Vec<FolderCoverageDto>,
}

impl From<Coverage> for CoverageDto {
    fn from(coverage: Coverage) -> Self {
        Self {
            kind: match coverage.kind {
                CoverageKind::Full => "full",
                CoverageKind::Partial => "partial",
                CoverageKind::None => "none",
            },
            searched: coverage.searched,
            waiting: coverage.waiting,
            unusable: coverage.unusable,
            folders: coverage
                .folders
                .into_iter()
                .filter_map(|folder| {
                    Some(FolderCoverageDto {
                        path: folder.path.to_str()?.to_owned(),
                        state: match folder.state {
                            FolderState::Ready => "ready",
                            FolderState::Unavailable => "unavailable",
                        },
                        last_complete_check_ms: folder.last_complete_check_ms,
                        last_check_incomplete: folder.last_check_incomplete,
                        photos: folder.photos,
                        ready: folder.ready,
                        unusable: folder.unusable,
                    })
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchStatusDto {
    /// The model search uses.
    pub model: SearchModelDto,
    /// Every model Kova offers, in the order setup offers them, the one in use included.
    pub models: Vec<SearchModelDto>,
    pub activity: SearchActivityDto,
    pub folders: Vec<SearchFolderDto>,
    pub coverage: CoverageDto,
    pub installing: bool,
}

/// A result: a file entry (like a grid tile) with its score.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHitDto {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub modified_at_ms: u64,
    pub kind: &'static str,
    pub score: f32,
    /// The score reaches the active model's close-match floor.
    pub close: bool,
}

fn hit_dto(hit: Hit) -> Option<SearchHitDto> {
    let path = hit.path.to_str()?.to_owned();
    let name = hit.path.file_name()?.to_str()?.to_owned();
    let kind = MediaKind::from_extension(hit.path.extension()?.to_str()?)?;
    Some(SearchHitDto {
        path,
        name,
        size: hit.size,
        modified_at_ms: hit.modified_ms,
        kind: kind_str(kind),
        score: hit.score,
        close: hit.close,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NameHitDto {
    pub path: String,
    pub name: String,
    /// The whole name, its start, or a word in it: ranked above photos found by meaning.
    pub strong: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NameFileDto {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub modified_at_ms: u64,
    pub kind: &'static str,
    pub strong: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NameResultsDto {
    pub folders: Vec<NameHitDto>,
    pub files: Vec<NameFileDto>,
}

impl From<NameResults> for NameResultsDto {
    fn from(results: NameResults) -> Self {
        Self {
            folders: results
                .folders
                .into_iter()
                .filter_map(|hit| {
                    Some(NameHitDto {
                        name: hit.path.file_name()?.to_str()?.to_owned(),
                        path: hit.path.to_str()?.to_owned(),
                        strong: hit.grade.is_strong(),
                    })
                })
                .collect(),
            files: results
                .files
                .into_iter()
                .filter_map(|hit| {
                    let kind = MediaKind::from_extension(hit.path.extension()?.to_str()?)?;
                    Some(NameFileDto {
                        name: hit.path.file_name()?.to_str()?.to_owned(),
                        path: hit.path.to_str()?.to_owned(),
                        size: hit.size,
                        modified_at_ms: hit.modified_ms,
                        kind: kind_str(kind),
                        strong: hit.grade.is_strong(),
                    })
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResultsDto {
    pub request: u64,
    pub query: String,
    /// Changes whenever the searched index was rebuilt.
    pub generation: u64,
    pub hits: Vec<SearchHitDto>,
    /// Results dropped because the file changed or disappeared since it was prepared.
    pub stale_skipped: u32,
    /// Too many results were stale to fill the page; a later search may find more.
    pub validation_exhausted: bool,
    pub coverage: CoverageDto,
}

impl From<Snapshot> for SearchResultsDto {
    fn from(snapshot: Snapshot) -> Self {
        Self {
            request: snapshot.request,
            query: snapshot.query,
            generation: snapshot.generation,
            hits: snapshot.hits.into_iter().filter_map(hit_dto).collect(),
            stale_skipped: snapshot.stale_skipped,
            validation_exhausted: snapshot.validation_exhausted,
            coverage: snapshot.coverage.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AddFolderOutcomeDto {
    /// `covers`: listed folders inside the new one, now searched through it.
    Added {
        path: String,
        covers: Vec<String>,
    },
    /// Already inside a listed folder, which keeps searching it.
    AddedCovered {
        path: String,
        covered_by: String,
    },
    AlreadyListed {
        path: String,
    },
}

fn lossy(path: PathBuf) -> String {
    path.to_string_lossy().into_owned()
}

impl From<AddOutcome> for AddFolderOutcomeDto {
    fn from(outcome: AddOutcome) -> Self {
        match outcome {
            AddOutcome::Added { path, covers } => Self::Added {
                path: lossy(path),
                covers: covers.into_iter().map(lossy).collect(),
            },
            AddOutcome::AddedCovered { path, covered_by } => Self::AddedCovered {
                path: lossy(path),
                covered_by: lossy(covered_by),
            },
            AddOutcome::AlreadyListed { path } => Self::AlreadyListed { path: lossy(path) },
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallProgressDto {
    /// The model being downloaded.
    pub model: &'static str,
    /// downloading | verifying | activating
    pub phase: &'static str,
    pub done_bytes: u64,
    pub total_bytes: u64,
}

impl InstallProgressDto {
    pub fn new(model: &'static ModelSpec, progress: Progress) -> Self {
        Self {
            model: model.id,
            phase: match progress.phase {
                Phase::Downloading => "downloading",
                Phase::Verifying => "verifying",
                Phase::Activating => "activating",
            },
            done_bytes: progress.done_bytes,
            total_bytes: progress.total_bytes,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The shape `AddFolderOutcome` in `src/types/search.ts` expects.
    #[test]
    fn add_folder_outcomes_use_camel_case_names() {
        let outcome = AddFolderOutcomeDto::from(AddOutcome::AddedCovered {
            path: PathBuf::from("/photos/trips"),
            covered_by: PathBuf::from("/photos"),
        });
        assert_eq!(
            serde_json::to_value(outcome).unwrap(),
            serde_json::json!({
                "kind": "addedCovered",
                "path": "/photos/trips",
                "coveredBy": "/photos",
            })
        );
    }
}
