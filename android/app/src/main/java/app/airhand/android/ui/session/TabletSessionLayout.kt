package app.airhand.android.ui.session

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.slideInHorizontally
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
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

@Composable
internal fun TabletMenuRow(icon: ImageVector, label: Int, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick)
        .padding(horizontal = 20.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        Icon(icon, null, Modifier.size(21.dp), tint = MaterialTheme.colorScheme.primary)
        Text(stringResource(label), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
        Icon(Icons.Outlined.ChevronRight, null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

private val railWidth = 72.dp
private val railInk = Color(0xFFF1F6FA)
private val railAccent = Color(0xFF62E9D4)

/** Keep the video surface and its touch coordinates fixed. Only an open detail pane
 * intercepts taps outside the two rails, so dismissing it cannot click the host. */
@Composable
internal fun TabletSessionLayout(
    left: List<TabletTool>,
    right: List<TabletTool>,
    menuOpen: Boolean,
    menuOnLeft: Boolean,
    title: Int,
    onBack: (() -> Unit)?,
    autoHide: Boolean,
    opacity: Float,
    bottomInset: Dp,
    onDismiss: () -> Unit,
    content: @Composable () -> Unit,
) {
    Box(Modifier.fillMaxSize()) {
        if (menuOpen) {
            Box(Modifier.matchParentSize().background(Color.Black.copy(alpha = 0.17f * opacity))
                .clickable(remember { MutableInteractionSource() }, indication = null, onClick = onDismiss))
        }
        val safeBottom = WindowInsets.safeDrawing.asPaddingValues().calculateBottomPadding()
        BoxWithConstraints(
            Modifier.fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top))
                .padding(top = 8.dp, bottom = maxOf(safeBottom, bottomInset) + 8.dp),
        ) {
            val paneWidth = minOf(368.dp, maxWidth * 0.46f)
            // The two rails have independent saved positions, timers and collapse controls.
            TabletRail(left, true, menuOpen && menuOnLeft, autoHide, opacity, onDismiss)
            TabletRail(right, false, menuOpen && !menuOnLeft, autoHide, opacity, onDismiss)
            if (menuOpen) {
                val visible = remember(menuOnLeft) { androidx.compose.animation.core.MutableTransitionState(false).apply { targetState = true } }
                AnimatedVisibility(
                    visibleState = visible,
                    modifier = Modifier.align(if (menuOnLeft) Alignment.CenterStart else Alignment.CenterEnd)
                        .padding(start = if (menuOnLeft) railWidth + 8.dp else 0.dp,
                            end = if (menuOnLeft) 0.dp else railWidth + 8.dp),
                    enter = fadeIn(tween(140)) + slideInHorizontally(tween(180)) { if (menuOnLeft) -it / 4 else it / 4 },
                ) {
                    Surface(
                        modifier = Modifier.width(paneWidth).fillMaxHeight(),
                        shape = RoundedCornerShape(22.dp),
                        color = MaterialTheme.colorScheme.surfaceContainer.copy(alpha = 0.73f + opacity * 0.25f),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f)),
                        shadowElevation = 8.dp,
                    ) {
                        Column {
                            Row(Modifier.fillMaxWidth().padding(start = if (onBack == null) 18.dp else 4.dp, end = 4.dp),
                                verticalAlignment = Alignment.CenterVertically) {
                                if (onBack != null) IconButton(onClick = onBack) {
                                    Icon(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.back))
                                }
                                Text(stringResource(title), Modifier.weight(1f),
                                    style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                                IconButton(onClick = onDismiss) { Icon(Icons.Outlined.Close, stringResource(R.string.close)) }
                            }
                            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
                            Box(Modifier.weight(1f).fillMaxWidth().padding(top = 8.dp)) { content() }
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
    onDismiss: () -> Unit,
) {
    var expanded by rememberSaveable { mutableStateOf(true) }
    var position by rememberSaveable { mutableFloatStateOf(0.5f) }
    var interacting by remember { mutableStateOf(false) }
    var lastTouch by remember { mutableLongStateOf(0L) }
    val open = expanded || paneOpen
    LaunchedEffect(expanded, autoHide, interacting, lastTouch, paneOpen) {
        if (expanded && autoHide && !interacting && !paneOpen) {
            delay(3500L)
            expanded = false
        }
    }
    val shape = if (left) RoundedCornerShape(topEnd = 18.dp, bottomEnd = 18.dp)
        else RoundedCornerShape(topStart = 18.dp, bottomStart = 18.dp)
    val alignment = if (left) Alignment.TopStart else Alignment.TopEnd
    val travel = (maxHeight - 68.dp).coerceAtLeast(0.dp)
    val travelPx = with(LocalDensity.current) { travel.toPx() }
    val handle = if (open) Modifier.fillMaxWidth().height(48.dp) else Modifier.size(28.dp, 68.dp)
        .pointerInput(travelPx) {
            detectVerticalDragGestures { change, delta ->
                change.consume()
                if (travelPx > 0f) position = (position + delta / travelPx).coerceIn(0f, 1f)
            }
        }
    // Move only the incoming surface. The previous hit area disappears immediately.
    val entrance = remember(open) { Animatable(0f) }
    LaunchedEffect(entrance) { entrance.animateTo(1f, tween(if (open) 180 else 130)) }
    Surface(
        modifier = Modifier.align(alignment).offset {
            val distance = if (open) railWidth else 28.dp
            androidx.compose.ui.unit.IntOffset((distance * (1f - entrance.value)).roundToPx() * if (left) -1 else 1, 0)
        }.then(
            if (open) Modifier.width(railWidth).fillMaxHeight() else Modifier.offset(y = travel * position),
        ).pointerInput(Unit) {
            try {
                awaitPointerEventScope {
                    while (true) {
                        val event = awaitPointerEvent(PointerEventPass.Initial)
                        interacting = event.changes.any { it.pressed }
                        if (!interacting) lastTouch = event.changes.first().uptimeMillis
                    }
                }
            } finally { interacting = false }
        },
        shape = shape,
        color = Color(0xFF17232D).copy(alpha = if (open) 0.55f + opacity * 0.40f else 0.20f + opacity * 0.46f),
        border = BorderStroke(0.75.dp, Color.White.copy(alpha = 0.16f)),
        contentColor = railInk,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Box(handle.clickable(role = Role.Button) {
                if (paneOpen) onDismiss()
                expanded = !open
            }, contentAlignment = Alignment.Center) {
                Icon(
                    if (left == open) Icons.Outlined.ChevronLeft else Icons.Outlined.ChevronRight,
                    stringResource(if (open) R.string.tablet_collapse_rail else R.string.tablet_expand_rail,
                        stringResource(if (left) R.string.tablet_tools else R.string.tablet_actions)),
                    tint = if (open) railInk else railAccent,
                )
            }
            if (open) {
                HorizontalDivider(Modifier.padding(horizontal = 14.dp), color = railInk.copy(alpha = 0.14f))
                BoxWithConstraints(Modifier.weight(1f).padding(horizontal = 4.dp)) {
                    val height = maxHeight
                    Column(Modifier.verticalScroll(rememberScrollState()).heightIn(min = height),
                        verticalArrangement = Arrangement.SpaceEvenly) {
                        tools.forEach { tool ->
                            val tint = if (tool.active) railAccent else railInk
                            Column(
                                Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp))
                                    .background(if (tool.active) railAccent.copy(alpha = 0.13f) else Color.Transparent)
                                    .semantics { selected = tool.active }
                                    .clickable(role = Role.Button, onClick = tool.invoke)
                                    .padding(vertical = 10.dp, horizontal = 2.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                Icon(tool.icon, null, Modifier.size(23.dp), tint = tint)
                                Text(stringResource(tool.label), color = tint, fontSize = 12.sp, lineHeight = 15.sp,
                                    textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }
        }
    }
}
