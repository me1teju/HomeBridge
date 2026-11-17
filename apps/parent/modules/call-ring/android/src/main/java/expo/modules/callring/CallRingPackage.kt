package expo.modules.callring

import android.content.Context
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

// Registers CallRingActivityListener with the app. Expo finds this class only
// because the FILE name ends in "Package" (and it imports
// expo.modules.core.interfaces.Package); keep it in its own file.
class CallRingPackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context): List<ReactActivityLifecycleListener> =
    listOf(CallRingActivityListener())
}
