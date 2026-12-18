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
    ]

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
