package com.workbench.mobile

import android.app.Application
import com.workbench.mobile.update.UpdateManager

class WorkbenchApp : Application() {
    override fun onCreate() {
        super.onCreate()
        UpdateManager.init(this)
    }
}
