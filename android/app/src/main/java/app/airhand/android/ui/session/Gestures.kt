package app.airhand.android.ui.session

import app.airhand.android.controller.Input
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * 把手指的动作变成远端的鼠标操作（纯逻辑，方便测试；[RemoteView] 把 MotionEvent 转成这里的调用）。
 *
 * 三种方式（[Mode]）：
 *
 * **触控板**（默认用于电脑，完整复刻 macOS 触控板手感与手势）：
 * * 单指滑动 = 物理速度 mm/s + 3 点 EMA 平滑 + Apple IOHID 三段 S 型加速曲线 + 亚像素累加
 * * 单击 = 左键单击；双击 = 双击；长按 = 右键；双击不松 = 按住左键拖动
 * * 双指点击 = 右键；双指滑动 = 15° 主轴锁（>30° 自由二维）+ 120Hz 指数衰减惯性滚动（τ = 0.32s）+ 轻触即停（不误触发点击）
 * * 双指捏合 = 缩放本地画面，或可切换为远端 Ctrl + 精密滚轮缩放（[pinchRemoteZoom]）
 * * 三指拖动 = 类 macOS 三指拖移（带 300ms 接力窗口 + 单指轻点即松，[threeFingerDrag] 关闭时切换为三指切窗口）
 * * 四指滑动 = 任务视图 / 显示桌面 / 切虚拟桌面
 * * 外接键盘打字后 250ms 防误触抑制（[notifyKeyTyped]）
 *
 * **触屏**（电脑也可以选）：点哪里就是哪里
 * **多点触摸**（被控端是手机，能接收触摸）：每个手指原样传过去
 * **直通**（被控端是手机，不能接收多点触摸）：单指点按拖动传过去，双指仅本地缩放
 */
class Gestures(
    private val out: Out,
    private val timers: Timers,
    private val slop: Float,
    private val density: Float = 1f,
    private val xdpi: Float = density * 160f,
    private val ydpi: Float = density * 160f,
    private val frameDriver: FrameDriver? = null,
) {

    interface Out {
        /** 视图坐标 → 远端归一化坐标（0..1）；还没有画面时返回 null */
        fun toRemote(x: Float, y: Float): Pair<Float, Float>?

        /** 画面在视图里的宽高（像素，放大后变大） */
        fun contentSize(): Pair<Float, Float>
        fun move(nx: Float, ny: Float)

        /** 相对移动：移动了画面宽 / 高的多少（不是位置），由接收方换算成被控端的像素 */
        fun delta(nx: Float, ny: Float)
        fun button(button: String, down: Boolean)
        fun wheel(dx: Int, dy: Int)
        fun zoom(factor: Float, fx: Float, fy: Float)
        fun pan(dx: Float, dy: Float)

        /** 触控板模式下指针动了：画面放大时跟着它走 */
        fun follow()
        fun haptic()

        /** 在视图的这个位置显示一下点击反馈 */
        fun ripple(x: Float, y: Float)

        /** 触摸点（多点触摸方式）。`phase` 是 [DOWN] / [MOVE] / [UP] / [CANCEL]，`id` 是 0..9 */
        fun touch(id: Int, phase: String, nx: Float, ny: Float)

        /** 单个按键按下 / 松开（双指远端捏合缩放按住 Ctrl 时使用） */
        fun key(code: String, down: Boolean) {}

        /** 组合键（三指 / 四指滑动手势触发，如 Win+Tab、Win+D、Ctrl+Win+Left/Right） */
        fun chord(codes: List<String>) {
            for (c in codes) key(c, true)
            for (c in codes.asReversed()) key(c, false)
        }

        /** 同时长按左右屏幕边缘触发开关固定会话 */
        fun toggleScreenPin() {}
    }

    interface Timers {
        fun after(ms: Long, r: () -> Unit): Any
        fun cancel(token: Any?)
    }

    /** 高刷 VSync 帧回调（Android 上接入 Choreographer 驱动 120Hz 惯性滚动；测试中可省略回退到 Timers） */
    interface FrameDriver {
        fun postFrame(r: (frameTimeMs: Long) -> Unit): Any
        fun cancel(token: Any?)
    }

    enum class Mode { TRACKPAD, TOUCH, PASSTHROUGH, MULTITOUCH }

    data class P(val id: Int, val x: Float, val y: Float)

    var mode = Mode.TRACKPAD

    /** 发相对移动（被控端隐藏光标 / 手动鼠标锁定）。只对触控板和触屏方式有用 */
    var relative = false

    /** 转视角的灵敏度（游戏按键模式）；null 表示没开游戏按键 */
    var lookGain: Float? = null

    /** 双指滚动的速度：百分比，100 是每 dp [WHEEL_PER_DP]，再大也不超过每像素 [WHEEL_PER_PX_MAX] */
    var touchScrollPercent = 100

    /** 双指滚动松手后接着滚一会儿（120Hz 指数衰减惯性）；关掉时正在滚的马上停 */
    var touchScrollFling = false
        set(v) {
            field = v
            if (!v) stopFling()
        }

    /** 触控板指针灵敏度倍率：百分比（50..200，默认 100） */
    var trackpadSensitivityPercent = 100

    /** 触控板三指拖移（true = 类 macOS 三指拖移 + 300ms 接力；false = 三指滑动切窗口） */
    var threeFingerDrag = true

    /** 触控板双指捏合缩放远端内容（true = Ctrl + 精密滚轮；false = 缩放本地画面） */
    var pinchRemoteZoom = false

    /** 触控板双指左右轻扫前进/后退（true = 类 macOS 导航快捷键；false = 水平滚轮） */
    var twoFingerSwipeNav = true

    /** 同时长按左右屏幕边缘开关固定会话 */
    var dualEdgePinEnabled = false

    /** 被控端是否为 macOS（用于三/四指系统手势快捷键选择） */
    var hostIsMac = false

    /** 视图宽度（像素）；> 0 时启用触控板左右边缘防误触（手持横屏掌缘抑制） */
    var viewWidth: Float = 0f

    /** 触控板左右边缘掌缘防误触宽度（dp，默认 16dp） */
    var edgePalmGuardDp: Float = 16f

    /** 按着左键拖动着（触屏拖动、触控板双击拖动、三指拖移或接力窗口内） */
    val pressing: Boolean
        get() = dragging || dragRelay

    /** 远端指针（归一化） */
    var cursorX = 0.5f
        private set
    var cursorY = 0.5f
        private set

    fun setCursor(x: Float, y: Float) {
        cursorX = x.coerceIn(0f, 1f)
        cursorY = y.coerceIn(0f, 1f)
    }

    /** 通知发生了一次外接键盘按键（打字后 250ms 内抑制触控板单指轻触误点） */
    fun notifyKeyTyped(t: Long) {
        lastKeyTypedT = t
    }

    // ───────────── 状态 ─────────────

    private enum class Kind { NONE, ONE, TWO, THREE, THREE_PAUSED, FOUR, MANY, DONE }

    private var kind = Kind.NONE
    private var startX = 0f
    private var startY = 0f
    private var startT = 0L
    private var lastX = 0f
    private var lastY = 0f
    private var lastT = 0L
    private var moved = false
    private var longFired = false
    private var dragging = false
    private var looking = false
    private var doubleTapDrag = false
    private var longTimer: Any? = null

    // 40ms 指数量稳定窗口、手势锁定与边缘掌缘防误触
    private var gestureLocked = false
    private var oneId = -1
    private var twoId0 = -1
    private var twoId1 = -1
    private val palmRejectedIds = HashSet<Int>()

    // 左右双边同时长按开关固定会话（支持双手非同步落指时间窗与微移容差，且不拖慢单指跟手度）
    private var dualEdgePending = false
    private var dualEdgeFired = false
    private var dualEdgeId0 = -1
    private var dualEdgeId1 = -1
    private var dualEdgeStart0X = 0f
    private var dualEdgeStart0Y = 0f
    private var dualEdgeStart1X = 0f
    private var dualEdgeStart1Y = 0f
    private var dualEdgeTimer: Any? = null
    private var firstEdgeId = -1
    private var firstEdgeDownT = -10_000L
    private var firstEdgeX = 0f
    private var firstEdgeY = 0f

    // 触控板物理速度 EMA 平滑 & 亚像素残差累加
    private var emaVelMmS = 0f
    private var emaInitialized = false
    private var subDeltaX = 0f
    private var subDeltaY = 0f

    // 打字防误触 & 轻触即停防误点
    private var lastKeyTypedT = -10_000L
    private var stoppedFlingOnDown = false

    // 三指拖移 & 300ms 接力窗口
    private var threeStartCx = 0f
    private var threeStartCy = 0f
    private var threeStartT = 0L
    private var threeLastCx = 0f
    private var threeLastCy = 0f
    private var threeMoved = false
    private var threeDragActive = false
    private var threeSwipeFired = false
    private var dragRelay = false
    private var relayPendingTap = false
    private var dragRelayTimer: Any? = null

    // 四指手势
    private var fourStartCx = 0f
    private var fourStartCy = 0f
    private var fourSwipeFired = false

    // 直通模式：按下稍等一下再发，第二个手指很快落下就当作缩放，不点到对方
    private var pendingDown = false
    private var downTimer: Any? = null

    // 双指：滚动（含 15° 主轴锁 + 120Hz 指数惯性）与缩放（本地 / 远端 Ctrl+滚轮）
    private var twoStartT = 0L
    private var twoStartSpan = 0f
    private var twoStartCx = 0f
    private var twoStartCy = 0f
    private var twoLastSpan = 0f
    private var twoLastCx = 0f
    private var twoLastCy = 0f
    private var twoKind = 0 // 0 未定 1 滚动 2 缩放
    private var twoMoved = false
    private var scrollLock = 0 // 0 未锁 1 纵轴锁 2 横轴锁
    private var scrollCumX = 0f
    private var scrollCumY = 0f
    private var twoSwipeNavFired = false
    private var remotePinchMod: String? = null
    private var remotePinchAcc = 0f
    private var maxFingers = 0
    private var wheelAccX = 0f
    private var wheelAccY = 0f
    private var velY = 0f
    private var velX = 0f
    private var flingTimer: Any? = null
    private var flingFrameToken: Any? = null
    private var flingLastMs = 0L
    private var flingActive = false

    // 多点触摸：本机的手指编号 → 发给对方的触摸点编号（0..9）
    private val touchIds = HashMap<Int, Int>()
    private val touchPos = HashMap<Int, Pair<Float, Float>>()

    // 上一次单击（触控板的"点一下再按住拖动"）
    private var lastTapT = -10_000L
    private var lastTapX = 0f
    private var lastTapY = 0f

    // ───────────── 事件 ─────────────

    private fun isEdgePalm(x: Float): Boolean {
        if (mode != Mode.TRACKPAD || turning || viewWidth <= 0f || edgePalmGuardDp <= 0f) return false
        val margin = edgePalmGuardDp * density
        return x < margin || x > viewWidth - margin
    }

    private fun dualEdgeZonePx(): Float = min(DUAL_EDGE_ZONE_DP * density, viewWidth * 0.22f)

    private fun isInEdgeZone(x: Float): Boolean {
        if (!dualEdgePinEnabled || viewWidth <= 0f) return false
        val zone = dualEdgeZonePx()
        return x <= zone || x >= viewWidth - zone
    }

    private fun isFirstEdgeNear(p: P): Boolean =
        p.id == firstEdgeId &&
            hypot(p.x - firstEdgeX, p.y - firstEdgeY) <= max(slop * 2.5f, DUAL_EDGE_MOVE_TOL_DP * density)

    private fun isDualEdgePair(ps: List<P>): Boolean {
        if (!dualEdgePinEnabled || mode == Mode.MULTITOUCH || turning || viewWidth <= 0f || ps.size != 2) return false
        val zone = dualEdgeZonePx()
        val a = if (isFirstEdgeNear(ps[0])) firstEdgeX else ps[0].x
        val b = if (isFirstEdgeNear(ps[1])) firstEdgeX else ps[1].x
        return (a <= zone && b >= viewWidth - zone) || (b <= zone && a >= viewWidth - zone)
    }

    private fun cancelDualEdge() {
        timers.cancel(dualEdgeTimer)
        dualEdgeTimer = null
        dualEdgePending = false
        dualEdgeFired = false
        dualEdgeId0 = -1
        dualEdgeId1 = -1
        firstEdgeId = -1
    }

    fun down(p: P, t: Long) {
        cancelDualEdge()
        palmRejectedIds.clear()
        if (isInEdgeZone(p.x)) {
            firstEdgeId = p.id
            firstEdgeDownT = t
            firstEdgeX = p.x
            firstEdgeY = p.y
        } else {
            firstEdgeId = -1
        }
        if (isEdgePalm(p.x)) {
            palmRejectedIds.add(p.id)
            return
        }
        downInternal(p, t)
    }

    private fun downInternal(p: P, t: Long) {
        val wasFlinging = flingActive
        stopFling()
        stoppedFlingOnDown = wasFlinging

        if (mode == Mode.MULTITOUCH) {
            kind = Kind.MANY
            touchIds.clear()
            touchPos.clear()
            touchDown(p)
            out.ripple(p.x, p.y)
            return
        }

        kind = Kind.ONE
        oneId = p.id
        twoId0 = -1
        twoId1 = -1
        gestureLocked = false
        maxFingers = 1
        startX = p.x; startY = p.y; startT = t
        lastX = p.x; lastY = p.y; lastT = t
        moved = false
        longFired = false
        looking = false
        doubleTapDrag = false
        emaVelMmS = 0f
        emaInitialized = false
        subDeltaX = 0f
        subDeltaY = 0f
        threeDragActive = false
        threeSwipeFired = false
        fourSwipeFired = false
        twoSwipeNavFired = false

        // 若正处于三指拖移 300ms 接力窗口：暂不立刻松开左键，等待看是三指接力还是单指轻点即松
        if (dragRelay) {
            relayPendingTap = true
            return
        }
        dragging = false

        when (mode) {
            Mode.MULTITOUCH -> {}
            Mode.TRACKPAD -> {
                doubleTapDrag = !stoppedFlingOnDown &&
                    t - lastTapT < DOUBLE_TAP_MS &&
                    hypot(p.x - lastTapX, p.y - lastTapY) < slop * 4
                if (!doubleTapDrag && !stoppedFlingOnDown) {
                    longTimer = timers.after(LONG_PRESS_MS) { onLongPress() }
                }
            }
            Mode.TOUCH -> {
                if (!relative) {
                    val r = out.toRemote(p.x, p.y) ?: return
                    setCursor(r.first, r.second)
                    out.move(cursorX, cursorY)
                }
                longTimer = timers.after(LONG_PRESS_MS) { onLongPress() }
            }
            Mode.PASSTHROUGH -> {
                val r = out.toRemote(p.x, p.y) ?: return
                setCursor(r.first, r.second)
                pendingDown = true
                downTimer = timers.after(PASSTHROUGH_DELAY_MS) { commitDown() }
            }
        }
    }

    private fun commitDown() {
        if (!pendingDown || kind != Kind.ONE) return
        pendingDown = false
        val r = out.toRemote(startX, startY) ?: return
        out.move(r.first, r.second)
        out.button(LEFT, true)
        dragging = true
        if (lastX != startX || lastY != startY) {
            out.toRemote(lastX, lastY)?.let { out.move(it.first, it.second) }
        }
    }

    /** 正在转视角（开着游戏按键、被控端隐藏了光标） */
    private val turning: Boolean get() = relative && lookGain != null

    private fun onLongPress() {
        longTimer = null
        if (kind != Kind.ONE || moved || turning || dragRelay) return
        longFired = true
        out.haptic()
        when (mode) {
            Mode.MULTITOUCH -> {}
            Mode.TRACKPAD -> click(RIGHT)
            Mode.TOUCH -> {
                out.ripple(startX, startY)
                click(RIGHT)
            }
            Mode.PASSTHROUGH -> {}
        }
    }

    private fun click(button: String) {
        if (!relative) out.move(cursorX, cursorY)
        out.button(button, true)
        out.button(button, false)
    }

    /** 又一个手指落下（`p`），`ps` 是现在所有的手指 */
    fun pointerDown(p: P, ps: List<P>, t: Long) {
        if (mode == Mode.MULTITOUCH) {
            touchDown(p)
            return
        }
        if (dualEdgePending) {
            cancelDualEdge()
            kind = Kind.DONE
            return
        }
        val withinArrivalWindow = firstEdgeId >= 0 && (t - firstEdgeDownT) <= DUAL_EDGE_ARRIVAL_MS
        val firstStillNear = ps.firstOrNull { it.id == firstEdgeId }?.let { f ->
            hypot(f.x - firstEdgeX, f.y - firstEdgeY) <= max(slop * 2.5f, DUAL_EDGE_MOVE_TOL_DP * density)
        } ?: false
        val canPreemptForDualEdge = !gestureLocked && !dragRelay && isDualEdgePair(ps) && (
            kind == Kind.NONE ||
                (kind == Kind.ONE && (!moved || (withinArrivalWindow && firstStillNear)))
            )
        if (canPreemptForDualEdge) {
            timers.cancel(longTimer)
            longTimer = null
            if (pendingDown) {
                pendingDown = false
                timers.cancel(downTimer)
                downTimer = null
            }
            // 若在触屏模式下首指已于到达窗口内短暂触发了左键按下，先安全抬起避免卡键
            if (dragging) {
                dragging = false
                out.button(LEFT, false)
            }
            palmRejectedIds.clear()
            kind = Kind.DONE
            gestureLocked = true
            dualEdgePending = true
            dualEdgeFired = false
            dualEdgeId0 = ps[0].id
            dualEdgeStart0X = ps[0].x
            dualEdgeStart0Y = ps[0].y
            dualEdgeId1 = ps[1].id
            dualEdgeStart1X = ps[1].x
            dualEdgeStart1Y = ps[1].y
            dualEdgeTimer = timers.after(DUAL_EDGE_HOLD_MS) {
                dualEdgeTimer = null
                if (dualEdgePending && !dualEdgeFired) {
                    dualEdgeFired = true
                    out.haptic()
                    out.toggleScreenPin()
                }
            }
            return
        }
        if (isEdgePalm(p.x)) {
            palmRejectedIds.add(p.id)
            return
        }
        val active = if (palmRejectedIds.isEmpty()) ps else ps.filter { it.id !in palmRejectedIds }
        if (active.isEmpty()) return
        if (kind == Kind.NONE && active.size == 1) {
            // 第一根落在边缘防误触区被过滤后，真正的中心手指落下：无缝开启单指触控板操作
            downInternal(active[0], t)
            return
        }
        // 已锁定进入具体手势（双击拖动、双指滚屏/捏合、三指拖移、四指切屏）：忽略误碰的额外手指，避免中途打断
        if (gestureLocked && mode == Mode.TRACKPAD) return

        timers.cancel(longTimer)
        longTimer = null
        maxFingers = max(maxFingers, active.size)

        if (active.size >= 4) {
            releaseRemotePinchCtrl()
            finishDragRelay(emitUp = true)
            endDrag()
            if (mode == Mode.TRACKPAD && active.size == 4 && kind != Kind.DONE && kind != Kind.MANY) {
                val (cx, cy) = multiCentroid(active)
                kind = Kind.FOUR
                fourStartCx = cx; fourStartCy = cy
                fourSwipeFired = false
                lastT = t
            } else {
                kind = Kind.MANY
            }
            return
        }

        if (active.size == 3) {
            if (kind == Kind.DONE || kind == Kind.MANY) return
            releaseRemotePinchCtrl()
            if (mode == Mode.TRACKPAD) {
                val (cx, cy) = multiCentroid(active)
                if (dragRelay) {
                    // 300ms 窗口内三指再次落下：无缝接力继续拖移，全程不释放左键！
                    timers.cancel(dragRelayTimer)
                    dragRelayTimer = null
                    dragRelay = false
                    relayPendingTap = false
                    threeDragActive = true
                    threeMoved = true
                    dragging = true
                    gestureLocked = true
                } else {
                    endDrag()
                    threeDragActive = false
                    threeMoved = false
                }
                kind = Kind.THREE
                threeStartCx = cx; threeStartCy = cy
                threeStartT = t
                threeLastCx = cx; threeLastCy = cy
                threeSwipeFired = false
                emaVelMmS = 0f
                emaInitialized = false
                lastT = t
                return
            }
            endDrag()
            kind = Kind.MANY
            return
        }

        if (kind == Kind.ONE && active.size == 2) {
            if (pendingDown) {
                pendingDown = false
                timers.cancel(downTimer)
            }
            if (!dragRelay) endDrag()
            kind = Kind.TWO
            twoId0 = active[0].id
            twoId1 = active[1].id
            twoStartT = t
            val (cx, cy, span) = centroid(active)
            twoStartCx = cx; twoStartCy = cy; twoStartSpan = span
            twoLastCx = cx; twoLastCy = cy; twoLastSpan = span
            twoKind = if (mode == Mode.PASSTHROUGH) 2 else 0
            twoMoved = moved
            scrollLock = 0
            scrollCumX = 0f
            scrollCumY = 0f
            twoSwipeNavFired = false
            remotePinchAcc = 0f
            wheelAccX = 0f; wheelAccY = 0f
            velX = 0f; velY = 0f
            lastT = t
        }
    }

    fun move(ps: List<P>, t: Long) {
        if (dualEdgePending) {
            if (!dualEdgeFired) {
                val tol = max(slop * 2.5f, DUAL_EDGE_MOVE_TOL_DP * density)
                val p0 = ps.firstOrNull { it.id == dualEdgeId0 }
                val p1 = ps.firstOrNull { it.id == dualEdgeId1 }
                if (p0 == null || p1 == null ||
                    hypot(p0.x - dualEdgeStart0X, p0.y - dualEdgeStart0Y) > tol ||
                    hypot(p1.x - dualEdgeStart1X, p1.y - dualEdgeStart1Y) > tol
                ) {
                    cancelDualEdge()
                }
            }
            return
        }
        if (mode == Mode.MULTITOUCH) {
            for (p in ps) {
                val id = touchIds[p.id] ?: continue
                if (touchPos[p.id] == (p.x to p.y)) continue
                touchPos[p.id] = p.x to p.y
                out.toRemote(p.x, p.y)?.let { out.touch(id, MOVE, it.first, it.second) }
            }
            return
        }
        val active = if (palmRejectedIds.isEmpty()) ps else ps.filter { it.id !in palmRejectedIds }
        if (active.isEmpty()) return
        when (kind) {
            Kind.ONE -> {
                val target = active.firstOrNull { it.id == oneId } ?: active.first()
                moveOne(target, t)
            }
            Kind.TWO -> {
                val pair = if (active.size == 2) {
                    active
                } else {
                    val a = active.firstOrNull { it.id == twoId0 }
                    val b = active.firstOrNull { it.id == twoId1 }
                    if (a != null && b != null) listOf(a, b) else null
                }
                if (pair != null) moveTwo(pair, t)
            }
            Kind.THREE -> if (active.size >= 3) moveThree(active.take(3), t)
            Kind.FOUR -> if (active.size >= 4) moveFour(active.take(4))
            else -> {}
        }
    }

    private fun trackpadGain(dx: Float, dy: Float, dtMs: Long): Float {
        val dtSec = max(1L, dtMs) / 1000f
        val dxMm = dx / xdpi.coerceAtLeast(72f) * 25.4f
        val dyMm = dy / ydpi.coerceAtLeast(72f) * 25.4f
        val vRaw = hypot(dxMm, dyMm) / dtSec
        emaVelMmS = if (!emaInitialized) {
            emaInitialized = true
            vRaw
        } else {
            EMA_ALPHA * vRaw + (1f - EMA_ALPHA) * emaVelMmS
        }
        return macAccel(emaVelMmS) * (trackpadSensitivityPercent / 100f)
    }

    private fun applyTrackpadMove(dx: Float, dy: Float, dt: Long) {
        val (w, h) = out.contentSize()
        if (w <= 0f || h <= 0f) return
        if (turning) {
            val g = lookGain ?: 1f
            out.delta(dx / w * g, dy / h * g)
            return
        }
        val gain = trackpadGain(dx, dy, dt)
        val nxDelta = (dx * gain + subDeltaX) / w
        val nyDelta = (dy * gain + subDeltaY) / h
        subDeltaX = 0f
        subDeltaY = 0f
        if (relative) {
            out.delta(nxDelta, nyDelta)
            return
        }
        setCursor(cursorX + nxDelta, cursorY + nyDelta)
        out.move(cursorX, cursorY)
        out.follow()
    }

    private fun moveOne(p: P, t: Long) {
        val dx = p.x - lastX
        val dy = p.y - lastY
        val dt = max(1L, t - lastT)
        val distFromStart = hypot(p.x - startX, p.y - startY)
        // 40ms 指数量稳定窗口：多指落下初期首指会有 10-35ms 轻微位移，暂缓判定为单指滑动，
        // 避免光标先跳动且确保双指点击右键与三指手势不被首指微抖破坏（游戏转视角和双击拖动不延迟）
        val inStabilizeWindow = !moved &&
            mode == Mode.TRACKPAD &&
            !turning &&
            !doubleTapDrag &&
            !dragRelay &&
            t - startT < FINGER_STABILIZE_MS &&
            distFromStart < slop * 2.5f
        if (inStabilizeWindow) return

        val justCommitted = !moved && distFromStart > slop
        if (justCommitted) {
            moved = true
            timers.cancel(longTimer)
            longTimer = null
            if (dragRelay) {
                // 单指主动划走：立刻结束三指拖移接力，释放左键并转为普通指针移动
                finishDragRelay(emitUp = true)
            }
            when (mode) {
                Mode.MULTITOUCH -> {}
                Mode.TRACKPAD -> if (doubleTapDrag) {
                    out.haptic()
                    if (!relative) out.move(cursorX, cursorY)
                    out.button(LEFT, true)
                    dragging = true
                    gestureLocked = true
                }
                Mode.TOUCH -> if (!longFired) {
                    if (relative && lookGain != null) {
                        looking = true
                    } else {
                        if (!relative) out.toRemote(startX, startY)?.let { out.move(it.first, it.second) }
                        out.button(LEFT, true)
                        dragging = true
                    }
                }
                Mode.PASSTHROUGH -> if (pendingDown) {
                    timers.cancel(downTimer)
                    commitDown()
                }
            }
        }
        lastX = p.x; lastY = p.y; lastT = t
        if (!moved && mode != Mode.PASSTHROUGH) return
        when (mode) {
            Mode.MULTITOUCH -> {}
            Mode.TRACKPAD -> applyTrackpadMove(dx, dy, dt)
            Mode.TOUCH -> if (dragging || looking) {
                if (relative) {
                    val (w, h) = out.contentSize()
                    val g = lookGain ?: 1f
                    if (w > 0 && h > 0) out.delta(dx / w * g, dy / h * g)
                } else if (dragging) {
                    out.toRemote(p.x, p.y)?.let {
                        setCursor(it.first, it.second)
                        out.move(cursorX, cursorY)
                    }
                }
            }
            Mode.PASSTHROUGH -> {
                val r = out.toRemote(p.x, p.y) ?: return
                setCursor(r.first, r.second)
                if (dragging) out.move(cursorX, cursorY)
            }
        }
    }

    private fun moveTwo(ps: List<P>, t: Long) {
        val (cx, cy, span) = centroid(ps)
        if (twoKind == 0) {
            if (abs(span - twoStartSpan) > slop * 2.5f) {
                twoKind = 2
                twoMoved = true
                gestureLocked = true
                if (dragRelay) finishDragRelay(emitUp = true)
            } else if (hypot(cx - twoStartCx, cy - twoStartCy) > slop) {
                twoKind = 1
                twoMoved = true
                gestureLocked = true
                scrollCumX = twoLastCx - twoStartCx
                scrollCumY = twoLastCy - twoStartCy
                if (dragRelay) finishDragRelay(emitUp = true)
            }
        }
        val dx = cx - twoLastCx
        val dy = cy - twoLastCy
        val dt = max(1L, t - lastT)
        when (twoKind) {
            1 -> {
                // 15° 主轴锁（移动超过 30° 且位移超过 12dp 后平滑解锁自由二维滚动）
                scrollCumX += dx
                scrollCumY += dy
                val ax = abs(scrollCumX)
                val ay = abs(scrollCumY)
                if (scrollLock == 0 && hypot(ax, ay) >= slop) {
                    val horizTan = if (mode == Mode.TRACKPAD && twoFingerSwipeNav) TAN_22 else TAN_15
                    if (ax <= ay * TAN_15) scrollLock = 1
                    else if (ay <= ax * horizTan) scrollLock = 2
                } else if (scrollLock == 1 && ax > 12f * density && ax > ay * TAN_30) {
                    scrollLock = 0
                } else if (scrollLock == 2 && ay > 12f * density && ay > ax * TAN_30) {
                    scrollLock = 0
                }
                if (mode == Mode.TRACKPAD && twoFingerSwipeNav && scrollLock == 2) {
                    if (!twoSwipeNavFired) {
                        val totalDx = cx - twoStartCx
                        val totalDy = cy - twoStartCy
                        if (abs(totalDx) >= TWO_SWIPE_NAV_DP * density && abs(totalDx) >= abs(totalDy) * 2f) {
                            twoSwipeNavFired = true
                            wheelAccX = 0f
                            wheelAccY = 0f
                            velX = 0f
                            velY = 0f
                            out.haptic()
                            // 类 macOS 双指左右轻扫：右滑后退，左滑前进
                            val codes = if (totalDx > 0f) {
                                if (hostIsMac) listOf("MetaLeft", "BracketLeft") else listOf("AltLeft", "ArrowLeft")
                            } else {
                                if (hostIsMac) listOf("MetaLeft", "BracketRight") else listOf("AltLeft", "ArrowRight")
                            }
                            out.chord(codes)
                        }
                    }
                } else if (!twoSwipeNavFired) {
                    val effDx = if (scrollLock == 1) 0f else dx
                    val effDy = if (scrollLock == 2) 0f else dy

                    val scale = wheelScale()
                    wheelAccY += effDy * scale
                    wheelAccX -= effDx * scale
                    flushWheel()
                    velX = 0.55f * velX + 0.45f * (effDx / dt)
                    velY = 0.55f * velY + 0.45f * (effDy / dt)
                }
            }
            2 -> {
                if (mode == Mode.TRACKPAD && pinchRemoteZoom) {
                    if (twoLastSpan > 0f && span > 0f) {
                        val ratio = span / twoLastSpan
                        if (ratio > 0f) {
                            remotePinchAcc += (ln(ratio) / LN_2) * REMOTE_PINCH_WHEEL_PER_OCTAVE
                            val step = remotePinchAcc.toInt()
                            if (step != 0) {
                                if (remotePinchMod == null) {
                                    // macOS 使用 ⌘+滚轮，Windows/Linux 使用 Ctrl+滚轮
                                    val mod = if (hostIsMac) "MetaLeft" else "ControlLeft"
                                    out.key(mod, true)
                                    remotePinchMod = mod
                                }
                                out.wheel(0, step)
                                remotePinchAcc -= step
                            }
                        }
                    }
                } else {
                    if (twoLastSpan > 0f && span > 0f) out.zoom(span / twoLastSpan, cx, cy)
                    out.pan(dx, dy)
                }
            }
        }
        twoLastCx = cx; twoLastCy = cy; twoLastSpan = span
        lastT = t
    }

    private fun moveThree(ps: List<P>, t: Long) {
        val (cx, cy) = multiCentroid(ps)
        val dx = cx - threeLastCx
        val dy = cy - threeLastCy
        val dt = max(1L, t - lastT)
        val totalDx = cx - threeStartCx
        val totalDy = cy - threeStartCy
        val starting = !threeMoved && hypot(totalDx, totalDy) >= min(slop, 3f * density)
        if (starting) {
            threeMoved = true
            if (threeFingerDrag && !threeDragActive) {
                out.haptic()
                if (!relative) out.move(cursorX, cursorY)
                out.button(LEFT, true)
                dragging = true
                threeDragActive = true
                gestureLocked = true
            }
        }
        if (threeFingerDrag) {
            if (threeDragActive) {
                if (starting) {
                    applyTrackpadMove(totalDx, totalDy, t - threeStartT)
                } else if (dx != 0f || dy != 0f) {
                    applyTrackpadMove(dx, dy, dt)
                }
            }
        } else if (!threeSwipeFired) {
            threeSwipeFired = tryWorkspaceSwipe(totalDx, totalDy)
            if (threeSwipeFired) gestureLocked = true
        }
        threeLastCx = cx; threeLastCy = cy
        lastT = t
    }

    private fun moveFour(ps: List<P>) {
        val (cx, cy) = multiCentroid(ps)
        val totalDx = cx - fourStartCx
        val totalDy = cy - fourStartCy
        if (!fourSwipeFired) {
            fourSwipeFired = tryWorkspaceSwipe(totalDx, totalDy)
            if (fourSwipeFired) gestureLocked = true
        }
    }

    private fun tryWorkspaceSwipe(dx: Float, dy: Float): Boolean {
        val major = max(abs(dx), abs(dy))
        val minor = min(abs(dx), abs(dy))
        if (major < SWIPE_THRESHOLD_DP * density || major < minor * 1.25f) return false
        fireWorkspaceSwipe(dx, dy)
        return true
    }

    private fun fireWorkspaceSwipe(dx: Float, dy: Float) {
        out.haptic()
        val codes = if (abs(dy) >= abs(dx)) {
            if (dy < 0f) {
                // 上滑：任务视图 / Mission Control
                if (hostIsMac) listOf("ControlLeft", "ArrowUp") else listOf("MetaLeft", "Tab")
            } else {
                // 下滑：显示桌面
                if (hostIsMac) listOf("MetaLeft", "F3") else listOf("MetaLeft", "KeyD")
            }
        } else {
            if (dx < 0f) {
                // 左滑：切到右侧虚拟桌面
                if (hostIsMac) listOf("ControlLeft", "ArrowRight") else listOf("ControlLeft", "MetaLeft", "ArrowRight")
            } else {
                // 右滑：切到左侧虚拟桌面
                if (hostIsMac) listOf("ControlLeft", "ArrowLeft") else listOf("ControlLeft", "MetaLeft", "ArrowLeft")
            }
        }
        out.chord(codes)
    }

    private fun flushWheel() {
        val ix = wheelAccX.toInt()
        val iy = wheelAccY.toInt()
        if (ix != 0 || iy != 0) {
            out.wheel(ix, iy)
            wheelAccX -= ix
            wheelAccY -= iy
        }
    }

    private fun releaseRemotePinchCtrl() {
        remotePinchMod?.let { mod ->
            out.key(mod, false)
            remotePinchMod = null
        }
        remotePinchAcc = 0f
    }

    private fun startDragRelay() {
        dragRelay = true
        relayPendingTap = false
        threeDragActive = false
        timers.cancel(dragRelayTimer)
        dragRelayTimer = timers.after(DRAG_RELAY_MS) {
            dragRelayTimer = null
            if (dragRelay) {
                dragRelay = false
                relayPendingTap = false
                endDrag()
            }
        }
    }

    private fun finishDragRelay(emitUp: Boolean) {
        if (!dragRelay) return
        timers.cancel(dragRelayTimer)
        dragRelayTimer = null
        dragRelay = false
        relayPendingTap = false
        if (emitUp) endDrag()
    }

    /** 一个手指（`p`）抬起，还剩 `remaining` 个 */
    fun pointerUp(p: P, remaining: Int, t: Long) {
        if (dualEdgePending) {
            cancelDualEdge()
            if (remaining <= 0) {
                gestureLocked = false
                kind = Kind.NONE
            }
            return
        }
        if (mode == Mode.MULTITOUCH) {
            touchUp(p, UP)
            return
        }
        if (palmRejectedIds.remove(p.id)) {
            return
        }
        val effRemaining = (remaining - palmRejectedIds.size).coerceAtLeast(0)
        if (effRemaining == 0) {
            upInternal(p, t)
            return
        }
        // 已锁定双指手势期间抬起的是无关的第 3/4 根误触手指：忽略
        if (gestureLocked && kind == Kind.TWO && p.id != twoId0 && p.id != twoId1) {
            return
        }
        // 已锁定单指拖动期间抬起的是无关的误触手指：忽略
        if (gestureLocked && kind == Kind.ONE && p.id != oneId) {
            return
        }
        when {
            kind == Kind.TWO && (effRemaining == 1 || p.id == twoId0 || p.id == twoId1) -> {
                releaseRemotePinchCtrl()
                val tap = !twoMoved && maxFingers == 2 && t - twoStartT < TWO_TAP_MS
                if (tap) {
                    if (dragRelay) finishDragRelay(emitUp = true)
                    out.haptic()
                    if (mode == Mode.TOUCH) {
                        out.toRemote(twoStartCx, twoStartCy)?.let { setCursor(it.first, it.second) }
                    }
                    if (mode != Mode.PASSTHROUGH) click(RIGHT)
                } else if (twoKind == 1 && !twoSwipeNavFired) {
                    startFling(t)
                }
                gestureLocked = false
                kind = Kind.DONE
            }
            kind == Kind.THREE && effRemaining == 2 -> {
                gestureLocked = false
                if (threeDragActive) {
                    // 三指拖移抬起：进入 300ms 接力窗口，左键保持按下
                    startDragRelay()
                    kind = Kind.THREE_PAUSED
                } else {
                    kind = Kind.DONE
                }
            }
            kind == Kind.FOUR || kind == Kind.MANY -> {
                gestureLocked = false
                kind = Kind.DONE
            }
        }
    }

    fun up(p: P, t: Long) {
        cancelDualEdge()
        if (palmRejectedIds.remove(p.id) && kind == Kind.NONE) {
            palmRejectedIds.clear()
            return
        }
        upInternal(p, t)
        palmRejectedIds.clear()
    }

    private fun upInternal(p: P, t: Long) {
        if (mode == Mode.MULTITOUCH) {
            touchUp(p, UP)
            for (id in touchIds.keys.toList()) touchUp(P(id, touchPos[id]?.first ?: p.x, touchPos[id]?.second ?: p.y), CANCEL)
            kind = Kind.NONE
            return
        }
        timers.cancel(longTimer)
        longTimer = null
        releaseRemotePinchCtrl()

        if (kind == Kind.ONE) {
            if (dragRelay && relayPendingTap && !moved) {
                // 三指拖移接力期间单指轻点：立即释放左键并吞掉这次点击（macOS 原生逻辑）
                finishDragRelay(emitUp = true)
                gestureLocked = false
                kind = Kind.NONE
                stoppedFlingOnDown = false
                return
            }
            if (p.x != lastX || p.y != lastY) moveOne(p, t)
            when (mode) {
                Mode.MULTITOUCH -> {}
                Mode.TRACKPAD -> {
                    val suppressedByTyping = t - lastKeyTypedT in 0 until TYPING_SUPPRESS_MS
                    if (dragging) {
                        out.button(LEFT, false)
                    } else if (!moved && !longFired && !stoppedFlingOnDown && !suppressedByTyping && t - startT < TAP_MS) {
                        click(LEFT)
                        lastTapT = t
                        lastTapX = p.x
                        lastTapY = p.y
                    }
                }
                Mode.TOUCH -> {
                    if (dragging) {
                        out.button(LEFT, false)
                    } else if (!longFired && !looking && !stoppedFlingOnDown && !(turning && t - startT >= TAP_MS)) {
                        out.ripple(startX, startY)
                        click(LEFT)
                    }
                }
                Mode.PASSTHROUGH -> {
                    if (pendingDown) {
                        pendingDown = false
                        timers.cancel(downTimer)
                        out.ripple(startX, startY)
                        out.toRemote(startX, startY)?.let { out.move(it.first, it.second) }
                        out.button(LEFT, true)
                        out.toRemote(p.x, p.y)?.let { out.move(it.first, it.second) }
                        out.button(LEFT, false)
                    } else if (dragging) {
                        out.toRemote(p.x, p.y)?.let { out.move(it.first, it.second) }
                        out.button(LEFT, false)
                    }
                }
            }
        }
        if (!dragRelay) dragging = false
        looking = false
        stoppedFlingOnDown = false
        gestureLocked = false
        kind = Kind.NONE
    }

    fun cancel() {
        cancelDualEdge()
        stopFling()
        releaseRemotePinchCtrl()
        finishDragRelay(emitUp = false)
        looking = false
        stoppedFlingOnDown = false
        gestureLocked = false
        palmRejectedIds.clear()
        for (id in touchIds.keys.toList()) touchUp(P(id, touchPos[id]?.first ?: 0f, touchPos[id]?.second ?: 0f), CANCEL)
        timers.cancel(longTimer)
        timers.cancel(downTimer)
        pendingDown = false
        endDrag()
        kind = Kind.NONE
    }

    private fun touchDown(p: P) {
        if (p.id in touchIds) return
        val slot = (0 until MAX_TOUCH).firstOrNull { it !in touchIds.values } ?: return
        val r = out.toRemote(p.x, p.y) ?: return
        touchIds[p.id] = slot
        touchPos[p.id] = p.x to p.y
        out.touch(slot, DOWN, r.first, r.second)
    }

    private fun touchUp(p: P, phase: String) {
        val slot = touchIds.remove(p.id) ?: return
        touchPos.remove(p.id)
        val r = out.toRemote(p.x, p.y) ?: (0f to 0f)
        out.touch(slot, phase, r.first, r.second)
    }

    private fun endDrag() {
        if (dragging) {
            out.button(LEFT, false)
            dragging = false
        }
        threeDragActive = false
    }

    // ───────────── 120Hz 指数衰减惯性滚动（τ = 0.32s） ─────────────

    /** 双指滚动：移动一个像素对应多少滚轮单位 */
    private fun wheelScale(): Float =
        min(WHEEL_PER_DP / density.coerceAtLeast(1f) * (touchScrollPercent / 100f), WHEEL_PER_PX_MAX)

    private fun startFling(startTimeMs: Long) {
        if (!touchScrollFling) return
        val d = density.coerceAtLeast(1f)
        if (hypot(velX, velY) / d < FLING_MIN_DP) return
        flingActive = true
        flingLastMs = startTimeMs
        scheduleFlingStep()
    }

    private fun scheduleFlingStep() {
        val driver = frameDriver
        if (driver != null) {
            flingFrameToken = driver.postFrame { nowMs ->
                flingFrameToken = null
                val dtMs = if (flingLastMs > 0L && nowMs > flingLastMs) (nowMs - flingLastMs).coerceAtMost(32L) else FLING_STEP_MS
                flingLastMs = nowMs
                stepFling(dtMs.toFloat())
            }
        } else {
            flingTimer = timers.after(FLING_STEP_MS) {
                flingTimer = null
                stepFling(FLING_STEP_MS.toFloat())
            }
        }
    }

    private fun stepFling(dtMs: Float) {
        if (!flingActive || !touchScrollFling) {
            stopFling()
            return
        }
        val d = density.coerceAtLeast(1f)
        val decay = exp(-(dtMs / 1000f) / FLING_TAU_SEC)
        velX *= decay
        velY *= decay
        if (hypot(velX, velY) / d < FLING_STOP_DP) {
            stopFling()
            return
        }
        val scale = wheelScale()
        wheelAccY += velY * dtMs * scale
        wheelAccX -= velX * dtMs * scale
        flushWheel()
        scheduleFlingStep()
    }

    private fun stopFling() {
        flingActive = false
        timers.cancel(flingTimer)
        flingTimer = null
        frameDriver?.cancel(flingFrameToken)
        flingFrameToken = null
    }

    private fun centroid(ps: List<P>): Triple<Float, Float, Float> {
        val a = ps[0]
        val b = ps[1]
        return Triple((a.x + b.x) / 2f, (a.y + b.y) / 2f, hypot(a.x - b.x, a.y - b.y))
    }

    private fun multiCentroid(ps: List<P>): Pair<Float, Float> {
        var sx = 0f
        var sy = 0f
        for (p in ps) {
            sx += p.x
            sy += p.y
        }
        val n = ps.size.coerceAtLeast(1)
        return (sx / n) to (sy / n)
    }

    companion object {
        const val LEFT = Input.LEFT
        const val RIGHT = Input.RIGHT
        const val DOWN = Input.DOWN
        const val MOVE = Input.MOVE
        const val UP = Input.UP
        const val CANCEL = Input.CANCEL

        /** 同时传给对方的触摸点上限（协议的 MAX_TOUCH_POINTS） */
        const val MAX_TOUCH = 10
        const val LONG_PRESS_MS = 450L
        const val TAP_MS = 350L
        const val DOUBLE_TAP_MS = 300L
        const val TWO_TAP_MS = 300L
        const val DRAG_RELAY_MS = 300L
        const val TYPING_SUPPRESS_MS = 250L
        const val FINGER_STABILIZE_MS = 40L
        const val PASSTHROUGH_DELAY_MS = 60L

        /** 双指滚动：每 dp 多少滚轮单位（120 = 一格，约 80 dp 滑动一格），再乘 [touchScrollPercent] */
        const val WHEEL_PER_DP = 1.5f

        /** 双指滚动最快：每像素 3（约 40 px 一格） */
        const val WHEEL_PER_PX_MAX = 3f

        /**
         * 屏幕密度是 [density] 的这台，[touchScrollPercent] 设到多少就到 [WHEEL_PER_PX_MAX] 了（往上取到 [step] 的整数倍）
         */
        fun maxScrollPercent(density: Float, step: Int): Int {
            val exact = WHEEL_PER_PX_MAX * density.coerceAtLeast(1f) / WHEEL_PER_DP * 100f
            return ceil(exact / step - 1e-3f).toInt() * step
        }

        private const val EMA_ALPHA = 0.55f
        private const val FLING_STEP_MS = 8L // ~120Hz fallback step when Choreographer absent
        private const val FLING_TAU_SEC = 0.32f // macOS NSScrollView exponential time constant
        private const val FLING_MIN_DP = 0.45f
        private const val FLING_STOP_DP = 0.04f
        private const val SWIPE_THRESHOLD_DP = 18f
        private const val TWO_SWIPE_NAV_DP = 40f
        private const val DUAL_EDGE_ZONE_DP = 68f
        private const val DUAL_EDGE_MOVE_TOL_DP = 26f
        const val DUAL_EDGE_ARRIVAL_MS = 450L
        const val DUAL_EDGE_HOLD_MS = 480L
        private const val TAN_15 = 0.2679492f
        private const val TAN_22 = 0.4040262f
        private const val TAN_30 = 0.57735026f
        private const val LN_2 = 0.6931472f
        private const val REMOTE_PINCH_WHEEL_PER_OCTAVE = 360f

        /** 旧版像素速度加速公式（保留兼容旧单测） */
        fun accel(pxPerMs: Float): Float = min(2.4f, max(0.7f, 0.7f + (pxPerMs - 0.2f) * 0.9f))

        /**
         * Apple IOHID 风格三段 S 型物理速度加速曲线（输入物理速度 mm/s）：
         * * 低速微调区（< 18 mm/s）：0.42× ~ 0.72× 精准点选小图标
         * * 中速巡航区（18..110 mm/s）：幂函数平滑攀升至 2.20×，跟手线性感
         * * 高速甩屏区（> 110 mm/s）：对数饱和上限 3.60×，大屏跨屏不飞出
         */
        fun macAccel(mmPerSec: Float): Float {
            val v = max(0f, mmPerSec)
            return when {
                v < 18f -> 0.42f + (v / 18f) * 0.30f
                v <= 110f -> 0.72f + 1.48f * ((v - 18f) / 92f).pow(1.35f)
                else -> min(3.6f, 2.20f + 0.70f * ln(1f + (v - 110f) / 60f))
            }
        }
    }
}
