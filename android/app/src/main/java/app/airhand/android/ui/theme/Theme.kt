package app.airhand.android.ui.theme

import android.app.Activity
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import app.airhand.android.data.ThemeMode

val LocalAirhandDark = staticCompositionLocalOf { true }

/** 品牌色与磨砂浮层令牌：支持深色极光玻璃与浅色清爽毛砂双主题自适应 */
object Brand {
    val c1 = Color(0xFF7B5CFF)
    val c2 = Color(0xFF4C7DFF)
    val c3 = Color(0xFF12D3EE)
    val accent = Color(0xFF6B85FF)
    val good = Color(0xFF35D49A)
    val goodLight = Color(0xFF057A55)
    val warn = Color(0xFFF5B84A)
    val warnLight = Color(0xFFB45309)
    val bad = Color(0xFFFF5D6C)
    val badLight = Color(0xFFBE123C)
    fun goodText(dark: Boolean): Color = if (dark) good else goodLight
    fun warnText(dark: Boolean): Color = if (dark) warn else warnLight
    fun badText(dark: Boolean): Color = if (dark) bad else badLight
    val gradient = Brush.linearGradient(listOf(c1, c2, c3))
    val pillGradient = Brush.linearGradient(listOf(Color(0xE8171C2B), Color(0xE80E121D)))
    val hudSurface = Color(0xCC0D111C)
    val hudBorder = Color(0x36FFFFFF)
    val sheetGlass = Color(0xF5121623)
    val keyBarBg = Color(0xEB111521)
    val keyCapBg = Color(0xFF23293D)
    val keyCapBorder = Color(0x28FFFFFF)

    fun pillBrush(dark: Boolean): Brush = if (dark) {
        Brush.linearGradient(listOf(Color(0xC8171C2B), Color(0xC80E121D)))
    } else {
        Brush.linearGradient(listOf(Color(0xCCFFFFFF), Color(0xC4EEF2FA)))
    }
    fun pillBorder(dark: Boolean): Color = if (dark) Color.White.copy(alpha = 0.24f) else Color(0x99CBD5E1)
    fun hudBg(dark: Boolean): Color = if (dark) Color(0xBF0D111C) else Color(0xC4FFFFFF)
    fun hudBorderColor(dark: Boolean): Color = if (dark) Color(0x3DFFFFFF) else Color(0x99CBD5E1)
    fun hudTextPrimary(dark: Boolean): Color = if (dark) Color.White else Color(0xFF0F172A)
    fun hudTextSecondary(dark: Boolean): Color = if (dark) Color(0xFFC8D1E6) else Color(0xFF334155)
    fun hudIconTint(dark: Boolean): Color = if (dark) Color(0xFFE6ECFA) else Color(0xFF0F172A)
    fun hudIconBg(dark: Boolean): Color = if (dark) Color.White.copy(alpha = 0.10f) else Color(0xFF0F172A).copy(alpha = 0.08f)
    fun sheetGlassColor(dark: Boolean): Color = if (dark) Color(0xD8131724) else Color(0xD6FFFFFF)
    fun sheetBorderColor(dark: Boolean): Color = if (dark) Color.White.copy(alpha = 0.20f) else Color(0xB3CBD5E1)
    fun keyBarBgColor(dark: Boolean): Color = if (dark) Color(0xD2111521) else Color(0xD2EEF2F9)
    fun keyBarDividerColor(dark: Boolean): Color = if (dark) Color.White.copy(alpha = 0.14f) else Color(0xFFD5DCEB)
    fun keyCapBgColor(dark: Boolean): Color = if (dark) Color(0xD8242B40) else Color(0xDCFFFFFF)
    fun keyCapBorderColor(dark: Boolean): Color = if (dark) Color(0x30FFFFFF) else Color(0xB3CBD5E1)
    fun keyCapTextColor(dark: Boolean): Color = if (dark) Color(0xFFF1F5F9) else Color(0xFF0F172A)
    fun noticeBgColor(dark: Boolean): Color = if (dark) Color(0xD61C1810) else Color(0xD8FFFBEB)
    fun noticeTextColor(dark: Boolean): Color = if (dark) Color.White else Color(0xFF78350F)
}

private val Dark = darkColorScheme(
    primary = Brand.accent,
    onPrimary = Color.White,
    primaryContainer = Color(0xFF26305E),
    onPrimaryContainer = Color(0xFFDDE1FF),
    secondary = Brand.c3,
    onSecondary = Color(0xFF00363D),
    secondaryContainer = Color(0xFF173A45),
    onSecondaryContainer = Color(0xFFB8EEF7),
    background = Color(0xFF090B11),
    onBackground = Color(0xFFEEF1F8),
    surface = Color(0xFF090B11),
    onSurface = Color(0xFFEEF1F8),
    surfaceVariant = Color(0xFF191E2C),
    onSurfaceVariant = Color(0xFFB8C0D6),
    surfaceContainerLowest = Color(0xFF06080D),
    surfaceContainerLow = Color(0xFF0F121B),
    surfaceContainer = Color(0xFF141824),
    surfaceContainerHigh = Color(0xFF1B2030),
    surfaceContainerHighest = Color(0xFF232A3E),
    outline = Color(0xFF3C445B),
    outlineVariant = Color(0xFF252C3F),
    error = Brand.bad,
    onError = Color.White,
    errorContainer = Color(0xFF4A1A22),
    onErrorContainer = Color(0xFFFFDADC),
)

private val Light = lightColorScheme(
    primary = Color(0xFF4256E0),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFDEE1FF),
    onPrimaryContainer = Color(0xFF00105B),
    secondary = Color(0xFF00838F),
    secondaryContainer = Color(0xFFCCF2F7),
    onSecondaryContainer = Color(0xFF002024),
    background = Color(0xFFF3F5FA),
    onBackground = Color(0xFF111420),
    surface = Color(0xFFF3F5FA),
    onSurface = Color(0xFF111420),
    surfaceVariant = Color(0xFFE6EAF4),
    onSurfaceVariant = Color(0xFF3F4A60),
    surfaceContainerLowest = Color.White,
    surfaceContainerLow = Color(0xFFFAFBFD),
    surfaceContainer = Color.White,
    surfaceContainerHigh = Color(0xFFEEF1F8),
    surfaceContainerHighest = Color(0xFFE4E8F3),
    outline = Color(0xFF6B748C),
    outlineVariant = Color(0xFFD5DCEB),
    error = Color(0xFFBE123C),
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
