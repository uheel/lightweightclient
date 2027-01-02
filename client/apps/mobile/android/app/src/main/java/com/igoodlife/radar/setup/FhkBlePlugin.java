package com.igoodlife.radar.setup;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothStatusCodes;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.IOException;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 原生 Android BLE 配网与附近 Wi-Fi 扫描插件（对接 FHK 雷达 0xFF00 GATT 协议）。
 */
@CapacitorPlugin(
    name = "FhkBle",
    permissions = {
        @Permission(
            alias = "bluetooth",
            strings = { Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT }
        ),
        @Permission(
            alias = "location",
            strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }
        ),
        @Permission(
            alias = "localNetwork",
            strings = { Manifest.permission.ACCESS_LOCAL_NETWORK }
        )
    }
)
public class FhkBlePlugin extends Plugin {

    private static final String TAG = "FhkBlePlugin";
    private static final int ANDROID_17_API_LEVEL = 37;
    private static final UUID CCCD_UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static final String DEFAULT_SERVICE_UUID = "0000ff00-0000-1000-8000-00805f9b34fb";
    private static final String DEFAULT_NOTIFY_UUID = "0000ff01-0000-1000-8000-00805f9b34fb";
    private static final String DEFAULT_WRITE_UUID = "0000ff02-0000-1000-8000-00805f9b34fb";
    private static final long DISCOVERY_CACHE_TTL_MS = 60_000L;

    private static final class CachedBleDevice {
        final BluetoothDevice device;
        final String name;
        final long seenAtMs;

        CachedBleDevice(BluetoothDevice device, String name, long seenAtMs) {
            this.device = device;
            this.name = name;
            this.seenAtMs = seenAtMs;
        }
    }

    private final Object lock = new Object();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService probeExecutor = Executors.newSingleThreadExecutor();
    private final Map<String, CachedBleDevice> discoveredDevices = new LinkedHashMap<>();

    private BluetoothGatt activeGatt;
    private BluetoothGattCharacteristic writeChar;
    private BluetoothGattCharacteristic notifyChar;
    private boolean manualDisconnect = false;
    private boolean servicesDiscoveryStarted = false;
    private int currentConnectAttempt = 0;

    private PluginCall pendingConnectCall;
    private PluginCall pendingWriteCall;
    private String pendingServiceUuid = DEFAULT_SERVICE_UUID;
    private String pendingWriteUuid = DEFAULT_WRITE_UUID;
    private String pendingNotifyUuid = DEFAULT_NOTIFY_UUID;
    private int pendingMtu = 512;
    private BluetoothDevice pendingTargetDevice;
    private String pendingTargetName;

    private Runnable connectTimeoutRunnable;
    private Runnable mtuFallbackRunnable;
    private Runnable writeTimeoutRunnable;

    private ScanCallback nearbyScanCallback;
    private Runnable nearbyScanTimeoutRunnable;

    private ScanCallback targetScanCallback;
    private Runnable targetScanTimeoutRunnable;

    private BluetoothAdapter getBluetoothAdapter() {
        Context ctx = getContext();
        if (ctx == null) return null;
        BluetoothManager mgr = (BluetoothManager) ctx.getSystemService(Context.BLUETOOTH_SERVICE);
        return mgr != null ? mgr.getAdapter() : null;
    }

    private boolean hasBlePermissions() {
        Context ctx = getContext();
        if (ctx == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return (
                ContextCompat.checkSelfPermission(ctx, Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED &&
                ContextCompat.checkSelfPermission(ctx, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED
            );
        }
        return ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasLocationPermission() {
        Context ctx = getContext();
        if (ctx == null) return false;
        return ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasLocalNetworkPermission() {
        if (Build.VERSION.SDK_INT < ANDROID_17_API_LEVEL) return true;
        Context ctx = getContext();
        if (ctx == null) return false;
        return ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void getLocalNetworkPermissionStatus(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", hasLocalNetworkPermission());
        ret.put("required", Build.VERSION.SDK_INT >= ANDROID_17_API_LEVEL);
        ret.put("androidSdk", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestLocalNetworkPermission(PluginCall call) {
        if (hasLocalNetworkPermission()) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            ret.put("required", Build.VERSION.SDK_INT >= ANDROID_17_API_LEVEL);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("localNetwork", call, "onLocalNetworkPermissionResult");
    }

    @PermissionCallback
    private void onLocalNetworkPermissionResult(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", hasLocalNetworkPermission());
        ret.put("required", Build.VERSION.SDK_INT >= ANDROID_17_API_LEVEL);
        call.resolve(ret);
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        try {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("上下文不可用");
                return;
            }
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.fromParts("package", ctx.getPackageName(), null));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("无法打开应用设置: " + e.getMessage());
        }
    }

    private boolean isLocationEnabled() {
        Context ctx = getContext();
        if (ctx == null) return true;
        try {
            LocationManager lm = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
            if (lm == null) return true;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                return lm.isLocationEnabled();
            }
            return (
                lm.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
                lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
            );
        } catch (Exception ignored) {
            return true;
        }
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        Context ctx = getContext();
        boolean supported = ctx != null && ctx.getPackageManager().hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE);
        BluetoothAdapter adapter = getBluetoothAdapter();
        boolean enabled = adapter != null && adapter.isEnabled();
        JSObject ret = new JSObject();
        ret.put("supported", supported && adapter != null);
        ret.put("bluetoothEnabled", enabled);
        ret.put("permissionsGranted", hasBlePermissions());
        ret.put("locationEnabled", isLocationEnabled());
        ret.put("androidSdk", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestBlePermissions(PluginCall call) {
        if (hasBlePermissions()) {
            resolvePermissionStatus(call);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            requestPermissionForAlias("bluetooth", call, "onBlePermissionsResult");
        } else {
            requestPermissionForAlias("location", call, "onBlePermissionsResult");
        }
    }

    @PermissionCallback
    private void onBlePermissionsResult(PluginCall call) {
        resolvePermissionStatus(call);
    }

    private void resolvePermissionStatus(PluginCall call) {
        BluetoothAdapter adapter = getBluetoothAdapter();
        JSObject ret = new JSObject();
        ret.put("granted", hasBlePermissions());
        ret.put("bluetoothEnabled", adapter != null && adapter.isEnabled());
        call.resolve(ret);
    }

    @PluginMethod
    public void openBluetoothSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_BLUETOOTH_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("无法打开蓝牙设置: " + e.getMessage());
        }
    }

    @PluginMethod
    public void openLocationSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("无法打开定位设置: " + e.getMessage());
        }
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void startScan(PluginCall call) {
        if (!hasBlePermissions()) {
            call.reject("未授予蓝牙权限");
            return;
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S && !isLocationEnabled()) {
            call.reject("系统定位开关未打开，请先开启手机位置信息后再扫描蓝牙");
            return;
        }
        BluetoothAdapter adapter = getBluetoothAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            call.reject("蓝牙未开启，请先打开手机蓝牙");
            return;
        }
        BluetoothLeScanner scanner = adapter.getBluetoothLeScanner();
        if (scanner == null) {
            call.reject("当前设备不支持 BLE 扫描");
            return;
        }

        final String namePrefix = call.getString("namePrefix", "FHK_");
        final String serviceUuidFilter = call.getString("serviceUuid", DEFAULT_SERVICE_UUID);
        final boolean showAll = Boolean.TRUE.equals(call.getBoolean("showAll", false));
        final int timeoutMs = call.getInt("timeoutMs", 20000);

        stopNearbyScanInternal();

        ScanCallback cb = new ScanCallback() {
            @Override
            public void onScanResult(int callbackType, ScanResult result) {
                if (result == null || result.getDevice() == null) return;
                BluetoothDevice dev = result.getDevice();
                String name = dev.getName();
                if ((name == null || name.isEmpty()) && result.getScanRecord() != null) {
                    name = result.getScanRecord().getDeviceName();
                }
                boolean matchesService = false;
                if (serviceUuidFilter != null && !serviceUuidFilter.isEmpty() && result.getScanRecord() != null) {
                    List<ParcelUuid> uuids = result.getScanRecord().getServiceUuids();
                    if (uuids != null) {
                        for (ParcelUuid pu : uuids) {
                            if (pu != null && pu.getUuid() != null && pu.getUuid().toString().equalsIgnoreCase(serviceUuidFilter)) {
                                matchesService = true;
                                break;
                            }
                        }
                    }
                }
                boolean matchesPrefix =
                    showAll
                        ? (name != null && !name.trim().isEmpty())
                        : (namePrefix == null || namePrefix.isEmpty() || (name != null && name.startsWith(namePrefix)));
                if (!matchesPrefix && !matchesService) {
                    return;
                }

                String address = dev.getAddress();
                recordDiscoveredDevice(dev, name);
                JSObject payload = new JSObject();
                payload.put("id", address);
                payload.put("mac", address);
                if (name != null) payload.put("name", name);
                payload.put("rssi", result.getRssi());
                payload.put("matchesService", matchesService);
                notifyListeners("bleDeviceFound", payload);
            }

            @Override
            public void onScanFailed(int errorCode) {
                Log.e(TAG, "Nearby BLE scan failed, code=" + errorCode);
                JSObject err = new JSObject();
                err.put("code", errorCode);
                err.put("message", "蓝牙扫描启动失败 (code=" + errorCode + ")");
                notifyListeners("bleScanError", err);
            }
        };

        synchronized (lock) {
            nearbyScanCallback = cb;
            nearbyScanTimeoutRunnable = () -> {
                stopNearbyScanInternal();
                notifyListeners("bleScanStopped", new JSObject());
            };
        }

        try {
            ScanSettings settings = new ScanSettings.Builder()
                .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                .build();
            scanner.startScan(null, settings, cb);
            if (timeoutMs > 0) {
                mainHandler.postDelayed(nearbyScanTimeoutRunnable, timeoutMs);
            }
            call.resolve();
        } catch (Exception e) {
            stopNearbyScanInternal();
            call.reject("启动蓝牙扫描失败: " + e.getMessage());
        }
    }

    @PluginMethod
    public void stopScan(PluginCall call) {
        stopNearbyScanInternal();
        call.resolve();
    }

    @SuppressLint("MissingPermission")
    private void stopNearbyScanInternal() {
        ScanCallback cb;
        Runnable timeout;
        synchronized (lock) {
            cb = nearbyScanCallback;
            nearbyScanCallback = null;
            timeout = nearbyScanTimeoutRunnable;
            nearbyScanTimeoutRunnable = null;
        }
        if (timeout != null) mainHandler.removeCallbacks(timeout);
        if (cb != null) {
            try {
                BluetoothAdapter adapter = getBluetoothAdapter();
                BluetoothLeScanner scanner = adapter != null ? adapter.getBluetoothLeScanner() : null;
                if (scanner != null && hasBlePermissions()) {
                    scanner.stopScan(cb);
                }
            } catch (Exception ignored) {}
        }
    }

    @SuppressLint("MissingPermission")
    private void stopTargetScanInternal() {
        ScanCallback cb;
        Runnable timeout;
        synchronized (lock) {
            cb = targetScanCallback;
            targetScanCallback = null;
            timeout = targetScanTimeoutRunnable;
            targetScanTimeoutRunnable = null;
        }
        if (timeout != null) mainHandler.removeCallbacks(timeout);
        if (cb != null) {
            try {
                BluetoothAdapter adapter = getBluetoothAdapter();
                BluetoothLeScanner scanner = adapter != null ? adapter.getBluetoothLeScanner() : null;
                if (scanner != null && hasBlePermissions()) {
                    scanner.stopScan(cb);
                }
            } catch (Exception ignored) {}
        }
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void connect(PluginCall call) {
        if (!hasBlePermissions()) {
            call.reject("未授予蓝牙权限");
            return;
        }
        BluetoothAdapter adapter = getBluetoothAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            call.reject("蓝牙未开启，请先打开手机蓝牙");
            return;
        }

        final String deviceId = normalizeMac(call.getString("deviceId"));
        final String deviceName = call.getString("deviceName");
        final String serviceUuid = call.getString("serviceUuid", DEFAULT_SERVICE_UUID);
        final String writeUuid = call.getString("writeUuid", DEFAULT_WRITE_UUID);
        final String notifyUuid = call.getString("notifyUuid", DEFAULT_NOTIFY_UUID);
        final int mtu = call.getInt("mtu", 512);
        final int timeoutMs = call.getInt("timeoutMs", 15000);

        if ((deviceId == null || deviceId.isEmpty()) && (deviceName == null || deviceName.trim().isEmpty())) {
            call.reject("缺少蓝牙 MAC 地址或设备名称");
            return;
        }

        stopNearbyScanInternal();
        stopTargetScanInternal();
        closeGattInternal(true);

        synchronized (lock) {
            pendingConnectCall = call;
            pendingServiceUuid = serviceUuid;
            pendingWriteUuid = writeUuid;
            pendingNotifyUuid = notifyUuid;
            pendingMtu = mtu;
            pendingTargetDevice = null;
            pendingTargetName = deviceName != null ? deviceName.trim() : null;
            manualDisconnect = false;
            servicesDiscoveryStarted = false;
            currentConnectAttempt = 0;

            connectTimeoutRunnable = () -> {
                stopTargetScanInternal();
                closeGattInternal(true);
                rejectPendingConnect("蓝牙连接超时，请确认雷达已通电并处于蓝灯闪烁配网模式");
            };
            mainHandler.postDelayed(connectTimeoutRunnable, timeoutMs);
        }

        // 先留 200ms 给系统释放可能残留的旧 GATT 连接
        mainHandler.postDelayed(() -> {
            synchronized (lock) {
                if (pendingConnectCall == null) return;
            }
            CachedBleDevice cached = findCachedDevice(deviceId, pendingTargetName);
            if (cached != null) {
                connectToBluetoothDevice(cached.device);
                return;
            }
            boolean canScan =
                adapter.getBluetoothLeScanner() != null &&
                (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S || isLocationEnabled());
            if (canScan) {
                scanAndConnectTarget(adapter, deviceId, pendingTargetName, timeoutMs);
                return;
            }
            if (deviceId != null && BluetoothAdapter.checkBluetoothAddress(deviceId)) {
                try {
                    BluetoothDevice device = adapter.getRemoteDevice(deviceId);
                    connectToBluetoothDevice(device);
                } catch (Exception e) {
                    closeGattInternal(true);
                    rejectPendingConnect("无法解析蓝牙地址 " + deviceId + ": " + e.getMessage());
                }
            } else {
                rejectPendingConnect("当前设备不支持 BLE 扫描或未开启定位服务");
            }
        }, 200);
    }

    private void recordDiscoveredDevice(BluetoothDevice device, String name) {
        if (device == null) return;
        String addr = device.getAddress();
        if (addr == null || addr.isEmpty()) return;
        String key = addr.toUpperCase(Locale.US);
        synchronized (lock) {
            discoveredDevices.put(key, new CachedBleDevice(device, name, System.currentTimeMillis()));
        }
    }

    private CachedBleDevice findCachedDevice(String targetMac, String targetName) {
        long now = System.currentTimeMillis();
        String macUpper = targetMac != null ? targetMac.trim().toUpperCase(Locale.US) : null;
        String macCompact = macUpper != null ? macUpper.replace(":", "") : null;
        String nameLower = targetName != null ? targetName.trim().toLowerCase(Locale.US) : null;
        synchronized (lock) {
            discoveredDevices.entrySet().removeIf(entry -> now - entry.getValue().seenAtMs > DISCOVERY_CACHE_TTL_MS);
            if (macUpper != null) {
                CachedBleDevice direct = discoveredDevices.get(macUpper);
                if (direct != null) return direct;
            }
            for (CachedBleDevice entry : discoveredDevices.values()) {
                if (entry.name == null) continue;
                if (nameLower != null && !nameLower.isEmpty() && entry.name.toLowerCase(Locale.US).equals(nameLower)) {
                    return entry;
                }
                if (macCompact != null && !macCompact.isEmpty() && entry.name.toUpperCase(Locale.US).contains(macCompact)) {
                    return entry;
                }
            }
        }
        return null;
    }

    @SuppressLint("MissingPermission")
    private void scanAndConnectTarget(BluetoothAdapter adapter, String targetMac, String targetName, int timeoutMs) {
        BluetoothLeScanner scanner = adapter.getBluetoothLeScanner();
        if (scanner == null) {
            fallbackConnectByMacOrReject(adapter, targetMac, targetName, "当前设备不支持 BLE 扫描");
            return;
        }
        final String targetMacCompact =
            targetMac != null ? targetMac.replace(":", "").toUpperCase(Locale.US) : null;

        ScanCallback cb = new ScanCallback() {
            @Override
            public void onScanResult(int callbackType, ScanResult result) {
                if (result == null || result.getDevice() == null) return;
                BluetoothDevice dev = result.getDevice();
                String addr = dev.getAddress();
                String name = dev.getName();
                if ((name == null || name.isEmpty()) && result.getScanRecord() != null) {
                    name = result.getScanRecord().getDeviceName();
                }
                recordDiscoveredDevice(dev, name);
                boolean matched =
                    (targetMac != null && addr != null && addr.equalsIgnoreCase(targetMac)) ||
                    (targetName != null && name != null && name.equalsIgnoreCase(targetName)) ||
                    (targetMacCompact != null && name != null && name.toUpperCase(Locale.US).contains(targetMacCompact));
                if (!matched) return;
                synchronized (lock) {
                    if (pendingConnectCall == null || targetScanCallback != this) return;
                }
                stopTargetScanInternal();
                connectToBluetoothDevice(dev);
            }

            @Override
            public void onScanFailed(int errorCode) {
                synchronized (lock) {
                    if (pendingConnectCall == null || targetScanCallback != this) return;
                }
                stopTargetScanInternal();
                fallbackConnectByMacOrReject(adapter, targetMac, targetName, "扫描目标设备失败 (code=" + errorCode + ")");
            }
        };

        int scanTimeoutMs =
            targetMac != null
                ? Math.min(6000, Math.max(3000, timeoutMs - 5000))
                : Math.max(3000, timeoutMs - 500);

        synchronized (lock) {
            if (pendingConnectCall == null) return;
            targetScanCallback = cb;
            targetScanTimeoutRunnable = () -> {
                synchronized (lock) {
                    if (pendingConnectCall == null) return;
                }
                stopTargetScanInternal();
                fallbackConnectByMacOrReject(
                    adapter,
                    targetMac,
                    targetName,
                    "未扫描到蓝牙设备 " + (targetName != null ? targetName : targetMac) + "，请确认设备蓝灯闪烁"
                );
            };
            mainHandler.postDelayed(targetScanTimeoutRunnable, scanTimeoutMs);
        }

        try {
            ScanSettings settings = new ScanSettings.Builder()
                .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                .build();
            scanner.startScan(null, settings, cb);
        } catch (Exception e) {
            stopTargetScanInternal();
            fallbackConnectByMacOrReject(adapter, targetMac, targetName, "扫描目标设备出错: " + e.getMessage());
        }
    }

    private void fallbackConnectByMacOrReject(
        BluetoothAdapter adapter,
        String targetMac,
        String targetName,
        String rejectMessage
    ) {
        if (targetMac != null && BluetoothAdapter.checkBluetoothAddress(targetMac)) {
            try {
                BluetoothDevice device = adapter.getRemoteDevice(targetMac);
                connectToBluetoothDevice(device);
                return;
            } catch (Exception e) {
                closeGattInternal(true);
                rejectPendingConnect("无法解析蓝牙地址 " + targetMac + ": " + e.getMessage());
                return;
            }
        }
        rejectPendingConnect(rejectMessage);
    }

    @SuppressLint("MissingPermission")
    private void connectToBluetoothDevice(BluetoothDevice device) {
        Context ctx = getContext();
        if (ctx == null) {
            rejectPendingConnect("上下文不可用");
            return;
        }
        synchronized (lock) {
            if (pendingConnectCall == null) return;
            pendingTargetDevice = device;
            servicesDiscoveryStarted = false;
            currentConnectAttempt++;
            activeGatt = device.connectGatt(ctx, false, gattCallback, BluetoothDevice.TRANSPORT_LE);
            if (activeGatt == null) {
                rejectPendingConnect("发起蓝牙 GATT 连接失败");
            }
        }
    }

    private final BluetoothGattCallback gattCallback = new BluetoothGattCallback() {
        @SuppressLint("MissingPermission")
        @Override
        public void onConnectionStateChange(BluetoothGatt gatt, int status, int newState) {
            Log.d(TAG, "onConnectionStateChange status=" + status + " newState=" + newState);
            if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                synchronized (lock) {
                    if (gatt != activeGatt) return;
                    servicesDiscoveryStarted = false;
                }
                boolean requested = false;
                try {
                    requested = gatt.requestMtu(pendingMtu);
                } catch (Exception e) {
                    Log.w(TAG, "requestMtu failed: " + e.getMessage());
                }
                if (requested) {
                    synchronized (lock) {
                        if (mtuFallbackRunnable != null) mainHandler.removeCallbacks(mtuFallbackRunnable);
                        mtuFallbackRunnable = () -> startServiceDiscoveryOnce(gatt);
                        mainHandler.postDelayed(mtuFallbackRunnable, 2000);
                    }
                } else {
                    startServiceDiscoveryOnce(gatt);
                }
                return;
            }

            if (newState == BluetoothProfile.STATE_DISCONNECTED || status != BluetoothGatt.GATT_SUCCESS) {
                boolean wasConnecting;
                boolean canRetry133 = false;
                BluetoothDevice retryDevice = null;
                boolean isManual;
                synchronized (lock) {
                    if (gatt != activeGatt) {
                        try {
                            gatt.close();
                        } catch (Exception ignored) {}
                        return;
                    }
                    isManual = manualDisconnect;
                    wasConnecting = pendingConnectCall != null;
                    if (wasConnecting && !isManual && status == 133 && currentConnectAttempt == 1 && pendingTargetDevice != null) {
                        canRetry133 = true;
                        retryDevice = pendingTargetDevice;
                    }
                }

                if (canRetry133) {
                    Log.w(TAG, "GATT 133 during connect, retrying once...");
                    closeGattInternal(false);
                    final BluetoothDevice dev = retryDevice;
                    mainHandler.postDelayed(() -> connectToBluetoothDevice(dev), 400);
                    return;
                }

                closeGattInternal(isManual);

                if (wasConnecting) {
                    rejectPendingConnect("连接雷达蓝牙失败 (status=" + status + ")，请确认设备处于配网模式");
                } else {
                    rejectPendingWrite("蓝牙连接已断开");
                    JSObject ev = new JSObject();
                    ev.put("isManual", isManual);
                    ev.put("status", status);
                    notifyListeners("bleDisconnected", ev);
                }
            }
        }

        @Override
        public void onMtuChanged(BluetoothGatt gatt, int mtu, int status) {
            Log.d(TAG, "onMtuChanged mtu=" + mtu + " status=" + status);
            synchronized (lock) {
                if (gatt != activeGatt) return;
                if (mtuFallbackRunnable != null) {
                    mainHandler.removeCallbacks(mtuFallbackRunnable);
                    mtuFallbackRunnable = null;
                }
            }
            startServiceDiscoveryOnce(gatt);
        }

        @SuppressLint("MissingPermission")
        @Override
        public void onServicesDiscovered(BluetoothGatt gatt, int status) {
            synchronized (lock) {
                if (gatt != activeGatt) return;
            }
            if (status != BluetoothGatt.GATT_SUCCESS) {
                closeGattInternal(true);
                rejectPendingConnect("发现蓝牙服务失败 (status=" + status + ")");
                return;
            }

            BluetoothGattService targetService = null;
            for (BluetoothGattService svc : gatt.getServices()) {
                if (svc.getUuid() != null && svc.getUuid().toString().equalsIgnoreCase(pendingServiceUuid)) {
                    targetService = svc;
                    break;
                }
            }
            if (targetService == null) {
                closeGattInternal(true);
                rejectPendingConnect("未找到配网蓝牙服务 (0xFF00)，请确认所选设备为目标雷达");
                return;
            }

            BluetoothGattCharacteristic foundWrite = null;
            BluetoothGattCharacteristic foundNotify = null;
            BluetoothGattCharacteristic fallbackWrite = null;
            BluetoothGattCharacteristic fallbackNotify = null;

            for (BluetoothGattCharacteristic ch : targetService.getCharacteristics()) {
                String uuid = ch.getUuid() != null ? ch.getUuid().toString() : "";
                int props = ch.getProperties();
                if (uuid.equalsIgnoreCase(pendingWriteUuid)) {
                    foundWrite = ch;
                }
                if (uuid.equalsIgnoreCase(pendingNotifyUuid)) {
                    foundNotify = ch;
                }
                if (
                    fallbackWrite == null &&
                    ((props & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0 ||
                        (props & BluetoothGattCharacteristic.PROPERTY_WRITE) != 0)
                ) {
                    fallbackWrite = ch;
                }
                if (
                    fallbackNotify == null &&
                    ((props & BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0 ||
                        (props & BluetoothGattCharacteristic.PROPERTY_INDICATE) != 0)
                ) {
                    fallbackNotify = ch;
                }
            }

            BluetoothGattCharacteristic finalWrite = foundWrite != null ? foundWrite : fallbackWrite;
            BluetoothGattCharacteristic finalNotify = foundNotify != null ? foundNotify : fallbackNotify;

            if (finalWrite == null || finalNotify == null) {
                closeGattInternal(true);
                rejectPendingConnect("未找到可写或通知特征值，无法下发配网数据");
                return;
            }

            synchronized (lock) {
                writeChar = finalWrite;
                notifyChar = finalNotify;
            }

            boolean localOk = gatt.setCharacteristicNotification(finalNotify, true);
            if (!localOk) {
                closeGattInternal(true);
                rejectPendingConnect("开启特征值通知监听失败");
                return;
            }

            BluetoothGattDescriptor cccd = finalNotify.getDescriptor(CCCD_UUID);
            if (cccd == null) {
                resolvePendingConnect(gatt);
                return;
            }

            byte[] enableVal =
                (finalNotify.getProperties() & BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0
                    ? BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                    : BluetoothGattDescriptor.ENABLE_INDICATION_VALUE;

            boolean wroteDesc;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                wroteDesc = gatt.writeDescriptor(cccd, enableVal) == BluetoothStatusCodes.SUCCESS;
            } else {
                cccd.setValue(enableVal);
                wroteDesc = gatt.writeDescriptor(cccd);
            }
            if (!wroteDesc) {
                closeGattInternal(true);
                rejectPendingConnect("订阅蓝牙通知 CCCD 失败");
            }
        }

        @Override
        public void onDescriptorWrite(BluetoothGatt gatt, BluetoothGattDescriptor descriptor, int status) {
            synchronized (lock) {
                if (gatt != activeGatt) return;
            }
            if (status != BluetoothGatt.GATT_SUCCESS) {
                closeGattInternal(true);
                rejectPendingConnect("订阅蓝牙通知失败 (status=" + status + ")");
                return;
            }
            resolvePendingConnect(gatt);
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic, int status) {
            synchronized (lock) {
                if (gatt != activeGatt) return;
            }
            if (status == BluetoothGatt.GATT_SUCCESS) {
                resolvePendingWrite();
            } else {
                rejectPendingWrite("蓝牙写入失败 (status=" + status + ")");
            }
        }

        @Override
        public void onCharacteristicChanged(
            @NonNull BluetoothGatt gatt,
            @NonNull BluetoothGattCharacteristic characteristic,
            @NonNull byte[] value
        ) {
            handleNotificationBytes(value);
        }

        @SuppressWarnings("deprecation")
        @Override
        public void onCharacteristicChanged(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) return;
            byte[] value = characteristic.getValue();
            if (value != null) {
                handleNotificationBytes(value);
            }
        }
    };

    @SuppressLint("MissingPermission")
    private void startServiceDiscoveryOnce(BluetoothGatt gatt) {
        synchronized (lock) {
            if (gatt != activeGatt || servicesDiscoveryStarted) return;
            servicesDiscoveryStarted = true;
            if (mtuFallbackRunnable != null) {
                mainHandler.removeCallbacks(mtuFallbackRunnable);
                mtuFallbackRunnable = null;
            }
        }
        if (!gatt.discoverServices()) {
            closeGattInternal(true);
            rejectPendingConnect("触发蓝牙服务发现失败");
        }
    }

    private void handleNotificationBytes(byte[] value) {
        if (value == null || value.length == 0) return;
        JSObject ev = new JSObject();
        ev.put("base64", Base64.encodeToString(value, Base64.NO_WRAP));
        ev.put("hex", bytesToHex(value));
        ev.put("utf8", new String(value, StandardCharsets.UTF_8));
        notifyListeners("bleNotification", ev);
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void write(PluginCall call) {
        String base64 = call.getString("base64");
        boolean withoutResponse = Boolean.TRUE.equals(call.getBoolean("withoutResponse", true));
        if (base64 == null || base64.isEmpty()) {
            call.reject("写入数据不能为空");
            return;
        }
        byte[] data;
        try {
            data = Base64.decode(base64, Base64.DEFAULT);
        } catch (Exception e) {
            call.reject("Base64 数据解码失败");
            return;
        }

        BluetoothGatt gatt;
        BluetoothGattCharacteristic ch;
        PluginCall staleWriteCall = null;
        int writeType;
        synchronized (lock) {
            gatt = activeGatt;
            ch = writeChar;
            if (gatt == null || ch == null) {
                call.reject("蓝牙未连接或写特征值不可用");
                return;
            }
            int props = ch.getProperties();
            writeType =
                (withoutResponse && (props & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0)
                    ? BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
                    : BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT;
            if (pendingWriteCall != null) {
                staleWriteCall = pendingWriteCall;
                pendingWriteCall = null;
                if (writeTimeoutRunnable != null) {
                    mainHandler.removeCallbacks(writeTimeoutRunnable);
                    writeTimeoutRunnable = null;
                }
            }
            pendingWriteCall = call;
            long fallbackMs = writeType == BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE ? 500L : 3000L;
            writeTimeoutRunnable = this::resolvePendingWrite;
            mainHandler.postDelayed(writeTimeoutRunnable, fallbackMs);
        }
        if (staleWriteCall != null) {
            staleWriteCall.resolve();
        }

        boolean started;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                started = gatt.writeCharacteristic(ch, data, writeType) == BluetoothStatusCodes.SUCCESS;
            } else {
                ch.setWriteType(writeType);
                ch.setValue(data);
                started = gatt.writeCharacteristic(ch);
            }
        } catch (Exception e) {
            rejectPendingWrite("蓝牙写入异常: " + e.getMessage());
            return;
        }

        if (!started) {
            rejectPendingWrite("蓝牙写入请求被系统拒绝");
        }
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        stopTargetScanInternal();
        closeGattInternal(true);
        rejectPendingConnect("连接已取消");
        rejectPendingWrite("蓝牙已断开");
        call.resolve();
    }

    @PluginMethod
    public void scanWifiList(PluginCall call) {
        boolean silent = Boolean.TRUE.equals(call.getBoolean("silent", false));
        if (!hasLocationPermission()) {
            if (silent) {
                JSObject ret = new JSObject();
                ret.put("networks", new JSArray());
                call.resolve(ret);
                return;
            }
            requestPermissionForAlias("location", call, "onWifiLocationPermissionResult");
            return;
        }
        performWifiScan(call);
    }

    @PermissionCallback
    private void onWifiLocationPermissionResult(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED && !hasLocationPermission()) {
            call.reject("扫描附近 Wi-Fi 需要授予位置权限");
            return;
        }
        performWifiScan(call);
    }

    private static final class WifiAgg {
        android.net.wifi.ScanResult best;
        boolean has24G;
        boolean has5G;
    }

    @SuppressLint("MissingPermission")
    @SuppressWarnings("deprecation")
    private void performWifiScan(PluginCall call) {
        try {
            Context ctx = getContext();
            if (ctx == null) {
                call.reject("上下文不可用");
                return;
            }
            WifiManager wifiManager = (WifiManager) ctx.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wifiManager == null) {
                call.reject("当前设备不支持 Wi-Fi 扫描");
                return;
            }
            try {
                wifiManager.startScan();
            } catch (Exception ignored) {
                // Android 9+ 有扫描节流限制，失败时直接读取系统缓存的最近扫描结果
            }
            List<android.net.wifi.ScanResult> results = wifiManager.getScanResults();
            if (results == null || results.isEmpty()) {
                if (!wifiManager.isWifiEnabled()) {
                    call.reject("手机 Wi-Fi 未开启，请先打开 Wi-Fi 后重试");
                    return;
                }
                if (!isLocationEnabled()) {
                    call.reject("系统定位开关未打开，请开启位置信息后再扫描附近 Wi-Fi");
                    return;
                }
            }
            Map<String, WifiAgg> bySsid = new LinkedHashMap<>();
            if (results != null) {
                for (android.net.wifi.ScanResult r : results) {
                    if (r == null || r.SSID == null) continue;
                    String ssid = r.SSID.trim();
                    if (ssid.isEmpty()) continue;
                    boolean curIs24 = r.frequency > 0 && r.frequency < 3000;
                    boolean curIs5 = r.frequency >= 4900;
                    WifiAgg agg = bySsid.get(ssid);
                    if (agg == null) {
                        agg = new WifiAgg();
                        agg.best = r;
                        agg.has24G = curIs24;
                        agg.has5G = curIs5;
                        bySsid.put(ssid, agg);
                    } else {
                        if (curIs24) agg.has24G = true;
                        if (curIs5) agg.has5G = true;
                        boolean oldIs24 = agg.best.frequency > 0 && agg.best.frequency < 3000;
                        // 同名 Wi-Fi 优先保留 2.4GHz（雷达仅支持 2.4GHz），其次保留信号更强者
                        if ((curIs24 && !oldIs24) || (curIs24 == oldIs24 && r.level > agg.best.level)) {
                            agg.best = r;
                        }
                    }
                }
            }
            List<WifiAgg> sorted = new ArrayList<>(bySsid.values());
            sorted.sort(
                Comparator.comparing((WifiAgg a) -> (!a.has24G && a.has5G) ? 1 : 0)
                    .thenComparing((WifiAgg a) -> -a.best.level)
            );
            JSArray arr = new JSArray();
            for (WifiAgg agg : sorted) {
                android.net.wifi.ScanResult r = agg.best;
                JSObject item = new JSObject();
                item.put("ssid", r.SSID.trim());
                item.put("level", r.level);
                item.put("frequency", r.frequency);
                item.put("has24G", agg.has24G);
                item.put("has5G", agg.has5G);
                item.put("is5G", !agg.has24G && agg.has5G);
                item.put("capabilities", r.capabilities != null ? r.capabilities : "");
                arr.put(item);
            }
            JSObject ret = new JSObject();
            ret.put("networks", arr);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("读取附近 Wi-Fi 失败: " + e.getMessage());
        }
    }

    private static boolean isLikelyLocalHost(String rawHost) {
        if (rawHost == null) return false;
        String host = rawHost.trim().toLowerCase(Locale.US);
        if (host.startsWith("[") && host.endsWith("]")) {
            host = host.substring(1, host.length() - 1);
        }
        int zoneIdx = host.indexOf('%');
        if (zoneIdx >= 0) host = host.substring(0, zoneIdx);
        if (host.isEmpty() || host.equals("localhost") || host.equals("::1") || host.startsWith("127.")) {
            return false;
        }
        if (
            host.endsWith(".local") ||
            host.endsWith(".lan") ||
            host.endsWith(".home") ||
            host.endsWith(".internal") ||
            host.endsWith(".localdomain") ||
            !host.contains(".")
        ) {
            return !host.contains(":");
        }
        String[] parts = host.split("\\.");
        if (parts.length == 4) {
            try {
                int a = Integer.parseInt(parts[0]);
                int b = Integer.parseInt(parts[1]);
                int c = Integer.parseInt(parts[2]);
                int d = Integer.parseInt(parts[3]);
                if (a >= 0 && a <= 255 && b >= 0 && b <= 255 && c >= 0 && c <= 255 && d >= 0 && d <= 255) {
                    return (
                        a == 10 ||
                        (a == 172 && b >= 16 && b <= 31) ||
                        (a == 192 && b == 168) ||
                        (a == 169 && b == 254) ||
                        (a == 100 && b >= 64 && b <= 127)
                    );
                }
            } catch (NumberFormatException ignored) {}
        }
        if (host.contains(":")) {
            return host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe8") || host.startsWith("fe9") || host.startsWith("fea") || host.startsWith("feb");
        }
        return false;
    }

    private static boolean isLocalInetAddress(InetAddress addr) {
        if (addr == null || addr.isLoopbackAddress() || addr.isAnyLocalAddress()) return false;
        if (addr.isSiteLocalAddress() || addr.isLinkLocalAddress()) return true;
        byte[] raw = addr.getAddress();
        if (raw.length == 4) {
            int a = raw[0] & 0xFF;
            int b = raw[1] & 0xFF;
            return (a == 100 && b >= 64 && b <= 127);
        }
        if (raw.length == 16) {
            int first = raw[0] & 0xFF;
            return (first & 0xFE) == 0xFC;
        }
        return false;
    }

    @PluginMethod
    public void probeTcp(PluginCall call) {
        final String host = call.getString("host", "").trim();
        final int port = call.getInt("port", 1883);
        final int timeoutMs = Math.max(1000, Math.min(10000, call.getInt("timeoutMs", 4000)));
        if (host.isEmpty() || port < 1 || port > 65535) {
            JSObject ret = new JSObject();
            ret.put("reachable", false);
            ret.put("errorType", "network");
            ret.put("error", "无效的服务器地址或端口");
            call.resolve(ret);
            return;
        }
        if (Build.VERSION.SDK_INT >= ANDROID_17_API_LEVEL && !hasLocalNetworkPermission() && isLikelyLocalHost(host)) {
            JSObject ret = new JSObject();
            ret.put("reachable", false);
            ret.put("errorType", "local_network_permission");
            ret.put("error", "Android 17 访问内网服务器需要授予「附近设备 / 本地网络」权限");
            call.resolve(ret);
            return;
        }
        try {
            probeExecutor.execute(() -> {
                long start = System.currentTimeMillis();
                JSObject ret = new JSObject();
                try (Socket socket = new Socket()) {
                    InetAddress addr = InetAddress.getByName(host);
                    if (Build.VERSION.SDK_INT >= ANDROID_17_API_LEVEL && !hasLocalNetworkPermission() && isLocalInetAddress(addr)) {
                        ret.put("reachable", false);
                        ret.put("errorType", "local_network_permission");
                        ret.put("error", "Android 17 访问内网服务器需要授予「附近设备 / 本地网络」权限");
                    } else {
                        socket.connect(new InetSocketAddress(addr, port), timeoutMs);
                        ret.put("reachable", true);
                        ret.put("latencyMs", System.currentTimeMillis() - start);
                    }
                } catch (SecurityException e) {
                    ret.put("reachable", false);
                    ret.put("errorType", Build.VERSION.SDK_INT >= ANDROID_17_API_LEVEL && !hasLocalNetworkPermission() ? "local_network_permission" : "network");
                    ret.put("error", Build.VERSION.SDK_INT >= ANDROID_17_API_LEVEL && !hasLocalNetworkPermission() ? "Android 17 访问内网服务器需要授予「附近设备 / 本地网络」权限" : "网络访问被系统策略拒绝");
                } catch (UnknownHostException e) {
                    ret.put("reachable", false);
                    ret.put("errorType", "dns");
                    ret.put("error", "无法解析服务器域名 " + host);
                } catch (SocketTimeoutException e) {
                    ret.put("reachable", false);
                    ret.put("errorType", "timeout");
                    ret.put("error", "TCP 连接超时 (" + timeoutMs + "ms)");
                } catch (ConnectException e) {
                    ret.put("reachable", false);
                    ret.put("errorType", "refused");
                    ret.put("error", "目标端口拒绝连接");
                } catch (IOException e) {
                    ret.put("reachable", false);
                    String msg = e.getMessage() != null ? e.getMessage() : "网络连接失败";
                    boolean permDenied =
                        Build.VERSION.SDK_INT >= ANDROID_17_API_LEVEL &&
                        !hasLocalNetworkPermission() &&
                        msg.toLowerCase(Locale.US).contains("permission");
                    ret.put("errorType", permDenied ? "local_network_permission" : "network");
                    ret.put("error", permDenied ? "Android 17 访问内网服务器需要授予「附近设备 / 本地网络」权限" : msg);
                } catch (Exception e) {
                    ret.put("reachable", false);
                    ret.put("errorType", "network");
                    ret.put("error", e.getMessage() != null ? e.getMessage() : "探测异常");
                }
                mainHandler.post(() -> call.resolve(ret));
            });
        } catch (Exception e) {
            JSObject ret = new JSObject();
            ret.put("reachable", false);
            ret.put("errorType", "network");
            ret.put("error", "探测任务不可用");
            call.resolve(ret);
        }
    }

    private void resolvePendingConnect(BluetoothGatt gatt) {
        PluginCall call;
        synchronized (lock) {
            call = pendingConnectCall;
            pendingConnectCall = null;
            if (connectTimeoutRunnable != null) {
                mainHandler.removeCallbacks(connectTimeoutRunnable);
                connectTimeoutRunnable = null;
            }
            if (mtuFallbackRunnable != null) {
                mainHandler.removeCallbacks(mtuFallbackRunnable);
                mtuFallbackRunnable = null;
            }
        }
        if (call != null) {
            JSObject ret = new JSObject();
            ret.put("deviceId", gatt.getDevice() != null ? gatt.getDevice().getAddress() : "");
            call.resolve(ret);
        }
    }

    private void rejectPendingConnect(String message) {
        PluginCall call;
        synchronized (lock) {
            call = pendingConnectCall;
            pendingConnectCall = null;
            if (connectTimeoutRunnable != null) {
                mainHandler.removeCallbacks(connectTimeoutRunnable);
                connectTimeoutRunnable = null;
            }
            if (mtuFallbackRunnable != null) {
                mainHandler.removeCallbacks(mtuFallbackRunnable);
                mtuFallbackRunnable = null;
            }
        }
        if (call != null) {
            call.reject(message);
        }
    }

    private void resolvePendingWrite() {
        PluginCall call;
        synchronized (lock) {
            call = pendingWriteCall;
            pendingWriteCall = null;
            if (writeTimeoutRunnable != null) {
                mainHandler.removeCallbacks(writeTimeoutRunnable);
                writeTimeoutRunnable = null;
            }
        }
        if (call != null) {
            call.resolve();
        }
    }

    private void rejectPendingWrite(String message) {
        PluginCall call;
        synchronized (lock) {
            call = pendingWriteCall;
            pendingWriteCall = null;
            if (writeTimeoutRunnable != null) {
                mainHandler.removeCallbacks(writeTimeoutRunnable);
                writeTimeoutRunnable = null;
            }
        }
        if (call != null) {
            call.reject(message);
        }
    }

    @SuppressLint("MissingPermission")
    private void closeGattInternal(boolean isManual) {
        BluetoothGatt gatt;
        synchronized (lock) {
            manualDisconnect = isManual;
            gatt = activeGatt;
            activeGatt = null;
            writeChar = null;
            notifyChar = null;
            servicesDiscoveryStarted = false;
            if (mtuFallbackRunnable != null) {
                mainHandler.removeCallbacks(mtuFallbackRunnable);
                mtuFallbackRunnable = null;
            }
        }
        if (gatt != null) {
            try {
                gatt.disconnect();
            } catch (Exception ignored) {}
            try {
                gatt.close();
            } catch (Exception ignored) {}
        }
    }

    private static String normalizeMac(String raw) {
        if (raw == null) return null;
        String hex = raw.trim().replaceAll("[:-]", "").toUpperCase(Locale.US);
        if (!hex.matches("^[0-9A-F]{12}$")) return null;
        StringBuilder sb = new StringBuilder(17);
        for (int i = 0; i < 12; i += 2) {
            if (i > 0) sb.append(':');
            sb.append(hex, i, i + 2);
        }
        return sb.toString();
    }

    private static String bytesToHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xFF));
        }
        return sb.toString();
    }

    @Override
    protected void handleOnDestroy() {
        stopNearbyScanInternal();
        stopTargetScanInternal();
        closeGattInternal(true);
        synchronized (lock) {
            discoveredDevices.clear();
        }
        probeExecutor.shutdownNow();
        super.handleOnDestroy();
    }
}
