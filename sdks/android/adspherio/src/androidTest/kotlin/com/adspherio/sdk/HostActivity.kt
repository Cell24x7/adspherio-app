package com.adspherio.sdk

import android.app.Activity
import android.os.Bundle
import android.widget.LinearLayout

/** An empty screen the instrumented tests put ad views in. */
class HostActivity : Activity() {
    lateinit var column: LinearLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        setContentView(column)
    }
}
