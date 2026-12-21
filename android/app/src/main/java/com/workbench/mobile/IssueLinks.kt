package com.workbench.mobile

/** A GitHub issue reference parsed from shared text. */
data class GithubIssueRef(val owner: String, val repo: String, val number: Int) {
    val slug: String get() = "$owner/$repo"
}

private val ISSUE_URL = Regex(
    """https?://(?:www\.)?github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/issues/(\d+)(?![\d])""",
    RegexOption.IGNORE_CASE
)

/** Finds the first `https://github.com/{owner}/{repo}/issues/{n}` URL in [text], or null. */
fun parseGithubIssueUrl(text: String?): GithubIssueRef? {
    if (text.isNullOrBlank()) return null
    val m = ISSUE_URL.find(text) ?: return null
    val number = m.groupValues[3].toIntOrNull()?.takeIf { it > 0 } ?: return null
    return GithubIssueRef(m.groupValues[1], m.groupValues[2], number)
}

/** Normalises "owner/repo", "https://github.com/owner/repo(.git)" or "git@github.com:owner/repo.git" to lowercase "owner/repo". */
fun normalizeGithubRepo(raw: String?): String? {
    var s = raw?.trim().orEmpty()
    if (s.isEmpty()) return null
    s = s.removeSuffix("/").removeSuffix(".git")
    val idx = s.lowercase().indexOf("github.com")
    if (idx >= 0) s = s.substring(idx + "github.com".length).trimStart(':', '/')
    val parts = s.split('/').filter { it.isNotEmpty() }
    if (parts.size < 2) return null
    return "${parts[parts.size - 2]}/${parts[parts.size - 1]}".lowercase()
}

/** Returns the first project whose GitHub remote matches [ref] (case-insensitive), or null. */
fun <T> matchProjectByRepo(projects: List<T>, ref: GithubIssueRef, repoOf: (T) -> String?): T? {
    val want = ref.slug.lowercase()
    return projects.firstOrNull { normalizeGithubRepo(repoOf(it)) == want }
}

/** Launch-action markers carried in the `EXTRA_ACTION` intent extra by shortcuts and tiles. */
object LaunchActions {
    const val START_ISSUE = "start_issue"
    const val ASK_VOICE = "ask_voice"
    /** Opens the web UI with its command palette (search and actions). */
    const val WEB_PALETTE = "web_palette"
}
