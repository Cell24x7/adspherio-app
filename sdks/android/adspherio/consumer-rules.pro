# Adspherio SDK consumer R8 rules (plan 15 K11).
# The SDK uses no reflection, no serialization library and no JNI, so R8 may shrink and obfuscate
# everything that the app does not call. The interstitial activity is kept through the merged
# manifest, as R8 does for every declared component. Nothing else is needed.
