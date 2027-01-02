package app.airhand.android.ui.theme

import android.app.Activity
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import app.airhand.android.data.ThemeMode

val LocalAirhandDark = staticCompositionLocalOf { true }

/** UU 远程风格品牌色与磨砂浮层令牌：深色纯净碳黑灰与浅色纯白 + 标志性青绿电光高亮 */
object Brand {
    val c1 = Color(0xFF00DFC4)
    val c2 = Color(0xFF00B8B0)
    val c3 = Color(0xFF009CE6)
    val accent = Color(0xFF00E5C8)
    val good = Color(0xFF00E096)
    val goodLight = Color(0xFF00A870)
    val warn = Color(0xFFFFB84D)
    val warnLight = Color(0xFFD4820A)
    val bad = Color(0xFFFF5C6E)
    val badLight = Color(0xFFDC3E52)
    fun goodText(dark: Boolean): Color = if (dark) good else goodLight
    fun warnText(dark: Boolean): Color = if (dark) warn else warnLight
    fun badText(dark: Boolean): Color = if (dark) bad else badLight
    val gradient = Brush.linearGradient(listOf(c1, c2, c3))
    val pillGradient = Brush.linearGradient(listOf(Color(0xE8131922), Color(0xE80C1017)))
    val hudSurface = Color(0xCC0C1017)
    val hudBorder = Color(0x4000DFC4)
    val sheetGlass = Color(0xF511161F)
    val keyBarBg = Color(0xEB0E131B)
    val keyCapBg = Color(0xFF1D2531)
    val keyCapBorder = Color(0x28FFFFFF)

    fun pillBrush(dark: Boolean): Brush = if (dark) {
        Brush.linearGradient(listOf(Color(0xD8141B24), Color(0xD80C1017)))
    } else {
        Brush.linearGradient(listOf(Color(0xD8FFFFFF), Color(0xD0EDF4F6)))
    }
    fun pillBorder(dark: Boolean): Color = if (dark) Color(0x5200DFC4) else Color(0x4700A693)
    fun hudBg(dark: Boolean): Color = if (dark) Color(0xCC0D1118) else Color(0xD0FFFFFF)
    fun hudBorderColor(dark: Boolean): Color = if (dark) Color(0x3D00DFC4) else Color(0x88CBD5E1)
    fun hudTextPrimary(dark: Boolean): Color = if (dark) Color.White else Color(0xFF141E2C)
    fun hudTextSecondary(dark: Boolean): Color = if (dark) Color(0xFFB4C4D4) else Color(0xFF4E5E73)
    fun hudIconTint(dark: Boolean): Color = if (dark) Color(0xFFE8F4F2) else Color(0xFF141E2C)
    fun hudIconBg(dark: Boolean): Color = if (dark) Color.White.copy(alpha = 0.09f) else Color(0xFF141E2C).copy(alpha = 0.07f)
    fun sheetGlassColor(dark: Boolean): Color = if (dark) Color(0xE011161F) else Color(0xDEFFFFFF)
    fun sheetBorderColor(dark: Boolean): Color = if (dark) Color(0x3000DFC4) else Color(0xB3CBD5E1)
    fun keyBarBgColor(dark: Boolean): Color = if (dark) Color(0xD80E131B) else Color(0xD8EDF2F7)
    fun keyBarDividerColor(dark: Boolean): Color = if (dark) Color.White.copy(alpha = 0.12f) else Color(0xFFD5DFEB)
    fun keyCapBgColor(dark: Boolean): Color = if (dark) Color(0xDE1D2532) else Color(0xE4FFFFFF)
    fun keyCapBorderColor(dark: Boolean): Color = if (dark) Color(0x2EFFFFFF) else Color(0xB3CBD5E1)
    fun keyCapTextColor(dark: Boolean): Color = if (dark) Color(0xFFF0F4F8) else Color(0xFF141E2C)
    fun noticeBgColor(dark: Boolean): Color = if (dark) Color(0xD81C1810) else Color(0xDCFFFBEB)
    fun noticeTextColor(dark: Boolean): Color = if (dark) Color.White else Color(0xFF78350F)
}

private val Dark = darkColorScheme(
    primary = Color(0xFF00DFC4),
    onPrimary = Color(0xFF03211D),
    primaryContainer = Color(0xFF0D3332),
    onPrimaryContainer = Color(0xFFA8FFF2),
    secondary = Brand.c3,
    onSecondary = Color(0xFF032333),
    secondaryContainer = Color(0xFF103042),
    onSecondaryContainer = Color(0xFFC2ECFF),
    background = Color(0xFF0B0E14),
    onBackground = Color(0xFFF0F4F8),
    surface = Color(0xFF0B0E14),
    onSurface = Color(0xFFF0F4F8),
    surfaceVariant = Color(0xFF19202B),
    onSurfaceVariant = Color(0xFFA4B2C4),
    surfaceContainerLowest = Color(0xFF080A0F),
    surfaceContainerLow = Color(0xFF0E1219),
    surfaceContainer = Color(0xFF131820),
    surfaceContainerHigh = Color(0xFF19202B),
    surfaceContainerHighest = Color(0xFF222B38),
    outline = Color(0xFF3E4B5E),
    outlineVariant = Color(0xFF232B38),
    error = Brand.bad,
    onError = Color.White,
    errorContainer = Color(0xFF471C26),
    onErrorContainer = Color(0xFFFFDDE2),
)

private val Light = lightColorScheme(
    primary = Color(0xFF00A693),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFD6F7F2),
    onPrimaryContainer = Color(0xFF003830),
    secondary = Color(0xFF0088C2),
    secondaryContainer = Color(0xFFDBF1FA),
    onSecondaryContainer = Color(0xFF06344A),
    background = Color(0xFFF4F7FA),
    onBackground = Color(0xFF141E2C),
    surface = Color(0xFFF4F7FA),
    onSurface = Color(0xFF141E2C),
    surfaceVariant = Color(0xFFE9EEF4),
    onSurfaceVariant = Color(0xFF4E5E73),
    surfaceContainerLowest = Color.White,
    surfaceContainerLow = Color(0xFFFAFCFE),
    surfaceContainer = Color.White,
    surfaceContainerHigh = Color(0xFFEDF2F7),
    surfaceContainerHighest = Color(0xFFE3EAF2),
    outline = Color(0xFF7A8A9F),
    outlineVariant = Color(0xFFDDE4ED),
    error = Color(0xFFDC3E52),
)

private val SoftShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(12.dp),
    large = RoundedCornerShape(16.dp),
    extraLarge = RoundedCornerShape(20.dp),
)

val Mono = FontFamily.Monospace

@Composable
fun resolveDarkTheme(mode: ThemeMode): Boolean = when (mode) {
    ThemeMode.AUTO -> isSystemInDarkTheme()
    ThemeMode.LIGHT -> false
    ThemeMode.DARK -> true
}

@Composable
fun AirhandTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val win = (view.context as? Activity)?.window
            if (win != null) {
                val ctrl = WindowCompat.getInsetsController(win, view)
                ctrl.isAppearanceLightStatusBars = !dark
                ctrl.isAppearanceLightNavigationBars = !dark
            }
        }
    }
    val base = Typography()
    CompositionLocalProvider(LocalAirhandDark provides dark) {
        MaterialTheme(
            colorScheme = if (dark) Dark else Light,
            shapes = SoftShapes,
            typography = base.copy(
                headlineMedium = base.headlineMedium.copy(fontWeight = FontWeight.SemiBold, letterSpacing = (-0.3).sp),
                titleLarge = base.titleLarge.copy(fontWeight = FontWeight.SemiBold, letterSpacing = (-0.2).sp),
                titleMedium = base.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                titleSmall = base.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                labelLarge = base.labelLarge.copy(fontWeight = FontWeight.SemiBold),
            ),
            content = content,
        )
    }
}

/** 大号的控制码数字 */
val CodeStyle = TextStyle(fontFamily = Mono, fontWeight = FontWeight.SemiBold, fontSize = 40.sp, letterSpacing = 2.sp)
