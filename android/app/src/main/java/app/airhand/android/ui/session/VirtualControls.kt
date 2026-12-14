package app.airhand.android.ui.session

import androidx.compose.foundation.background
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.airhand.android.R
import app.airhand.android.controller.Input
import app.airhand.android.controller.RemoteSession
import app.airhand.android.core.OsKind
import app.airhand.android.core.SystemAction
import app.airhand.android.data.Settings
import kotlin.math.hypot
import kotlin.math.roundToInt

internal enum class VirtualPanel { KEYBOARD, MOUSE }

@Composable
internal fun VirtualControls(
    session: RemoteSession,
    os: OsKind,
    change: (VirtualPanel?) -> Unit,
    onIme: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val height = LocalConfiguration.current.screenHeightDp
    val compact = height < 520
    val keyHeight = ((height * 0.63f - 96f) / 6f).coerceIn(23f, 44f).dp
    val bar = if (compact) 28.dp else 38.dp
    Surface(
        modifier.fillMaxWidth(), shape = RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp),
        tonalElevation = 4.dp, shadowElevation = 8.dp,
    ) {
        Column(
            Modifier.navigationBarsPadding().padding(horizontal = 6.dp, vertical = 5.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            KeyRow {
                PadKey(stringResource(R.string.vi_keyboard), bar, active = true, ratio = 1.4f) { change(VirtualPanel.KEYBOARD) }
                PadKey(stringResource(R.string.vi_mouse), bar, ratio = 1.4f) { change(VirtualPanel.MOUSE) }
                PadKey(stringResource(R.string.vi_ime), bar, ratio = 1.3f, onTap = onIme)
                PadKey("×", bar, ratio = .65f, description = stringResource(R.string.close)) { change(null) }
            }
            KeyboardKeys(session, os, keyHeight, bar)
        }
    }
}

@Composable
private fun KeyRow(content: @Composable RowScope.() -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(3.dp),
        verticalAlignment = Alignment.CenterVertically, content = content)
}

@Composable
private fun RowScope.PadKey(
    label: String,
    height: Dp,
    ratio: Float = 1f,
    active: Boolean = false,
    description: String = label,
    onTap: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Box(
        Modifier.weight(ratio).height(height).clip(RoundedCornerShape(8.dp))
            .background(if (active) colors.primary else colors.surfaceContainerHighest)
            .semantics {
                contentDescription = description
                selected = active
            }
            .clickable(role = Role.Button, onClick = onTap),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            label, maxLines = 1, softWrap = false,
            color = if (active) colors.onPrimary else colors.onSurface,
            fontWeight = FontWeight.Medium,
            fontSize = when {
                label.length == 1 -> 16.sp
                label.length >= 5 -> 11.sp
                else -> 12.sp
            },
        )
    }
}

@Composable
private fun KeyboardKeys(session: RemoteSession, os: OsKind, height: Dp, bar: Dp) {
    var page by remember(session) { mutableIntStateOf(0) }
    var mods by remember(session) { mutableStateOf(VirtualModifiers()) }
    val mobile = os == OsKind.ANDROID || os == OsKind.IOS
    val actions = session.hello.value?.actions.orEmpty()
    val nativeShot = SystemAction.SCREENSHOT in actions
    val tabs = listOf(R.string.vi_main, R.string.vi_symbols, R.string.vi_fn, R.string.vi_num, R.string.vi_combos)
    KeyRow {
        tabs.forEachIndexed { i, label ->
            PadKey(stringResource(label), bar, active = page == i, ratio = if (i == 4 || i == 2) 1.55f else 1f) {
                if (i == 4) mods = VirtualModifiers()
                page = i
            }
        }
        if (!mobile || nativeShot) {
            PadKey(stringResource(R.string.vi_shot), bar) {
                mods = VirtualModifiers()
                if (nativeShot) session.system(SystemAction.SCREENSHOT)
                else session.input(Input.chord(combos(os).first().codes))
            }
        }
    }
    if (page == 4) {
        Column(Modifier.heightIn(max = (height + 4.dp) * 6).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (mobile) {
                actions.toList().chunked(2).forEach { pair ->
                    KeyRow { pair.forEach { action -> PadKey(actionLabel(action), height) { session.system(action) } } }
                }
            } else {
                combos(os).chunked(2).forEach { pair ->
                    KeyRow {
                        pair.forEach { combo ->
                            PadKey(stringResource(combo.label), height) { session.input(Input.chord(combo.codes)) }
                        }
                    }
                }
            }
        }
        return
    }
    val shift = mods.selected.any { it.startsWith("Shift") }
    val renderKey: @Composable RowScope.(String) -> Unit = { code ->
        val modifier = code in VirtualKeys.modifiers || code in listOf("ShiftRight", "ControlRight", "AltRight", "MetaRight")
        val label = VirtualKeys.label(code, shift, os == OsKind.MAC) + if (code in mods.locked) " •" else ""
        val ratio = when (code) {
            "Space" -> 2.3f
            "ShiftLeft", "Backspace", "CapsLock" -> 1.4f
            else -> 1f
        }
        PadKey(label, height, ratio, code in mods.selected, code) {
            if (modifier) mods = mods.toggle(code)
            else {
                session.input(Input.chord(mods.selected + code))
                mods = mods.afterStroke()
            }
        }
    }
    KeyRow {
        VirtualKeys.modifiers.forEach { renderKey(it) }
        if (mods.selected.isEmpty()) {
            Text(stringResource(R.string.vi_mod_hint), Modifier.weight(2.6f), fontSize = 10.sp, lineHeight = 11.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2)
        } else {
            PadKey(stringResource(R.string.vi_send), height) {
                session.input(Input.chord(mods.selected))
                mods = VirtualModifiers()
            }
            PadKey(stringResource(R.string.vi_clear), height) { mods = VirtualModifiers() }
        }
    }
    VirtualKeys.rows[page].forEach { row ->
        KeyRow { row.forEach { renderKey(it) } }
    }
}

/** The remote image remains the trackpad while this mouse-shaped controller floats above it. */
@Composable
internal fun FloatingVirtualMouse(
    session: RemoteSession,
    speed: Int,
    onSpeed: (Int) -> Unit,
    change: (VirtualPanel?) -> Unit,
    modifier: Modifier = Modifier,
) {
    val density = LocalDensity.current
    var containerSize by remember { mutableStateOf(IntSize.Zero) }
    var widgetSize by remember { mutableStateOf(IntSize.Zero) }
    var position by remember(session) { mutableStateOf<IntOffset?>(null) }
    var dragging by remember(session) { mutableStateOf(false) }
    var optionsOpen by remember(session) { mutableStateOf(false) }
    val draggingOnDispose by rememberUpdatedState(dragging)
    val containerHeight = with(density) { containerSize.height.toDp() }
    val compact = containerHeight < 430.dp
    val bodyHeight = (containerHeight * 0.42f - 16.dp).coerceIn(112.dp, 166.dp)
    val availableWidth = (with(density) { containerSize.width.toDp() } - 16.dp).coerceAtLeast(0.dp)
    val widgetWidth = minOf(148.dp, bodyHeight * 0.86f, availableWidth)

    DisposableEffect(session) {
        onDispose { if (draggingOnDispose) session.mouseButton("left", false) }
    }

    BoxWithConstraints(modifier.fillMaxSize().onSizeChanged { containerSize = it }) {
        val bounds = IntSize(constraints.maxWidth, constraints.maxHeight)
        val margin = with(density) { 8.dp.roundToPx() }
        val estimatedWidth = with(density) { widgetWidth.roundToPx() }
        val expandedControlsHeight = if (optionsOpen) 116.dp else 0.dp
        val estimatedHeight = with(density) { (bodyHeight + 30.dp + expandedControlsHeight).roundToPx() }
        val defaultPosition = IntOffset(
            x = (bounds.width - estimatedWidth - margin).coerceAtLeast(margin),
            y = with(density) { 84.dp.roundToPx() }
                .coerceAtMost((bounds.height - estimatedHeight - margin).coerceAtLeast(margin)),
        )
        val currentPosition = clampMousePosition(position ?: defaultPosition, bounds, widgetSize)
        val dragDescription = stringResource(R.string.vi_mouse_drag_handle)
        fun moveWidget(dx: Float, dy: Float) {
            val current = clampMousePosition(position ?: defaultPosition, bounds, widgetSize)
            position = clampMousePosition(
                IntOffset((current.x + dx).roundToInt(), (current.y + dy).roundToInt()),
                bounds,
                widgetSize,
            )
        }

        Surface(
            modifier = Modifier
                .offset { currentPosition }
                .width(widgetWidth)
                .onSizeChanged { widgetSize = it },
            shape = RoundedCornerShape(16.dp),
            color = MaterialTheme.colorScheme.surface.copy(alpha = 0f),
            tonalElevation = 0.dp,
            shadowElevation = 0.dp,
        ) {
            Column(
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                KeyRow {
                    Box(
                        Modifier.weight(1f).height(26.dp)
                            .semantics {
                                role = Role.Button
                                contentDescription = dragDescription
                            }
                            .pointerInput(bounds, widgetSize) {
                                detectDragGestures { changeEvent, amount ->
                                    changeEvent.consume()
                                    moveWidget(amount.x, amount.y)
                                }
                            },
                            contentAlignment = Alignment.CenterStart,
                    ) {
                        Text("⠿", maxLines = 1,
                            color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 18.sp)
                    }
                    PadKey("⚙", 26.dp, ratio = .7f,
                        active = optionsOpen,
                        description = stringResource(R.string.vi_options)) {
                        optionsOpen = !optionsOpen
                    }
                    PadKey("×", 26.dp, ratio = .7f, description = stringResource(R.string.vi_mouse_close)) {
                        change(null)
                    }
                }
                MouseBody(session, dragging, bodyHeight, speed, ::moveWidget)
                if (optionsOpen) {
                    KeyRow {
                        PadKey(
                            stringResource(if (dragging) R.string.vi_release else R.string.vi_drag),
                            if (compact) 28.dp else 32.dp,
                            active = dragging,
                            ratio = 1.3f,
                        ) {
                            dragging = !dragging
                            session.mouseButton("left", dragging)
                        }
                        PadKey(stringResource(R.string.vi_back), if (compact) 28.dp else 32.dp) {
                            session.input(listOf(Input.button("back", true), Input.button("back", false)))
                        }
                        PadKey(stringResource(R.string.vi_forward), if (compact) 28.dp else 32.dp) {
                            session.input(listOf(Input.button("forward", true), Input.button("forward", false)))
                        }
                    }
                    KeyRow {
                        PadKey("−", if (compact) 27.dp else 30.dp, description = stringResource(R.string.vi_slower)) {
                            onSpeed((speed - Settings.TRACKPAD_SENS_STEP).coerceAtLeast(Settings.TRACKPAD_SENS_MIN))
                        }
                        PadKey("$speed%", if (compact) 27.dp else 30.dp, ratio = 1.25f,
                            description = stringResource(R.string.vi_reset_speed)) { onSpeed(100) }
                        PadKey("+", if (compact) 27.dp else 30.dp, description = stringResource(R.string.vi_faster)) {
                            onSpeed((speed + Settings.TRACKPAD_SENS_STEP).coerceAtMost(Settings.TRACKPAD_SENS_MAX))
                        }
                    }
                }
            }
        }
    }
}

internal fun clampMousePosition(position: IntOffset, container: IntSize, widget: IntSize): IntOffset =
    IntOffset(
        position.x.coerceIn(0, (container.width - widget.width).coerceAtLeast(0)),
        position.y.coerceIn(0, (container.height - widget.height).coerceAtLeast(0)),
    )

@Composable
private fun MouseBody(
    session: RemoteSession,
    dragging: Boolean,
    height: Dp,
    speed: Int,
    moveWidget: (Float, Float) -> Unit,
) {
    val bodyColor = Color(0xFFE7EFFC)
    val buttonColor = Color(0xFFF8FAFF)
    val pressedColor = Color(0xFF90B8F6)
    val outlineColor = Color(0xFF8797AB)
    val labelColor = Color(0xFF40536D)
    val shape = RoundedCornerShape(topStart = 70.dp, topEnd = 70.dp, bottomStart = 25.dp, bottomEnd = 25.dp)
    val trackpadDescription = stringResource(R.string.vi_trackpad)
    val localDensity = LocalDensity.current
    val density = localDensity.density
    val contactRadius = with(localDensity) { 10.dp.roundToPx() }
    val moveShell by rememberUpdatedState(moveWidget)
    val dragLocked by rememberUpdatedState(dragging)
    var padCoordinates by remember { mutableStateOf<LayoutCoordinates?>(null) }
    val trackpad = remember(session, speed, density) {
        VirtualMouseTrackpad(
            sensitivityPercent = speed,
            wheelPerPixel = Gestures.WHEEL_PER_DP / density.coerceAtLeast(1f),
            onMove = session::mouseDelta,
            onTravel = { dx, dy -> moveShell(dx, dy) },
            onWheel = session::wheel,
            onClick = { button ->
                if (!dragLocked) session.input(listOf(Input.button(button, true), Input.button(button, false)))
            },
        )
    }
    var contactPosition by remember(trackpad) { mutableStateOf<IntOffset?>(null) }
    Box(
        Modifier.fillMaxWidth().height(height).clip(shape)
            .background(bodyColor)
            .border(1.dp, outlineColor, shape),
    ) {
        Row(
            Modifier.align(Alignment.TopCenter).fillMaxWidth().height(height * .51f),
        ) {
            MousePressArea(
                session, "left", R.string.vi_left, locked = dragging,
                normalColor = bodyColor, pressedColor = pressedColor,
                modifier = Modifier.weight(1f),
            )
            Box(Modifier.fillMaxHeight().width(1.dp).background(outlineColor))
            MousePressArea(
                session, "right", R.string.vi_right,
                normalColor = bodyColor, pressedColor = pressedColor,
                modifier = Modifier.weight(1f),
            )
        }
        Box(
            Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .height(height * .49f)
                .background(if (contactPosition != null) pressedColor else Color.Transparent)
                .onGloballyPositioned { padCoordinates = it }
                .semantics {
                    role = Role.Button
                    contentDescription = trackpadDescription
                    onClick {
                        trackpad.click("left")
                        true
                    }
                }
                .pointerInput(trackpad) {
                    awaitEachGesture {
                        val first = awaitFirstDown(requireUnconsumed = false)
                        // The widget moves during a gesture. Track the finger in root coordinates
                        // so its own movement never subtracts from the next pointer delta.
                        val coordinates = padCoordinates ?: return@awaitEachGesture
                        val start = coordinates.localToRoot(first.position)
                        contactPosition = IntOffset(first.position.x.roundToInt(), first.position.y.roundToInt())
                        trackpad.down(first.id.value, start.x, start.y, first.uptimeMillis)
                        first.consume()
                        try {
                            while (trackpad.activePointerCount > 0) {
                                val event = awaitPointerEvent()
                                if (!coordinates.isAttached) break
                                event.changes
                                    .filter { !it.previousPressed && it.pressed }
                                    .forEach { change ->
                                        val point = coordinates.localToRoot(change.position)
                                        trackpad.down(
                                            change.id.value,
                                            point.x,
                                            point.y,
                                            change.uptimeMillis,
                                        )
                                    }
                                trackpad.move(event.changes.map { change ->
                                    val point = coordinates.localToRoot(change.position)
                                    TrackpadPointer(change.id.value, point.x, point.y)
                                })
                                event.changes
                                    .filter { it.previousPressed && !it.pressed }
                                    .forEach { change -> trackpad.up(change.id.value, change.uptimeMillis) }
                                val activeContacts = event.changes.filter { it.pressed }
                                contactPosition = if (activeContacts.isEmpty()) null else IntOffset(
                                    activeContacts.map { it.position.x }.average().roundToInt(),
                                    activeContacts.map { it.position.y }.average().roundToInt(),
                                )
                                event.changes.forEach { change ->
                                    if (change.pressed || change.previousPressed) change.consume()
                                }
                            }
                        } finally {
                            contactPosition = null
                            trackpad.cancel()
                        }
                    }
                },
        ) {
            contactPosition?.let { point ->
                Box(
                    Modifier.offset { IntOffset(point.x - contactRadius, point.y - contactRadius) }
                        .size(20.dp)
                        .clip(RoundedCornerShape(50))
                        .background(Color(0xFF5792E8).copy(alpha = .28f))
                        .border(1.5.dp, Color.White, RoundedCornerShape(50)),
                )
            }
        }
        Box(
            Modifier.align(Alignment.TopCenter).offset(y = height * .51f)
                .fillMaxWidth().height(1.dp).background(outlineColor),
        )
        Column(
            Modifier.align(Alignment.TopCenter).padding(top = 7.dp)
                .width(36.dp).height(height * .39f).clip(RoundedCornerShape(12.dp))
                .background(buttonColor).border(1.dp, outlineColor, RoundedCornerShape(12.dp)),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            MouseAction("⌃", R.string.vi_scroll_up_short, Modifier.fillMaxWidth().weight(1f), labelColor) {
                session.wheel(0, 120)
            }
            MouseAction("⌄", R.string.vi_scroll_down_short, Modifier.fillMaxWidth().weight(1f), labelColor) {
                session.wheel(0, -120)
            }
        }
        MouseAction(
            "＝", R.string.vi_middle,
            Modifier.align(Alignment.TopCenter).offset(y = height * .43f)
                .width(38.dp).height(34.dp).clip(RoundedCornerShape(9.dp))
                .background(buttonColor).border(1.dp, outlineColor, RoundedCornerShape(9.dp)),
            labelColor,
        ) {
            session.input(listOf(Input.button("middle", true), Input.button("middle", false)))
        }
    }
}

@Composable
private fun MousePressArea(
    session: RemoteSession,
    button: String,
    label: Int,
    locked: Boolean = false,
    normalColor: Color,
    pressedColor: Color,
    modifier: Modifier = Modifier,
) {
    var pressed by remember(session, button) { mutableStateOf(false) }
    val pressedOnDispose by rememberUpdatedState(pressed)
    val accessibleLabel = stringResource(label)
    DisposableEffect(session, button) {
        onDispose { if (pressedOnDispose) session.mouseButton(button, false) }
    }
    Box(
        modifier.fillMaxHeight()
            .background(if (locked || pressed) pressedColor else normalColor)
            .semantics {
                role = Role.Button
                contentDescription = accessibleLabel
                selected = locked || pressed
                onClick {
                    if (!locked) {
                        session.input(listOf(Input.button(button, true), Input.button(button, false)))
                        true
                    } else false
                }
            }
            .pointerInput(session, button, locked) {
                detectTapGestures(onPress = {
                    if (!locked) {
                        pressed = true
                        session.mouseButton(button, true)
                        try {
                            tryAwaitRelease()
                        } finally {
                            pressed = false
                            session.mouseButton(button, false)
                        }
                    }
                })
            },
        contentAlignment = Alignment.Center,
    ) { }
}

@Composable
private fun MouseAction(
    label: String,
    description: Int,
    modifier: Modifier = Modifier,
    textColor: Color = MaterialTheme.colorScheme.onSurface,
    onClick: () -> Unit,
) {
    val accessibleLabel = stringResource(description)
    Box(
        modifier.clip(RoundedCornerShape(7.dp)).clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = accessibleLabel },
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = textColor, fontSize = 14.sp)
    }
}

internal data class TrackpadPointer(val id: Long, val x: Float, val y: Float)

/** Converts one-finger movement and two-finger scrolling from the mouse-shaped touchpad. */
internal class VirtualMouseTrackpad(
    sensitivityPercent: Int,
    private val wheelPerPixel: Float,
    private val onMove: (Int, Int) -> Unit,
    private val onWheel: (Int, Int) -> Unit,
    private val onClick: (String) -> Unit,
    private val onTravel: (Float, Float) -> Unit = { _, _ -> },
) {
    private data class Contact(val startX: Float, val startY: Float, var x: Float, var y: Float)
    private data class Delta(val x: Float, val y: Float)

    private val contacts = LinkedHashMap<Long, Contact>()
    private val sensitivity = sensitivityPercent / 100f
    private var startedAt = 0L
    private var maxFingers = 0
    private var moved = false
    private var cancelled = false
    private var moveRemainderX = 0f
    private var moveRemainderY = 0f
    private var wheelRemainderX = 0f
    private var wheelRemainderY = 0f

    val activePointerCount: Int get() = contacts.size

    fun down(id: Long, x: Float, y: Float, timeMs: Long) {
        if (contacts.containsKey(id)) return
        if (contacts.isEmpty()) resetGesture(timeMs)
        if (contacts.size >= 2) cancelled = true
        contacts[id] = Contact(x, y, x, y)
        maxFingers = maxOf(maxFingers, contacts.size)
        if (maxFingers > 2) cancelled = true
    }

    fun move(pointers: List<TrackpadPointer>) {
        val deltas = ArrayList<Delta>(pointers.size)
        for (pointer in pointers) {
            val contact = contacts[pointer.id] ?: continue
            val dx = pointer.x - contact.x
            val dy = pointer.y - contact.y
            contact.x = pointer.x
            contact.y = pointer.y
            if (hypot(pointer.x - contact.startX, pointer.y - contact.startY) >= MOVE_SLOP_PX) {
                moved = true
            }
            if (dx != 0f || dy != 0f) deltas += Delta(dx, dy)
        }

        if (!moved || cancelled || contacts.size != maxFingers || deltas.isEmpty()) return
        val delta = deltas.average()
        when (maxFingers) {
            1 -> {
                sendMouseMove(delta)
                onTravel(delta.x, delta.y)
            }
            2 -> sendWheel(delta)
        }
    }

    fun up(id: Long, timeMs: Long) {
        if (contacts.remove(id) == null || contacts.isNotEmpty()) return
        if (!moved && !cancelled && maxFingers in 1..2 && timeMs - startedAt <= TAP_DURATION_MS) {
            onClick(if (maxFingers == 2) "right" else "left")
        }
        resetGesture(timeMs)
    }

    fun click(button: String) {
        onClick(button)
    }

    fun cancel() {
        contacts.clear()
        resetGesture(startedAt)
    }

    private fun sendMouseMove(delta: Delta) {
        moveRemainderX += delta.x * sensitivity
        moveRemainderY += delta.y * sensitivity
        val dx = moveRemainderX.toInt()
        val dy = moveRemainderY.toInt()
        moveRemainderX -= dx
        moveRemainderY -= dy
        if (dx != 0 || dy != 0) onMove(dx, dy)
    }

    private fun sendWheel(delta: Delta) {
        wheelRemainderX -= delta.x * wheelPerPixel
        wheelRemainderY += delta.y * wheelPerPixel
        val dx = wheelRemainderX.toInt()
        val dy = wheelRemainderY.toInt()
        wheelRemainderX -= dx
        wheelRemainderY -= dy
        if (dx != 0 || dy != 0) onWheel(dx, dy)
    }

    private fun resetGesture(timeMs: Long) {
        startedAt = timeMs
        maxFingers = 0
        moved = false
        cancelled = false
        moveRemainderX = 0f
        moveRemainderY = 0f
        wheelRemainderX = 0f
        wheelRemainderY = 0f
    }

    private fun List<Delta>.average(): Delta = Delta(
        x = sumOf { it.x.toDouble() }.toFloat() / size,
        y = sumOf { it.y.toDouble() }.toFloat() / size,
    )

    private companion object {
        const val MOVE_SLOP_PX = 3f
        const val TAP_DURATION_MS = 300L
    }
}
