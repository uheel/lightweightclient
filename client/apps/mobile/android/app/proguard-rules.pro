# Preserve source file and line numbers for Play Console crash deobfuscation
-keepattributes SourceFile,LineNumberTable

# Keep MainActivity and custom Capacitor plugins invoked via reflection
-keep class com.igoodlife.radar.setup.MainActivity { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class com.igoodlife.radar.setup.** { *; }
-keepclassmembers class com.igoodlife.radar.setup.** {
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
}
