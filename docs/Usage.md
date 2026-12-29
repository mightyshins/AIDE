# Using AIDE on Windows

Open AIDE and pick your project. Check the project name and **NEXT** before clicking **Done**. AIDE edits the project's original Markdown files.

## Add a project

1. Launch the installed app once. Press Win+R, enter `%APPDATA%\AIDE\configs` and press Enter.
2. Copy `example.toml` to a new name such as `garden.toml`. Set the project name, allowed folders and file paths to match your workspace. Review every action before use. Only use configs from authors you trust because they choose which programs AIDE can run.
3. In the project folder, keep current tasks in `TODO.md`, assistant instructions in `AGENTS.md` and milestone checklists in `milestones\M0.md`, `M1.md` and so on.
4. Restart AIDE and select the project.

## Work through a checklist

Use one line per task. For example, put these lines in your current milestone file.

```md
- [ ] Choose a cover image
- [ ] Draft the introduction
- [x] Collect reference photos
```

**Done** checks off the first open task. **Skip** moves it below the next open task, so in this example the introduction comes first. Skip needs two open tasks. Both changes persist and AIDE makes a .bak backup first. If the buttons are disabled, return to the current milestone. Other milestones open read-only.

To save a thought without leaving the checklist, type it in **Quick capture** and press Enter. Look under **Capture** in the project's TODO.md, even when viewing a milestone.

## Find, edit and share files

- **Files** — Choose a configured folder and click a file. For Markdown, switch between the formatted preview and source. Choose Edit, then **Save (backup first)** to keep changes. Esc closes the popup. Choose Split to keep the list beside the preview. AIDE remembers the layout.
- **AGENTS** — Open the project's instructions before handing work to an assistant.
- **Shared** — Review incoming files, place handoffs in outgoing and move finished items to archive. Drag a file to its destination and check the move confirmation. If the name already exists, rename the file first.
- **Snippets** — Save reusable text with a project tag. Search across projects and copy the match you need.

## Run a project action

Open **Actions** and choose a configured job. For a deployment, review the dry run and destination before confirming. Deployment copies newer files only. Check the job log for results. The bell shows finished jobs and watched folder changes after the first scan.
