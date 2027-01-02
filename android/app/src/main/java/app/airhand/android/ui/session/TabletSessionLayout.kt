package app.airhand.android.ui.session

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.slideInHorizontally
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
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
import androidx.compose.ui.draw.alpha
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
import kotlin.math.roundToInt

internal data class TabletTool(
    val icon: ImageVector,
    val label: Int,
    val active: Boolean = false,
    val invoke: () -> Unit,
)

// Dimensions and unified dark frosted palette for rails, drawer, and all submenus.
private val railWidth = 64.dp
private val floatingOrbSize = 44.dp
private val overlayBase = Color(0xFF14161B)
private val railInk = Color(0xFFF2F5F8)
internal val railAccent = Color(0xFF00DFC4)
internal val tabletCardColor = Color.White.copy(alpha = 0.06f)
internal val tabletCardBorder = Color.White.copy(alpha = 0.09f)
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
    background = Color(0xFF14161B),
    onBackground = Color(0xFFF2F5F8),
    surface = Color(0xFF14161B),
    onSurface = Color(0xFFF2F5F8),
    surfaceVariant = Color(0xFF282B33),
    onSurfaceVariant = Color(0xFFB0B7C3),
    surfaceContainer = Color(0xFF1E2027),
    surfaceContainerHigh = Color(0xFF282B33),
    surfaceContainerHighest = Color(0xFF323640),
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
    brandIcon: @Composable () -> Unit,
    onDismiss: () -> Unit,
    content: @Composable () -> Unit,
) {
    var railsExpanded by rememberSaveable { mutableStateOf(true) }
    var orbOnLeft by rememberSaveable { mutableStateOf(false) }
    var orbYFraction by rememberSaveable { mutableFloatStateOf(0.18f) }
    var orbDocked by rememberSaveable { mutableStateOf(false) }
    var orbWakeTick by remember { mutableIntStateOf(0) }
    var orbDragging by remember { mutableStateOf(false) }
    var interacting by remember { mutableStateOf(false) }
    var lastTouch by remember { mutableLongStateOf(0L) }
    val open = railsExpanded || menuOpen

    LaunchedEffect(railsExpanded, autoHide, interacting, lastTouch, menuOpen) {
        if (railsExpanded && autoHide && !interacting && !menuOpen) {
            delay(3500L)
            railsExpanded = false
        }
    }

    LaunchedEffect(open, orbDragging, orbWakeTick) {
        if (open || orbDragging) {
            orbDocked = false
        } else {
            orbDocked = false
            delay(2200L)
            orbDocked = true
        }
    }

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

    val panelAlpha = opacity.coerceIn(0.20f, 0.96f)
    val orbIdleColor = overlayBase.copy(alpha = (panelAlpha + 0.08f).coerceIn(0.32f, 0.88f))
    val orbDragColor = overlayBase.copy(alpha = 0.88f)

    val collapseBoth = {
        if (menuOpen) onDismiss()
        railsExpanded = false
    }

    Box(Modifier.fillMaxSize()) {
        if (menuOpen) {
            Box(
                Modifier
                    .matchParentSize()
                    .background(Color.Black.copy(alpha = 0.05f * panelAlpha))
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
            val density = LocalDensity.current
            val compactWidth = maxWidth < 600.dp
            val compactHeight = maxHeight < 480.dp
            val compactRail = compactWidth || compactHeight
            val currentRailWidth = if (compactWidth) 56.dp else railWidth
            val hideOppositeRail = maxWidth < 520.dp && menuOpen
            val paneWidth = if (hideOppositeRail) {
                (maxWidth - currentRailWidth - 8.dp).coerceIn(220.dp, 310.dp)
            } else {
                minOf(340.dp, (maxWidth - currentRailWidth * 2 - 8.dp).coerceAtLeast(240.dp))
            }

            if (!open) {
                val edgePad = 8.dp
                val containerWidthPx = with(density) { maxWidth.toPx() }
                val orbPx = with(density) { floatingOrbSize.toPx() }
                val edgePadPx = with(density) { edgePad.toPx() }
                val maxYPx = (with(density) { (maxHeight - safeTop).toPx() } - orbPx - edgePadPx * 2f).coerceAtLeast(0f)
                val tuckPx = orbPx * 0.44f
                var dragX by remember { mutableFloatStateOf(0f) }
                var dragY by remember { mutableFloatStateOf(0f) }

                val awakeX = if (orbOnLeft) edgePadPx else (containerWidthPx - orbPx - edgePadPx).coerceAtLeast(0f)
                val targetX = if (orbDocked) {
                    if (orbOnLeft) -tuckPx else (containerWidthPx - orbPx + tuckPx)
                } else {
                    awakeX
                }
                val targetY = maxYPx * orbYFraction
                val animX by animateFloatAsState(
                    targetValue = targetX,
                    animationSpec = if (orbDragging) tween(0) else spring(
                        dampingRatio = Spring.DampingRatioNoBouncy,
                        stiffness = Spring.StiffnessMediumLow,
                    ),
                    label = "orbX",
                )
                val animY by animateFloatAsState(
                    targetValue = targetY,
                    animationSpec = if (orbDragging) tween(0) else spring(
                        dampingRatio = Spring.DampingRatioNoBouncy,
                        stiffness = Spring.StiffnessMediumLow,
                    ),
                    label = "orbY",
                )
                val orbAlpha by animateFloatAsState(
                    targetValue = when {
                        orbDragging -> 0.95f
                        orbDocked -> 0.36f
                        else -> (panelAlpha + 0.14f).coerceIn(0.42f, 0.88f)
                    },
                    animationSpec = tween(260),
                    label = "orbAlpha",
                )
                val renderX = if (orbDragging) dragX else animX
                val renderY = if (orbDragging) dragY else animY

                // Single draggable Yunshu Logo floating orb that auto-docks translucently and opens both rails together.
                Surface(
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(top = safeTop + edgePad)
                        .offset { IntOffset(renderX.roundToInt(), renderY.roundToInt()) }
                        .size(floatingOrbSize)
                        .alpha(orbAlpha)
                        .pointerInput(containerWidthPx, maxYPx, orbOnLeft, orbYFraction) {
                            detectDragGestures(
                                onDragStart = {
                                    orbDragging = true
                                    orbDocked = false
                                    dragX = if (orbOnLeft) edgePadPx else (containerWidthPx - orbPx - edgePadPx).coerceAtLeast(0f)
                                    dragY = maxYPx * orbYFraction
                                },
                                onDrag = { change, dragAmount ->
                                    change.consume()
                                    dragX = (dragX + dragAmount.x).coerceIn(0f, (containerWidthPx - orbPx).coerceAtLeast(0f))
                                    dragY = (dragY + dragAmount.y).coerceIn(0f, maxYPx)
                                },
                                onDragEnd = {
                                    orbOnLeft = (dragX + orbPx / 2f) < containerWidthPx / 2f
                                    orbYFraction = if (maxYPx > 0f) (dragY / maxYPx).coerceIn(0f, 1f) else 0.18f
                                    orbDragging = false
                                    orbWakeTick++
                                },
                                onDragCancel = {
                                    orbDragging = false
                                    orbWakeTick++
                                },
                            )
                        }
                        .then(interactionModifier),
                    shape = CircleShape,
                    color = if (orbDragging) orbDragColor else orbIdleColor,
                    border = BorderStroke(1.dp, Color.White.copy(alpha = if (orbDocked) 0.18f else 0.28f)),
                    shadowElevation = if (orbDocked) 1.dp else 6.dp,
                    contentColor = railInk,
                ) {
                    Box(
                        Modifier
                            .fillMaxSize()
                            .clickable(role = Role.Button) {
                                orbDocked = false
                                railsExpanded = true
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        brandIcon()
                    }
                }
            } else {
                if (!hideOppositeRail || menuOnLeft) {
                    TabletRail(left, true, currentRailWidth, compactRail, panelAlpha, safeTop, interactionModifier, collapseBoth)
                }
                if (!hideOppositeRail || !menuOnLeft) {
                    TabletRail(right, false, currentRailWidth, compactRail, panelAlpha, safeTop, interactionModifier, collapseBoth)
                }
            }

            if (menuOpen) {
                val visible = remember(menuOnLeft) { MutableTransitionState(false).apply { targetState = true } }
                AnimatedVisibility(
                    visibleState = visible,
                    modifier = Modifier
                        .align(if (menuOnLeft) Alignment.CenterStart else Alignment.CenterEnd)
                        .padding(
                            start = if (menuOnLeft) currentRailWidth else 0.dp,
                            end = if (menuOnLeft) 0.dp else currentRailWidth,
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
                        color = overlayBase.copy(alpha = panelAlpha),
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
    currentRailWidth: Dp,
    compact: Boolean,
    panelAlpha: Float,
    safeTop: Dp,
    interactionModifier: Modifier,
    onCollapseBoth: () -> Unit,
) {
    val alignment = if (left) Alignment.TopStart else Alignment.TopEnd
    val entrance = remember { Animatable(0f) }
    LaunchedEffect(entrance) { entrance.animateTo(1f, tween(180)) }

    // Flush full-height edge bar sharing exact dark frosted base and alpha with drawer and submenus.
    Surface(
        modifier = Modifier
            .align(alignment)
            .offset {
                val xShift = (currentRailWidth * (1f - entrance.value)).roundToPx() * if (left) -1 else 1
                IntOffset(xShift, 0)
            }
            .width(currentRailWidth)
            .fillMaxHeight()
            .then(interactionModifier),
        shape = RoundedCornerShape(0.dp),
        color = overlayBase.copy(alpha = panelAlpha),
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
                        .height(if (compact) 30.dp else 36.dp)
                        .clickable(role = Role.Button, onClick = onCollapseBoth),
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
                    val minCellHeight = if (compact) 54.dp else 72.dp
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
                                    .padding(horizontal = 3.dp, vertical = if (compact) 5.dp else 8.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(if (compact) 3.dp else 5.dp, Alignment.CenterVertically),
                            ) {
                                Icon(tool.icon, null, Modifier.size(if (compact) 20.dp else 23.dp), tint = tint)
                                Text(
                                    stringResource(tool.label),
                                    color = tint,
                                    fontSize = if (compact) 10.5.sp else 11.5.sp,
                                    lineHeight = if (compact) 12.sp else 14.sp,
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
