use crate::config;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Clone)]
pub(crate) struct ProjectInfo {
    pub(crate) slug: String,
    pub(crate) name: String,
    pub(crate) ok: bool,
    pub(crate) warnings: Vec<String>,
    pub(crate) errors: Vec<String>,
}

#[derive(Serialize, Clone)]
pub(crate) struct Item {
    pub(crate) text: String,
    pub(crate) done: bool,
    pub(crate) section: String,
    pub(crate) group: usize,
    pub(crate) depth: usize,
    pub(crate) line: usize,
}

#[derive(Serialize, Clone)]
pub(crate) struct MilestoneInfo {
    pub(crate) n: u32,
    pub(crate) label: String,
    pub(crate) current: bool,
}

#[derive(Serialize, Clone)]
pub(crate) struct TabInfo {
    pub(crate) name: String,
    pub(crate) kind: String,
    pub(crate) readonly: bool,
    pub(crate) exists: bool,
}

#[derive(Serialize, Clone)]
pub(crate) struct ActionInfo {
    pub(crate) name: String,
    pub(crate) confirm: bool,
    pub(crate) readonly: bool,
    pub(crate) detached: bool,
}
#[derive(Serialize, Clone)]
pub(crate) struct DeployInfo {
    pub(crate) name: String,
    pub(crate) target: String,
}
#[derive(Serialize, Clone)]
pub(crate) struct HousekeepingInfo {
    pub(crate) name: String,
    pub(crate) source_glob: String,
    pub(crate) dest: String,
    pub(crate) confirm: bool,
    pub(crate) undo: bool,
}

#[derive(Serialize)]
pub(crate) struct ProjectState {
    pub(crate) slug: String,
    pub(crate) name: String,
    pub(crate) todo_exists: bool,
    pub(crate) agents_exists: bool,
    pub(crate) agents_preview: String,
    pub(crate) milestones: Vec<MilestoneInfo>,
    pub(crate) milestone_tab: Option<String>,
    pub(crate) current_milestone: Option<u32>,
    pub(crate) viewing_milestone: Option<u32>,
    pub(crate) readonly_browse: bool,
    pub(crate) revision: String,
    pub(crate) source_label: String,
    pub(crate) items: Vec<Item>,
    pub(crate) next: Option<String>,
    pub(crate) done: usize,
    pub(crate) total: usize,
    pub(crate) note: String,
    pub(crate) tabs: Vec<TabInfo>,
    pub(crate) shared_root: Option<String>,
    pub(crate) actions: Vec<ActionInfo>,
    pub(crate) deploys: Vec<DeployInfo>,
    pub(crate) housekeeping: Vec<HousekeepingInfo>,
}

#[derive(Serialize, Clone)]
pub(crate) struct FileEntry {
    pub(crate) modified: Option<String>,
    pub(crate) name: String,
    pub(crate) is_dir: bool,
    pub(crate) size: u64,
}

#[derive(Serialize)]
pub(crate) struct Preview {
    pub(crate) title: String,
    pub(crate) text: String,
    pub(crate) note: String,
    pub(crate) path: String,
    pub(crate) editable: bool,
    #[serde(default)]
    pub(crate) image: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct FileChange {
    pub(crate) files: Vec<FileEntry>,
    pub(crate) ids: Vec<uuid::Uuid>,
}

#[derive(serde::Serialize)]
pub(crate) struct StoredInfo {
    pub(crate) ids: Vec<uuid::Uuid>,
    pub(crate) files: Vec<FileEntry>,
    pub(crate) stored_name: String,
    pub(crate) bucket: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub(crate) struct Snippet {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) body: String,
    #[serde(default)]
    pub(crate) tags: Vec<String>,
    #[serde(default)]
    pub(crate) project: String,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum JobDraft {
    Action {
        name: String,
        command: Vec<String>,
        cwd: Option<String>,
        confirm: bool,
        readonly: bool,
        detached: bool,
        timeout_minutes: Option<u64>,
    },
    Housekeeping {
        name: String,
        source: String,
        pattern: String,
        dest: String,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
pub(crate) enum SavedJob {
    Action(config::Action),
    Housekeeping(config::Housekeeping),
}

#[derive(Serialize, Clone)]
pub struct JobInfo {
    pub id: String,
    pub slug: String,
    pub label: String,
    pub status: String,
    pub log_name: String,
    pub started_label: String,
    pub detail: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Notification {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub body: String,
    pub read: bool,
    pub created_label: String,
}

#[derive(Serialize)]
pub struct HousekeepingResult {
    pub moved: Vec<String>,
    pub skipped: Vec<String>,
    pub can_undo: bool,
}
