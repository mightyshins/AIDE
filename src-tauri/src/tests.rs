use crate::config;
use crate::config::Config;
use crate::filesystem::{bucket_dir, plain_filename, shared_dir, subdir_path};
use crate::models::Snippet;
use crate::services::checklist::{milestone_files, parse_items};
use crate::services::files::{base64_encode, image_mime};
use crate::storage::{
    pick_config_dir, remove_snippet, should_seed_snippets, update_snippet, EXAMPLE_CONFIG,
};
use std::path::{Path, PathBuf};

#[test]
fn parse_items_styles() {
    let items = parse_items("- [x] a\n- [] b\n- [ ] c\ntext\n- [?] no\n");
    assert_eq!(items.len(), 3);
    assert!(items[0].1 && !items[1].1);
}
#[test]
fn plain_filename_guard() {
    assert!(plain_filename("note.md").is_ok());
    assert!(plain_filename("../secret").is_err());
    assert!(plain_filename("a/b").is_err());
    assert!(plain_filename("a\\b").is_err());
    assert!(plain_filename("..").is_err());
}
#[test]
fn shared_folder_guard() {
    let mut cfg = Config::default();
    cfg.project.root = "/srv/project".into();
    cfg.extra_roots = vec!["/srv/shared".into()];
    cfg.shared = Some(config::Shared {
        root: "/srv/shared".into(),
    });
    assert!(shared_dir(&cfg, "incoming").is_ok());
    assert!(shared_dir(&cfg, "scratch").is_err());
    assert!(shared_dir(&cfg, "../etc").is_err());
}
#[test]
fn bucket_guard() {
    assert!(bucket_dir("colony-drift", "archive").is_ok());
    assert!(bucket_dir("colony-drift", "trash").is_ok());
    assert!(bucket_dir("colony-drift", "../etc").is_err());
    assert!(bucket_dir("../evil", "trash").is_err());
}
#[test]
fn image_and_subdir_guards() {
    assert_eq!(image_mime("sheet.PNG"), Some("image/png"));
    assert_eq!(image_mime("notes.md"), None);
    assert_eq!(base64_encode(b"Man"), "TWFu");
    assert_eq!(base64_encode(b"M"), "TQ==");
    assert!(subdir_path(Path::new("/x"), "Moonveil/sub").is_ok());
    assert!(subdir_path(Path::new("/x"), "../etc").is_err());
    assert!(subdir_path(Path::new("/x"), "a\\b").is_err());
}
#[test]
fn config_dir_pick_order() {
    let dev = PathBuf::from("dev/configs");
    let app = PathBuf::from("appdata/AIDE/configs");
    // APPDATA with project configs wins (installed build in use).
    assert_eq!(
        pick_config_dir(dev.clone(), true, Some(app.clone()), true),
        app
    );
    // Dev tree wins while APPDATA is empty/absent (Matty's checkout).
    assert_eq!(
        pick_config_dir(dev.clone(), true, Some(app.clone()), false),
        dev
    );
    // No dev tree: APPDATA fallback (first run, seeded).
    assert_eq!(
        pick_config_dir(dev.clone(), false, Some(app.clone()), false),
        app
    );
    // No APPDATA either: dev path (degraded, no crash).
    assert_eq!(pick_config_dir(dev.clone(), false, None, false), dev);
    assert!(EXAMPLE_CONFIG.contains("schema_version"));
}
#[test]
fn snippet_remove_update_and_seed_once() {
    let mut list = vec![
        Snippet {
            id: "seed-a".into(),
            title: "A".into(),
            body: "a".into(),
            tags: vec![],
            project: "aide".into(),
        },
        Snippet {
            id: "s1".into(),
            title: "B".into(),
            body: "b".into(),
            tags: vec![],
            project: "frank".into(),
        },
    ];
    assert!(remove_snippet(&mut list, "seed-a"));
    assert_eq!(list.len(), 1);
    assert!(!remove_snippet(&mut list, "seed-a"));
    assert!(update_snippet(
        &mut list,
        "s1",
        " B2 ",
        "b2",
        vec!["x".into()]
    ));
    assert_eq!(list[0].title, "B2");
    assert_eq!(list[0].project, "frank"); // edit preserves id/project/order
    assert!(!update_snippet(&mut list, "gone", "t", "b", vec![]));
    assert!(should_seed_snippets(false, false));
    assert!(!should_seed_snippets(false, true)); // deleted seeds stay deleted
    assert!(!should_seed_snippets(true, false));
}
#[test]
fn milestone_name_parse() {
    // exercised via milestone_files on missing dir = empty, no panic
    assert!(milestone_files(Path::new("/nonexistent-aide-test")).is_empty());
}


mod m15f {
    use crate::config::parse_and_validate;
    use crate::services::checklist::project_state;
    use std::{fs, path::PathBuf};

    struct Workspace(PathBuf);

    impl Drop for Workspace {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn existing_project_checklist_locations_and_response() {
        for relative in ["TODO.md", "AIDE/TODO.md"] {
            let root = std::env::temp_dir().join(format!("aide-m15f-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&root).unwrap();
            let workspace = Workspace(root);
            let todo = workspace.0.join(relative);
            fs::create_dir_all(todo.parent().unwrap()).unwrap();
            let original = "# TODO\n\n## Now\n\n- [x] Finished\n- [ ] Continue\n";
            fs::write(&todo, original).unwrap();
            let mut config = format!(
                "schema_version = 1\n[project]\nname = 'Fixture'\nslug = 'fixture'\nroot = '{}'
",
                workspace.0.display()
            );
            if relative == "AIDE/TODO.md" {
                fs::write(workspace.0.join("TODO.md"), "- [ ] Wrong file").unwrap();
                config.push_str("[checklist]\npath = 'AIDE/TODO.md'\n");
            }
            let (cfg, validation) = parse_and_validate(&config).unwrap();
            assert!(validation.ok, "{:?}", validation.errors);
            let state = serde_json::to_value(project_state(&cfg, None)).unwrap();
            assert_eq!(state["slug"], "fixture");
            assert_eq!(state["todo_exists"], true);
            assert_eq!(state["source_label"], relative);
            assert_eq!(state["done"], 1);
            assert_eq!(state["next"], "Continue");
            assert_eq!(fs::read_to_string(&todo).unwrap(), original);
        }
    }
}
