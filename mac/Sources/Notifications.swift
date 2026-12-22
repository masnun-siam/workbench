import AppKit
import UserNotifications
import WebKit

/// WKWebView has no Notification API, so this gives the page one backed by Notification Center.
final class NotificationBridge: NSObject, WKScriptMessageHandlerWithReply, UNUserNotificationCenterDelegate {
    static let name = "workbenchNotify"
    weak var webView: WKWebView?
    private let center = UNUserNotificationCenter.current()

    /// The page reads `Notification.permission` synchronously, so it is baked into the script.
    func script() async -> WKUserScript {
        let permission = switch await center.notificationSettings().authorizationStatus {
        case .authorized, .provisional: "granted"
        case .denied: "denied"
        default: "default"
        }
        let source = """
        (() => {
          const post = (m) => window.webkit.messageHandlers.\(Self.name).postMessage(m);
          const live = new Map();
          class Notification extends EventTarget {
            static permission = "\(permission)";
            static async requestPermission() {
              return (Notification.permission = await post({ type: "request" }));
            }
            constructor(title, options = {}) {
              super();
              this.title = String(title);
              this.body = String(options.body ?? "");
              this.tag = String(options.tag || crypto.randomUUID());
              this.onclick = null;
              live.set(this.tag, this);
              post({ type: "show", id: this.tag, title: this.title, body: this.body });
            }
            close() {
              if (live.get(this.tag) === this) live.delete(this.tag);
              post({ type: "close", id: this.tag });
            }
          }
          window.Notification = Notification;
          window.__workbenchNotificationClick = (id) => {
            const n = live.get(id);
            if (!n) return;
            const event = new Event("click");
            n.onclick?.(event);
            n.dispatchEvent(event);
          };
        })();
        """
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    @MainActor
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard message.frameInfo.isMainFrame, Daemon.isOurs(message.frameInfo.request.url),
              let body = message.body as? [String: String]
        else { return (nil, "not allowed") }
        switch body["type"] {
        case "request":
            let granted = (try? await center.requestAuthorization(options: [.alert, .sound])) ?? false
            return (granted ? "granted" : "denied", nil)
        case "show":
            // No sound: the page plays its own chime.
            let content = UNMutableNotificationContent()
            content.title = body["title"] ?? ""
            content.body = body["body"] ?? ""
            try? await center.add(UNNotificationRequest(identifier: body["id"] ?? UUID().uuidString, content: content, trigger: nil))
        case "close":
            center.removeDeliveredNotifications(withIdentifiers: [body["id"] ?? ""])
        default:
            break
        }
        return (nil, nil)
    }

    /// The page already decides whether to notify while focused.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list]
    }

    @MainActor
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        NSApp.activate()
        webView?.window?.makeKeyAndOrderFront(nil)
        _ = try? await webView?.callAsyncJavaScript(
            "window.__workbenchNotificationClick?.(id)",
            arguments: ["id": response.notification.request.identifier], contentWorld: .page)
    }
}
