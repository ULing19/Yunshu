package app.airhand.android.ui.session

import kotlin.math.abs
import kotlin.math.round

/**
 * 同物理分辨率刷新率选择策略（吸收自 PR #100 精华）：
 * - 严格保持当前物理分辨率，绝不切换分辨率导致平板 UI 缩放跳变；
 * - 优先选择目标帧率的整数倍刷新率（如 120 fps 优先选 120 Hz 而非 144 Hz，避免 3:2 帧节奏抖动；
 *   30 fps 回退 60 Hz 降低 LTPO 功耗）；
 * - 若没有足够高的模式，则退回同分辨率下的最高刷新率。
 */
internal data class RefreshMode(val id: Int, val width: Int, val height: Int, val hz: Float)

internal object RefreshPolicy {
    fun choose(modes: List<RefreshMode>, current: RefreshMode, fps: Int): RefreshMode {
        val target = fps.coerceAtLeast(1)
        val sameSize = modes.filter { it.width == current.width && it.height == current.height && it.hz > 0f }
        if (sameSize.isEmpty()) return current
        val fastEnough = sameSize.filter { it.hz + 0.5f >= target }
        val multiples = fastEnough.filter {
            val ratio = it.hz / target
            abs(ratio - round(ratio)) < 0.02f
        }
        return (multiples.ifEmpty { fastEnough }).minByOrNull { it.hz }
            ?: sameSize.maxByOrNull { it.hz }
            ?: current
    }
}
