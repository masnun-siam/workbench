import AppKit
import ServiceManagement
import UserNotifications
import WebKit

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuItemValidation, WKNavigationDelegate, WKUIDelegate {
    private(set) var window: NSWindow!
    private(set) var webView: WKWebView!
    private let notifications = NotificationBridge()
    private var themeObserver: NSKeyValueObservation?
    private lazy var findBar = FindBar(webView: webView)
    private var connecting: Task<Void, Never>?

    func applicationDidFinishLaunching(_ note: Notification) {
        NSApp.mainMenu = makeMenu()
        UNUserNotificationCenter.current().delegate = notifications

        let config = WKWebViewConfiguration()
        config.mediaTypesRequiringUserActionForPlayback = []
        // Keep the live connection (and so notifications) going while the window is closed.
        config.preferences.inactiveSchedulingPolicy = .none
        config.userContentController.addScriptMessageHandler(notifications, contentWorld: .page, name: NotificationBridge.name)

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.isInspectable = true
        webView.pageZoom = UserDefaults.standard.object(forKey: "zoom") as? Double ?? 1
        notifications.webView = webView

        window = MainWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "Workbench"
        window.titlebarAppearsTransparent = true
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 390, height: 480)
        window.contentView = webView
        window.center()
        window.setFrameAutosaveName("Main")
        themeObserver = webView.observe(\.themeColor) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.matchTitlebar() }
        }
        window.addTitlebarAccessoryViewController(findBar)
        showMain()
        NSApp.activate()

        Task {
            config.userContentController.addUserScript(await notifications.script())
            connect(startIfDown: true)
        }
    }

    func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if !hasVisibleWindows { showMain() }
        return true
    }

    private func matchTitlebar() {
        guard let color = webView.themeColor?.usingColorSpace(.sRGB) else { return }
        window.backgroundColor = color
        window.appearance = NSAppearance(named: color.brightnessComponent < 0.5 ? .darkAqua : .aqua)
    }

    // MARK: Connecting

    /// Loads Workbench once the daemon answers. Starts the daemon first only when asked to, so
    /// `make down` with the app open is not undone.
    private func connect(startIfDown: Bool) {
        connecting?.cancel()
        connecting = Task {
            if await !Daemon.isUp() {
                var starting = startIfDown
                if startIfDown {
                    do { try Daemon.start() } catch { starting = false }
                }
                showStatus(starting: starting)
                var waited = 0
                while await !Daemon.isUp() {
                    try? await Task.sleep(for: .seconds(1))
                    if Task.isCancelled { return }
                    waited += 1
                    if starting && waited == 60 { showStatus(starting: false) }
                }
            }
            // The daemon sends no cache headers, so skip the cache or a rebuilt UI would not show up.
            if !Task.isCancelled {
                webView.load(URLRequest(url: Daemon.startURL, cachePolicy: .reloadIgnoringLocalCacheData))
            }
        }
    }

    private func showStatus(starting: Bool) {
        let body = starting
            ? "<h1>Starting Workbench…</h1>"
            : """
              <h1>Workbench isn’t running</h1>
              <p>This window reconnects when it’s back. Logs are in ~/.workbench/server.log.</p>
              <a href="workbench-app:start">Start Workbench</a>
              """
        webView.loadHTMLString("""
        <!doctype html><meta charset="utf-8"><meta name="theme-color" content="#09090b"><style>
        body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;
        background:#09090b;color:#a1a1aa;font:14px -apple-system;cursor:default;-webkit-user-select:none}
        h1{font-size:17px;font-weight:600;color:#fafafa;margin:0 0 6px}p{margin:0 0 18px}
        a{background:#fafafa;color:#09090b;padding:7px 14px;border-radius:7px;text-decoration:none;font-weight:500}
        </style>\(body)
        """, baseURL: nil)
    }

    // MARK: Navigation

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if url.scheme == "workbench-app" {
            // Only our own status page (about:blank) may start the daemon.
            if webView.url?.absoluteString == "about:blank" { connect(startIfDown: true) }
            return .cancel
        }
        // targetFrame is nil for new windows, which createWebViewWith handles.
        guard let frame = action.targetFrame, frame.isMainFrame else { return .allow }
        if Daemon.isOurs(url) || url.scheme == "about" { return .allow }
        openExternally(url)
        return .cancel
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if Daemon.isOurs(url) { webView.load(action.request) } else { openExternally(url) }
        }
        return nil
    }

    /// Links can come from Slack, mail and web content, so only hand safe schemes to macOS.
    private func openExternally(_ url: URL) {
        guard ["http", "https", "mailto", "slack", "obsidian"].contains(url.scheme?.lowercased()) else { return }
        NSWorkspace.shared.open(url)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let error = error as NSError
        if error.domain == NSURLErrorDomain && error.code != NSURLErrorCancelled { connect(startIfDown: false) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        connect(startIfDown: false)
    }

    // MARK: Permissions and dialogs

    /// macOS asks for the microphone once per app; the page itself never has to ask again.
    func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
                 initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision {
        let ours = origin.protocol == Daemon.origin.scheme && origin.host == Daemon.origin.host() && origin.port == Daemon.origin.port
        return ours && frame.isMainFrame && type == .microphone ? .grant : .deny
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo) async -> [URL]? {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        return await panel.beginSheetModal(for: window) == .OK ? panel.urls : nil
    }

    // MARK: Menu

    @objc private func reload() {
        if Daemon.isOurs(webView.url) { webView.reloadFromOrigin() } else { connect(startIfDown: false) }
    }
    @objc private func zoomIn() { zoom(webView.pageZoom + 0.1) }
    @objc private func zoomOut() { zoom(webView.pageZoom - 0.1) }
    @objc private func zoomReset() { zoom(1) }
    private func zoom(_ value: Double) {
        webView.pageZoom = min(max(value, 0.5), 2)
        UserDefaults.standard.set(webView.pageZoom, forKey: "zoom")
    }
    /// Focuses the page too, so keys work without clicking into it first.
    @objc private func showMain() {
        window.makeKeyAndOrderFront(nil)
        if findBar.isHidden { window.makeFirstResponder(webView) }
    }
    @objc private func find() { showMain(); findBar.open() }
    @objc private func findNext() { findBar.search() }
    @objc private func findPrevious() { findBar.search(backwards: true) }
    @objc private func goBack() { webView.goBack() }
    @objc private func goForward() { webView.goForward() }

    /// Runs a web shortcut (web/src/lib/shortcuts/registry.ts) by id. The page sees key presses before
    /// the menu does, so a key rebound in Settings still wins.
    @objc private func runWebShortcut(_ item: NSMenuItem) {
        guard let id = item.representedObject as? String, Daemon.isOurs(webView.url) else { return }
        findBar.close()
        showMain()
        Task {
            _ = try? await webView.callAsyncJavaScript(
                "window.dispatchEvent(new CustomEvent('workbench:shortcut', { detail: id }))",
                arguments: ["id": id], contentWorld: .page)
        }
    }
    @objc private func openInBrowser() { NSWorkspace.shared.open(Daemon.startURL) }
    @objc private func toggleLogin() {
        do {
            if SMAppService.mainApp.status == .enabled { try SMAppService.mainApp.unregister() }
            else { try SMAppService.mainApp.register() }
        } catch { NSAlert(error: error).runModal() }
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(toggleLogin) { item.state = SMAppService.mainApp.status == .enabled ? .on : .off }
        switch item.action {
        case #selector(runWebShortcut), #selector(find): return Daemon.isOurs(webView.url)
        case #selector(findNext), #selector(findPrevious): return !findBar.isHidden
        case #selector(goBack): return webView.canGoBack
        case #selector(goForward): return webView.canGoForward
        default: return true
        }
    }

    private func makeMenu() -> NSMenu {
        func item(_ title: String, _ action: Selector, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
            item.keyEquivalentModifierMask = mods
            return item
        }
        func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenuItem {
            let sub = NSMenu(title: title)
            sub.items = items
            let holder = NSMenuItem()
            holder.submenu = sub
            return holder
        }
        func web(_ title: String, _ id: String, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let entry = item(title, #selector(runWebShortcut), key, mods)
            entry.representedObject = id
            return entry
        }
        // ⌘+ is ⇧⌘= on most layouts; accept it with and without Shift.
        let zoomInAlias = item("Zoom In", #selector(zoomIn), "+")
        zoomInAlias.isHidden = true
        zoomInAlias.allowsKeyEquivalentWhenHidden = true
        let help = menu("Help", [web("Keyboard Shortcuts", "help.toggle", "?")])
        let bar = NSMenu()
        let windowMenu = menu("Window", [
            item("Minimize", #selector(NSWindow.performMiniaturize), "m"),
            item("Zoom", #selector(NSWindow.performZoom)),
            .separator(),
            item("Workbench", #selector(showMain), "0", [.command, .shift]),
        ])
        bar.items = [
            menu("Workbench", [
                item("About Workbench", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
                .separator(),
                web("Settings…", "nav.settings", ","),
                item("Open at Login", #selector(toggleLogin)),
                item("Open in Browser", #selector(openInBrowser)),
                .separator(),
                item("Hide Workbench", #selector(NSApplication.hide), "h"),
                item("Hide Others", #selector(NSApplication.hideOtherApplications), "h", [.command, .option]),
                item("Show All", #selector(NSApplication.unhideAllApplications)),
                .separator(),
                item("Quit Workbench", #selector(NSApplication.terminate), "q"),
            ]),
            menu("File", [
                web("New Quick Note", "quicknote.capture", "n"),
                web("Ask an Agent…", "quickprompt.open", "/"),
                web("Ask Workbench", "frontdoor.toggle", "k"),
                web("Command Palette…", "palette.toggle", "k", [.command, .shift]),
                .separator(),
                item("Close Window", #selector(NSWindow.performClose), "w"),
            ]),
            menu("Edit", [
                item("Undo", Selector(("undo:")), "z"),
                item("Redo", Selector(("redo:")), "z", [.command, .shift]),
                .separator(),
                item("Cut", #selector(NSText.cut), "x"),
                item("Copy", #selector(NSText.copy), "c"),
                item("Paste", #selector(NSText.paste), "v"),
                item("Paste and Match Style", #selector(NSTextView.pasteAsPlainText), "v", [.command, .option, .shift]),
                item("Select All", #selector(NSText.selectAll), "a"),
                .separator(),
                item("Find…", #selector(find), "f"),
                item("Find Next", #selector(findNext), "g"),
                item("Find Previous", #selector(findPrevious), "g", [.command, .shift]),
            ]),
            menu("View", [
                item("Reload", #selector(reload), "r"),
                .separator(),
                item("Actual Size", #selector(zoomReset), "0"),
                item("Zoom In", #selector(zoomIn), "="),
                zoomInAlias,
                item("Zoom Out", #selector(zoomOut), "-"),
                .separator(),
                item("Enter Full Screen", #selector(NSWindow.toggleFullScreen), "f", [.command, .control]),
            ]),
            menu("Go", [
                item("Back", #selector(goBack), "["),
                item("Forward", #selector(goForward), "]"),
                .separator(),
                web("Switch Project…", "project.switch", "p"),
                .separator(),
                web("Home", "nav.home", "1"),
                web("Ask", "nav.ask", "2"),
                web("Flows", "nav.flows", "3"),
                web("Projects & Issues", "nav.projects", "4"),
                web("Runs & Terminal", "nav.runs", "5"),
                web("Skills Catalog", "nav.skills", "6"),
                web("Slack", "nav.slack", "7"),
                web("Mail", "nav.mail", "8"),
                web("PR Review", "nav.pr-review", "9"),
                web("Quick Notes", "nav.quick-notes"),
                web("Notes & Meetings", "nav.notes"),
                web("Tasks", "nav.tasks"),
                web("VibeXP", "nav.vibexp"),
                web("Make", "nav.make"),
            ]),
            windowMenu,
            help,
        ]
        NSApp.windowsMenu = windowMenu.submenu
        NSApp.helpMenu = help.submenu
        return bar
    }
}
