use crate::services::checklist_setup::Overview;

#[tauri::command]
pub fn checklist_options(slug: String) -> Result<Overview, String> {
    crate::services::checklist_setup::checklist_options(slug)
}

#[tauri::command]
pub fn choose_checklist(
    slug: String,
    destination: String,
    expected: Vec<Option<String>>,
    selected_path: String,
    imports: Vec<usize>,
    decisions: std::collections::HashMap<String, bool>,
) -> Result<(), String> {
    crate::services::checklist_setup::choose_checklist(
        slug,
        destination,
        expected,
        selected_path,
        imports,
        decisions,
    )
}
