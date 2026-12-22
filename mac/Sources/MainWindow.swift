import AppKit
import WebKit

/// The page's single-key shortcuts pass through WebKit; without this, macOS beeps at unused ones.
final class MainWindow: NSWindow {
    override func noResponder(for eventSelector: Selector) {}
}

/// Find in page (⌘F, ⌘G, ⇧⌘G). WKWebView can search but has no bar of its own.
@MainActor
final class FindBar: NSTitlebarAccessoryViewController, NSSearchFieldDelegate {
    private let webView: WKWebView
    private let field = NSSearchField()

    init(webView: WKWebView) {
        self.webView = webView
        super.init(nibName: nil, bundle: nil)
        layoutAttribute = .bottom
        isHidden = true
        field.placeholderString = "Find on this page"
        field.delegate = self
        field.translatesAutoresizingMaskIntoConstraints = false
        let bar = NSView(frame: NSRect(x: 0, y: 0, width: 400, height: 36))
        bar.addSubview(field)
        NSLayoutConstraint.activate([
            field.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -12),
            field.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            field.widthAnchor.constraint(equalToConstant: 280),
        ])
        view = bar
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    func open() {
        isHidden = false
        view.window?.makeFirstResponder(field)
        field.selectText(nil)
    }

    func close() {
        guard !isHidden else { return }
        isHidden = true
        webView.window?.makeFirstResponder(webView)
    }

    func search(backwards: Bool = false) {
        guard !field.stringValue.isEmpty else { return field.textColor = .labelColor }
        let config = WKFindConfiguration()
        config.backwards = backwards
        config.wraps = true
        webView.find(field.stringValue, configuration: config) { [weak self] result in
            self?.field.textColor = result.matchFound ? .labelColor : .systemRed
        }
    }

    func controlTextDidChange(_ note: Notification) { search() }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        switch selector {
        case #selector(NSResponder.insertNewline):
            search(backwards: NSApp.currentEvent?.modifierFlags.contains(.shift) == true)
        case #selector(NSResponder.cancelOperation):
            close()
        default:
            return false
        }
        return true
    }
}
