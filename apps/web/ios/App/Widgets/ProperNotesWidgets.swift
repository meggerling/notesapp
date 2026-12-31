import AppIntents
import SwiftUI
import WidgetKit

/// ProperNotes widgets (docs/ux-plan.md, Phase 7d). They show the app's snapshot (CaptureStore, written
/// by the app whenever its notes change) and open the app with propernotes:// links, which it follows
/// (src/captureText.ts parseAppLink): new, new?checklist=1, note/<id>.
@main
struct ProperNotesWidgets: WidgetBundle {
    var body: some Widget {
        NewNoteWidget()
        RecentNotesWidget()
        if #available(iOSApplicationExtension 18.0, *) {
            NewNoteControl()
            NewChecklistControl()
        }
    }
}

// MARK: - Controls (Control Center, the Lock Screen's corners, the Action button; iOS 18 on)

/// One tap to a new note, from anywhere. The action (Shared/Intents.swift) opens the app on it.
@available(iOSApplicationExtension 18.0, *)
struct NewNoteControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.meggerling.notes.control.newNote") {
            ControlWidgetButton(action: NewNoteIntent()) {
                Label("New Note", systemImage: "square.and.pencil")
            }
        }
        .displayName("New Note")
        .description("Start a note in ProperNotes.")
    }
}

@available(iOSApplicationExtension 18.0, *)
struct NewChecklistControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.meggerling.notes.control.newChecklist") {
            ControlWidgetButton(action: NewChecklistIntent()) {
                Label("New Checklist", systemImage: "checklist")
            }
        }
        .displayName("New Checklist")
        .description("Start a checklist in ProperNotes.")
    }
}

private enum Links {
    static let newNote = URL(string: "propernotes://new")!
    static let newChecklist = URL(string: "propernotes://new?checklist=1")!
    static func note(_ id: String) -> URL { URL(string: "propernotes://note/\(id)")! }
}

// MARK: - Timeline

struct NotesEntry: TimelineEntry {
    let date: Date
    let snapshot: CaptureStore.Snapshot
}

struct NotesProvider: TimelineProvider {
    func placeholder(in context: Context) -> NotesEntry {
        NotesEntry(date: .now, snapshot: .sample)
    }

    func getSnapshot(in context: Context, completion: @escaping (NotesEntry) -> Void) {
        let snapshot = CaptureStore.readSnapshot()
        // The widget gallery shows examples until the app has written its own.
        completion(NotesEntry(date: .now, snapshot: context.isPreview && snapshot.notes.isEmpty ? .sample : snapshot))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<NotesEntry>) -> Void) {
        // The app asks for a new timeline whenever its notes change; the next day only changes how times read.
        let tomorrow = Calendar.current.startOfDay(for: .now.addingTimeInterval(86_400))
        completion(Timeline(entries: [NotesEntry(date: .now, snapshot: CaptureStore.readSnapshot())], policy: .after(tomorrow)))
    }
}

extension CaptureStore.Snapshot {
    static let sample = CaptureStore.Snapshot(
        notes: [
            .init(id: "a", title: "Groceries", snippet: "", pinned: true, updatedAt: Date.now.timeIntervalSince1970 * 1000, tasks: 6, done: 2),
            .init(id: "b", title: "Trip ideas", snippet: "Lisbon in May, the coast road after", pinned: false,
                  updatedAt: Date.now.addingTimeInterval(-7200).timeIntervalSince1970 * 1000, tasks: 0, done: 0),
            .init(id: "c", title: "Book club", snippet: "Next: The Overstory", pinned: false,
                  updatedAt: Date.now.addingTimeInterval(-90_000).timeIntervalSince1970 * 1000, tasks: 0, done: 0),
        ],
        folders: []
    )
}

// MARK: - New Note (small, and the Lock Screen)

struct NewNoteWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "NewNote", provider: NotesProvider()) { entry in
            NewNoteView(entry: entry)
        }
        .configurationDisplayName("New Note")
        .description("Start a note with one tap.")
        .supportedFamilies([.systemSmall, .accessoryCircular])
    }
}

struct NewNoteView: View {
    @Environment(\.widgetFamily) private var family
    let entry: NotesEntry

    var body: some View {
        switch family {
        case .accessoryCircular:
            Image(systemName: "square.and.pencil")
                .font(.title2.weight(.medium))
                .widgetAccentable()
                .widgetURL(Links.newNote)
                .containerBackground(for: .widget) { AccessoryWidgetBackground() }
        default:
            VStack(alignment: .leading, spacing: 0) {
                Image(systemName: "square.and.pencil")
                    .font(.title.weight(.medium))
                    .foregroundStyle(Color.properAccent)
                Spacer(minLength: 8)
                Text("New Note")
                    .font(.system(.title3, design: .serif).weight(.semibold))
                    .foregroundStyle(Color.properText)
                if let last = entry.snapshot.notes.first {
                    Text(last.title.isEmpty ? "New Note" : last.title)
                        .font(.caption)
                        .foregroundStyle(Color.properMuted)
                        .lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .widgetURL(Links.newNote)
            .containerBackground(Color.properPaper, for: .widget)
        }
    }
}

// MARK: - Recent Notes (medium and large)

struct RecentNotesWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "RecentNotes", provider: NotesProvider()) { entry in
            RecentNotesView(entry: entry)
        }
        .configurationDisplayName("Recent Notes")
        .description("Your latest notes, and a new note or checklist in one tap.")
        .supportedFamilies([.systemMedium, .systemLarge])
    }
}

struct RecentNotesView: View {
    @Environment(\.widgetFamily) private var family
    let entry: NotesEntry

    private var notes: [CaptureStore.Snapshot.Note] {
        Array(entry.snapshot.notes.prefix(family == .systemLarge ? 6 : 3))
    }

    var body: some View {
        Group {
            if family == .systemLarge {
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 8) {
                        Text("ProperNotes")
                            .font(.system(.headline, design: .serif))
                            .foregroundStyle(Color.properText)
                        Spacer()
                        NewButton(icon: "checklist", label: "Checklist", url: Links.newChecklist, compact: true)
                        NewButton(icon: "square.and.pencil", label: "Note", url: Links.newNote, compact: true)
                    }
                    NoteList(notes: notes, now: entry.date)
                }
            } else {
                HStack(alignment: .top, spacing: 12) {
                    VStack(spacing: 8) {
                        NewButton(icon: "square.and.pencil", label: "Note", url: Links.newNote, compact: false)
                        NewButton(icon: "checklist", label: "Checklist", url: Links.newChecklist, compact: false)
                    }
                    .frame(width: 76)
                    NoteList(notes: notes, now: entry.date)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .containerBackground(Color.properPaper, for: .widget)
    }
}

private struct NewButton: View {
    let icon: String
    let label: String
    let url: URL
    let compact: Bool

    var body: some View {
        Link(destination: url) {
            Group {
                if compact {
                    Label(label, systemImage: icon)
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                } else {
                    VStack(spacing: 4) {
                        Image(systemName: icon).font(.title3.weight(.medium))
                        Text(label).font(.caption2.weight(.semibold))
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .foregroundStyle(Color.properAccent)
            .background(Color.properAccent.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
    }
}

private struct NoteList: View {
    let notes: [CaptureStore.Snapshot.Note]
    let now: Date

    var body: some View {
        if notes.isEmpty {
            Text("Your latest notes show up here.")
                .font(.caption)
                .foregroundStyle(Color.properMuted)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(notes.enumerated()), id: \.element.id) { index, note in
                    if index > 0 { Divider().overlay(Color.properLine) }
                    Link(destination: Links.note(note.id)) { NoteRow(note: note, now: now) }
                }
                Spacer(minLength: 0)
            }
        }
    }
}

private struct NoteRow: View {
    let note: CaptureStore.Snapshot.Note
    let now: Date

    private var when: String {
        let date = Date(timeIntervalSince1970: note.updatedAt / 1000)
        if Calendar.current.isDate(date, inSameDayAs: now) { return date.formatted(date: .omitted, time: .shortened) }
        return date.formatted(.dateTime.month(.abbreviated).day())
    }

    private var detail: String {
        if note.tasks > 0 { return "\(note.done) of \(note.tasks) done" }
        return note.snippet
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 4) {
                if note.pinned {
                    Image(systemName: "pin.fill").font(.system(size: 9)).foregroundStyle(Color.properAccent)
                }
                Text(note.title.isEmpty ? "New Note" : note.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Color.properText)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text(when).font(.caption2).foregroundStyle(Color.properMuted)
            }
            if !detail.isEmpty {
                Text(detail).font(.caption).foregroundStyle(Color.properMuted).lineLimit(1)
            }
        }
        .padding(.vertical, 5)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
