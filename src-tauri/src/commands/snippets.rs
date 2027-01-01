use crate::models::Snippet;

#[tauri::command]
pub fn snippets_list() -> Vec<Snippet> {
    crate::services::snippets::snippets_list()
}

#[tauri::command]
pub fn snippets_save(
    title: String,
    body: String,
    tags: Vec<String>,
    project: String,
) -> Result<Vec<Snippet>, String> {
    crate::services::snippets::snippets_save(title, body, tags, project)
}

#[tauri::command]
pub fn snippets_update(
    id: String,
    title: String,
    body: String,
    tags: Vec<String>,
    project: Option<String>,
) -> Result<Vec<Snippet>, String> {
    crate::services::snippets::snippets_update(id, title, body, tags, project)
}

#[tauri::command]
pub fn snippets_delete(id: String) -> Result<Vec<Snippet>, String> {
    crate::services::snippets::snippets_delete(id)
}
