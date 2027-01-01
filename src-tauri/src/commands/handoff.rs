use crate::models::Preview;
use crate::services::handoff::{Attachment, Brief, MailSummary};

#[tauri::command]
pub async fn choose_attachments() -> Result<Vec<(u64, String)>, String> {
    crate::services::handoff::choose_attachments().await
}

#[tauri::command]
pub async fn copy_to_tab(slug: String, tab: String, subdir: String, attachments: Vec<Attachment>) -> Result<u64, String> {
    crate::services::handoff::copy_to_tab(slug, tab, subdir, attachments).await
}

#[tauri::command]
pub fn undo_tab_copy(slug: String, id: u64) -> Result<(), String> {
    crate::services::handoff::undo_tab_copy(slug, id)
}

#[tauri::command]
pub async fn create_outgoing(
    slug: String,
    brief: Option<Brief>,
    attachments: Vec<Attachment>,
) -> Result<(), String> {
    crate::services::handoff::create_outgoing(slug, brief, attachments).await
}

#[tauri::command]
pub fn attach_outgoing(
    slug: String,
    name: String,
    expected: String,
    attachments: Vec<Attachment>,
) -> Result<Preview, String> {
    crate::services::handoff::attach_outgoing(slug, name, expected, attachments)
}

#[tauri::command]
pub fn handoff_references(
    slug: String,
    folder: String,
    name: String,
) -> Result<Vec<String>, String> {
    crate::services::handoff::handoff_references(slug, folder, name)
}

#[tauri::command]
pub async fn mail_summary(slug: String) -> Result<MailSummary, String> {
    crate::services::handoff::mail_summary(slug).await
}
