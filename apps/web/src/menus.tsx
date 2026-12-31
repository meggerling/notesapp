/**
 * The app's menus, built from registry commands so each item has the same name, shortcut and
 * behaviour as everywhere else: a note's ••• and right-click menu, a folder's, and the list's view
 * options. (docs/ux-plan.md §6.2)
 */
import { FOLDER_ICONS, FOLDER_INKS, LIST_ORDERS, LIST_ORDER_NAMES, folderInk, tagKey, type ListOrder } from "@quill/shared";
import { CommandItem } from "./CommandButton";
import { ICON_NAMES, INK_NAMES, currentContext, isEnabled, command, places, run } from "./commands";
import { statsOf } from "./stats";
import { MenuCheckboxItem, MenuChoice, MenuGroup, MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSubmenu } from "./ui";
import { SORT_NAMES, type SortBy } from "./viewPrefs";
import { headings } from "./sections";
import { foldableItems } from "./itemFolds";
import { isMobile } from "./panes";
import * as I from "./icons";
import { templateName } from "./templates";
import { FLAG_COUNTS, folderListsOf, listRulesOf } from "./settings";

const icon = (Icon: typeof I.Pin) => <Icon width={16} height={16} />;

/**
 * Lists ▸: how this note's lists keep their order (docs/settings-plan.md §5.2). It says whether the note
 * follows your defaults (Settings ▸ Lists) or has its own; Use My Defaults goes back to them.
 */
function ListsSubmenu() {
  const ctx = currentContext();
  const enabled = isEnabled(command("note.flagsFirst"), ctx);
  const note = enabled ? ctx.targets[0] : null;
  const rules = listRulesOf(note);
  return (
    <MenuSubmenu label="Lists" icon={icon(I.Sort)} disabled={!enabled} width={248}>
      <MenuGroup label={note?.lists ? "This note's own settings" : "Using your defaults"}>
        <MenuCheckboxItem command="note.flagsFirst" checked={rules.flagsFirst} onChange={() => run("note.flagsFirst")}>
          Flagged Items on Top
        </MenuCheckboxItem>
        <MenuCheckboxItem command="note.checkedLast" checked={rules.checkedLast} onChange={() => run("note.checkedLast")}>
          Checked Items at Bottom
        </MenuCheckboxItem>
      </MenuGroup>
      <MenuSeparator />
      <MenuGroup label="Number of Flags">
        <MenuRadioGroup value={String(rules.flagCount)} onChange={(n: string) => run("note.flagCount", Number(n))}>
          {FLAG_COUNTS.map((n) => (
            <MenuChoice key={n} value={String(n)} command="note.flagCount">
              {n} Flags
            </MenuChoice>
          ))}
        </MenuRadioGroup>
      </MenuGroup>
      <MenuSeparator />
      <MenuGroup label="Keep Sorted By">
        <MenuRadioGroup value={rules.order} onChange={(order: ListOrder) => run("note.listOrder", order)}>
          {LIST_ORDERS.map((o) => (
            <MenuChoice key={o} value={o} command="note.listOrder">
              {LIST_ORDER_NAMES[o]}
            </MenuChoice>
          ))}
        </MenuRadioGroup>
      </MenuGroup>
      <MenuSeparator />
      <CommandItem id="note.listOptions" label="All Note Settings…" />
      {note?.lists && <CommandItem id="note.listDefaults" label={folderListsOf(note.folderId) ? "Use the Folder's Settings" : "Use My Defaults"} />}
    </MenuSubmenu>
  );
}

/** Move to ▸ with every folder, the current one ticked. */
function MoveSubmenu() {
  const ctx = currentContext();
  const enabled = isEnabled(command("note.moveTo"), ctx);
  const here = ctx.targets.length === 1 ? ctx.targets[0].folderId : undefined;
  return (
    <MenuSubmenu label="Move to" icon={icon(I.FolderIcon)} disabled={!enabled}>
      {[null, ...places(ctx.folders)].map((f) => {
        const id = f?.id ?? null;
        return (
          <MenuItem
            key={id ?? "unfiled"}
            command="note.moveTo"
            icon={<i className={"dot" + (f ? "" : " hollow")} data-ink={f ? folderInk(f) : undefined} />}
            checked={id === here}
            onClick={() => run("note.moveTo", id)}
          >
            {f?.name ?? "Unfiled"}
          </MenuItem>
        );
      })}
    </MenuSubmenu>
  );
}

/**
 * The list's ••• menu: New Note from Template ▸ with each template (a phone, or no templates yet: the
 * command, which asks which or shows Templates). In Templates itself, the starter templates.
 */
export function TemplateMenuItems() {
  const ctx = currentContext();
  if (ctx.scope === "trash" || ctx.scope === "flagged") return null;
  const items =
    ctx.scope === "templates" ? (
      <CommandItem id="templates.starters" />
    ) : isMobile() || !ctx.templates.length ? (
      <CommandItem id="note.fromTemplate" />
    ) : (
      <MenuSubmenu label="New Note from Template" icon={icon(I.Template)}>
        {ctx.templates.map((t) => (
          <MenuItem key={t.id} command="note.fromTemplate" onClick={() => run("note.fromTemplate", t.id)}>
            {templateName(t)}
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem command="go.scope" onClick={() => run("go.scope", "templates")}>
          Edit Templates
        </MenuItem>
      </MenuSubmenu>
    );
  return (
    <>
      {items}
      <MenuSeparator />
    </>
  );
}

/** Tags in use, ticked where every selected note has it already (a new tag is typed in the note). */
function TagSubmenu() {
  const ctx = currentContext();
  const tags = ctx.tags.filter((t) => !t.implied);
  if (!tags.length) return null;
  const enabled = isEnabled(command("note.tag"), ctx);
  const has = (key: string) => ctx.targets.length > 0 && ctx.targets.every((n) => statsOf(n).tags.some((t) => tagKey(t) === key));
  return (
    <MenuSubmenu label="Tag" icon={icon(I.Hash)} disabled={!enabled}>
      {tags.map((t) => (
        <MenuItem key={t.key} command="note.tag" checked={has(t.key)} onClick={() => run("note.tag", t.tag)}>
          #{t.tag}
        </MenuItem>
      ))}
    </MenuSubmenu>
  );
}

/** The open note's reminder, for its menu on a phone: when it's due (if it's set), and how to change it. */
export interface NoteReminder {
  due: string | null;
  onOpen: () => void;
}

/**
 * What you can do to a note (or the selected notes): the editor's ••• button and right-click on a note.
 * On a phone the editor's toolbar is only Back and this menu (☰), so it also shows the note's folder
 * and its reminder, which have buttons of their own in the toolbar on a wider screen.
 */
export function NoteMenuItems({ inEditor = false, reminder }: { inEditor?: boolean; reminder?: NoteReminder }) {
  const ctx = currentContext();
  const phone = inEditor && isMobile();
  const here = phone && ctx.targets.length === 1 ? ctx.targets[0] : undefined;
  const folder = here ? ctx.folders.find((f) => f.id === here.folderId) : undefined;
  // In the note's own ••• menu (not a right-click in the list): Find, and folding when it has sections.
  const sections = inEditor && !!ctx.editor && headings(ctx.editor.state.doc).some((h) => h.end > h.index + 1);
  const outline = inEditor && !!ctx.editor && foldableItems(ctx.editor.state.doc).length > 0;
  if (ctx.targets.length && ctx.targets.every((n) => n.trashedAt !== null)) {
    return (
      <>
        <CommandItem id="note.restore" />
        <CommandItem id="note.copyMarkdown" />
        <MenuSeparator />
        <CommandItem id="note.deleteForever" danger />
      </>
    );
  }
  // A template is in no folder and has no tags of its own: it's for starting notes.
  const template = ctx.targets.length === 1 && !!ctx.targets[0].template;
  return (
    <>
      {template && isEnabled(command("template.use"), ctx) && (
        <>
          <CommandItem id="template.use" />
          <MenuSeparator />
        </>
      )}
      <CommandItem id="note.pin" />
      {/* A phone has no room for a menu beside a menu: Move to… opens a sheet of folders. */}
      {template ? null : here ? (
        <CommandItem
          id="note.moveTo"
          label="Folder"
          icon={icon(I.FolderIcon)}
          meta={
            <span className="menu-folder">
              <i className={"dot" + (folder ? "" : " hollow")} data-ink={folder ? folderInk(folder) : undefined} />
              <span>{folder?.name ?? "Unfiled"}</span>
            </span>
          }
        />
      ) : isMobile() ? (
        <CommandItem id="note.moveTo" label="Move to…" icon={icon(I.FolderIcon)} />
      ) : (
        <MoveSubmenu />
      )}
      {phone && reminder && !template && (
        <MenuItem icon={icon(I.Bell)} meta={reminder.due ?? undefined} onClick={reminder.onOpen}>
          {reminder.due ? "Reminder" : "Add Reminder…"}
        </MenuItem>
      )}
      {!isMobile() && !template && <TagSubmenu />}
      {inEditor && !template && <CommandItem id="note.addField" />}
      <CommandItem id="note.duplicate" label={template ? "Duplicate Template" : undefined} />
      {!template && <CommandItem id="note.saveAsTemplate" />}
      {ctx.targets.length === 1 && (
        <>
          <MenuSeparator />
          {/* A phone has no room for a menu beside a menu: Note Settings… opens a sheet, with Full Width and the rest in it. */}
          {isMobile() ? (
            <CommandItem id="note.listOptions" />
          ) : (
            <>
              <ListsSubmenu />
              <MenuCheckboxItem icon={<I.Rows width={16} height={16} />} command="note.fullWidth" checked={listRulesOf(ctx.targets[0]).fullWidth} onChange={() => run("note.fullWidth")}>
                Full Width
              </MenuCheckboxItem>
              <MenuCheckboxItem icon={<I.Spark width={16} height={16} />} command="note.assistants" checked={listRulesOf(ctx.targets[0]).assistants} onChange={() => run("note.assistants")}>
                Visible to Claude &amp; ChatGPT
              </MenuCheckboxItem>
            </>
          )}
        </>
      )}
      {inEditor && (
        <>
          <MenuSeparator />
          <CommandItem id="find.show" />
          {sections && <CommandItem id="section.collapseAll" />}
          {sections && <CommandItem id="section.expandAll" />}
          {outline && <CommandItem id="list.collapseAll" />}
          {outline && <CommandItem id="list.expandAll" />}
        </>
      )}
      <MenuSeparator />
      <CommandItem id="note.info" />
      {isEnabled(command("note.openWindow"), ctx) && <CommandItem id="note.openWindow" />}
      {isEnabled(command("note.history"), ctx) && <CommandItem id="note.history" />}
      {ctx.signedIn && <CommandItem id="note.copyLink" />}
      <CommandItem id="note.copyMarkdown" />
      <MenuSeparator />
      <CommandItem id="note.trash" danger />
    </>
  );
}

/** A folder's menu: the list header's ••• in a folder, and right-click on a folder in the sidebar. */
/** A tag's menu: in the sidebar (right-click) and its view's options. */
export function TagMenuItems() {
  const ctx = currentContext();
  if (!ctx.tag) return null;
  return (
    <>
      <CommandItem id="note.new" />
      <CommandItem id="tag.rename" label="Rename Tag" />
      <MenuSeparator />
      <CommandItem id="tag.delete" label="Delete Tag" danger />
    </>
  );
}

export function FolderMenuItems() {
  const ctx = currentContext();
  const folder = ctx.folder;
  if (!folder) return null;
  const kind = folder.query ? "Smart Folder" : "Folder";
  return (
    <>
      <CommandItem id="note.new" />
      {folder.query && <CommandItem id="smart.edit" />}
      <CommandItem id="folder.rename" label={`Rename ${kind}`} />
      {!folder.query && <CommandItem id="folder.listOptions" label="Folder Settings…" />}
      <MenuRadioGroup label="Ink" className="ink-row" value={folderInk(folder)} onChange={(ink) => run("folder.ink", ink)}>
        {FOLDER_INKS.map((ink) => (
          <MenuRadioItem key={ink} value={ink} label={INK_NAMES[ink]} className="ink-swatch" data-ink={ink} data-command="folder.ink" />
        ))}
      </MenuRadioGroup>
      {/* A Smart Folder has its own symbol. */}
      {!folder.query && (
      <MenuRadioGroup label="Icon" className="icon-row" value={folder.icon ?? "none"} onChange={(icon) => run("folder.icon", icon)}>
        <MenuRadioItem value="none" label="Dot" className="icon-swatch" data-ink={folderInk(folder)} data-command="folder.icon">
          <i className="dot" data-ink={folderInk(folder)} />
        </MenuRadioItem>
        {FOLDER_ICONS.map((icon) => (
          <MenuRadioItem key={icon} value={icon} label={ICON_NAMES[icon]} className="icon-swatch" data-ink={folderInk(folder)} data-command="folder.icon">
            <I.FolderSymbol icon={icon} width={18} height={18} />
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
      )}
      <MenuSeparator />
      <CommandItem id="folder.moveUp" />
      <CommandItem id="folder.moveDown" />
      <MenuSeparator />
      <CommandItem id="folder.delete" label={`Delete ${kind}`} danger />
    </>
  );
}

/** How the list is sorted and grouped (Apple Notes' View Options). */
export function ViewMenuItems() {
  const ctx = currentContext();
  if (!isEnabled(command("view.sort"), ctx)) return null;
  return (
    <>
      {isMobile() && (
        <>
          <CommandItem id="view.select" />
          <MenuSeparator />
        </>
      )}
      <MenuGroup label="View as">
        <MenuRadioGroup value={ctx.view.gallery ? "gallery" : "list"} onChange={(v: string) => run(v === "gallery" ? "view.gallery" : "view.list")}>
          <MenuChoice value="list" command="view.list">
            List
          </MenuChoice>
          <MenuChoice value="gallery" command="view.gallery">
            Gallery
          </MenuChoice>
        </MenuRadioGroup>
      </MenuGroup>
      <MenuSeparator />
      <MenuGroup label="Sort by">
        <MenuRadioGroup value={ctx.view.sort} onChange={(sort: SortBy) => run("view.sort", sort)}>
          {(Object.keys(SORT_NAMES) as SortBy[]).map((s) => (
            <MenuChoice key={s} value={s} command="view.sort">
              {SORT_NAMES[s]}
            </MenuChoice>
          ))}
        </MenuRadioGroup>
      </MenuGroup>
      <MenuSeparator />
      <MenuCheckboxItem
        command="view.groupByDate"
        checked={ctx.view.groupByDate && ctx.view.sort !== "title"}
        disabled={!isEnabled(command("view.groupByDate"), ctx)}
        onChange={() => run("view.groupByDate")}
      >
        Group by Date
      </MenuCheckboxItem>
      {!ctx.view.gallery && (
        <MenuCheckboxItem command="view.compact" checked={ctx.view.compact} onChange={() => run("view.compact")}>
          Compact Rows
        </MenuCheckboxItem>
      )}
      <MenuCheckboxItem command="view.pinned" checked={ctx.view.pinnedCollapsed} onChange={() => run("view.pinned")}>
        Collapse Pinned Notes
      </MenuCheckboxItem>
      {isEnabled(command("view.focus"), ctx) && (
        <>
          <MenuSeparator />
          <CommandItem id="view.focus" />
        </>
      )}
    </>
  );
}
