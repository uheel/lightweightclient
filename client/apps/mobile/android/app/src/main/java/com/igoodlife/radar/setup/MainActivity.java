package com.igoodlife.radar.setup;

import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.annotation.NonNull;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsAnimationCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;
import java.util.List;
import java.util.Locale;

public class MainActivity extends BridgeActivity {

    private final int[] webViewLocation = new int[2];
    private int activeImeAnimations = 0;
    private float targetImeCss = 0f;
    private float lastSentInsetCss = -1f;
    private float lastSentTargetCss = -1f;
    private boolean lastSentAnimating = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // Android 11+ 由 WindowInsetsAnimationCompat 逐帧驱动 Web 层避让，
            // 避免 SystemBars 在 onApplyWindowInsets 首帧瞬间压缩 decorView 产生窗口与键盘空隙。
            getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING);
        }
        registerPlugin(FhkBlePlugin.class);
        registerPlugin(PredictiveBackPlugin.class);
        super.onCreate(savedInstanceState);
        installKeyboardInsetObserver();
    }

    @Override
    public void onConfigurationChanged(@NonNull Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        syncSteadyKeyboardInset();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            syncSteadyKeyboardInset();
        }
    }

    /**
     * 观测软键盘 IME 与 WebView 底部的实时重叠高度并同步到 Web 层。
     * - API >= 30：在 decorView 上挂载原生 WindowInsetsAnimationCompat.Callback（独立于 SystemBars 的
     *   OnApplyWindowInsetsListener），动画期间逐帧回传精确高度，非动画变更由 contentRoot 回读原始 rootInsets。
     * - API 26–29：保留 adjustResize 与 contentRoot 只读观测，确保低版本兼容且零冲突。
     */
    private void installKeyboardInsetObserver() {
        View contentRoot = findViewById(android.R.id.content);
        if (contentRoot == null) return;
        View decor = getWindow() != null ? getWindow().getDecorView() : null;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && decor != null) {
            ViewCompat.setWindowInsetsAnimationCallback(
                decor,
                new WindowInsetsAnimationCompat.Callback(
                    WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE
                ) {
                    @Override
                    public void onPrepare(@NonNull WindowInsetsAnimationCompat animation) {
                        if ((animation.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0) {
                            activeImeAnimations++;
                        }
                    }

                    @NonNull
                    @Override
                    public WindowInsetsAnimationCompat.BoundsCompat onStart(
                        @NonNull WindowInsetsAnimationCompat animation,
                        @NonNull WindowInsetsAnimationCompat.BoundsCompat bounds
                    ) {
                        if ((animation.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0) {
                            targetImeCss = computeOverlapCss(ViewCompat.getRootWindowInsets(decor));
                            float current = lastSentInsetCss >= 0f ? lastSentInsetCss : 0f;
                            dispatchKeyboardState(current, targetImeCss, true);
                        }
                        return bounds;
                    }

                    @NonNull
                    @Override
                    public WindowInsetsCompat onProgress(
                        @NonNull WindowInsetsCompat insets,
                        @NonNull List<WindowInsetsAnimationCompat> runningAnimations
                    ) {
                        if (hasImeAnimation(runningAnimations)) {
                            float currentCss = computeOverlapCss(insets);
                            dispatchKeyboardState(currentCss, targetImeCss, true);
                        }
                        return insets;
                    }

                    @Override
                    public void onEnd(@NonNull WindowInsetsAnimationCompat animation) {
                        if ((animation.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0) {
                            activeImeAnimations = Math.max(0, activeImeAnimations - 1);
                            if (activeImeAnimations == 0) {
                                float finalCss = computeOverlapCss(ViewCompat.getRootWindowInsets(decor));
                                targetImeCss = finalCss;
                                dispatchKeyboardState(finalCss, finalCss, false);
                            }
                        }
                    }
                }
            );

            ViewCompat.setOnApplyWindowInsetsListener(contentRoot, (v, insets) -> {
                if (activeImeAnimations == 0) {
                    WindowInsetsCompat rawRoot = ViewCompat.getRootWindowInsets(decor);
                    float finalCss = computeOverlapCss(rawRoot != null ? rawRoot : insets);
                    targetImeCss = finalCss;
                    dispatchKeyboardState(finalCss, finalCss, false);
                }
                return ViewCompat.onApplyWindowInsets(v, insets);
            });
            return;
        }

        ViewCompat.setOnApplyWindowInsetsListener(contentRoot, (v, insets) -> {
            float overlapCss = computeOverlapCss(insets);
            targetImeCss = overlapCss;
            dispatchKeyboardState(overlapCss, overlapCss, false);
            return ViewCompat.onApplyWindowInsets(v, insets);
        });

        ViewCompat.setWindowInsetsAnimationCallback(
            contentRoot,
            new WindowInsetsAnimationCompat.Callback(
                WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE
            ) {
                @NonNull
                @Override
                public WindowInsetsCompat onProgress(
                    @NonNull WindowInsetsCompat insets,
                    @NonNull List<WindowInsetsAnimationCompat> runningAnimations
                ) {
                    if (hasImeAnimation(runningAnimations)) {
                        float overlapCss = computeOverlapCss(insets);
                        dispatchKeyboardState(overlapCss, targetImeCss, true);
                    }
                    return insets;
                }

                @Override
                public void onEnd(@NonNull WindowInsetsAnimationCompat animation) {
                    float finalCss = computeOverlapCss(ViewCompat.getRootWindowInsets(contentRoot));
                    targetImeCss = finalCss;
                    dispatchKeyboardState(finalCss, finalCss, false);
                }
            }
        );

        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            webView.addOnLayoutChangeListener((v, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> {
                if (top != oldTop || bottom != oldBottom || left != oldLeft || right != oldRight) {
                    float overlapCss = computeOverlapCss(ViewCompat.getRootWindowInsets(contentRoot));
                    targetImeCss = overlapCss;
                    dispatchKeyboardState(overlapCss, overlapCss, false);
                }
            });
        }
    }

    private void syncSteadyKeyboardInset() {
        View targetView =
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && getWindow() != null
                ? getWindow().getDecorView()
                : findViewById(android.R.id.content);
        if (targetView == null) return;
        targetView.post(() -> {
            if (activeImeAnimations > 0) return;
            float finalCss = computeOverlapCss(ViewCompat.getRootWindowInsets(targetView));
            targetImeCss = finalCss;
            dispatchKeyboardState(finalCss, finalCss, false);
        });
    }

    private static boolean hasImeAnimation(@NonNull List<WindowInsetsAnimationCompat> runningAnimations) {
        for (WindowInsetsAnimationCompat anim : runningAnimations) {
            if ((anim.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0) {
                return true;
            }
        }
        return false;
    }

    private float computeOverlapCss(WindowInsetsCompat insets) {
        if (insets == null || getBridge() == null) return 0f;
        WebView webView = getBridge().getWebView();
        if (webView == null) return 0f;

        int imeBottomPx = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
        View decor = getWindow() != null ? getWindow().getDecorView() : null;
        int decorHeight = decor != null ? decor.getHeight() : 0;
        int webViewHeight = webView.getHeight();

        int overlapPx = 0;
        if (imeBottomPx > 0 && decorHeight > 0 && webViewHeight > 0) {
            webView.getLocationInWindow(webViewLocation);
            int webViewBottom = webViewLocation[1] + webViewHeight;
            int imeTop = decorHeight - imeBottomPx;
            overlapPx = Math.max(0, webViewBottom - imeTop);
        }

        float density = getResources().getDisplayMetrics().density;
        if (density <= 0f || overlapPx <= 0) return 0f;
        return Math.round((overlapPx / density) * 2f) / 2f;
    }

    private void dispatchKeyboardState(float insetCss, float targetCss, boolean animating) {
        if (getBridge() == null) return;
        WebView webView = getBridge().getWebView();
        if (webView == null) return;

        float normInset = Math.max(0f, Math.round(insetCss * 2f) / 2f);
        float normTarget = Math.max(0f, Math.round(targetCss * 2f) / 2f);
        if (
            normInset == lastSentInsetCss &&
            normTarget == lastSentTargetCss &&
            animating == lastSentAnimating
        ) {
            return;
        }
        lastSentInsetCss = normInset;
        lastSentTargetCss = normTarget;
        lastSentAnimating = animating;

        String js = String.format(
            Locale.US,
            "window.__nativeKbInset=%.1f;window.__nativeKbState={inset:%.1f,target:%.1f,animating:%s};window.__setNativeKbState?window.__setNativeKbState(%.1f,%.1f,%d):(window.__setNativeKbInset&&window.__setNativeKbInset(%.1f));",
            normInset,
            normInset,
            normTarget,
            animating ? "true" : "false",
            normInset,
            normTarget,
            animating ? 1 : 0,
            normInset
        );
        webView.evaluateJavascript(js, null);
    }
}
