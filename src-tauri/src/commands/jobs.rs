use crate::models::{HousekeepingResult, JobInfo};
use crate::services::jobs;
use crate::storage::find_config;

// --- M5 commands: actions / deploy / housekeeping / notifications ---
// Typed only; names resolve against config, never raw argv/paths from UI.

#[tauri::command]
pub fn run_action(slug: String, name: String, stamp: Option<String>) -> Result<JobInfo, String> {
    jobs::run_action(&find_config(&slug)?, &name, stamp)
}
#[tauri::command]
pub fn deploy_dry_run(
    slug: String,
    name: String,
    stamp: Option<String>,
) -> Result<JobInfo, String> {
    jobs::deploy_dry_run(&find_config(&slug)?, &name, stamp)
}
#[tauri::command]
pub fn deploy_run(slug: String, name: String, dry_run_id: String, stamp: Option<String>) -> Result<JobInfo, String> {
    jobs::deploy_run(&find_config(&slug)?, &name, dry_run_id, stamp)
}
#[tauri::command]
pub fn list_jobs(slug: String) -> Vec<JobInfo> {
    jobs::list_jobs(&slug)
}
#[tauri::command]
pub fn job_log(slug: String, log_name: String) -> Result<String, String> {
    jobs::job_log(&slug, &log_name)
}
#[tauri::command]
pub fn preview_housekeeping(slug: String, name: String) -> Result<Vec<String>, String> {
    Ok(jobs::housekeeping_plan(&find_config(&slug)?, &name)?.2)
}
#[tauri::command]
pub fn run_housekeeping(slug: String, name: String, expected: Vec<String>) -> Result<HousekeepingResult, String> {
    jobs::run_housekeeping(&find_config(&slug)?, &name, expected)
}
#[tauri::command]
pub fn undo_housekeeping(slug: String, name: String) -> Result<HousekeepingResult, String> {
    jobs::undo_housekeeping(&find_config(&slug)?, &name)
}
