package com.workbench.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class IssueLinksTest {
    @Test fun parsesBareUrl() {
        assertEquals(
            GithubIssueRef("acme", "widgets", 123),
            parseGithubIssueUrl("https://github.com/acme/widgets/issues/123")
        )
    }

    @Test fun parsesUrlInsideSharedText() {
        val r = parseGithubIssueUrl("Fix crash on login\nhttps://github.com/Acme/my.repo-x/issues/42?foo=1#issuecomment-9 thanks")
        assertEquals(GithubIssueRef("Acme", "my.repo-x", 42), r)
    }

    @Test fun rejectsNonIssueUrls() {
        assertNull(parseGithubIssueUrl("https://github.com/acme/widgets/pull/12"))
        assertNull(parseGithubIssueUrl("https://github.com/acme/widgets/issues"))
        assertNull(parseGithubIssueUrl("https://example.com/acme/widgets/issues/5"))
        assertNull(parseGithubIssueUrl("buy milk"))
        assertNull(parseGithubIssueUrl(""))
        assertNull(parseGithubIssueUrl(null))
        assertNull(parseGithubIssueUrl("https://github.com/acme/widgets/issues/0"))
    }

    @Test fun normalizesRepoForms() {
        assertEquals("acme/widgets", normalizeGithubRepo("Acme/Widgets"))
        assertEquals("acme/widgets", normalizeGithubRepo("https://github.com/Acme/Widgets.git"))
        assertEquals("acme/widgets", normalizeGithubRepo("git@github.com:acme/widgets.git"))
        assertNull(normalizeGithubRepo("widgets"))
        assertNull(normalizeGithubRepo(null))
    }

    @Test fun matchesProjectByRemote() {
        data class P(val id: String, val repo: String?)
        val ps = listOf(P("a", null), P("b", "other/thing"), P("c", "ACME/Widgets"))
        val ref = GithubIssueRef("acme", "widgets", 7)
        assertEquals("c", matchProjectByRepo(ps, ref) { it.repo }?.id)
        assertNull(matchProjectByRepo(ps, GithubIssueRef("x", "y", 1)) { it.repo })
    }
}
