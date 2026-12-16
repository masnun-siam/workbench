package com.workbench.mobile.ui

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.workbench.mobile.update.UpdateManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** Banner dismissal lives in process memory only: it returns on the next app launch. */
private var dismissedKey by mutableStateOf<String?>(null)

/** Start a user-triggered install; sends the user to the "install unknown apps" setting if needed. */
fun restartNowAction(ctx: android.content.Context, scope: CoroutineScope) {
    if (!UpdateManager.canRequestInstalls(ctx)) {
        ctx.startActivity(
            Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${ctx.packageName}"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        )
        return
    }
    scope.launch { UpdateManager.restartNow(ctx) }
}

/** Slim, dismissible banner: "Update vX ready - Restart now", or the failed state with Retry. */
@Composable
fun UpdateBanner(modifier: Modifier = Modifier) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val st by UpdateManager.state.collectAsState()
    val failed = st.exhausted
    val key = when {
        failed -> "failed:${st.pendingVersionCode}"
        st.readyToInstall -> "ready:${st.pendingVersionCode}"
        else -> null
    }
    if (key == null || key == dismissedKey) return
    val accent = if (failed) Rose400 else Indigo400
    Row(
        modifier = modifier
            .fillMaxWidth()
            .background(accent.copy(alpha = 0.14f))
            .padding(start = WbSpace.lg, end = WbSpace.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
    ) {
        Text(
            text = if (failed) "Update failed: ${st.failedReason ?: "unknown error"}"
            else "Update v${st.pendingVersionName.orEmpty()} ready",
            color = Zinc100,
            fontSize = WbType.Caption,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f)
        )
        TextButton(
            onClick = {
                if (failed) scope.launch { UpdateManager.retry(ctx) } else restartNowAction(ctx, scope)
            }
        ) { Text(if (failed) "Retry" else "Restart now", color = accent, fontSize = WbType.Caption, fontWeight = WbType.Strong) }
        IconButton(onClick = { dismissedKey = key }) {
            Icon(Icons.Default.Close, contentDescription = "Dismiss update banner", tint = Zinc400, modifier = Modifier.size(16.dp))
        }
    }
}

/** "Dictation in progress will be lost" confirmation; host once near the app root. */
@Composable
fun UpdateRestartDialog() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val show by UpdateManager.restartPrompt.collectAsState()
    if (!show) return
    AlertDialog(
        onDismissRequest = { UpdateManager.dismissRestartPrompt() },
        containerColor = Zinc900,
        title = { Text("Restart Workbench?", color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong) },
        text = { Text("Dictation in progress will be lost. Restart anyway?", color = Zinc200, fontSize = WbType.Body) },
        confirmButton = {
            TextButton(onClick = {
                scope.launch { UpdateManager.restartNow(ctx, force = true) }
            }) { Text("Restart", color = Rose400) }
        },
        dismissButton = {
            TextButton(onClick = { UpdateManager.dismissRestartPrompt() }) { Text("Cancel", color = Zinc400) }
        }
    )
}
