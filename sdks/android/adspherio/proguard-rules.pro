# R8 rules for the SDK's own release build (plan 15 C9: AAR under 150 KB). Not shipped to apps:
# apps get consumer-rules.pro, which needs nothing because the SDK uses no reflection (K11).
#
# The public API (every package but com.adspherio.sdk.internal) keeps its names and members;
# the internal package is shrunk and renamed. Kotlin metadata stays, so Kotlin apps see the
# same API as in the source. Line numbers stay for crash reports (retraced with the mapping
# file of the release).
-keepattributes Signature,InnerClasses,EnclosingMethod,Exceptions,*Annotation*,SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
-keep class kotlin.Metadata { *; }
-keep public class !com.adspherio.sdk.internal.**,com.adspherio.sdk.** { public protected *; }
-repackageclasses com.adspherio.sdk.internal
