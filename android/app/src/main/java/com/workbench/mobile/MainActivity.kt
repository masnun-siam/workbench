package com.workbench.mobile

import androidx.compose.material3.minimumInteractiveComponentSize
import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import com.workbench.mobile.ui.AppearanceState
import com.workbench.mobile.ui.LocalAppearance
import com.workbench.mobile.ui.ThemeMode
import com.workbench.mobile.ui.WorkbenchTheme
import com.workbench.mobile.ui.dynamicColorSupported
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.MergeType
import androidx.compose.material.icons.automirrored.filled.StickyNote2
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Book
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.ChatBubbleOutline
import androidx.compose.material.icons.filled.CheckBox
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material.icons.filled.AccountTree
import androidx.compose.material.icons.filled.Hub
import androidx.compose.material.icons.filled.Language
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.PlayCircleOutline
import androidx.compose.material.icons.filled.Psychology
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Route
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Wifi
import androidx.compose.material.icons.filled.WifiOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.NavigationRailItemDefaults
import androidx.compose.material3.PermanentDrawerSheet
import androidx.compose.material3.PermanentNavigationDrawer
import com.workbench.mobile.ui.NavLayout
import com.workbench.mobile.ui.navLayoutFor
import com.workbench.mobile.ui.widthClassFor
import com.workbench.mobile.ui.useTwoPane
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.NavigationDrawerItemDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.selection.toggleable
import com.workbench.mobile.ui.EmptyBox
import com.workbench.mobile.ui.WbMono
import com.workbench.mobile.ui.WbRadius
import com.workbench.mobile.ui.WbSpace
import com.workbench.mobile.ui.WbType
import com.workbench.mobile.ui.wbTapTarget
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.workbench.mobile.api.ProjectRecord
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.ui.Amber400
import com.workbench.mobile.ui.Emerald400
import com.workbench.mobile.ui.FilterChipPill
import com.workbench.mobile.ui.Indigo400
import com.workbench.mobile.ui.Indigo500
import com.workbench.mobile.ui.Indigo600
import com.workbench.mobile.ui.Rose400
import com.workbench.mobile.ui.Sky400
import com.workbench.mobile.ui.WorkbenchDarkColors
import com.workbench.mobile.ui.LocalDictationApi
import com.workbench.mobile.ui.LocalOpenSettings
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc500
import com.workbench.mobile.ui.Zinc700
import com.workbench.mobile.ui.Zinc800
import com.workbench.mobile.ui.Zinc850
import com.workbench.mobile.ui.Zinc900
import com.workbench.mobile.ui.Zinc950
import com.workbench.mobile.ui.wbTextFieldColors
import com.workbench.mobile.ui.LocalMarkdownLinkHandler
import com.workbench.mobile.ui.noteDeepLinkPath
import com.workbench.mobile.ui.screens.AskScreen
import com.workbench.mobile.ui.screens.StartIssueFlow
import com.workbench.mobile.ui.screens.AttentionScreen
import com.workbench.mobile.ui.screens.SchedulesScreen
import com.workbench.mobile.api.AttentionSnapshot
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material.icons.filled.NotificationsNone
import androidx.compose.material.icons.filled.Public
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.runtime.mutableIntStateOf
import com.workbench.mobile.ui.screens.FlowsScreen
import com.workbench.mobile.ui.screens.HomeScreen
import com.workbench.mobile.ui.screens.MakeScreen
import com.workbench.mobile.ui.screens.NotesMeetingsScreen
import com.workbench.mobile.ui.screens.PrReviewScreen
import com.workbench.mobile.ui.screens.ProjectsScreen
import com.workbench.mobile.ui.screens.QuickNotesScreen
import com.workbench.mobile.ui.screens.RunsScreen
import com.workbench.mobile.ui.screens.SettingsScreen
import com.workbench.mobile.ui.screens.SkillsScreen
import com.workbench.mobile.ui.screens.SlackScreen
import com.workbench.mobile.ui.screens.TasksScreen
import com.workbench.mobile.ui.screens.VibexpScreen
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

enum class WbTab(val title: String, val shortLabel: String, val icon: ImageVector) {
    HOME("Command center", "Home", Icons.Default.Home),
    ATTENTION("Needs attention", "Inbox", Icons.Default.NotificationsActive),
    RUNS("Runs & terminal", "Runs", Icons.Default.PlayCircleOutline),
    ASK("Ask", "Ask", Icons.Default.Hub),
    QUICK_NOTES("Quick notes", "Notes", Icons.AutoMirrored.Filled.StickyNote2),
    TASKS("Tasks", "Tasks", Icons.Default.CheckBox),
    PROJECTS("Projects & issues", "Projects", Icons.Default.Folder),
    PR_REVIEW("PR review", "PRs", Icons.AutoMirrored.Filled.MergeType),
    GIT("Git", "Git", Icons.Default.AccountTree),
    FLOWS("Flows", "Flows", Icons.Default.Route),
    NOTES("Notes & meetings", "Docs", Icons.Default.Description),
    SLACK("Slack", "Slack", Icons.Default.ChatBubbleOutline),
    SKILLS("Skills catalog", "Skills", Icons.Default.AutoAwesome),
    VIBEXP("VibeXP", "VibeXP", Icons.Default.Psychology),
    MAKE("Make", "Make", Icons.Default.Build),
    SCHEDULES("Scheduled routines", "Schedules", Icons.Default.Schedule),
    USAGE("Agent usage", "Usage", Icons.Default.Speed),
    SETTINGS("Settings", "Settings", Icons.Default.Settings)
}

data class PendingLaunchAction(
    val openRunId: String? = null,
    val openTab: WbTab? = null,
    val shareTitle: String? = null,
    val shareBody: String? = null,
    val openNoteCreate: Boolean = false,
    val shareIssue: GithubIssueRef? = null,
    val startIssueDialog: Boolean = false,
    val askVoice: Boolean = false,
    val voiceNote: Boolean = false,
    val openProjectId: String? = null,
    /** "search" or "agent": open the web UI with its command palette. */
    val webPalette: String? = null
)

/** One request to open the web UI's palette; [nonce] lets the same view be asked for twice. */
data class WebPaletteRequest(val view: String, val nonce: Long)

class MainActivity : ComponentActivity() {
    private lateinit var store: ProfileStore
    private val pendingQrResult = mutableStateOf<String?>(null)
    private val pendingLaunch = mutableStateOf<PendingLaunchAction?>(null)

    private val qrLauncher = registerForActivityResult(ScanContract()) { result ->
        val contents = result.contents
        if (!contents.isNullOrBlank()) {
            pendingQrResult.value = contents
        }
    }

    private val notifPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            store.setBgNotificationsEnabled(true)
            AttentionNotificationService.start(this)
        }
    }

    private fun handleIncomingIntent(intent: Intent?) {
        if (intent == null) return
        when (intent.action) {
            Intent.ACTION_SEND -> {
                val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)
                val text = intent.getStringExtra(Intent.EXTRA_TEXT)
                val issueRef = parseGithubIssueUrl(text)
                if (issueRef != null) {
                    pendingLaunch.value = PendingLaunchAction(shareIssue = issueRef)
                    return
                }
                val body = text ?: if (intent.type?.startsWith("image/") == true) {
                    "Shared image from Android"
                } else ""
                pendingLaunch.value = PendingLaunchAction(
                    openTab = WbTab.QUICK_NOTES,
                    shareTitle = subject,
                    shareBody = body,
                    openNoteCreate = true
                )
            }
            else -> {
                val runId = intent.getStringExtra(AttentionNotificationService.EXTRA_OPEN_RUN_ID)
                val action = intent.getStringExtra(AttentionNotificationService.EXTRA_ACTION)
                val tabExtra = intent.getStringExtra(AttentionNotificationService.EXTRA_OPEN_TAB)
                    ?.let { name -> WbTab.values().firstOrNull { it.name == name } }
                if (tabExtra != null) {
                    pendingLaunch.value = PendingLaunchAction(
                        openRunId = runId?.takeIf { it.isNotBlank() },
                        openTab = tabExtra,
                        openProjectId = intent.getStringExtra(AttentionNotificationService.EXTRA_OPEN_PROJECT_ID)
                            ?.takeIf { it.isNotBlank() }
                    )
                } else if (!runId.isNullOrBlank()) {
                    pendingLaunch.value = PendingLaunchAction(
                        openRunId = runId,
                        openTab = WbTab.RUNS
                    )
                } else if (action == AttentionNotificationService.ACTION_OPEN_RUNS) {
                    pendingLaunch.value = PendingLaunchAction(openTab = WbTab.RUNS)
                } else if (action == AttentionNotificationService.ACTION_OPEN_PR) {
                    pendingLaunch.value = PendingLaunchAction(
                        openTab = WbTab.PR_REVIEW,
                        openProjectId = intent.getStringExtra(AttentionNotificationService.EXTRA_OPEN_PROJECT_ID)
                    )
                } else if (action == AttentionNotificationService.ACTION_OPEN_ASK) {
                    pendingLaunch.value = PendingLaunchAction(openTab = WbTab.ASK)
                } else if (action == AttentionNotificationService.ACTION_OPEN_ATTENTION) {
                    pendingLaunch.value = PendingLaunchAction(openTab = WbTab.ATTENTION)
                } else if (action == LaunchActions.START_ISSUE) {
                    pendingLaunch.value = PendingLaunchAction(startIssueDialog = true)
                } else if (action == LaunchActions.WEB_PALETTE) {
                    pendingLaunch.value = PendingLaunchAction(webPalette = "search")
                } else if (action == LaunchActions.ASK_VOICE) {
                    pendingLaunch.value = PendingLaunchAction(openTab = WbTab.ASK, askVoice = true)
                } else if (action == AttentionNotificationService.ACTION_VOICE_NOTE) {
                    pendingLaunch.value = PendingLaunchAction(
                        openTab = WbTab.QUICK_NOTES,
                        openNoteCreate = true,
                        voiceNote = true
                    )
                } else if (action == AttentionNotificationService.ACTION_NEW_NOTE) {
                    pendingLaunch.value = PendingLaunchAction(
                        openTab = WbTab.QUICK_NOTES,
                        openNoteCreate = true
                    )
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        // A confirm prompt held while the app was in the background is shown once the user opens the app.
        com.workbench.mobile.update.UpdateManager.launchStoredConfirm(this)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        store = ProfileStore(this)
        handleIncomingIntent(intent)

        if (store.isBgNotificationsEnabled()) {
            AttentionNotificationService.start(this)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) !=
                PackageManager.PERMISSION_GRANTED
            ) {
                notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }

        setContent {
            var themeMode by remember { mutableStateOf(ThemeMode.parse(store.getThemeModePref())) }
            var dynamicColor by remember { mutableStateOf(store.isDynamicColorEnabled()) }
            val systemDark = isSystemInDarkTheme()
            val dark = themeMode.isDark(systemDark)
            val useDynamic = dynamicColor && dynamicColorSupported(Build.VERSION.SDK_INT)
            val ctx = LocalContext.current
            val dynScheme = if (useDynamic) {
                if (dark) dynamicDarkColorScheme(ctx) else dynamicLightColorScheme(ctx)
            } else null
            // Keep status/navigation bar icons legible against the active theme, not the system one.
            DisposableEffect(dark) {
                val barStyle = if (dark) {
                    SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
                } else {
                    SystemBarStyle.light(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT)
                }
                enableEdgeToEdge(statusBarStyle = barStyle, navigationBarStyle = barStyle)
                onDispose { }
            }
            WorkbenchTheme(dark = dark, dynamicScheme = dynScheme) {
                Surface(modifier = Modifier.fillMaxSize(), color = Zinc950) {
                    CompositionLocalProvider(
                        LocalAppearance provides AppearanceState(
                            mode = themeMode,
                            dynamicColor = dynamicColor,
                            dynamicSupported = dynamicColorSupported(Build.VERSION.SDK_INT),
                            onMode = { themeMode = it; store.setThemeModePref(it.prefValue) },
                            onDynamicColor = { dynamicColor = it; store.setDynamicColorEnabled(it) }
                        )
                    ) {
                    WorkbenchNativeApp(
                        store = store,
                        pendingQr = pendingQrResult.value,
                        onConsumeQr = { pendingQrResult.value = null },
                        pendingLaunch = pendingLaunch.value,
                        onConsumeLaunch = { pendingLaunch.value = null },
                        onToggleBgNotifications = { enable ->
                            if (enable) {
                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                                    ContextCompat.checkSelfPermission(
                                        this,
                                        Manifest.permission.POST_NOTIFICATIONS
                                    ) != PackageManager.PERMISSION_GRANTED
                                ) {
                                    notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                                } else {
                                    store.setBgNotificationsEnabled(true)
                                    AttentionNotificationService.start(this)
                                }
                            } else {
                                store.setBgNotificationsEnabled(false)
                                AttentionNotificationService.stop(this)
                            }
                        },
                        onLaunchQrScanner = {
                            val options = ScanOptions().apply {
                                setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                                setPrompt("Scan Workbench QR code")
                                setCameraId(0)
                                setBeepEnabled(false)
                                setOrientationLocked(true)
                                setCaptureActivity(QrCaptureActivity::class.java)
                            }
                            qrLauncher.launch(options)
                        }
                    )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WorkbenchNativeApp(
    store: ProfileStore,
    pendingQr: String?,
    onConsumeQr: () -> Unit,
    pendingLaunch: PendingLaunchAction?,
    onConsumeLaunch: () -> Unit,
    onToggleBgNotifications: (Boolean) -> Unit,
    onLaunchQrScanner: () -> Unit
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current

    var profiles by remember { mutableStateOf(store.getProfiles()) }
    var activeProfile by remember { mutableStateOf(store.getActiveProfile()) }
    var autoSwitch by remember { mutableStateOf(store.isAutoSwitchEnabled()) }
    var bgNotifications by remember { mutableStateOf(store.isBgNotificationsEnabled()) }
    var pendingNoteTitle by remember { mutableStateOf<String?>(null) }
    var pendingNoteBody by remember { mutableStateOf<String?>(null) }
    var pendingNoteCreate by remember { mutableStateOf(false) }
    var pendingNoteVoice by remember { mutableStateOf(false) }
    var pendingIssueShare by remember { mutableStateOf<GithubIssueRef?>(null) }
    var pendingIssueDialog by remember { mutableStateOf(false) }
    var askVoicePending by remember { mutableStateOf(false) }

    var isProbing by remember { mutableStateOf(false) }
    var probeResults by remember { mutableStateOf<List<RouteProbeResult>>(emptyList()) }
    var connectedRoute by remember { mutableStateOf<RouteProbeResult?>(null) }
    var authFailed by remember { mutableStateOf(false) }

    var showPairingScreen by remember { mutableStateOf(activeProfile == null) }
    var showManualDialog by remember { mutableStateOf(false) }
    var showConnectionSheet by remember { mutableStateOf(false) }
    var pairingError by remember { mutableStateOf<String?>(null) }
    var pendingDeleteProfile by remember { mutableStateOf<ServerProfile?>(null) }
    var showWebUi by remember { mutableStateOf(false) }
    var webPaletteRequest by remember { mutableStateOf<WebPaletteRequest?>(null) }

    var currentTab by remember { mutableStateOf(WbTab.HOME) }
    var pendingNotePath by remember { mutableStateOf<String?>(null) }
    var selectedProjectId by remember { mutableStateOf<String?>(null) }
    var openRunId by remember { mutableStateOf<String?>(null) }
    var openRunsSubTab by remember { mutableStateOf<String?>(null) }
    var openPtyId by remember { mutableStateOf<String?>(null) }

    var probeJob by remember { mutableStateOf<Job?>(null) }
    var networkDebounceJob by remember { mutableStateOf<Job?>(null) }
    var latestProbeSeq by remember { mutableLongStateOf(0L) }

    val drawerState = rememberDrawerState(DrawerValue.Closed)
    val snackbarHostState = remember { SnackbarHostState() }

    val latestProfile by rememberUpdatedState(activeProfile)
    val latestAutoSwitch by rememberUpdatedState(autoSwitch)
    val latestShowPairing by rememberUpdatedState(showPairingScreen)
    val latestConnectedRoute by rememberUpdatedState(connectedRoute)

    // The web UI's storage belongs to one profile and token; wipe it as soon as either changes.
    LaunchedEffect(activeProfile?.id, activeProfile?.token) {
        val p = activeProfile ?: return@LaunchedEffect
        com.workbench.mobile.ui.screens.WebUiStorage.syncOwner(context, p.id, p.token)
    }

    LaunchedEffect(connectedRoute?.route?.url) {
        store.setLastActiveRouteUrl(connectedRoute?.route?.url)
    }

    LaunchedEffect(pendingLaunch) {
        val act = pendingLaunch ?: return@LaunchedEffect
        if (!act.openRunId.isNullOrBlank()) {
            openRunId = act.openRunId
        }
        if (!act.openProjectId.isNullOrBlank()) {
            selectedProjectId = act.openProjectId
        }
        if (act.openTab != null) {
            currentTab = act.openTab
        }
        if (act.openNoteCreate || !act.shareTitle.isNullOrBlank() || !act.shareBody.isNullOrBlank()) {
            pendingNoteTitle = act.shareTitle
            pendingNoteBody = act.shareBody
            pendingNoteCreate = true
            pendingNoteVoice = act.voiceNote
        }
        if (act.shareIssue != null) pendingIssueShare = act.shareIssue
        if (act.startIssueDialog) pendingIssueDialog = true
        if (act.askVoice) askVoicePending = true
        if (act.webPalette != null) {
            webPaletteRequest = WebPaletteRequest(act.webPalette, System.nanoTime())
            showWebUi = true
        }
        onConsumeLaunch()
    }

    fun showToast(msg: String) {
        scope.launch { snackbarHostState.showSnackbar(msg) }
    }

    fun probeProfile(profile: ServerProfile, silent: Boolean = false, clearOnAllUnreachable: Boolean = !silent) {
        probeJob?.cancel()
        val seq = ++latestProbeSeq
        probeJob = scope.launch {
            if (!silent) {
                isProbing = true
                probeResults = profile.routes.map { RouteProbeResult(it, ProbeStatus.PROBING) }
            }
            val summary = RouteProber.probeAll(profile)
            if (seq != latestProbeSeq || latestProfile?.id != profile.id) return@launch

            probeResults = summary.results
            authFailed = summary.authFailed
            isProbing = false

            val best = summary.bestRoute
            if (best != null) {
                val curRoute = latestConnectedRoute
                val shouldSwitch = curRoute == null ||
                    (curRoute.route.url != best.route.url && (
                        summary.results.firstOrNull { it.route.url == curRoute.route.url }?.status != ProbeStatus.OK ||
                        (latestAutoSwitch && best.route.kind == "lan" && curRoute.route.kind != "lan")
                    ))

                if (shouldSwitch) {
                    connectedRoute = best
                } else {
                    val refreshed = summary.results.firstOrNull {
                        it.route.url == curRoute?.route?.url && it.status == ProbeStatus.OK
                    }
                    if (refreshed != null) connectedRoute = refreshed
                }

                val freshRoutes = RouteProber.fetchFreshRoutes(best.route.url, profile.token)
                if (seq == latestProbeSeq && latestProfile?.id == profile.id && freshRoutes != null && freshRoutes != profile.routes) {
                    val updated = profile.copy(routes = freshRoutes, lastConnectedUrl = best.route.url)
                    store.updateProfile(updated)
                    activeProfile = updated
                    profiles = store.getProfiles()
                }
            } else if (clearOnAllUnreachable) {
                connectedRoute = null
            }
        }
    }

    fun handlePairingInput(raw: String) {
        PairingParser.parse(raw)
            .onSuccess { parsed ->
                val saved = store.saveProfile(parsed)
                profiles = store.getProfiles()
                activeProfile = saved
                pairingError = null
                showManualDialog = false
                showPairingScreen = false
                connectedRoute = null
                probeProfile(saved)
            }
            .onFailure { err ->
                pairingError = err.message ?: "Invalid pairing data"
            }
    }

    LaunchedEffect(pendingQr) {
        if (!pendingQr.isNullOrBlank()) {
            onConsumeQr()
            handlePairingInput(pendingQr)
        }
    }

    // Initial auto-connect on launch (only if no probe is already running)
    LaunchedEffect(activeProfile?.id) {
        val current = activeProfile
        if (current != null && !showPairingScreen && connectedRoute == null && probeJob?.isActive != true) {
            probeProfile(current)
        }
    }

    // Re-probe when app returns to foreground
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                val p = latestProfile
                if (p != null && !latestShowPairing && (latestAutoSwitch || latestConnectedRoute == null)) {
                    probeProfile(p, silent = latestConnectedRoute != null, clearOnAllUnreachable = true)
                }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    // Listen to Wi-Fi, Cellular, AND Tailscale VPN changes
    DisposableEffect(context) {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                scope.launch {
                    val p = latestProfile ?: return@launch
                    if (!latestAutoSwitch || latestShowPairing) return@launch
                    networkDebounceJob?.cancel()
                    networkDebounceJob = launch {
                        delay(600)
                        probeProfile(p, silent = latestConnectedRoute != null, clearOnAllUnreachable = true)
                    }
                }
            }

            override fun onLost(network: Network) {
                scope.launch {
                    val p = latestProfile ?: return@launch
                    if (!latestAutoSwitch || latestShowPairing) return@launch
                    networkDebounceJob?.cancel()
                    networkDebounceJob = launch {
                        delay(800)
                        probeProfile(p, silent = true, clearOnAllUnreachable = true)
                    }
                }
            }
        }
        if (cm != null) {
            val req = NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                .build()
            runCatching { cm.registerNetworkCallback(req, callback) }
        }
        onDispose {
            if (cm != null) runCatching { cm.unregisterNetworkCallback(callback) }
        }
    }

    // Back button handling for drawer, pairing screen, and non-home tabs
    BackHandler(enabled = drawerState.isOpen) {
        scope.launch { drawerState.close() }
    }
    BackHandler(enabled = showPairingScreen && activeProfile != null) {
        showPairingScreen = false
    }
    BackHandler(enabled = !showPairingScreen && !drawerState.isOpen && connectedRoute != null && currentTab != WbTab.HOME) {
        currentTab = WbTab.HOME
    }

    val currentProfile = activeProfile
    val currentRoute = connectedRoute

    when {
        showPairingScreen || currentProfile == null -> {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Zinc950)
                    .statusBarsPadding()
                    .navigationBarsPadding()
            ) {
                PairingScreen(
                    profiles = profiles,
                    error = pairingError,
                    onScanQr = {
                        pairingError = null
                        onLaunchQrScanner()
                    },
                    onManualEntry = {
                        pairingError = null
                        showManualDialog = true
                    },
                    onSelectProfile = { profile ->
                        store.setActiveProfileId(profile.id)
                        activeProfile = profile
                        showPairingScreen = false
                        connectedRoute = null
                        probeProfile(profile)
                    },
                    onDeleteProfile = { profile ->
                        pendingDeleteProfile = profile
                    }
                )
            }
        }

        currentRoute == null -> {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Zinc950)
                    .statusBarsPadding()
                    .navigationBarsPadding()
            ) {
                ConnectingOrOfflineScreen(
                    profile = currentProfile,
                    isProbing = isProbing,
                    probeResults = probeResults,
                    authFailed = authFailed,
                    onRetry = { probeProfile(currentProfile) },
                    onForceRoute = { route -> connectedRoute = RouteProbeResult(route, ProbeStatus.OK) },
                    onScanNewQr = { onLaunchQrScanner() },
                    onSwitchServer = { showPairingScreen = true }
                )
            }
        }

        else -> {
            val api = remember(currentRoute.route.url, currentProfile.token) {
                WorkbenchApi(currentRoute.route.url, currentProfile.token, currentProfile.id)
            }
            var globalProjects by remember(api.baseUrl) { mutableStateOf<List<ProjectRecord>>(emptyList()) }
            var recentProjectIds by remember { mutableStateOf<List<String>>(emptyList()) }
            var showProjectSwitcher by remember { mutableStateOf(false) }

            if (pendingIssueShare != null || pendingIssueDialog) {
                StartIssueFlow(
                    api = api,
                    projects = globalProjects,
                    initialRef = pendingIssueShare,
                    onDismiss = { pendingIssueShare = null; pendingIssueDialog = false },
                    onStarted = { rid ->
                        pendingIssueShare = null
                        pendingIssueDialog = false
                        openRunId = rid
                        currentTab = WbTab.RUNS
                    },
                    onToast = ::showToast
                )
            }

            fun selectGlobalProject(id: String?) {
                selectedProjectId = id
                if (!id.isNullOrBlank()) {
                    recentProjectIds = (listOf(id) + recentProjectIds.filterNot { it == id }).take(6)
                }
            }

            LaunchedEffect(api.baseUrl) {
                runCatching { api.listProjects() }.onSuccess { list ->
                    globalProjects = list
                    if (selectedProjectId == null && list.isNotEmpty()) {
                        val initial = list.firstOrNull { it.pinned != 0 } ?: list.first()
                        selectGlobalProject(initial.id)
                    }
                }
            }

            var attentionCount by remember(api.baseUrl) {
                mutableIntStateOf(api.peekCache<AttentionSnapshot>("/api/attention")?.totalCount ?: 0)
            }
            LaunchedEffect(api.baseUrl) {
                while (true) {
                    runCatching { api.getAttention() }.onSuccess {
                        attentionCount = it.totalCount
                        WorkbenchWidgetProvider.pushSnapshot(context.applicationContext, it)
                    }
                    delay(30_000)
                }
            }

            val activeProject = remember(globalProjects, selectedProjectId) {
                globalProjects.firstOrNull { it.id == selectedProjectId }
            }

            CompositionLocalProvider(
                LocalDictationApi provides api,
                LocalOpenSettings provides { currentTab = WbTab.SETTINGS }
            ) {
            val widthClass = widthClassFor(androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp)
            val navLayout = navLayoutFor(widthClass)
            val bottomTabs = listOf(WbTab.HOME, WbTab.RUNS, WbTab.ASK, WbTab.QUICK_NOTES, WbTab.TASKS)
            val drawerColumn: @Composable () -> Unit = {
                        Column(
                            modifier = Modifier
                                .fillMaxSize()
                                .verticalScroll(rememberScrollState())
                                .padding(horizontal = WbSpace.md, vertical = WbSpace.lg)
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = WbSpace.sm, vertical = WbSpace.sm),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(36.dp)
                                        .clip(WbRadius.Small)
                                        .background(Indigo500),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Image(
                                        painter = painterResource(id = R.drawable.ic_launcher_foreground),
                                        contentDescription = "Workbench",
                                        modifier = Modifier.size(34.dp)
                                    )
                                }
                                Spacer(modifier = Modifier.width(WbSpace.md))
                                Column {
                                    Text("Workbench", color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong)
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(WbSpace.xs)
                                    ) {
                                        val isLive = currentRoute != null
                                        Box(
                                            modifier = Modifier
                                                .size(6.dp)
                                                .clip(CircleShape)
                                                .background(if (isLive) Emerald400 else Amber400)
                                        )
                                        Text(
                                            text = if (isLive) "${currentProfile.name} · ${currentRoute!!.latencyMs}ms" else currentProfile.name,
                                            color = if (isLive) Emerald400 else Zinc400,
                                            fontSize = WbType.Caption,
                                            fontFamily = WbMono,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                    }
                                }
                            }

                            // Active global project selector inside drawer
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = WbSpace.xs, vertical = WbSpace.xs)
                                    .clip(WbRadius.Small)
                                    .background(Zinc850)
                                    .border(1.dp, Zinc700, WbRadius.Small)
                                    .wbTapTarget()
                                    .clickable(role = Role.Button, onClickLabel = "Switch project") {
                                        scope.launch { drawerState.close() }
                                        showProjectSwitcher = true
                                    }
                                    .padding(horizontal = WbSpace.md, vertical = WbSpace.sm),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Icon(
                                    imageVector = if (activeProject?.kind == "product_docs") Icons.Default.Book else Icons.Default.Folder,
                                    contentDescription = null,
                                    tint = Indigo400,
                                    modifier = Modifier.size(16.dp)
                                )
                                Spacer(modifier = Modifier.width(WbSpace.sm))
                                Column(modifier = Modifier.weight(1f)) {
                                    Text("Active project", color = Zinc500, fontSize = WbType.Caption)
                                    Text(
                                        text = activeProject?.name ?: "Select project…",
                                        color = Zinc100,
                                        fontSize = WbType.Body,
                                        fontWeight = WbType.Strong,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                                Icon(Icons.Default.ExpandMore, contentDescription = null, tint = Zinc400, modifier = Modifier.size(16.dp))
                            }

                            HorizontalDivider(color = Zinc800, modifier = Modifier.padding(vertical = WbSpace.sm))

                            val drawerGroups = listOf(
                                "Workspace" to listOf(WbTab.HOME, WbTab.ATTENTION, WbTab.RUNS, WbTab.ASK, WbTab.QUICK_NOTES, WbTab.TASKS),
                                "Code & delivery" to listOf(WbTab.PROJECTS, WbTab.PR_REVIEW, WbTab.GIT, WbTab.FLOWS),
                                "Knowledge & comms" to listOf(WbTab.NOTES, WbTab.SLACK, WbTab.SKILLS, WbTab.VIBEXP),
                                "Operations" to listOf(WbTab.MAKE, WbTab.SCHEDULES, WbTab.USAGE, WbTab.SETTINGS)
                            )
                            drawerGroups.forEachIndexed { groupIdx, (groupTitle, tabs) ->
                                if (groupIdx > 0) {
                                    HorizontalDivider(color = Zinc800.copy(alpha = 0.7f), modifier = Modifier.padding(vertical = WbSpace.sm))
                                }
                                Text(
                                    text = groupTitle,
                                    color = Zinc500,
                                    fontSize = WbType.Caption,
                                    fontWeight = WbType.Strong,
                                    modifier = Modifier
                                        .padding(horizontal = WbSpace.md, vertical = WbSpace.xs)
                                        .semantics { heading() }
                                )
                                tabs.forEach { tab ->
                                    NavigationDrawerItem(
                                        label = {
                                            Text(
                                                text = tab.title,
                                                fontSize = WbType.Body,
                                                fontWeight = if (currentTab == tab) WbType.Strong else WbType.Regular
                                            )
                                        },
                                        icon = { Icon(tab.icon, contentDescription = null, modifier = Modifier.size(18.dp)) },
                                        badge = if (tab == WbTab.ATTENTION && attentionCount > 0) {
                                            {
                                                Badge(containerColor = Rose400, contentColor = Zinc950) {
                                                    Text(
                                                        if (attentionCount > 99) "99+" else attentionCount.toString(),
                                                        fontSize = WbType.Caption,
                                                        fontWeight = WbType.Strong,
                                                        fontFamily = WbMono
                                                    )
                                                }
                                            }
                                        } else null,
                                        selected = currentTab == tab,
                                        onClick = {
                                            currentTab = tab
                                            scope.launch { drawerState.close() }
                                        },
                                        shape = WbRadius.Small,
                                        colors = NavigationDrawerItemDefaults.colors(
                                            selectedContainerColor = Indigo500.copy(alpha = 0.16f),
                                            selectedIconColor = Indigo400,
                                            selectedTextColor = Zinc100,
                                            unselectedContainerColor = Color.Transparent,
                                            unselectedIconColor = Zinc400,
                                            unselectedTextColor = Zinc400
                                        ),
                                        modifier = Modifier.padding(vertical = WbSpace.xxs)
                                    )
                                }
                            }
                        }
            }
            val mainScaffold: @Composable () -> Unit = {
                Scaffold(
                    modifier = Modifier
                        .fillMaxSize()
                        .imePadding(),
                    containerColor = Zinc950,
                    snackbarHost = { SnackbarHost(snackbarHostState) },
                    topBar = {
                        Column {
                        TopAppBar(
                            colors = TopAppBarDefaults.topAppBarColors(
                                containerColor = Zinc950,
                                titleContentColor = Zinc100
                            ),
                            navigationIcon = {
                                if (navLayout != NavLayout.PERMANENT_DRAWER) {
                                    IconButton(onClick = { scope.launch { drawerState.open() } }) {
                                        Icon(Icons.Default.Menu, contentDescription = "Open navigation menu", tint = Zinc100)
                                    }
                                }
                            },
                            title = {
                                Text(
                                    // Phones: the short tab name, so the project and route pills keep their room.
                                    text = if (navLayout == NavLayout.BOTTOM_BAR) currentTab.shortLabel else currentTab.title,
                                    fontSize = WbType.Heading,
                                    fontWeight = WbType.Strong,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.semantics { heading() }
                                )
                            },
                            actions = {
                                IconButton(onClick = { showWebUi = true }) {
                                    Icon(
                                        Icons.Default.Public,
                                        contentDescription = "Open web UI",
                                        tint = Zinc400,
                                        modifier = Modifier.size(20.dp)
                                    )
                                }
                                IconButton(onClick = { currentTab = WbTab.ATTENTION }) {
                                    BadgedBox(
                                        badge = {
                                            if (attentionCount > 0) {
                                                Badge(containerColor = Rose400, contentColor = Zinc950) {
                                                    Text(if (attentionCount > 99) "99+" else attentionCount.toString(), fontSize = WbType.Caption)
                                                }
                                            }
                                        }
                                    ) {
                                        Icon(
                                            Icons.Default.NotificationsNone,
                                            contentDescription = if (attentionCount > 0) "Needs attention, $attentionCount open" else "Needs attention",
                                            tint = if (currentTab == WbTab.ATTENTION) Indigo400 else Zinc400,
                                            modifier = Modifier.size(20.dp)
                                        )
                                    }
                                }
                                Row(
                                    modifier = Modifier
                                        .padding(end = WbSpace.xs)
                                        .clip(CircleShape)
                                        .background(Zinc850)
                                        .border(1.dp, Zinc700, CircleShape)
                                        .minimumInteractiveComponentSize()
                                        .clickable(role = Role.Button, onClickLabel = "Switch project") { showProjectSwitcher = true }
                                        .padding(horizontal = WbSpace.sm, vertical = WbSpace.xs),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(WbSpace.xs)
                                ) {
                                    Icon(
                                        imageVector = if (activeProject?.kind == "product_docs") Icons.Default.Book else Icons.Default.Folder,
                                        contentDescription = null,
                                        tint = Indigo400,
                                        modifier = Modifier.size(13.dp)
                                    )
                                    Text(
                                        text = activeProject?.name ?: "Project",
                                        color = Zinc100,
                                        fontSize = WbType.Caption,
                                        fontWeight = WbType.Strong,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.widthIn(max = 96.dp)
                                    )
                                    Icon(
                                        Icons.Default.ExpandMore,
                                        contentDescription = null,
                                        tint = Zinc400,
                                        modifier = Modifier.size(13.dp)
                                    )
                                }
                                RouteStatusPill(
                                    route = currentRoute,
                                    // Phones: route only; latency is in the connection sheet.
                                    showLatency = navLayout != NavLayout.BOTTOM_BAR,
                                    modifier = Modifier.padding(end = WbSpace.sm),
                                    onClick = { showConnectionSheet = true }
                                )
                            }
                        )
                        HorizontalDivider(color = Zinc800, thickness = 1.dp)
                        }
                    },
                    bottomBar = {
                        if (navLayout == NavLayout.BOTTOM_BAR) Column {
                        HorizontalDivider(color = Zinc800, thickness = 1.dp)
                        NavigationBar(
                            containerColor = Zinc900,
                            contentColor = Zinc100,
                            tonalElevation = 0.dp
                        ) {
                            bottomTabs.forEach { tab ->
                                NavigationBarItem(
                                    selected = currentTab == tab,
                                    onClick = { currentTab = tab },
                                    icon = { Icon(tab.icon, contentDescription = null, modifier = Modifier.size(20.dp)) },
                                    label = {
                                        Text(
                                            text = tab.shortLabel,
                                            fontSize = WbType.Caption,
                                            fontWeight = if (currentTab == tab) WbType.Strong else WbType.Regular
                                        )
                                    },
                                    colors = NavigationBarItemDefaults.colors(
                                        selectedIconColor = Indigo400,
                                        selectedTextColor = Indigo400,
                                        indicatorColor = Indigo500.copy(alpha = 0.16f),
                                        unselectedIconColor = Zinc500,
                                        unselectedTextColor = Zinc500
                                    )
                                )
                            }
                        }
                        }
                    }
                ) { innerPadding ->
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(innerPadding)
                    ) {
                    com.workbench.mobile.ui.UpdateBanner()
                    Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                        when (currentTab) {
                            WbTab.HOME -> HomeScreen(
                                api = api,
                                selectedProjectId = selectedProjectId,
                                onSelectProject = { selectGlobalProject(it) },
                                onOpenRun = { rid -> openRunId = rid; currentTab = WbTab.RUNS },
                                onToast = ::showToast
                            )
                            WbTab.RUNS -> RunsScreen(
                                api = api,
                                initialRunId = openRunId,
                                onClearInitialRun = { openRunId = null },
                                initialSubTab = openRunsSubTab,
                                initialPtyId = openPtyId,
                                onClearInitialSubTarget = {
                                    openRunsSubTab = null
                                    openPtyId = null
                                },
                                onToast = ::showToast
                            )
                            WbTab.ATTENTION -> AttentionScreen(
                                api = api,
                                onOpenRun = { rid -> openRunId = rid; currentTab = WbTab.RUNS },
                                onOpenRunsTab = { openRunsSubTab = "coordinators"; currentTab = WbTab.RUNS },
                                onOpenPr = { pid -> selectGlobalProject(pid); currentTab = WbTab.PR_REVIEW },
                                onOpenTasks = { currentTab = WbTab.TASKS },
                                onOpenAsk = { currentTab = WbTab.ASK },
                                onToast = ::showToast
                            )
                            WbTab.SCHEDULES -> SchedulesScreen(
                                api = api,
                                onOpenRun = { rid -> openRunId = rid; currentTab = WbTab.RUNS },
                                onToast = ::showToast
                            )
                            WbTab.ASK -> CompositionLocalProvider(
                                LocalMarkdownLinkHandler provides { url ->
                                    val path = noteDeepLinkPath(url)
                                    if (path != null) {
                                        pendingNotePath = path
                                        currentTab = WbTab.NOTES
                                        true
                                    } else false
                                }
                            ) {
                                AskScreen(
                                    api = api,
                                    onToast = ::showToast,
                                    autoVoice = askVoicePending,
                                    onAutoVoiceConsumed = { askVoicePending = false },
                                    onOpenRun = { rid -> openRunId = rid; currentTab = WbTab.RUNS }
                                )
                            }
                            WbTab.QUICK_NOTES -> QuickNotesScreen(
                                api = api,
                                onToast = ::showToast,
                                pendingTitle = pendingNoteTitle,
                                pendingBody = pendingNoteBody,
                                pendingOpenCreate = pendingNoteCreate,
                                pendingVoice = pendingNoteVoice,
                                onConsumePending = {
                                    pendingNoteTitle = null
                                    pendingNoteBody = null
                                    pendingNoteCreate = false
                                    pendingNoteVoice = false
                                }
                            )
                            WbTab.TASKS -> TasksScreen(
                                api = api,
                                selectedProjectId = selectedProjectId,
                                onToast = ::showToast
                            )
                            WbTab.PROJECTS -> ProjectsScreen(
                                api = api,
                                selectedProjectId = selectedProjectId,
                                onSelectProject = { selectGlobalProject(it) },
                                onOpenRun = { rid -> openRunId = rid; currentTab = WbTab.RUNS },
                                onOpenCoordinator = { openRunsSubTab = "coordinators"; currentTab = WbTab.RUNS },
                                onOpenPrReview = { currentTab = WbTab.PR_REVIEW },
                                onOpenPty = { pid -> openPtyId = pid; openRunsSubTab = "terminal"; currentTab = WbTab.RUNS },
                                onToast = ::showToast
                            )
                            WbTab.PR_REVIEW -> PrReviewScreen(
                                api = api,
                                selectedProjectId = selectedProjectId,
                                onSelectProject = { selectGlobalProject(it) },
                                onToast = ::showToast
                            )
                            WbTab.GIT -> com.workbench.mobile.ui.screens.GitScreen(
                                api = api,
                                selectedProjectId = selectedProjectId,
                                onSelectProject = { selectGlobalProject(it) },
                                onToast = ::showToast
                            )
                            WbTab.USAGE -> com.workbench.mobile.ui.screens.AgentUsageScreen(api = api)
                            WbTab.FLOWS -> FlowsScreen(
                                api = api,
                                selectedProjectId = selectedProjectId,
                                onSelectProject = { selectGlobalProject(it) }
                            )
                            WbTab.NOTES -> NotesMeetingsScreen(
                                api = api,
                                selectedProjectId = selectedProjectId,
                                initialOpenPath = pendingNotePath,
                                onConsumeInitialPath = { pendingNotePath = null },
                                onToast = ::showToast
                            )
                            WbTab.SLACK -> SlackScreen(api = api, onToast = ::showToast)
                            WbTab.SKILLS -> SkillsScreen(
                                api = api,
                                selectedProjectId = selectedProjectId,
                                onOpenRun = { rid -> openRunId = rid; currentTab = WbTab.RUNS },
                                onToast = ::showToast
                            )
                            WbTab.VIBEXP -> VibexpScreen(
                                api = api,
                                selectedProjectId = selectedProjectId,
                                onSelectProject = { selectGlobalProject(it) }
                            )
                            WbTab.MAKE -> MakeScreen(api = api, onToast = ::showToast)
                            WbTab.SETTINGS -> SettingsScreen(api = api, onToast = ::showToast)
                        }
                    }
                    }
                }
            }

            when (navLayout) {
                NavLayout.BOTTOM_BAR -> ModalNavigationDrawer(
                    drawerState = drawerState,
                    drawerContent = {
                        ModalDrawerSheet(drawerContainerColor = Zinc900, drawerContentColor = Zinc100) { drawerColumn() }
                    }
                ) { mainScaffold() }
                NavLayout.RAIL -> ModalNavigationDrawer(
                    drawerState = drawerState,
                    drawerContent = {
                        ModalDrawerSheet(drawerContainerColor = Zinc900, drawerContentColor = Zinc100) { drawerColumn() }
                    }
                ) {
                    Row(modifier = Modifier.fillMaxSize()) {
                        NavigationRail(containerColor = Zinc900, contentColor = Zinc100) {
                            Spacer(modifier = Modifier.weight(1f))
                            bottomTabs.forEach { tab ->
                                NavigationRailItem(
                                    selected = currentTab == tab,
                                    onClick = { currentTab = tab },
                                    icon = { Icon(tab.icon, contentDescription = null, modifier = Modifier.size(22.dp)) },
                                    label = { Text(tab.shortLabel, fontSize = WbType.Caption) },
                                    colors = NavigationRailItemDefaults.colors(
                                        selectedIconColor = Indigo400,
                                        selectedTextColor = Indigo400,
                                        indicatorColor = Indigo500.copy(alpha = 0.16f),
                                        unselectedIconColor = Zinc400,
                                        unselectedTextColor = Zinc400
                                    )
                                )
                            }
                            Spacer(modifier = Modifier.weight(1f))
                        }
                        Box(modifier = Modifier.weight(1f)) { mainScaffold() }
                    }
                }
                NavLayout.PERMANENT_DRAWER -> PermanentNavigationDrawer(
                    drawerContent = {
                        PermanentDrawerSheet(
                            modifier = Modifier.width(280.dp),
                            drawerContainerColor = Zinc900,
                            drawerContentColor = Zinc100
                        ) { drawerColumn() }
                    }
                ) { mainScaffold() }
            }

            com.workbench.mobile.ui.UpdateRestartDialog()

            if (showWebUi) {
                com.workbench.mobile.ui.screens.WebUiScreen(
                    routeUrl = currentRoute.route.url,
                    token = currentProfile.token,
                    palette = webPaletteRequest,
                    onClose = {
                        showWebUi = false
                        webPaletteRequest = null
                    }
                )
            }

            if (showProjectSwitcher) {
                GlobalProjectSwitcherDialog(
                    projects = globalProjects,
                    selectedProjectId = selectedProjectId,
                    recentIds = recentProjectIds,
                    onSelectProject = { proj ->
                        selectGlobalProject(proj.id)
                        showProjectSwitcher = false
                    },
                    onSelectAndNavigate = { proj, tab ->
                        selectGlobalProject(proj.id)
                        currentTab = tab
                        showProjectSwitcher = false
                    },
                    onRescan = {
                        scope.launch {
                            runCatching { api.scanProjects() }
                                .onSuccess { list ->
                                    globalProjects = list
                                    showToast("Scanned ${list.size} projects")
                                }
                                .onFailure { showToast(it.message ?: "Scan failed") }
                        }
                    },
                    onDismiss = { showProjectSwitcher = false }
                )
            }
            }
        }
    }

    if (showManualDialog) {
        ManualPairingDialog(
            error = pairingError,
            onDismiss = { showManualDialog = false },
            onSubmit = { handlePairingInput(it) }
        )
    }

    val sheetProfile = activeProfile
    if (showConnectionSheet && sheetProfile != null) {
        ModalBottomSheet(
            onDismissRequest = { showConnectionSheet = false },
            containerColor = Zinc900,
            contentColor = Zinc100
        ) {
            ConnectionSheetContent(
                profile = sheetProfile,
                activeRoute = connectedRoute,
                probeResults = probeResults,
                isProbing = isProbing,
                autoSwitch = autoSwitch,
                onToggleAutoSwitch = { enabled ->
                    autoSwitch = enabled
                    store.setAutoSwitchEnabled(enabled)
                },
                bgNotifications = bgNotifications,
                onToggleBgNotifications = { enabled ->
                    bgNotifications = enabled
                    onToggleBgNotifications(enabled)
                },
                onReprobe = { probeProfile(sheetProfile) },
                onSelectRoute = { route ->
                    val probe = probeResults.firstOrNull { it.route.url == route.url }
                    connectedRoute = probe?.copy(status = ProbeStatus.OK)
                        ?: RouteProbeResult(route, ProbeStatus.OK)
                    showConnectionSheet = false
                },
                onScanNewQr = {
                    showConnectionSheet = false
                    onLaunchQrScanner()
                },
                onManageServers = {
                    showConnectionSheet = false
                    showPairingScreen = true
                }
            )
        }
    }

    pendingDeleteProfile?.let { toDelete ->
        AlertDialog(
            onDismissRequest = { pendingDeleteProfile = null },
            containerColor = Zinc900,
            title = { Text("Remove ${toDelete.name}?", color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong) },
            text = { Text("You will need to scan its QR code again to reconnect.", color = Zinc400, fontSize = WbType.Body) },
            confirmButton = {
                Button(
                    onClick = {
                        store.deleteProfile(toDelete.id)
                        com.workbench.mobile.ui.screens.WebUiStorage.wipe(context)
                        profiles = store.getProfiles()
                        activeProfile = store.getActiveProfile()
                        if (connectedRoute != null && activeProfile == null) connectedRoute = null
                        pendingDeleteProfile = null
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Rose400, contentColor = Zinc950)
                ) { Text("Remove") }
            },
            dismissButton = {
                TextButton(onClick = { pendingDeleteProfile = null }) { Text("Cancel", color = Zinc400) }
            }
        )
    }
}

@Composable
private fun RouteStatusPill(
    route: RouteProbeResult,
    showLatency: Boolean = true,
    modifier: Modifier = Modifier,
    onClick: () -> Unit
) {
    val dotColor = when (route.route.kind) {
        "lan" -> Emerald400
        "tailscale_domain" -> Indigo500
        "tailscale_ip" -> Sky400
        else -> Emerald400
    }
    val shortLabel = when (route.route.kind) {
        "lan" -> "LAN"
        "tailscale_domain" -> "TS"
        "tailscale_ip" -> "TS-IP"
        else -> "NET"
    }

    Row(
        modifier = modifier
            .clip(CircleShape)
            .background(Zinc900)
            .border(1.dp, Zinc800, CircleShape)
            .minimumInteractiveComponentSize()
            .clickable(role = Role.Button, onClickLabel = "Connection details", onClick = onClick)
            .padding(horizontal = WbSpace.sm, vertical = WbSpace.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WbSpace.xs)
    ) {
        Box(
            modifier = Modifier
                .size(6.dp)
                .clip(CircleShape)
                .background(dotColor)
        )
        Text(
            text = if (showLatency && route.latencyMs != null) "$shortLabel · ${route.latencyMs}ms" else shortLabel,
            color = Zinc100,
            fontSize = WbType.Caption,
            fontFamily = FontFamily.Monospace,
            fontWeight = WbType.Strong
        )
    }
}

@Composable
private fun PairingScreen(
    profiles: List<ServerProfile>,
    error: String?,
    onScanQr: () -> Unit,
    onManualEntry: () -> Unit,
    onSelectProfile: (ServerProfile) -> Unit,
    onDeleteProfile: (ServerProfile) -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(WbSpace.xl),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Box(
            modifier = Modifier
                .size(72.dp)
                .clip(WbRadius.Large)
                .background(Indigo600),
            contentAlignment = Alignment.Center
        ) {
            Image(
                painter = painterResource(id = R.drawable.ic_launcher_foreground),
                contentDescription = "Workbench",
                modifier = Modifier.size(72.dp)
            )
        }

        Spacer(modifier = Modifier.height(WbSpace.lg))
        Text("Workbench Mobile", color = Zinc100, fontSize = WbType.Title, fontWeight = WbType.Strong, modifier = Modifier.semantics { heading() })
        Spacer(modifier = Modifier.height(WbSpace.sm))
        Text(
            text = "Open Workbench on desktop → click Connect Android in the sidebar → scan the QR code.",
            color = Zinc400,
            fontSize = WbType.Body,
            lineHeight = WbType.BodyLine
        )

        if (error != null) {
            Spacer(modifier = Modifier.height(WbSpace.lg))
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(WbRadius.Small)
                    .background(Rose400.copy(alpha = 0.12f))
                    .border(1.dp, Rose400.copy(alpha = 0.35f), WbRadius.Small)
                    .padding(WbSpace.md)
            ) {
                Text(text = error, color = Rose400, fontSize = WbType.Caption)
            }
        }

        Spacer(modifier = Modifier.height(WbSpace.xl))
        Button(
            onClick = onScanQr,
            modifier = Modifier.fillMaxWidth().height(52.dp),
            shape = WbRadius.Medium,
            colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
        ) {
            Icon(Icons.Default.QrCodeScanner, contentDescription = null, modifier = Modifier.size(20.dp))
            Spacer(modifier = Modifier.width(WbSpace.sm))
            Text("Scan QR code", fontSize = WbType.Heading, fontWeight = WbType.Strong)
        }

        Spacer(modifier = Modifier.height(WbSpace.sm))
        OutlinedButton(
            onClick = onManualEntry,
            modifier = Modifier.fillMaxWidth().height(48.dp),
            shape = WbRadius.Medium
        ) {
            Icon(Icons.Default.Link, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(modifier = Modifier.width(WbSpace.sm))
            Text("Paste pairing JSON or URL", fontSize = WbType.Body)
        }

        if (profiles.isNotEmpty()) {
            Spacer(modifier = Modifier.height(WbSpace.xxl))
            Text(
                text = "Saved workbenches",
                color = Zinc400,
                fontSize = WbType.Body,
                fontWeight = WbType.Strong,
                modifier = Modifier.fillMaxWidth().semantics { heading() }
            )
            Spacer(modifier = Modifier.height(WbSpace.sm))
            profiles.forEach { profile ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = WbSpace.xs)
                        .clip(WbRadius.Medium)
                        .background(Zinc900)
                        .border(1.dp, Zinc800, WbRadius.Medium)
                        .clickable(role = Role.Button) { onSelectProfile(profile) }
                        .padding(start = WbSpace.lg, top = WbSpace.xs, bottom = WbSpace.xs, end = WbSpace.xs),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(profile.name, color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong)
                        Text(
                            text = "${profile.routes.size} route(s) · ${profile.routes.joinToString(", ") { it.label }}",
                            color = Zinc400,
                            fontSize = WbType.Caption,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    IconButton(onClick = { onDeleteProfile(profile) }) {
                        Icon(Icons.Default.Delete, contentDescription = "Remove ${profile.name}", tint = Zinc400, modifier = Modifier.size(18.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun ConnectingOrOfflineScreen(
    profile: ServerProfile,
    isProbing: Boolean,
    probeResults: List<RouteProbeResult>,
    authFailed: Boolean,
    onRetry: () -> Unit,
    onForceRoute: (WorkbenchRoute) -> Unit,
    onScanNewQr: () -> Unit,
    onSwitchServer: () -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(WbSpace.xl),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        if (isProbing) {
            CircularProgressIndicator(color = Indigo500, modifier = Modifier.size(40.dp), strokeWidth = 3.dp)
            Spacer(modifier = Modifier.height(WbSpace.lg))
            Text("Connecting to ${profile.name}…", color = Zinc100, fontSize = WbType.Title, fontWeight = WbType.Strong, modifier = Modifier.semantics { heading() })
            Text("Checking local Wi-Fi and Tailscale routes", color = Zinc400, fontSize = WbType.Body)
        } else {
            Icon(
                imageVector = Icons.Default.WifiOff,
                contentDescription = null,
                tint = if (authFailed) Amber400 else Rose400,
                modifier = Modifier.size(40.dp)
            )
            Spacer(modifier = Modifier.height(WbSpace.md))
            Text(
                text = if (authFailed) "Auth token changed" else "Cannot reach ${profile.name}",
                color = Zinc100,
                fontSize = WbType.Title,
                fontWeight = WbType.Strong,
                modifier = Modifier.semantics { heading() }
            )
            Spacer(modifier = Modifier.height(WbSpace.sm))
            Text(
                text = if (authFailed) {
                    "The server responded, but your bearer token was rejected. Re-scan the QR code from desktop."
                } else {
                    "None of the saved routes responded. Check that Workbench is running (make up) and Wi-Fi or Tailscale is active."
                },
                color = Zinc400,
                fontSize = WbType.Body,
                lineHeight = WbType.BodyLine
            )
        }

        Spacer(modifier = Modifier.height(WbSpace.xl))
        val displayResults = if (probeResults.isNotEmpty()) probeResults else profile.routes.map { RouteProbeResult(it, ProbeStatus.PROBING) }
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(WbRadius.Medium)
                .background(Zinc900)
                .border(1.dp, Zinc800, WbRadius.Medium)
        ) {
            displayResults.forEachIndexed { idx, res ->
                if (idx > 0) HorizontalDivider(color = Zinc800)
                RouteProbeRow(res, isActive = false, onClick = { onForceRoute(res.route) })
            }
        }

        if (!isProbing) {
            Spacer(modifier = Modifier.height(WbSpace.xl))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                Button(
                    onClick = onRetry,
                    modifier = Modifier.weight(1f),
                    shape = WbRadius.Small,
                    colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
                ) {
                    Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(WbSpace.sm))
                    Text("Retry")
                }
                OutlinedButton(
                    onClick = onScanNewQr,
                    modifier = Modifier.weight(1f),
                    shape = WbRadius.Small
                ) {
                    Icon(Icons.Default.QrCodeScanner, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(WbSpace.sm))
                    Text("Scan QR")
                }
            }
            Spacer(modifier = Modifier.height(WbSpace.sm))
            TextButton(onClick = onSwitchServer) {
                Text("Switch or manage servers", color = Zinc400, fontSize = WbType.Body)
            }
        }

        Spacer(modifier = Modifier.height(WbSpace.xl))
        com.workbench.mobile.ui.OfflineSnapshotSection(profileId = profile.id, offline = !isProbing)
    }
}

@Composable
private fun ConnectionSheetContent(
    profile: ServerProfile,
    activeRoute: RouteProbeResult?,
    probeResults: List<RouteProbeResult>,
    isProbing: Boolean,
    autoSwitch: Boolean,
    onToggleAutoSwitch: (Boolean) -> Unit,
    bgNotifications: Boolean,
    onToggleBgNotifications: (Boolean) -> Unit,
    onReprobe: () -> Unit,
    onSelectRoute: (WorkbenchRoute) -> Unit,
    onScanNewQr: () -> Unit,
    onManageServers: () -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = WbSpace.xl, vertical = WbSpace.sm)
            .navigationBarsPadding()
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Column {
                Text(profile.name, color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong, modifier = Modifier.semantics { heading() })
                Text(
                    text = activeRoute?.route?.label?.let { "Connected via $it" } ?: "Not connected",
                    color = if (activeRoute != null) Emerald400 else Amber400,
                    fontSize = WbType.Caption
                )
            }
            OutlinedButton(onClick = onReprobe, enabled = !isProbing, shape = WbRadius.Small) {
                if (isProbing) CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
                else Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(modifier = Modifier.width(WbSpace.sm))
                Text("Re-probe", fontSize = WbType.Body)
            }
        }

        Spacer(modifier = Modifier.height(WbSpace.lg))
        val rows = if (probeResults.isNotEmpty()) probeResults else profile.routes.map { RouteProbeResult(it, ProbeStatus.UNREACHABLE) }
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(WbRadius.Medium)
                .background(Zinc950)
                .border(1.dp, Zinc800, WbRadius.Medium)
        ) {
            rows.forEachIndexed { idx, res ->
                if (idx > 0) HorizontalDivider(color = Zinc800)
                RouteProbeRow(res, isActive = activeRoute?.route?.url == res.route.url, onClick = { onSelectRoute(res.route) })
            }
        }

        Spacer(modifier = Modifier.height(WbSpace.lg))
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .toggleable(value = autoSwitch, role = Role.Switch, onValueChange = onToggleAutoSwitch),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text("Auto-switch on network change", color = Zinc100, fontSize = WbType.Body)
                Text("Automatically switch between LAN and Tailscale", color = Zinc400, fontSize = WbType.Caption)
            }
            Switch(checked = autoSwitch, onCheckedChange = null)
        }

        Spacer(modifier = Modifier.height(WbSpace.sm))
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .toggleable(value = bgNotifications, role = Role.Switch, onValueChange = onToggleBgNotifications),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text("Background run alerts", color = Zinc100, fontSize = WbType.Body)
                Text("Instant notifications when runs wait for input or fail", color = Zinc400, fontSize = WbType.Caption)
            }
            Switch(checked = bgNotifications, onCheckedChange = null)
        }

        Spacer(modifier = Modifier.height(WbSpace.lg))
        Button(
            onClick = onScanNewQr,
            modifier = Modifier.fillMaxWidth(),
            shape = WbRadius.Small,
            colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
        ) {
            Icon(Icons.Default.QrCodeScanner, contentDescription = null, modifier = Modifier.size(16.dp))
            Spacer(modifier = Modifier.width(WbSpace.sm))
            Text("Scan new QR code", fontSize = WbType.Body, fontWeight = WbType.Strong)
        }

        TextButton(onClick = onManageServers, modifier = Modifier.align(Alignment.CenterHorizontally)) {
            Text("Manage saved servers", color = Zinc400, fontSize = WbType.Body)
        }
        Spacer(modifier = Modifier.height(WbSpace.md))
    }
}

@Composable
private fun RouteProbeRow(
    result: RouteProbeResult,
    isActive: Boolean,
    onClick: () -> Unit
) {
    val icon: ImageVector = when (result.route.kind) {
        "lan" -> Icons.Default.Wifi
        "tailscale_domain" -> Icons.Default.Language
        "tailscale_ip" -> Icons.Default.Shield
        else -> Icons.Default.Language
    }
    val iconTint = when (result.route.kind) {
        "lan" -> Emerald400
        "tailscale_domain" -> Indigo500
        "tailscale_ip" -> Sky400
        else -> Zinc400
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(if (isActive) Indigo500.copy(alpha = 0.12f) else Color.Transparent)
            .minimumInteractiveComponentSize()
            .clickable(onClick = onClick)
            .padding(horizontal = WbSpace.md, vertical = WbSpace.sm),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(icon, contentDescription = null, tint = iconTint, modifier = Modifier.size(18.dp))
        Spacer(modifier = Modifier.width(WbSpace.sm))
        Column(modifier = Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(result.route.label, color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong)
                if (isActive) {
                    Spacer(modifier = Modifier.width(WbSpace.sm))
                    Text("Active", color = Indigo400, fontSize = WbType.Caption, fontWeight = WbType.Strong)
                }
            }
            Text(
                text = result.route.url,
                color = Zinc400,
                fontSize = WbType.Caption,
                fontFamily = FontFamily.Monospace,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        Spacer(modifier = Modifier.width(WbSpace.sm))
        when (result.status) {
            ProbeStatus.PROBING -> CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp, color = Indigo500)
            ProbeStatus.OK -> Text("${result.latencyMs ?: 0}ms", color = Emerald400, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace, fontWeight = WbType.Strong)
            ProbeStatus.AUTH_FAILED -> Text("401 rejected", color = Amber400, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
            ProbeStatus.UNREACHABLE -> Text("offline", color = Zinc400, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
        }
    }
}

@Composable
private fun ManualPairingDialog(
    error: String?,
    onDismiss: () -> Unit,
    onSubmit: (String) -> Unit
) {
    var input by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Zinc900,
        titleContentColor = Zinc100,
        textContentColor = Zinc400,
        title = { Text("Paste pairing JSON or URL", fontSize = WbType.Heading, fontWeight = WbType.Strong) },
        text = {
            Column {
                Text(
                    text = "Paste the pairing JSON from Workbench → Connect Android, or a Workbench URL with ?token=…",
                    fontSize = WbType.Body,
                    color = Zinc400
                )
                Spacer(modifier = Modifier.height(WbSpace.sm))
                OutlinedTextField(
                    value = input,
                    onValueChange = { input = it },
                    placeholder = { Text("{\"v\":1,\"routes\":[...]} or https://…", fontSize = WbType.Caption) },
                    minLines = 3,
                    maxLines = 6,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = Indigo500,
                        unfocusedBorderColor = Zinc800,
                        focusedTextColor = Zinc100,
                        unfocusedTextColor = Zinc100
                    ),
                    modifier = Modifier.fillMaxWidth()
                )
                if (error != null) {
                    Spacer(modifier = Modifier.height(WbSpace.sm))
                    Text(text = error, color = Rose400, fontSize = WbType.Caption)
                }
            }
        },
        confirmButton = {
            Button(
                onClick = { onSubmit(input) },
                enabled = input.isNotBlank(),
                colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
            ) { Text("Connect") }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel", color = Zinc400) }
        }
    )
}

@Composable
private fun GlobalProjectSwitcherDialog(
    projects: List<ProjectRecord>,
    selectedProjectId: String?,
    recentIds: List<String>,
    onSelectProject: (ProjectRecord) -> Unit,
    onSelectAndNavigate: (ProjectRecord, WbTab) -> Unit,
    onRescan: () -> Unit,
    onDismiss: () -> Unit
) {
    var query by remember { mutableStateOf("") }
    var highlightedId by remember(selectedProjectId) { mutableStateOf(selectedProjectId) }

    val byPinnedThenName = remember {
        Comparator<ProjectRecord> { a, b ->
            val pinCmp = b.pinned.compareTo(a.pinned)
            if (pinCmp != 0) pinCmp else a.name.compareTo(b.name, ignoreCase = true)
        }
    }

    val groups: List<Pair<String, List<ProjectRecord>>> = remember(projects, query, recentIds) {
        val q = query.trim().lowercase()
        if (q.isNotEmpty()) {
            val hits = projects.filter { p ->
                "${p.name} ${p.githubRepo.orEmpty()} ${p.path}".lowercase().contains(q)
            }.sortedWith { a, b ->
                val an = if (a.name.lowercase().startsWith(q)) 0 else 1
                val bn = if (b.name.lowercase().startsWith(q)) 0 else 1
                if (an != bn) an - bn else byPinnedThenName.compare(a, b)
            }
            listOf("Results" to hits)
        } else {
            val out = mutableListOf<Pair<String, List<ProjectRecord>>>()
            val byId = projects.associateBy { it.id }
            val recent = recentIds.mapNotNull { byId[it] }
            if (recent.size > 1) out.add("Recent" to recent)

            val products = projects.filter { it.kind == "product_docs" }.sortedWith(byPinnedThenName)
            val placed = mutableSetOf<String>()
            val lonelyDocs = mutableListOf<ProjectRecord>()
            for (prod in products) {
                val children = projects
                    .filter { it.kind == "repo" && it.parentProductId == prod.id }
                    .sortedWith(byPinnedThenName)
                placed.add(prod.id)
                if (children.isEmpty()) {
                    lonelyDocs.add(prod)
                } else {
                    out.add(prod.name to (listOf(prod) + children))
                    children.forEach { placed.add(it.id) }
                }
            }
            val loose = projects.filter { it.id !in placed }.sortedWith(byPinnedThenName)
            if (loose.isNotEmpty()) out.add("Repositories" to loose)
            if (lonelyDocs.isNotEmpty()) out.add("Documentation repos" to lonelyDocs)
            out
        }
    }

    val activeProject = remember(projects, highlightedId) {
        projects.firstOrNull { it.id == highlightedId } ?: projects.firstOrNull()
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth(0.94f)
                .clip(WbRadius.Large)
                .border(1.dp, Zinc800, WbRadius.Large),
            color = Zinc900
        ) {
            Column(
                modifier = Modifier.padding(WbSpace.lg),
                verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column {
                        Text("Switch project", color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong, modifier = Modifier.semantics { heading() })
                        Text("${projects.size} projects · applies across all tabs", color = Zinc400, fontSize = WbType.Caption)
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconButton(onClick = onRescan, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Default.Refresh, contentDescription = "Rescan projects", tint = Zinc400, modifier = Modifier.size(18.dp))
                        }
                        IconButton(onClick = onDismiss, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Default.Close, contentDescription = "Close", tint = Zinc400, modifier = Modifier.size(18.dp))
                        }
                    }
                }

                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    placeholder = { Text("Search projects, repos, paths…", fontSize = WbType.Body) },
                    leadingIcon = {
                        Icon(Icons.Default.Search, contentDescription = null, tint = Zinc500, modifier = Modifier.size(18.dp))
                    },
                    trailingIcon = if (query.isNotEmpty()) {
                        {
                            IconButton(onClick = { query = "" }) {
                                Icon(Icons.Default.Close, contentDescription = "Clear", tint = Zinc400, modifier = Modifier.size(16.dp))
                            }
                        }
                    } else null,
                    singleLine = true,
                    colors = wbTextFieldColors(),
                    modifier = Modifier.fillMaxWidth()
                )

                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 360.dp),
                    verticalArrangement = Arrangement.spacedBy(WbSpace.xs)
                ) {
                    if (groups.all { it.second.isEmpty() }) {
                        item {
                            if (query.isNotEmpty()) {
                                EmptyBox(
                                    title = "No matching projects",
                                    subtitle = "Try a different name, repo or path.",
                                    icon = Icons.Default.Search,
                                    actionLabel = "Clear search",
                                    onAction = { query = "" }
                                )
                            } else {
                                EmptyBox(
                                    title = "No projects yet",
                                    subtitle = "Projects are discovered from the folders Workbench scans.",
                                    icon = Icons.Default.Folder,
                                    actionLabel = "Rescan projects",
                                    onAction = onRescan
                                )
                            }
                        }
                    } else {
                        groups.forEachIndexed { gIdx, (groupTitle, items) ->
                            if (items.isNotEmpty()) {
                                item(key = "hdr-$gIdx-$groupTitle") {
                                    Text(
                                        text = groupTitle,
                                        color = Zinc400,
                                        fontSize = WbType.Caption,
                                        fontWeight = WbType.Strong,
                                        modifier = Modifier
                                            .padding(start = WbSpace.xs, end = WbSpace.xs, top = if (gIdx == 0) WbSpace.xxs else WbSpace.sm, bottom = WbSpace.xxs)
                                            .semantics { heading() }
                                    )
                                }
                                items(items, key = { "$gIdx-${it.id}" }) { proj ->
                                    val isSelected = proj.id == selectedProjectId
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(WbRadius.Small)
                                            .background(if (isSelected) Indigo500.copy(alpha = 0.16f) else Color.Transparent)
                                            .wbTapTarget()
                                            .clickable(role = Role.Button) {
                                                highlightedId = proj.id
                                                onSelectProject(proj)
                                            }
                                            .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm),
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Icon(
                                            imageVector = if (proj.kind == "product_docs") Icons.Default.Book else Icons.Default.Folder,
                                            contentDescription = null,
                                            tint = if (isSelected) Indigo400 else Zinc400,
                                            modifier = Modifier.size(16.dp)
                                        )
                                        Spacer(modifier = Modifier.width(WbSpace.sm))
                                        Column(modifier = Modifier.weight(1f)) {
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(WbSpace.xs)
                                            ) {
                                                Text(
                                                    text = proj.name,
                                                    color = if (isSelected) Indigo400 else Zinc100,
                                                    fontSize = WbType.Body,
                                                    fontWeight = if (isSelected) WbType.Strong else WbType.Regular,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis
                                                )
                                                if (proj.pinned != 0) {
                                                    Icon(
                                                        Icons.Default.PushPin,
                                                        contentDescription = "Pinned",
                                                        tint = Amber400,
                                                        modifier = Modifier.size(11.dp)
                                                    )
                                                }
                                            }
                                            val sub = proj.githubRepo?.takeIf { it.isNotBlank() } ?: proj.path
                                            if (sub.isNotBlank()) {
                                                Text(
                                                    text = sub,
                                                    color = Zinc400,
                                                    fontSize = WbType.Caption,
                                                    fontFamily = FontFamily.Monospace,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis
                                                )
                                            }
                                        }
                                        if (isSelected) {
                                            Icon(
                                                Icons.Default.CheckCircle,
                                                contentDescription = "Selected",
                                                tint = Indigo400,
                                                modifier = Modifier.size(16.dp)
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if (activeProject != null) {
                    HorizontalDivider(color = Zinc800)
                    Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                        Text(
                            text = "Jump to ${activeProject.name}",
                            color = Zinc400,
                            fontSize = WbType.Caption
                        )
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                        ) {
                            listOf(
                                WbTab.PROJECTS to "Issues",
                                WbTab.PR_REVIEW to "PRs",
                                WbTab.GIT to "Git",
                                WbTab.HOME to "Home",
                                WbTab.FLOWS to "Flows",
                                WbTab.TASKS to "Tasks",
                                WbTab.NOTES to "Notes",
                                WbTab.VIBEXP to "VibeXP"
                            ).forEach { (tab, label) ->
                                FilterChipPill(label, false) {
                                    onSelectAndNavigate(activeProject, tab)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
