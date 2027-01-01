use crate::models::{FileChange, FileEntry, Preview, StoredInfo};

#[tauri::command]
pub fn list_tab_files(
    slug: String,
    tab: String,
    subdir: Option<String>,
) -> Result<Vec<FileEntry>, String> {
    crate::services::files::list_tab_files(slug, tab, subdir)
}

#[tauri::command]
pub fn preview_tab_file(
    slug: String,
    tab: String,
    name: String,
    subdir: Option<String>,
) -> Result<Preview, String> {
    crate::services::files::preview_tab_file(slug, tab, name, subdir)
}

#[tauri::command]
pub fn list_shared(slug: String, folder: String) -> Result<Vec<FileEntry>, String> {
    crate::services::files::list_shared(slug, folder)
}

#[tauri::command]
pub fn preview_shared_file(slug: String, folder: String, name: String) -> Result<Preview, String> {
    crate::services::files::preview_shared_file(slug, folder, name)
}

#[tauri::command]
pub fn move_shared(
    slug: String,
    folder: String,
    name: String,
    dest: String,
    attachments: Option<Vec<String>>,
    undo_ids: Option<Vec<uuid::Uuid>>,
) -> Result<FileChange, String> {
    crate::services::files::move_shared(slug, folder, name, dest, attachments, undo_ids)
}

#[tauri::command]
pub fn move_tab_file(
    slug: String,
    tab: String,
    name: String,
    dest_tab: String,
    subdir: Option<String>,
    dest_subdir: Option<String>,
    undo_ids: Option<Vec<uuid::Uuid>>,
) -> Result<FileChange, String> {
    crate::services::files::move_tab_file(slug, tab, name, dest_tab, subdir, dest_subdir, undo_ids)
}

#[tauri::command]
pub fn rename_file(
    slug: String,
    kind: String,
    location: String,
    name: String,
    new_name: String,
    undo_ids: Option<Vec<uuid::Uuid>>,
) -> Result<FileChange, String> {
    crate::services::files::rename_file(slug, kind, location, name, new_name, undo_ids)
}

#[tauri::command]
pub fn save_file(
    slug: String,
    kind: String,
    location: String,
    name: String,
    text: String,
    subdir: Option<String>,
) -> Result<Preview, String> {
    crate::services::files::save_file(slug, kind, location, name, text, subdir)
}

#[tauri::command]
pub fn file_path(
    slug: String,
    kind: String,
    location: String,
    name: String,
    subdir: Option<String>,
) -> Result<String, String> {
    crate::services::files::file_path(slug, kind, location, name, subdir)
}

#[tauri::command]
pub fn file_contents(
    slug: String,
    kind: String,
    location: String,
    name: String,
    subdir: Option<String>,
) -> Result<String, String> {
    crate::services::files::file_contents(slug, kind, location, name, subdir)
}

#[tauri::command]
pub fn archive_file(
    slug: String,
    kind: String,
    location: String,
    name: String,
    bucket: String,
) -> Result<StoredInfo, String> {
    crate::services::files::archive_file(slug, kind, location, name, bucket)
}

#[tauri::command]
pub fn restore_file(
    slug: String,
    kind: String,
    location: String,
    name: String,
    bucket: String,
    stored_name: String,
    undo_ids: Option<Vec<uuid::Uuid>>,
) -> Result<Vec<FileEntry>, String> {
    crate::services::files::restore_file(slug, kind, location, name, bucket, stored_name, undo_ids)
}
