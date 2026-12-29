import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// ProperNotes in the share sheet (docs/ux-plan.md, Phase 7d): a page, a link or some text becomes a note,
/// in Unfiled or a folder picked here. The notes are out of reach from here (they live in the app's web
/// view), so the capture waits in the App Group (CaptureStore) and the app adds it the next time it opens.
final class ShareViewController: UIViewController {
    private let model = ShareModel()

    override func viewDidLoad() {
        super.viewDidLoad()
        let host = UIHostingController(rootView: ShareView(
            model: model,
            cancel: { [weak self] in self?.cancel() },
            save: { [weak self] in self?.save() }
        ))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)

        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        Task { await model.load(items) }
    }

    private func cancel() {
        extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
    }

    private func save() {
        do {
            try CaptureStore.add(model.capture)
            extensionContext?.completeRequest(returningItems: nil)
        } catch {
            model.error = "Couldn't save it for ProperNotes. Try again."
        }
    }
}

@MainActor
final class ShareModel: ObservableObject {
    @Published var title = ""
    @Published var text = ""
    @Published var url: URL?
    @Published var folderId = ""
    @Published var loading = true
    @Published var error: String?
    /// As of the app's last snapshot.
    let folders = CaptureStore.readSnapshot().folders

    /// Reads what was shared: Safari sends the page's title and its link; other apps, text or a link.
    func load(_ items: [NSExtensionItem]) async {
        var texts: [String] = []
        for item in items {
            if title.isEmpty, let t = item.attributedTitle?.string.trimmingCharacters(in: .whitespacesAndNewlines) {
                title = t
            }
            if let t = item.attributedContentText?.string.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty {
                texts.append(t)
            }
            for provider in item.attachments ?? [] {
                if url == nil, provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                   let u = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL,
                   ["http", "https"].contains(u.scheme?.lowercased() ?? "") {
                    url = u
                } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                          let s = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
                    texts.append(s.trimmingCharacters(in: .whitespacesAndNewlines))
                }
            }
        }
        // Apps often send the title or the link again as the text.
        var seen = Set([title, url?.absoluteString ?? ""])
        texts = texts.filter { !$0.isEmpty && seen.insert($0).inserted }
        // Safari sends a page's title as its text: with a link, one short line is the title.
        if title.isEmpty, url != nil, let first = texts.first, !first.contains("\n"), first.count <= 160 {
            title = first
            texts.removeFirst()
        }
        text = texts.joined(separator: "\n\n")
        loading = false
    }

    var capture: CaptureStore.Capture {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let x = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return CaptureStore.Capture(
            title: t.isEmpty ? nil : t,
            text: x.isEmpty ? nil : x,
            url: url?.absoluteString,
            folderId: folderId.isEmpty ? nil : folderId,
            createdAt: Date().timeIntervalSince1970 * 1000
        )
    }

    var canSave: Bool {
        !loading && (url != nil || !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }
}

struct ShareView: View {
    @ObservedObject var model: ShareModel
    let cancel: () -> Void
    let save: () -> Void

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Title", text: $model.title)
                        .font(.system(.title3, design: .serif).weight(.semibold))
                    TextField("Note", text: $model.text, axis: .vertical)
                        .lineLimit(3...10)
                    if let url = model.url {
                        Label {
                            Text(url.host ?? url.absoluteString).lineLimit(1)
                        } icon: {
                            Image(systemName: "link")
                        }
                        .foregroundStyle(Color.properMuted)
                    }
                }
                Section {
                    Picker("Folder", selection: $model.folderId) {
                        Text("Unfiled").tag("")
                        ForEach(model.folders) { Text($0.name).tag($0.id) }
                    }
                } footer: {
                    Text("It's added to your notes when you next open ProperNotes.")
                }
                if let error = model.error {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle("ProperNotes")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: cancel)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save", action: save)
                        .fontWeight(.semibold)
                        .disabled(!model.canSave)
                }
            }
        }
        .tint(Color.properAccent)
    }
}
