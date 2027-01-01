use crate::models::Snippet;
use crate::storage::{load_snippets, remove_snippet, save_snippets, update_snippet};

pub(crate) fn snippets_list() -> Vec<Snippet> {
    load_snippets()
}

pub(crate) fn snippets_save(
    title: String,
    body: String,
    tags: Vec<String>,
    project: String,
) -> Result<Vec<Snippet>, String> {
    if title.trim().is_empty() || body.trim().is_empty() {
        return Err("Snippet needs a title and body.".into());
    }
    let mut list = load_snippets();
    let id = format!(
        "s{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    );
    list.insert(
        0,
        Snippet {
            id,
            title: title.trim().into(),
            body,
            tags,
            project,
        },
    );
    save_snippets(&list)?;
    Ok(list)
}

pub(crate) fn snippets_update(
    id: String,
    title: String,
    body: String,
    tags: Vec<String>,
    project: Option<String>,
) -> Result<Vec<Snippet>, String> {
    if title.trim().is_empty() || body.trim().is_empty() {
        return Err("Snippet needs a title and body.".into());
    }
    let mut list = load_snippets();
    if !update_snippet(&mut list, &id, &title, &body, tags) {
        return Err("Snippet no longer exists.".into());
    }
    if let Some(scope) = project {
        if let Some(item) = list.iter_mut().find(|s| s.id == id) {
            item.project = scope;
        }
    }
    save_snippets(&list)?;
    Ok(list)
}

pub(crate) fn snippets_delete(id: String) -> Result<Vec<Snippet>, String> {
    let mut list = load_snippets();
    remove_snippet(&mut list, &id);
    save_snippets(&list)?;
    Ok(list)
}
