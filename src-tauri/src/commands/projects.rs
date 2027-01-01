use crate::models::{ProjectInfo, ProjectState};

#[tauri::command]
pub fn project_ignore_rules(slug: String, add: bool) -> Result<Vec<String>, String> {
    crate::services::projects::project_ignore_rules(slug, add)
}

#[tauri::command]
pub fn setup_project_layout(slug: String) -> Result<(), String> {
    crate::services::projects::setup_project_layout(slug)
}

#[tauri::command]
pub fn list_projects() -> Vec<ProjectInfo> {
    crate::services::projects::list_projects()
}

#[tauri::command]
pub fn get_project_state(slug: String, milestone: Option<u32>) -> Result<ProjectState, String> {
    crate::services::projects::get_project_state(slug, milestone)
}
