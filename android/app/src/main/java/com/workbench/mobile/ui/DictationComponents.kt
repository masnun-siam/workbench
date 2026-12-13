package com.workbench.mobile.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.audio.DictationManager
import com.workbench.mobile.audio.DictationPhase
import com.workbench.mobile.audio.appendDictatedText
import com.workbench.mobile.audio.formatDictationElapsed
import java.util.UUID

val LocalDictationApi = staticCompositionLocalOf<WorkbenchApi?> { null }
val LocalOpenSettings = staticCompositionLocalOf<(() -> Unit)?> { null }

@Composable
fun VoiceDictationButton(
    sessionId: String,
    value: String,
    onValueChange: (String) -> Unit,
    enabled: Boolean = true,
    modifier: Modifier = Modifier
) {
    val api = LocalDictationApi.current
    val context = LocalContext.current
    val state by DictationManager.state.collectAsState()
    val latestValue by rememberUpdatedState(value)
    val latestOnChange by rememberUpdatedState(onValueChange)

    val isActive = state.activeId == sessionId
    val phase = if (isActive) state.phase else DictationPhase.IDLE
    val isRecording = phase == DictationPhase.RECORDING
    val isBusy = phase == DictationPhase.CONNECTING || phase == DictationPhase.TRANSCRIBING

    DisposableEffect(sessionId) {
        onDispose {
            if (DictationManager.state.value.activeId == sessionId) {
                DictationManager.cancel(sessionId)
            }
        }
    }

    val startRecording = {
        if (api != null) {
            DictationManager.start(sessionId, api) { finalText ->
                latestOnChange(appendDictatedText(latestValue, finalText))
            }
        } else {
            DictationManager.showNotice(sessionId, "Connect to Workbench server first.")
        }
    }

    val permissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            startRecording()
        } else {
            DictationManager.showNotice(
                sessionId,
                "Microphone permission is required for voice dictation."
            )
        }
    }

    IconButton(
        onClick = {
            if (!enabled) return@IconButton
            if (isActive && phase != DictationPhase.IDLE) {
                DictationManager.stop(sessionId)
                return@IconButton
            }
            val hasPerm = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
            if (hasPerm) {
                startRecording()
            } else {
                permissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
            }
        },
        enabled = enabled && phase != DictationPhase.TRANSCRIBING,
        modifier = modifier.size(36.dp)
    ) {
        when {
            isBusy -> CircularProgressIndicator(
                modifier = Modifier.size(16.dp),
                strokeWidth = 2.dp,
                color = Amber400
            )
            isRecording -> Surface(
                shape = CircleShape,
                color = Rose400,
                modifier = Modifier.size(28.dp)
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = Icons.Rounded.Stop,
                        contentDescription = "Stop dictation",
                        tint = Color.White,
                        modifier = Modifier.size(16.dp)
                    )
                }
            }
            else -> Icon(
                imageVector = Icons.Rounded.Mic,
                contentDescription = "Voice dictation",
                tint = Zinc400,
                modifier = Modifier.size(19.dp)
            )
        }
    }
}

@Composable
fun VoiceDictationBanner(
    sessionId: String,
    modifier: Modifier = Modifier
) {
    val state by DictationManager.state.collectAsState()
    val openSettings = LocalOpenSettings.current
    val error = if (state.errorTargetId == sessionId) state.error else null
    val canRetry = state.retryableTargetId == sessionId
    val isActive = state.activeId == sessionId && state.phase != DictationPhase.IDLE

    if (error != null) {
        val isConfigError = error.contains("settings", ignoreCase = true) ||
            error.contains("api key", ignoreCase = true)
        Surface(
            shape = RoundedCornerShape(10.dp),
            color = Amber400.copy(alpha = 0.14f),
            border = BorderStroke(1.dp, Amber400.copy(alpha = 0.35f)),
            modifier = modifier.fillMaxWidth()
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
            ) {
                Text(
                    text = error,
                    color = Amber400,
                    fontSize = 11.sp,
                    modifier = Modifier.weight(1f)
                )
                if (canRetry) {
                    TextButton(
                        onClick = { DictationManager.retry(sessionId) }
                    ) {
                        Text("Retry", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = Amber400)
                    }
                }
                if (isConfigError && openSettings != null) {
                    TextButton(
                        onClick = {
                            DictationManager.clearError(sessionId)
                            openSettings()
                        }
                    ) {
                        Text("Settings", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = Amber400)
                    }
                }
                IconButton(
                    onClick = { DictationManager.clearError(sessionId) },
                    modifier = Modifier.size(24.dp)
                ) {
                    Icon(
                        Icons.Rounded.Close,
                        contentDescription = "Dismiss",
                        tint = Amber400,
                        modifier = Modifier.size(14.dp)
                    )
                }
            }
        }
        return
    }

    if (!isActive) return

    Surface(
        shape = RoundedCornerShape(10.dp),
        color = Rose400.copy(alpha = 0.14f),
        border = BorderStroke(1.dp, Rose400.copy(alpha = 0.35f)),
        modifier = modifier.fillMaxWidth()
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(8.dp)
                    .background(
                        if (state.phase == DictationPhase.RECORDING) Rose400 else Amber400,
                        CircleShape
                    )
            )
            Text(
                text = when (state.phase) {
                    DictationPhase.CONNECTING -> "Connecting…"
                    DictationPhase.TRANSCRIBING -> "Transcribing…"
                    DictationPhase.RECORDING -> "REC ${formatDictationElapsed(state.elapsedSec)}"
                    DictationPhase.IDLE -> ""
                },
                color = Rose400,
                fontFamily = FontFamily.Monospace,
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold
            )
            val preview = when {
                state.interimText.isNotBlank() -> state.interimText
                state.phase == DictationPhase.RECORDING ->
                    if (state.mode == "streaming") "Listening…" else "Recording audio…"
                else -> ""
            }
            if (preview.isNotEmpty()) {
                Text(
                    text = preview,
                    color = if (state.interimText.isNotBlank()) Zinc100 else Zinc400,
                    fontSize = 11.sp,
                    fontStyle = FontStyle.Italic,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
            } else {
                Box(modifier = Modifier.weight(1f))
            }
            if (state.phase == DictationPhase.RECORDING) {
                TextButton(onClick = { DictationManager.stop(sessionId) }) {
                    Text("Done", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = Rose400)
                }
            }
            IconButton(
                onClick = { DictationManager.cancel(sessionId) },
                modifier = Modifier.size(24.dp)
            ) {
                Icon(
                    Icons.Rounded.Close,
                    contentDescription = "Cancel dictation",
                    tint = Zinc400,
                    modifier = Modifier.size(14.dp)
                )
            }
        }
    }
}

@Composable
fun VoiceOutlinedTextField(
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    label: @Composable (() -> Unit)? = null,
    placeholder: @Composable (() -> Unit)? = null,
    leadingIcon: @Composable (() -> Unit)? = null,
    trailingIcon: @Composable (() -> Unit)? = null,
    singleLine: Boolean = false,
    minLines: Int = 1,
    maxLines: Int = if (singleLine) 1 else Int.MAX_VALUE,
    shape: androidx.compose.ui.graphics.Shape = RoundedCornerShape(12.dp),
    textStyle: androidx.compose.ui.text.TextStyle = MaterialTheme.typography.bodyMedium,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default
) {
    val sessionId = remember { UUID.randomUUID().toString() }
    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        VoiceDictationBanner(sessionId = sessionId)
        OutlinedTextField(
            value = value,
            onValueChange = onValueChange,
            modifier = Modifier.fillMaxWidth(),
            enabled = enabled,
            label = label,
            placeholder = placeholder,
            leadingIcon = leadingIcon,
            trailingIcon = {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    VoiceDictationButton(
                        sessionId = sessionId,
                        value = value,
                        onValueChange = onValueChange,
                        enabled = enabled
                    )
                    trailingIcon?.invoke()
                }
            },
            singleLine = singleLine,
            minLines = minLines,
            maxLines = maxLines,
            shape = shape,
            textStyle = textStyle,
            keyboardOptions = keyboardOptions,
            keyboardActions = keyboardActions,
            colors = wbTextFieldColors()
        )
    }
}
