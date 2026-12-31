import AppIntents
import Capacitor
import WidgetKit

/// The app's side of quick capture (JS name "QuickCapture", used by src/capture.ts): what the share
/// extension left in the App Group, and the snapshot the widgets show. See Shared/CaptureStore.swift.
@objc(QuickCapturePlugin)
public class QuickCapturePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "QuickCapturePlugin"
    public let jsName = "QuickCapture"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "pendingCaptures", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeCaptures", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setSnapshot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeLink", returnType: CAPPluginReturnPromise),
    ]

    /// An action (Siri, Shortcuts, a Control Center control: Shared/Intents.swift) left a link while the
    /// app was running: tell the page, which takes it.
    override public func load() {
        NotificationCenter.default.addObserver(forName: PendingLink.changed, object: nil, queue: .main) { [weak self] _ in
            self?.notifyListeners("link", data: [:])
        }
    }

    /// -> { url?: string }: the propernotes:// link an action left for the app, once.
    @objc func takeLink(_ call: CAPPluginCall) {
        if let url = PendingLink.take() { call.resolve(["url": url]) } else { call.resolve([:]) }
    }

    /// -> { json: "[{ id, title?, text?, url?, folderId?, createdAt }]" }, oldest first. They stay until removed.
    @objc func pendingCaptures(_ call: CAPPluginCall) {
        let list = CaptureStore.pending().map { item -> [String: Any] in
            var o: [String: Any] = ["id": item.id, "createdAt": item.capture.createdAt]
            if let v = item.capture.title { o["title"] = v }
            if let v = item.capture.text { o["text"] = v }
            if let v = item.capture.url { o["url"] = v }
            if let v = item.capture.folderId { o["folderId"] = v }
            return o
        }
        guard let data = try? JSONSerialization.data(withJSONObject: list),
              let json = String(data: data, encoding: .utf8)
        else { return call.resolve(["json": "[]"]) }
        call.resolve(["json": json])
    }

    /// { ids: string[] }: these are notes now.
    @objc func removeCaptures(_ call: CAPPluginCall) {
        CaptureStore.remove(call.getArray("ids", String.self) ?? [])
        call.resolve()
    }

    /// { json: "{ notes, folders }" }: saves it, and has the widgets redraw.
    @objc func setSnapshot(_ call: CAPPluginCall) {
        guard let json = call.getString("json")?.data(using: .utf8) else {
            return call.reject("A snapshot is required.")
        }
        do {
            try CaptureStore.writeSnapshot(json)
        } catch {
            return call.reject("Couldn't save the snapshot.", nil, error)
        }
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve()
    }
}

/// What Siri and Spotlight offer without any setup, and the Shortcuts app lists under ProperNotes.
@available(iOS 16.0, *)
struct ProperNotesShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: NewNoteIntent(),
            phrases: ["New note in \(.applicationName)", "Start a note in \(.applicationName)"],
            shortTitle: "New Note",
            systemImageName: "square.and.pencil"
        )
        AppShortcut(
            intent: NewChecklistIntent(),
            phrases: ["New checklist in \(.applicationName)", "Start a checklist in \(.applicationName)"],
            shortTitle: "New Checklist",
            systemImageName: "checklist"
        )
        AppShortcut(
            intent: AddNoteIntent(),
            phrases: ["Add a note in \(.applicationName)", "Add to \(.applicationName)"],
            shortTitle: "Add Note",
            systemImageName: "plus"
        )
        AppShortcut(
            intent: SearchNotesIntent(),
            phrases: ["Search \(.applicationName)", "Search my notes in \(.applicationName)"],
            shortTitle: "Search Notes",
            systemImageName: "magnifyingglass"
        )
    }
}
