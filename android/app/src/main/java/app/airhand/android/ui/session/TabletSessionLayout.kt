package app.airhand.android.ui.session

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.slideInHorizontally
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.ChevronLeft
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.airhand.android.R
import kotlinx.coroutines.delay

internal data class TabletTool(
    val icon: ImageVector,
    val label: Int,
    val active: Boolean = false,
    val invoke: () -> Unit,
)

// Dimensions and opacity calibrated via ADB measurement of UU Remote on 400dpi tablet (1238.4 × 825.6 dp).
private val railWidth = 64.dp
private val floatingOrbSize = 40.dp
private val railBase = Color(0xFF0E1014)
private val drawerBase = Color(0xFF222328)
private val railInk = Color(0xFFF2F5F8)
internal val railAccent = Color(0xFF00DFC4)
internal val tabletCardColor = Color.White.copy(alpha = 0.09f)
internal val tabletCardBorder = Color.White.copy(alpha = 0.08f)
internal val tabletHairline = Color.White.copy(alpha = 0.10f)
private val tabletTileActive = Color(0xFF00B8A9)
private val tabletTileDanger = Color(0xFF4A2029)

private val tabletDrawerScheme = darkColorScheme(
    primary = Color(0xFF00DFC4),
    onPrimary = Color(0xFF03211D),
    primaryContainer = Color(0xFF0D3332),
    onPrimaryContainer = Color(0xFFA8FFF2),
    secondary = Color(0xFF009CE6),
    onSecondary = Color(0xFF032333),
    background = Color(0xFF1B1C20),
    onBackground = Color(0xFFF2F5F8),
    surface = Color(0xFF222328),
    onSurface = Color(0xFFF2F5F8),
    surfaceVariant = Color(0xFF2E3036),
    onSurfaceVariant = Color(0xFFB0B7C3),
    surfaceContainer = Color(0xFF26272D),
    surfaceContainerHigh = Color(0xFF32343B),
    surfaceContainerHighest = Color(0xFF3C3E46),
    outline = Color(0xFF525661),
    outlineVariant = Color(0xFF3A3D45),
    error = Color(0xFFFF5C6E),
    onError = Color.White,
    errorContainer = Color(0xFF471C26),
    onErrorContainer = Color(0xFFFFDDE2),
)

@Composable
internal fun TabletMenuCard(
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        color = tabletCardColor,
        border = BorderStroke(0.5.dp, tabletCardBorder),
        contentColor = railInk,
    ) {
        Column(content = content)
    }
}

@Composable
internal fun TabletQuickTile(
    icon: ImageVector,
    label: Int,
    active: Boolean = false,
    danger: Boolean = false,
    onClick: () -> Unit,
) {
    val bg = when {
        danger -> tabletTileDanger
        active -> tabletTileActive
        else -> tabletCardColor
    }
    val border = when {
        danger -> Color(0xFFFF5C6E).copy(alpha = 0.35f)
        active -> Color.Transparent
        else -> tabletCardBorder
    }
    val tint = when {
        danger -> Color(0xFFFF8F9B)
        active -> Color(0xFF03211D)
        else -> railInk
    }
    Column(
        modifier = Modifier
            .size(68.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(bg)
            .border(0.5.dp, border, RoundedCornerShape(12.dp))
            .semantics { selected = active }
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 4.dp, vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterVertically),
    ) {
        Icon(icon, null, Modifier.size(23.dp), tint = tint)
        Text(
            stringResource(label),
            color = tint,
            fontSize = 11.sp,
            lineHeight = 13.sp,
            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
            textAlign = TextAlign.Center,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
internal fun TabletMenuRow(
    icon: ImageVector,
    label: Int,
    trailingText: String? = null,
    onClick: () -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(icon, null, Modifier.size(20.dp), tint = railInk.copy(alpha = 0.88f))
        Text(
            stringResource(label),
            Modifier.weight(1f),
            color = railInk,
            fontSize = 14.sp,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (!trailingText.isNullOrBlank()) {
            Text(
                trailingText,
                color = railAccent,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
            )
        }
        Icon(Icons.Outlined.ChevronRight, null, Modifier.size(18.dp), tint = railInk.copy(alpha = 0.55f))
    }
}

@Composable
internal fun TabletSegmentedTabs(
    leftLabel: String,
    rightLabel: String,
    leftSelected: Boolean,
    onSelectLeft: () -> Unit,
    onSelectRight: () -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .height(44.dp)
            .padding(4.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        listOf(
            Triple(leftLabel, leftSelected, onSelectLeft),
            Triple(rightLabel, !leftSelected, onSelectRight),
        ).forEach { (label, active, onClick) ->
            Box(
                Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .clip(RoundedCornerShape(8.dp))
                    .background(if (active) tabletTileActive else Color.Transparent)
                    .semantics { selected = active }
                    .clickable(role = Role.Tab, onClick = onClick),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label,
                    color = if (active) Color(0xFF03211D) else railInk.copy(alpha = 0.82f),
                    fontSize = 13.sp,
                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** Keep the video surface and its touch coordinates fixed. Only an open detail drawer
 * intercepts taps outside the two rails, so dismissing it cannot click the host. */
@Composable
internal fun TabletSessionLayout(
    left: List<TabletTool>,
    right: List<TabletTool>,
    menuOpen: Boolean,
    menuOnLeft: Boolean,
    headerTitle: String,
    isSubPage: Boolean,
    onBack: (() -> Unit)?,
    autoHide: Boolean,
    opacity: Float,
    bottomInset: Dp,
    onDismiss: () -> Unit,
    content: @Composable () -> Unit,
) {
    Box(Modifier.fillMaxSize()) {
        if (menuOpen) {
            Box(
                Modifier
                    .matchParentSize()
                    .background(Color.Black.copy(alpha = 0.05f * opacity))
                    .clickable(remember { MutableInteractionSource() }, indication = null, onClick = onDismiss),
            )
        }
        val safeTop = WindowInsets.safeDrawing.asPaddingValues().calculateTopPadding()
        val safeBottom = WindowInsets.safeDrawing.asPaddingValues().calculateBottomPadding()
        BoxWithConstraints(
            Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
                .padding(bottom = maxOf(safeBottom, bottomInset)),
        ) {
            val paneWidth = minOf(340.dp, (maxWidth - railWidth).coerceAtLeast(260.dp))
            // Both rails have independent saved states, timers and floating orbs.
            TabletRail(left, true, menuOpen && menuOnLeft, autoHide, opacity, safeTop, onDismiss)
            TabletRail(right, false, menuOpen && !menuOnLeft, autoHide, opacity, safeTop, onDismiss)
            if (menuOpen) {
                val visible = remember(menuOnLeft) { MutableTransitionState(false).apply { targetState = true } }
                AnimatedVisibility(
                    visibleState = visible,
                    modifier = Modifier
                        .align(if (menuOnLeft) Alignment.CenterStart else Alignment.CenterEnd)
                        .padding(
                            start = if (menuOnLeft) railWidth else 0.dp,
                            end = if (menuOnLeft) 0.dp else railWidth,
                        ),
                    enter = fadeIn(tween(140)) + slideInHorizontally(tween(180)) { if (menuOnLeft) -it / 5 else it / 5 },
                ) {
                    val drawerShape = if (menuOnLeft) {
                        RoundedCornerShape(topEnd = 16.dp, bottomEnd = 16.dp)
                    } else {
                        RoundedCornerShape(topStart = 16.dp, bottomStart = 16.dp)
                    }
                    Surface(
                        modifier = Modifier.width(paneWidth).fillMaxHeight(),
                        shape = drawerShape,
                        color = drawerBase.copy(alpha = (0.58f + opacity * 0.36f).coerceIn(0.66f, 0.94f)),
                        contentColor = railInk,
                    ) {
                        MaterialTheme(colorScheme = tabletDrawerScheme) {
                            Column(Modifier.fillMaxSize().padding(top = safeTop)) {
                                Row(
                                    Modifier
                                        .fillMaxWidth()
                                        .height(if (isSubPage) 42.dp else 38.dp)
                                        .padding(start = if (onBack == null) 16.dp else 4.dp, end = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    if (onBack != null) {
                                        IconButton(onClick = onBack, modifier = Modifier.size(36.dp)) {
                                            Icon(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.back), tint = railInk)
                                        }
                                    }
                                    Text(
                                        headerTitle,
                                        Modifier.weight(1f),
                                        color = if (isSubPage) railInk else railInk.copy(alpha = 0.80f),
                                        style = if (isSubPage) MaterialTheme.typography.titleSmall else MaterialTheme.typography.labelLarge,
                                        fontWeight = FontWeight.SemiBold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    IconButton(onClick = onDismiss, modifier = Modifier.size(36.dp)) {
                                        Icon(Icons.Outlined.Close, stringResource(R.string.close), Modifier.size(18.dp), tint = railInk.copy(alpha = 0.78f))
                                    }
                                }
                                if (isSubPage) {
                                    HorizontalDivider(thickness = 0.5.dp, color = tabletHairline)
                                }
                                Box(Modifier.weight(1f).fillMaxWidth()) { content() }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun BoxWithConstraintsScope.TabletRail(
    tools: List<TabletTool>,
    left: Boolean,
    paneOpen: Boolean,
    autoHide: Boolean,
    opacity: Float,
    safeTop: Dp,
    onDismiss: () -> Unit,
) {
    var expanded by rememberSaveable { mutableStateOf(true) }
    var position by rememberSaveable { mutableFloatStateOf(0.08f) }
    var interacting by remember { mutableStateOf(false) }
    var lastTouch by remember { mutableLongStateOf(0L) }
    val open = expanded || paneOpen
    LaunchedEffect(expanded, autoHide, interacting, lastTouch, paneOpen) {
        if (expanded && autoHide && !interacting && !paneOpen) {
            delay(3500L)
            expanded = false
        }
    }
    val alignment = if (left) Alignment.TopStart else Alignment.TopEnd
    val travel = (maxHeight - safeTop - floatingOrbSize - 12.dp).coerceAtLeast(0.dp)
    val travelPx = with(LocalDensity.current) { travel.toPx() }
    val entrance = remember(open) { Animatable(0f) }
    LaunchedEffect(entrance) { entrance.animateTo(1f, tween(if (open) 180 else 130)) }

    val interactionModifier = Modifier.pointerInput(Unit) {
        try {
            awaitPointerEventScope {
                while (true) {
                    val event = awaitPointerEvent(PointerEventPass.Initial)
                    interacting = event.changes.any { it.pressed }
                    if (!interacting) lastTouch = event.changes.first().uptimeMillis
                }
            }
        } finally {
            interacting = false
        }
    }

    if (!open) {
        // UU-style 40×40dp floating translucent control orb, vertically draggable along its edge.
        Surface(
            modifier = Modifier
                .align(alignment)
                .padding(top = safeTop + 6.dp, start = if (left) 6.dp else 0.dp, end = if (left) 0.dp else 6.dp)
                .offset {
                    val xShift = ((floatingOrbSize + 6.dp) * (1f - entrance.value)).roundToPx() * if (left) -1 else 1
                    IntOffset(xShift, (travelPx * position).toInt())
                }
                .size(floatingOrbSize)
                .pointerInput(travelPx) {
                    detectVerticalDragGestures { change, delta ->
                        change.consume()
                        if (travelPx > 0f) position = (position + delta / travelPx).coerceIn(0f, 1f)
                    }
                }
                .then(interactionModifier),
            shape = CircleShape,
            color = railBase.copy(alpha = (opacity * 0.52f).coerceIn(0.18f, 0.60f)),
            border = BorderStroke(0.75.dp, Color.White.copy(alpha = 0.22f)),
            contentColor = railAccent,
        ) {
            Box(
                Modifier
                    .fillMaxSize()
                    .clickable(role = Role.Button) { expanded = true },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    if (left) Icons.Outlined.ChevronRight else Icons.Outlined.ChevronLeft,
                    stringResource(
                        R.string.tablet_expand_rail,
                        stringResource(if (left) R.string.tablet_tools else R.string.tablet_actions),
                    ),
                    Modifier.size(20.dp),
                    tint = railAccent,
                )
            }
        }
        return
    }

    // Flush full-height 64dp edge bar matching ADB-measured UU Remote dimensions and opacity (~0.64 at 85%).
    Surface(
        modifier = Modifier
            .align(alignment)
            .offset {
                val xShift = (railWidth * (1f - entrance.value)).roundToPx() * if (left) -1 else 1
                IntOffset(xShift, 0)
            }
            .width(railWidth)
            .fillMaxHeight()
            .then(interactionModifier),
        shape = RoundedCornerShape(0.dp),
        color = railBase.copy(alpha = (opacity * 0.75f).coerceIn(0.22f, 0.82f)),
        contentColor = railInk,
    ) {
        Box(Modifier.fillMaxSize()) {
            // Subtle 1dp inner hairline border separating rail from video/drawer.
            Box(
                Modifier
                    .align(if (left) Alignment.CenterEnd else Alignment.CenterStart)
                    .width(1.dp)
                    .fillMaxHeight()
                    .background(tabletHairline),
            )
            Column(
                Modifier.fillMaxSize().padding(top = safeTop),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(
                    Modifier
                        .fillMaxWidth()
                        .height(36.dp)
                        .clickable(role = Role.Button) {
                            if (paneOpen) onDismiss()
                            expanded = false
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        if (left) Icons.Outlined.ChevronLeft else Icons.Outlined.ChevronRight,
                        stringResource(
                            R.string.tablet_collapse_rail,
                            stringResource(if (left) R.string.tablet_tools else R.string.tablet_actions),
                        ),
                        Modifier.size(18.dp),
                        tint = railInk.copy(alpha = 0.72f),
                    )
                }
                HorizontalDivider(thickness = 0.75.dp, color = tabletHairline)
                BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
                    val minCellHeight = 72.dp
                    val totalMin = minCellHeight * tools.size
                    val useEqualWeight = tools.isNotEmpty() && maxHeight >= totalMin
                    Column(
                        if (useEqualWeight) {
                            Modifier.fillMaxSize()
                        } else {
                            Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
                        },
                    ) {
                        tools.forEachIndexed { index, tool ->
                            val tint = if (tool.active) railAccent else railInk
                            val cellMod = if (useEqualWeight) {
                                Modifier.fillMaxWidth().weight(1f)
                            } else {
                                Modifier.fillMaxWidth().height(minCellHeight)
                            }
                            Column(
                                modifier = cellMod
                                    .background(if (tool.active) railAccent.copy(alpha = 0.12f) else Color.Transparent)
                                    .semantics { selected = tool.active }
                                    .clickable(role = Role.Button, onClick = tool.invoke)
                                    .padding(horizontal = 3.dp, vertical = 8.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterVertically),
                            ) {
                                Icon(tool.icon, null, Modifier.size(23.dp), tint = tint)
                                Text(
                                    stringResource(tool.label),
                                    color = tint,
                                    fontSize = 11.5.sp,
                                    lineHeight = 14.sp,
                                    textAlign = TextAlign.Center,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            if (index < tools.lastIndex) {
                                HorizontalDivider(thickness = 0.75.dp, color = tabletHairline)
                            }
                        }
                    }
                }
            }
        }
    }
}
