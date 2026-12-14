package com.workbench.mobile

import android.app.Application
import com.workbench.mobile.update.UpdateManager

class WorkbenchApp : Application() {
    override fun onCreate() {
        super.onCreate()
        UpdateManager.init(this)
        com.workbench.mobile.cache.OfflineCache.init(filesDir)
    }
}
