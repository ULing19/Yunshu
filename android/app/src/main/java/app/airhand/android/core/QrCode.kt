package app.airhand.android.core

import android.graphics.Bitmap
import android.graphics.Color

/**
 * 零依赖纯 Kotlin 二维码矩阵生成器（Byte 模式，ECC-M，版本 1..16，支持最多 ~450 字节 UTF-8）。
 * 与桌面端 `client/src/lib/qr.ts` 使用相同的标准 QR 编码规则，无需额外第三方依赖。
 */
object QrCode {
    private val GF_EXP = IntArray(512)
    private val GF_LOG = IntArray(256)

    init {
        var x = 1
        for (i in 0 until 255) {
            GF_EXP[i] = x
            GF_LOG[x] = i
            x = x shl 1
            if (x and 0x100 != 0) x = x xor 0x11d
        }
        for (i in 255 until 512) {
            GF_EXP[i] = GF_EXP[i - 255]
        }
    }

    private fun gfMul(a: Int, b: Int): Int =
        if (a == 0 || b == 0) 0 else GF_EXP[GF_LOG[a] + GF_LOG[b]]

    private fun rsGenPoly(degree: Int): IntArray {
        var poly = intArrayOf(1)
        for (i in 0 until degree) {
            val next = IntArray(poly.size + 1)
            val factor = GF_EXP[i]
            for (j in poly.indices) {
                next[j] = next[j] xor poly[j]
                next[j + 1] = next[j + 1] xor gfMul(poly[j], factor)
            }
            poly = next
        }
        return poly
    }

    private fun rsCompute(data: IntArray, ecCount: Int): IntArray {
        val gen = rsGenPoly(ecCount)
        val res = IntArray(ecCount)
        for (b in data) {
            val factor = b xor res[0]
            System.arraycopy(res, 1, res, 0, ecCount - 1)
            res[ecCount - 1] = 0
            if (factor != 0) {
                for (j in 0 until ecCount) {
                    res[j] = res[j] xor gfMul(gen[j + 1], factor)
                }
            }
        }
        return res
    }

    private data class VersionSpec(
        val ver: Int,
        val totalCodewords: Int,
        val ecPerBlock: Int,
        val g1Blocks: Int,
        val g1Data: Int,
        val g2Blocks: Int,
        val g2Data: Int,
        val align: IntArray,
    ) {
        val dataCodewords: Int get() = g1Blocks * g1Data + g2Blocks * g2Data
    }

    // ECC Level M (15% 纠错), Versions 1..16
    private val VERSIONS = arrayOf(
        VersionSpec(1, 26, 10, 1, 16, 0, 0, intArrayOf()),
        VersionSpec(2, 44, 16, 1, 28, 0, 0, intArrayOf(6, 18)),
        VersionSpec(3, 70, 26, 1, 44, 0, 0, intArrayOf(6, 22)),
        VersionSpec(4, 100, 18, 2, 32, 0, 0, intArrayOf(6, 26)),
        VersionSpec(5, 134, 24, 2, 43, 0, 0, intArrayOf(6, 30)),
        VersionSpec(6, 172, 16, 4, 27, 0, 0, intArrayOf(6, 34)),
        VersionSpec(7, 196, 18, 4, 31, 0, 0, intArrayOf(6, 22, 38)),
        VersionSpec(8, 242, 22, 2, 38, 2, 39, intArrayOf(6, 24, 42)),
        VersionSpec(9, 292, 22, 3, 36, 2, 37, intArrayOf(6, 26, 46)),
        VersionSpec(10, 346, 26, 4, 43, 1, 44, intArrayOf(6, 28, 50)),
        VersionSpec(11, 404, 30, 1, 50, 4, 51, intArrayOf(6, 30, 54)),
        VersionSpec(12, 466, 22, 6, 36, 2, 37, intArrayOf(6, 32, 58)),
        VersionSpec(13, 532, 22, 8, 37, 1, 38, intArrayOf(6, 34, 62)),
        VersionSpec(14, 581, 24, 4, 40, 5, 41, intArrayOf(6, 26, 46, 66)),
        VersionSpec(15, 655, 24, 5, 41, 5, 42, intArrayOf(6, 26, 48, 70)),
        VersionSpec(16, 733, 28, 7, 45, 3, 46, intArrayOf(6, 26, 50, 74)),
    )

    // Version info bits for versions 7..16 (18-bit BCH(18,6))
    private fun versionInfoBits(ver: Int): Int {
        var d = ver shl 12
        var rem = d
        for (i in 17 downTo 12) {
            if ((rem ushr i) and 1 != 0) rem = rem xor (0x1f25 shl (i - 12))
        }
        return d or rem
    }

    // Format info bits for ECC-M (00) + mask (0..7)
    private fun formatInfoBits(mask: Int): Int {
        val data = (0b00 shl 3) or (mask and 0x7)
        var rem = data shl 10
        for (i in 14 downTo 10) {
            if ((rem ushr i) and 1 != 0) rem = rem xor (0x537 shl (i - 10))
        }
        return ((data shl 10) or rem) xor 0x5412
    }

    /** 将文本编码为方阵（true = 深色模块，false = 浅色模块）。文本为空或过长时返回空数组。 */
    fun encodeMatrix(text: String): Array<BooleanArray> {
        if (text.isEmpty()) return emptyArray()
        val bytes = text.toByteArray(Charsets.UTF_8)
        val spec = VERSIONS.firstOrNull { v ->
            val lenBits = if (v.ver <= 9) 8 else 16
            val needBits = 4 + lenBits + bytes.size * 8
            needBits <= v.dataCodewords * 8
        } ?: return emptyArray()

        val bits = ArrayList<Int>(spec.dataCodewords * 8)
        fun pushBits(value: Int, count: Int) {
            for (i in count - 1 downTo 0) bits.add((value ushr i) and 1)
        }
        // Byte mode indicator = 0100
        pushBits(0b0100, 4)
        pushBits(bytes.size, if (spec.ver <= 9) 8 else 16)
        for (b in bytes) pushBits(b.toInt() and 0xff, 8)
        val maxBits = spec.dataCodewords * 8
        val term = minOf(4, maxBits - bits.size)
        repeat(term) { bits.add(0) }
        while (bits.size % 8 != 0) bits.add(0)
        var padIdx = 0
        while (bits.size < maxBits) {
            pushBits(if (padIdx % 2 == 0) 0xEC else 0x11, 8)
            padIdx++
        }

        val dataCw = IntArray(spec.dataCodewords) { i ->
            var v = 0
            for (b in 0 until 8) v = (v shl 1) or bits[i * 8 + b]
            v
        }

        val dataBlocks = ArrayList<IntArray>()
        val ecBlocks = ArrayList<IntArray>()
        var offset = 0
        repeat(spec.g1Blocks) {
            val block = dataCw.copyOfRange(offset, offset + spec.g1Data)
            offset += spec.g1Data
            dataBlocks.add(block)
            ecBlocks.add(rsCompute(block, spec.ecPerBlock))
        }
        repeat(spec.g2Blocks) {
            val block = dataCw.copyOfRange(offset, offset + spec.g2Data)
            offset += spec.g2Data
            dataBlocks.add(block)
            ecBlocks.add(rsCompute(block, spec.ecPerBlock))
        }

        val finalCw = ArrayList<Int>(spec.totalCodewords)
        val maxDataLen = maxOf(spec.g1Data, spec.g2Data)
        for (i in 0 until maxDataLen) {
            for (blk in dataBlocks) if (i < blk.size) finalCw.add(blk[i])
        }
        for (i in 0 until spec.ecPerBlock) {
            for (ec in ecBlocks) finalCw.add(ec[i])
        }

        val n = spec.ver * 4 + 17
        val mat = Array(n) { BooleanArray(n) }
        val reserved = Array(n) { BooleanArray(n) }

        fun setMod(r: Int, c: Int, dark: Boolean) {
            mat[r][c] = dark
            reserved[r][c] = true
        }

        fun placeFinder(r0: Int, c0: Int) {
            for (dr in -1..7) {
                for (dc in -1..7) {
                    val r = r0 + dr
                    val c = c0 + dc
                    if (r !in 0 until n || c !in 0 until n) continue
                    val dark = dr in 0..6 && dc in 0..6 && (
                        dr == 0 || dr == 6 || dc == 0 || dc == 6 || (dr in 2..4 && dc in 2..4)
                    )
                    setMod(r, c, dark)
                }
            }
        }
        placeFinder(0, 0)
        placeFinder(0, n - 7)
        placeFinder(n - 7, 0)

        // Timing patterns
        for (i in 8 until n - 8) {
            if (!reserved[6][i]) setMod(6, i, i % 2 == 0)
            if (!reserved[i][6]) setMod(i, 6, i % 2 == 0)
        }

        // Alignment patterns (skip only the 3 finder corners; row/col 6 timing overlap is intentional per ISO 18004)
        for (ar in spec.align) {
            for (ac in spec.align) {
                val nearTopLeft = ar <= 8 && ac <= 8
                val nearTopRight = ar <= 8 && ac >= n - 9
                val nearBottomLeft = ar >= n - 9 && ac <= 8
                if (nearTopLeft || nearTopRight || nearBottomLeft) continue
                for (dr in -2..2) {
                    for (dc in -2..2) {
                        val dark = maxOf(kotlin.math.abs(dr), kotlin.math.abs(dc)) != 1
                        setMod(ar + dr, ac + dc, dark)
                    }
                }
            }
        }

        // Dark module & reserve format info areas
        setMod(4 * spec.ver + 9, 8, true)
        for (i in 0..8) {
            if (i != 6) {
                reserved[8][i] = true
                reserved[i][8] = true
            }
        }
        for (i in 0..7) {
            reserved[8][n - 1 - i] = true
            reserved[n - 1 - i][8] = true
        }
        if (spec.ver >= 7) {
            val vBits = versionInfoBits(spec.ver)
            for (i in 0 until 18) {
                val dark = ((vBits ushr i) and 1) != 0
                val a = i / 3
                val b = n - 11 + (i % 3)
                setMod(a, b, dark)
                setMod(b, a, dark)
            }
        }

        // Place data bits in zigzag
        val bitStream = BooleanArray(finalCw.size * 8)
        for (i in finalCw.indices) {
            val v = finalCw[i]
            for (b in 0 until 8) {
                bitStream[i * 8 + b] = ((v ushr (7 - b)) and 1) != 0
            }
        }
        var bitIdx = 0
        var col = n - 1
        var upward = true
        while (col > 0) {
            if (col == 6) col--
            for (step in 0 until n) {
                val row = if (upward) n - 1 - step else step
                for (dx in 0..1) {
                    val c = col - dx
                    if (!reserved[row][c]) {
                        mat[row][c] = bitIdx < bitStream.size && bitStream[bitIdx++]
                    }
                }
            }
            col -= 2
            upward = !upward
        }

        // Pick best mask (0..7) by penalty score
        var bestMask = 0
        var bestScore = Int.MAX_VALUE
        var bestMat = mat
        for (mask in 0..7) {
            val candidate = Array(n) { r ->
                BooleanArray(n) { c ->
                    val invert = !reserved[r][c] && maskBit(mask, r, c)
                    if (invert) !mat[r][c] else mat[r][c]
                }
            }
            writeFormat(candidate, n, formatInfoBits(mask))
            val score = penaltyScore(candidate, n)
            if (score < bestScore) {
                bestScore = score
                bestMask = mask
                bestMat = candidate
            }
        }
        // bestMask already applied in bestMat
        @Suppress("UNUSED_VARIABLE")
        val unused = bestMask
        return bestMat
    }

    private fun maskBit(mask: Int, r: Int, c: Int): Boolean = when (mask) {
        0 -> (r + c) % 2 == 0
        1 -> r % 2 == 0
        2 -> c % 3 == 0
        3 -> (r + c) % 3 == 0
        4 -> (r / 2 + c / 3) % 2 == 0
        5 -> (r * c) % 2 + (r * c) % 3 == 0
        6 -> ((r * c) % 2 + (r * c) % 3) % 2 == 0
        else -> ((r + c) % 2 + (r * c) % 3) % 2 == 0
    }

    private fun writeFormat(mat: Array<BooleanArray>, n: Int, fmt: Int) {
        fun bit(i: Int) = ((fmt ushr i) and 1) != 0
        // Around top-left
        for (i in 0..5) mat[8][i] = bit(14 - i)
        mat[8][7] = bit(8)
        mat[8][8] = bit(7)
        mat[7][8] = bit(6)
        for (i in 0..5) mat[5 - i][8] = bit(5 - i)
        // Top-right & bottom-left
        for (i in 0..7) mat[8][n - 1 - i] = bit(i)
        for (i in 0..6) mat[n - 1 - i][8] = bit(14 - i)
    }

    private fun penaltyScore(mat: Array<BooleanArray>, n: Int): Int {
        var score = 0
        for (r in 0 until n) {
            var run = 1
            for (c in 1 until n) {
                if (mat[r][c] == mat[r][c - 1]) {
                    run++
                } else {
                    if (run >= 5) score += 3 + (run - 5)
                    run = 1
                }
            }
            if (run >= 5) score += 3 + (run - 5)
        }
        for (c in 0 until n) {
            var run = 1
            for (r in 1 until n) {
                if (mat[r][c] == mat[r - 1][c]) {
                    run++
                } else {
                    if (run >= 5) score += 3 + (run - 5)
                    run = 1
                }
            }
            if (run >= 5) score += 3 + (run - 5)
        }
        for (r in 0 until n - 1) {
            for (c in 0 until n - 1) {
                val v = mat[r][c]
                if (v == mat[r][c + 1] && v == mat[r + 1][c] && v == mat[r + 1][c + 1]) score += 3
            }
        }
        var dark = 0
        for (r in 0 until n) for (c in 0 until n) if (mat[r][c]) dark++
        val pct = (dark * 100) / (n * n)
        score += (kotlin.math.abs(pct - 50) / 5) * 10
        return score
    }

    /** 渲染为清晰锐利（无锯齿模糊）的 ARGB_8888 位图。 */
    fun toBitmap(text: String, pixelSize: Int = 512, quietZone: Int = 2): Bitmap? {
        val mat = encodeMatrix(text)
        if (mat.isEmpty()) return null
        val n = mat.size
        val total = n + quietZone * 2
        val scale = maxOf(1, pixelSize / total)
        val dim = total * scale
        val pixels = IntArray(dim * dim) { Color.WHITE }
        val darkColor = Color.rgb(15, 23, 42)
        for (r in 0 until n) {
            for (c in 0 until n) {
                if (!mat[r][c]) continue
                val y0 = (r + quietZone) * scale
                val x0 = (c + quietZone) * scale
                for (dy in 0 until scale) {
                    val rowOff = (y0 + dy) * dim + x0
                    for (dx in 0 until scale) {
                        pixels[rowOff + dx] = darkColor
                    }
                }
            }
        }
        return Bitmap.createBitmap(pixels, dim, dim, Bitmap.Config.ARGB_8888)
    }
}
