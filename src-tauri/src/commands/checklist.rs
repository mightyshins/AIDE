use crate::models::ProjectState;

#[tauri::command]
pub fn task_change(
    slug: String,
    milestone: Option<u32>,
    source: String,
    version: String,
    op: String,
    index: usize,
    target: Option<usize>,
    title: String,
) -> Result<ProjectState, String> {
    crate::services::checklist::task_change(
        slug, milestone, source, version, op, index, target, title,
    )
}

#[tauri::command]
pub fn checklist_toggle(
    slug: String,
    milestone: Option<u32>,
    index: usize,
    expected: String,
    done: bool,
) -> Result<ProjectState, String> {
    crate::services::checklist::checklist_toggle(slug, milestone, index, expected, done)
}

#[tauri::command]
pub fn checklist_done(slug: String, milestone: Option<u32>) -> Result<ProjectState, String> {
    crate::services::checklist::checklist_done(slug, milestone)
}

#[tauri::command]
pub fn checklist_skip(slug: String, milestone: Option<u32>) -> Result<ProjectState, String> {
    crate::services::checklist::checklist_skip(slug, milestone)
}

#[tauri::command]
pub fn add_milestone(slug: String, title: String, expected: Option<u32>) -> Result<ProjectState, String> {
    crate::services::checklist::add_milestone(slug, title, expected)
}

#[tauri::command]
pub fn capture_note(slug: String, title: String, body: String) -> Result<String, String> {
    crate::services::checklist::capture_note(slug, title, body)
}

#[tauri::command]
pub fn quick_capture(slug: String, text: String) -> Result<ProjectState, String> {
    crate::services::checklist::quick_capture(slug, text)
}
