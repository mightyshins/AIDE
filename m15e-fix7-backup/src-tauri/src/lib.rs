mod commands;
mod config;
mod filesystem;
mod models;
mod notifications;
mod operations;
mod platform;
mod provenance;
mod services;
mod storage;

#[cfg(test)]
mod tests;

pub fn run() {
    tauri::Builder::default()
        .on_window_event(services::handoff::window_event)
        .invoke_handler(tauri::generate_handler![
            commands::handoff::choose_attachments,
            commands::handoff::mail_summary,
            commands::handoff::create_outgoing,
            commands::handoff::copy_to_tab,
            commands::handoff::undo_tab_copy,
            filesystem::managed::routed::history::operation_history,
            filesystem::managed::routed::history::recover_operation,
            filesystem::managed::routed::history::cleanup_operations,
            filesystem::managed::routed::history::retire_operations,
            provenance::verify_provenance,
            commands::handoff::attach_outgoing,
            commands::handoff::handoff_references,
            commands::workspace::choose_workspace,
            commands::workspace::workspace_plan,
            commands::workspace::finish_workspace,
            commands::projects::list_projects,
            commands::projects::project_ignore_rules,
            commands::projects::setup_project_layout,
            commands::checklist_setup::checklist_options,
            commands::checklist_setup::choose_checklist,
            commands::projects::get_project_state,
            commands::checklist::task_change,
            commands::checklist::checklist_done,
            commands::checklist::checklist_skip,
            commands::checklist::checklist_toggle,
            commands::settings::add_project_folder,
            commands::settings::add_project_job,
            commands::settings::action_details,
            commands::settings::change_project_action,
            commands::checklist::add_milestone,
            commands::checklist::quick_capture,
            commands::checklist::capture_note,
            commands::snippets::snippets_list,
            commands::snippets::snippets_save,
            commands::snippets::snippets_update,
            commands::snippets::snippets_delete,
            commands::files::list_tab_files,
            commands::files::preview_tab_file,
            commands::files::list_shared,
            commands::files::preview_shared_file,
            commands::files::move_shared,
            commands::files::move_tab_file,
            commands::files::rename_file,
            commands::files::save_file,
            commands::files::file_contents,
            commands::files::file_path,
            commands::files::archive_file,
            commands::files::restore_file,
            commands::jobs::run_action,
            commands::jobs::deploy_dry_run,
            commands::jobs::deploy_run,
            commands::jobs::list_jobs,
            commands::jobs::job_log,
            commands::jobs::preview_housekeeping,
            commands::jobs::run_housekeeping,
            commands::jobs::undo_housekeeping,
            commands::notifications::notifications_list,
            commands::notifications::notifications_poll,
            commands::notifications::notifications_mark_read,
            commands::notifications::notifications_clear,
            commands::notifications::notifications_dismiss,
        ])
        .run(tauri::generate_context!())
        .expect("error while running AIDE");
}
