import Foundation

/// The local Workbench daemon: where it listens, its auth token, and how to start it.
enum Daemon {
    static let port = Bundle.main.object(forInfoDictionaryKey: "WorkbenchPort") as? String ?? "4173"
    static let repo = Bundle.main.object(forInfoDictionaryKey: "WorkbenchRepo") as? String ?? ""
    static let origin = URL(string: "http://127.0.0.1:\(port)")!

    /// Start URL. The web app stores `?token=` and drops it from the address on load.
    static var startURL: URL {
        var parts = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
        parts.path = "/"
        if let token = authToken {
            parts.queryItems = [URLQueryItem(name: "token", value: token)]
            // URLComponents leaves "+" alone, but URLSearchParams reads it as a space.
            parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        }
        return parts.url!
    }

    private static var authToken: String? {
        let file = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".workbench/config.toml")
        guard let text = try? String(contentsOf: file, encoding: .utf8),
              let match = text.firstMatch(of: #/(?m)^\s*auth_token\s*=\s*["']([^"']+)["']/#)
        else { return nil }
        return String(match.1)
    }

    static func isOurs(_ url: URL?) -> Bool {
        url?.scheme == origin.scheme && url?.host() == origin.host() && url?.port == origin.port
    }

    static func isUp() async -> Bool {
        var request = URLRequest(url: origin, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 2)
        request.httpMethod = "HEAD"
        return (try? await URLSession.shared.data(for: request)) != nil
    }

    /// Runs `make up` in the user's login shell, so the daemon gets the PATH it has from a terminal.
    /// The daemon is detached and keeps running after the app quits.
    static func start() throws {
        let process = Process()
        process.executableURL = URL(filePath: ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh")
        process.arguments = ["-l", "-i", "-c", "make -C \"$WORKBENCH_REPO\" up PORT=\(port)"]
        process.environment = ProcessInfo.processInfo.environment.merging(["WORKBENCH_REPO": repo]) { $1 }
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
    }
}
