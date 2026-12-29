import Foundation

/// Where the app and its extensions meet (docs/ux-plan.md, Phase 7d). The notes live in the app's web
/// view, out of the extensions' reach, so they share a folder in the App Group instead:
///
/// - the share extension leaves what's shared in `Captures/`, one file each; the app turns them into
///   notes when it opens or comes back (QuickCapturePlugin, then src/capture.ts), and only then removes them;
/// - the app keeps `snapshot.json` up to date: its latest notes for the widgets, and its folders for the
///   share sheet to offer.
///
/// The App Group must be on all three targets (App, ShareExtension, Widgets), in their .entitlements.
enum CaptureStore {
    static let appGroup = "group.com.meggerling.notes"

    /// Something shared, waiting for the app. Times are milliseconds, as in the web app.
    struct Capture: Codable {
        var title: String?
        var text: String?
        var url: String?
        var folderId: String?
        var createdAt: Double
    }

    /// What the widgets show and the share sheet offers (written by the app's web view, src/capture.ts).
    struct Snapshot: Codable {
        struct Note: Codable, Identifiable {
            var id: String
            var title: String
            var snippet: String
            var pinned: Bool
            var updatedAt: Double
            var tasks: Int
            var done: Int
        }
        struct Folder: Codable, Identifiable {
            var id: String
            var name: String
        }
        var notes: [Note]
        var folders: [Folder]

        static let empty = Snapshot(notes: [], folders: [])
    }

    private static var container: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)
    }
    private static var inbox: URL? { container?.appendingPathComponent("Captures", isDirectory: true) }
    private static var snapshotFile: URL? { container?.appendingPathComponent("snapshot.json") }

    // MARK: The share sheet's inbox

    /// Leaves a capture for the app. One file each, so two shares can't overwrite each other.
    static func add(_ capture: Capture) throws {
        guard let inbox else { throw CocoaError(.fileNoSuchFile) }
        try FileManager.default.createDirectory(at: inbox, withIntermediateDirectories: true)
        let file = inbox.appendingPathComponent("\(UUID().uuidString).json")
        try JSONEncoder().encode(capture).write(to: file, options: .atomic)
    }

    /// What's waiting, each with its id (to remove it once it's a note), oldest first.
    static func pending() -> [(id: String, capture: Capture)] {
        guard let inbox,
              let files = try? FileManager.default.contentsOfDirectory(at: inbox, includingPropertiesForKeys: nil)
        else { return [] }
        return files
            .filter { $0.pathExtension == "json" }
            .compactMap { file -> (id: String, capture: Capture)? in
                guard let data = try? Data(contentsOf: file),
                      let capture = try? JSONDecoder().decode(Capture.self, from: data)
                else {
                    // Unreadable: it never will be.
                    try? FileManager.default.removeItem(at: file)
                    return nil
                }
                return (file.deletingPathExtension().lastPathComponent, capture)
            }
            .sorted { $0.capture.createdAt < $1.capture.createdAt }
    }

    /// Removes captures that are notes now.
    static func remove(_ ids: [String]) {
        guard let inbox else { return }
        for id in ids where UUID(uuidString: id) != nil {
            try? FileManager.default.removeItem(at: inbox.appendingPathComponent("\(id).json"))
        }
    }

    // MARK: The snapshot

    static func readSnapshot() -> Snapshot {
        guard let file = snapshotFile,
              let data = try? Data(contentsOf: file),
              let snapshot = try? JSONDecoder().decode(Snapshot.self, from: data)
        else { return .empty }
        return snapshot
    }

    /// Saves the app's snapshot, if it's one (the JSON is checked first).
    static func writeSnapshot(_ json: Data) throws {
        _ = try JSONDecoder().decode(Snapshot.self, from: json)
        guard let file = snapshotFile else { throw CocoaError(.fileNoSuchFile) }
        try json.write(to: file, options: .atomic)
    }
}
