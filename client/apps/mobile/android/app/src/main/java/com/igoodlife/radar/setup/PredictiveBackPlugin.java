package com.igoodlife.radar.setup;

import android.app.Activity;
import android.os.Build;
import android.os.Looper;
import android.view.Choreographer;
import android.webkit.WebView;
import androidx.activity.BackEventCompat;
import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Locale;

/**
 * 原生 Android 预见性返回（Predictive Back）低延迟 VSync 桥接插件：
 * - 栈空时关闭 OnBackPressedCallback，放行系统原生返回桌面预见动画；
 * - 栈非空时将进度按屏幕 VSync（Choreographer）合帧，绕过 Capacitor JSON 序列化直接调用
 *   window.__pb(phase, value, swipeEdge, touchY)，杜绝 120Hz 手势跨桥堆积与跟手延迟。
 *   phase: 0=start, 1=progress, 2=commit(value=1手势/0按键), 3=cancel
 */
@CapacitorPlugin(name = "PredictiveBack")
public class PredictiveBackPlugin extends Plugin {

    private static final int PHASE_START = 0;
    private static final int PHASE_PROGRESS = 1;
    private static final int PHASE_COMMIT = 2;
    private static final int PHASE_CANCEL = 3;

    private OnBackPressedCallback backCallback;
    private boolean gestureActive = false;
    private boolean frameScheduled = false;
    private boolean pendingProgress = false;
    private float latestProgress = 0f;
    private int latestSwipeEdge = 0;
    private float latestTouchY = 0f;

    private final Choreographer.FrameCallback vsyncFlush = frameTimeNanos -> {
        frameScheduled = false;
        if (!gestureActive || !pendingProgress) return;
        pendingProgress = false;
        dispatchDirectJs(PHASE_PROGRESS, latestProgress, latestSwipeEdge, latestTouchY);
    };

    @Override
    public void load() {
        this.backCallback =
            new OnBackPressedCallback(false) {
                @Override
                public void handleOnBackStarted(@NonNull BackEventCompat backEvent) {
                    cancelPendingFrame();
                    gestureActive = true;
                    latestProgress = backEvent.getProgress();
                    latestSwipeEdge = backEvent.getSwipeEdge();
                    latestTouchY = backEvent.getTouchY();
                    dispatchDirectJs(PHASE_START, latestProgress, latestSwipeEdge, latestTouchY);
                }

                @Override
                public void handleOnBackProgressed(@NonNull BackEventCompat backEvent) {
                    gestureActive = true;
                    latestProgress = backEvent.getProgress();
                    latestSwipeEdge = backEvent.getSwipeEdge();
                    latestTouchY = backEvent.getTouchY();
                    pendingProgress = true;
                    if (!frameScheduled) {
                        frameScheduled = true;
                        Choreographer.getInstance().postFrameCallback(vsyncFlush);
                    }
                }

                @Override
                public void handleOnBackPressed() {
                    cancelPendingFrame();
                    boolean fromGesture = gestureActive;
                    gestureActive = false;
                    dispatchDirectJs(PHASE_COMMIT, fromGesture ? 1f : 0f, latestSwipeEdge, latestTouchY);
                }

                @Override
                public void handleOnBackCancelled() {
                    cancelPendingFrame();
                    gestureActive = false;
                    dispatchDirectJs(PHASE_CANCEL, 0f, latestSwipeEdge, latestTouchY);
                }
            };

        runOnMain(() -> {
            if (getActivity() != null && backCallback != null) {
                getActivity().getOnBackPressedDispatcher().addCallback(getActivity(), backCallback);
            }
        });
    }

    @PluginMethod
    public void setEnabled(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        runOnMain(() -> {
            if (backCallback != null) {
                backCallback.setEnabled(enabled);
                if (!enabled) {
                    cancelPendingFrame();
                    gestureActive = false;
                }
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("supported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE);
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    @Override
    protected void handleOnDestroy() {
        runOnMain(() -> {
            cancelPendingFrame();
            if (backCallback != null) {
                backCallback.remove();
                backCallback = null;
            }
        });
        super.handleOnDestroy();
    }

    private void cancelPendingFrame() {
        if (frameScheduled) {
            Choreographer.getInstance().removeFrameCallback(vsyncFlush);
            frameScheduled = false;
        }
        pendingProgress = false;
    }

    private void dispatchDirectJs(int phase, float value, int swipeEdge, float touchY) {
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null) return;
        String js = String.format(
            Locale.US,
            "window.__pb&&window.__pb(%d,%.4f,%d,%.1f)",
            phase,
            value,
            swipeEdge,
            touchY
        );
        webView.evaluateJavascript(js, null);
    }

    private void runOnMain(Runnable task) {
        Activity activity = getActivity();
        if (activity == null) return;
        if (Looper.myLooper() == Looper.getMainLooper()) {
            task.run();
        } else {
            activity.runOnUiThread(task);
        }
    }
}
