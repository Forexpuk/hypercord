plugins {
    // AGP 9+ provides built-in Kotlin; a second Android Kotlin plugin causes a duplicate extension.
    id("com.android.application") version "9.5.3" apply false
    id("com.google.gms.google-services") version "4.6.0" apply false
}
