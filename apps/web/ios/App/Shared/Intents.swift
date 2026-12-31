import AppIntents
import Foundation

/// The iPhone's ways into ProperNotes from outside it (docs/ux-update-plan.md §5): actions for Siri and
/// Shortcuts, and the ones behind the Control Center and Lock Screen controls (Widgets/ProperNotesWidgets.swift).
/// This file is in the app and in its widgets extension: a control's action has to be in both.
///
/// An action that opens the app leaves a propernotes:// link for it (the same links the widgets use,
/// src/captureText.ts parseAppLink); the app follows it when it comes forward (QuickCapturePlugin takeLink).

/// A link waiting for the app, in the App Group so it gets there whichever process the action ran in.
enum PendingLink {
    static let changed = Notification.Name("ProperNotesPendingLink")
    private static var defaults: UserDefaults? { UserDefaults(suiteName: CaptureStore.appGroup) }

    static func set(_ url: String) {
        defaults?.set(url, forKey: "pendingLink")
        defaults?.set(Date().timeIntervalSince1970, forKey: "pendingLinkAt")
        NotificationCenter.default.post(name: changed, object: nil)
    }

    /// The link, once. One the app never came forward for is dropped after a minute, so an old tap
    /// doesn't start a note the next day.
    static func take() -> String? {
        guard let defaults, let url = defaults.string(forKey: "pendingLink") else { return nil }
        let at = defaults.double(forKey: "pendingLinkAt")
        defaults.removeObject(forKey: "pendingLink")
        defaults.removeObject(forKey: "pendingLinkAt")
        return Date().timeIntervalSince1970 - at < 60 ? url : nil
    }
}

@available(iOS 16.0, *)
struct NewNoteIntent: AppIntent {
    static var title: LocalizedStringResource = "New Note"
    static var description = IntentDescription("Opens ProperNotes on a new note.")
    static var openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        PendingLink.set("propernotes://new")
        return .result()
    }
}

@available(iOS 16.0, *)
struct NewChecklistIntent: AppIntent {
    static var title: LocalizedStringResource = "New Checklist"
    static var description = IntentDescription("Opens ProperNotes on a new checklist.")
    static var openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        PendingLink.set("propernotes://new?checklist=1")
        return .result()
    }
}

@available(iOS 16.0, *)
struct SearchNotesIntent: AppIntent {
    static var title: LocalizedStringResource = "Search Notes"
    static var description = IntentDescription("Opens ProperNotes with the search field ready.")
    static var openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        PendingLink.set("propernotes://search")
        return .result()
    }
}

/// Adds a note without opening the app: for Siri ("add a note in ProperNotes") and for shortcuts that
/// pass text along. Like something shared to the app, it's a note the next time the app is opened.
@available(iOS 16.0, *)
struct AddNoteIntent: AppIntent {
    static var title: LocalizedStringResource = "Add Note"
    static var description = IntentDescription("Saves text as a new note. It's in ProperNotes the next time you open the app.")

    @Parameter(title: "Text", inputOptions: String.IntentInputOptions(multiline: true))
    var text: String

    static var parameterSummary: some ParameterSummary {
        Summary("Add \(\.$text) to ProperNotes")
    }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return .result(dialog: "There was nothing to add.") }
        try CaptureStore.add(.init(title: nil, text: trimmed, url: nil, folderId: nil, createdAt: Date().timeIntervalSince1970 * 1000))
        return .result(dialog: "Added. It'll be in ProperNotes when you next open it.")
    }
}
