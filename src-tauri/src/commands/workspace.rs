use crate::services::workspace::Plan;

#[tauri::command]
pub async fn choose_workspace() -> Result<Option<String>, String> {
    crate::services::workspace::choose_workspace().await
}

#[tauri::command]
pub fn workspace_plan(folder: String, name: String, importing: bool) -> Result<Plan, String> {
    crate::services::workspace::workspace_plan(folder, name, importing)
}

#[tauri::command]
pub fn finish_workspace(
    folder: String,
    name: String,
    slug: String,
    existing: Vec<String>,
    original: String,
    introduction: String,
    create: bool,
    importing: bool,
    renames: std::collections::BTreeMap<String, String>,
) -> Result<(), String> {
    crate::services::workspace::finish_workspace(
        folder,
        name,
        slug,
        existing,
        original,
        introduction,
        create,
        importing,
        renames,
    )
}
