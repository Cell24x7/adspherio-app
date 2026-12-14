package com.adspherio.sdk.nativead

import android.content.Context
import android.util.AttributeSet
import android.util.TypedValue
import android.widget.TextView

/**
 * The required "Sponsored" / "Ad" label of a native ad (plan 15 K3, L1). The SDK writes its text;
 * the app styles it but cannot hide it, make it transparent or change the words. A native ad
 * whose label is not on screen never becomes viewable.
 */
public class AdLabelView @JvmOverloads public constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0,
) : TextView(context, attrs, defStyleAttr) {
    private var label: CharSequence? = null

    internal fun setLabel(text: String) {
        label = text
        super.setText(text, BufferType.NORMAL)
        if (textSize < TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, MIN_TEXT_SP, resources.displayMetrics)) {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, MIN_TEXT_SP)
        }
    }

    override fun setText(text: CharSequence?, type: BufferType?) {
        // `label` is null while TextView's constructor runs.
        @Suppress("UNNECESSARY_SAFE_CALL")
        super.setText(label ?: text, type)
    }

    override fun setVisibility(visibility: Int) {
        super.setVisibility(VISIBLE)
    }

    override fun setAlpha(alpha: Float) {
        super.setAlpha(1f)
    }

    private companion object {
        const val MIN_TEXT_SP = 10f
    }
}
