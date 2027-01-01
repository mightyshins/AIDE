use crate::models::{JobDraft, SavedJob};

#[tauri::command]
pub fn action_details(slug: String, name: String, housekeeping: bool) -> Result<SavedJob, String> {
    crate::services::settings::action_details(slug, name, housekeeping)
}

#[tauri::command]
pub fn change_project_action(
    slug: String,
    original: SavedJob,
    draft: Option<JobDraft>,
) -> Result<(), String> {
    crate::services::settings::change_project_action(slug, original, draft)
}

#[tauri::command]
pub fn add_project_job(slug: String, draft: JobDraft) -> Result<(), String> {
    crate::services::settings::add_project_job(slug, draft)
}

#[tauri::command]
pub fn add_project_folder(
    slug: String,
    name: String,
    folder: String,
    create: bool,
) -> Result<(), String> {
    crate::services::settings::add_project_folder(slug, name, folder, create)
}
