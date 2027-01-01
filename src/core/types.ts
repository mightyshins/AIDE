import { type SharedFolder } from "../lib/files";

export interface ProjectInfo { slug: string; name: string; ok: boolean; warnings: string[]; errors: string[] }

interface Item { text: string; done: boolean; section?:string; group?:number; depth?:number }

interface MilestoneInfo { n: number; label: string; current: boolean }

interface TabInfo { name: string; kind: string; readonly: boolean; exists: boolean }

interface ActionInfo { name: string; confirm: boolean; readonly: boolean; detached: boolean }

interface DeployInfo { name: string; target: string }

interface HousekeepingInfo { source_glob?: string; dest?: string; name: string; confirm: boolean; undo: boolean }

export interface JobInfo { id: string; slug: string; label: string; status: string; log_name: string; started_label: string; detail: string }

export interface NotificationInfo { id: string; kind: string; title: string; body: string; read: boolean; created_label: string }

export interface ProjectState {
  slug: string; name: string; todo_exists: boolean; agents_exists: boolean;
  agents_preview: string; milestones: MilestoneInfo[]; milestone_tab?: string | null;
  current_milestone: number | null; viewing_milestone: number | null;
  readonly_browse: boolean; revision?:string; source_label: string; items: Item[];
  next: string | null; done: number; total: number; note: string;
  tabs: TabInfo[]; shared_root: string | null;
  actions: ActionInfo[]; deploys: DeployInfo[]; housekeeping: HousekeepingInfo[];
}

export interface FileEntry { modified?: string | null; name: string; is_dir: boolean; size: number }

export interface Preview { title: string; text: string; note: string; path: string; editable: boolean; image?: string | null }

export type UiTab = "checklist" | "files" | "snippets" | "shared" | "actions" | "settings";

export type ReplyLink = [SharedFolder, string];

export type MailSummary = { incoming: number; replies: Record<string, ReplyLink[]> };

export type Undo =
  | { type: "copy-tab"; id: number; slug: string }
  | { type: "move-tab"; subdir: string; name: string; from: string; to: string }
  | { type: "move-shared"; attachments?: string[]; name: string; from: SharedFolder; to: SharedFolder }
  | { type: "rename"; kind: "tab" | "shared"; location: string; from: string; to: string }
  | { type: "stored"; kind: "tab" | "shared"; location: string; name: string; bucket: string; stored: string };

export type DocumentRef = { slug:string; kind:"tab"|"shared"; folder:string; subdir:string; name:string };

export interface TaskView { filter:string; query:string; top:number }
