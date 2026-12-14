package com.adspherio.sdk.banner

/** App banner sizes in dp (plan 15 U2). 728×90 is for tablets. */
public class AdSize private constructor(public val width: Int, public val height: Int) {
    override fun equals(other: Any?): Boolean = other is AdSize && other.width == width && other.height == height

    override fun hashCode(): Int = width * 31 + height

    override fun toString(): String = "${width}x$height"

    public companion object {
        @JvmField
        public val BANNER_320x50: AdSize = AdSize(320, 50)

        @JvmField
        public val BANNER_320x100: AdSize = AdSize(320, 100)

        @JvmField
        public val BANNER_300x250: AdSize = AdSize(300, 250)

        @JvmField
        public val BANNER_728x90: AdSize = AdSize(728, 90)

        internal fun fromIndex(index: Int): AdSize = when (index) {
            1 -> BANNER_320x100
            2 -> BANNER_300x250
            3 -> BANNER_728x90
            else -> BANNER_320x50
        }
    }
}
