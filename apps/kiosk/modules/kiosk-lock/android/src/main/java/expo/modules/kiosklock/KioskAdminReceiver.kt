package expo.modules.kiosklock

import android.app.admin.DeviceAdminReceiver

// Android needs this (empty) receiver so the kiosk app can be the Device Owner.
class KioskAdminReceiver : DeviceAdminReceiver()
