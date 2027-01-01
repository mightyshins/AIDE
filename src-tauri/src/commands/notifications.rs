use crate::models::Notification;

#[tauri::command]
pub fn notifications_list() -> Vec<Notification> {
    crate::notifications::notifications_list()
}

#[tauri::command]
pub fn notifications_poll(slug: String) -> Result<Vec<Notification>, String> {
    crate::notifications::notifications_poll(slug)
}

#[tauri::command]
pub fn notifications_dismiss(id: String) -> Result<Vec<Notification>, String> {
    crate::notifications::notifications_dismiss(id)
}

#[tauri::command]
pub fn notifications_clear() -> Result<(), String> {
    crate::notifications::notifications_clear()
}

#[tauri::command]
pub fn notifications_mark_read() -> Vec<Notification> {
    crate::notifications::notifications_mark_read()
}
