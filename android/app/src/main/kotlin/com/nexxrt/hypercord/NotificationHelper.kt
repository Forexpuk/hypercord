package com.nexxrt.hypercord

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import java.util.concurrent.atomic.AtomicInteger

object NotificationHelper {
    const val CHANNEL_MESSAGES = "hypercord_messages"
    const val CHANNEL_CALLS = "hypercord_calls_v3"
    private val notifCounter = AtomicInteger(2000)

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        val msgCh = NotificationChannel(
            CHANNEL_MESSAGES,
            AndroidShellMessages.get("channel.messages.name"),
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = AndroidShellMessages.get("channel.messages.description")
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 180, 90, 180)
        }

        val callSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        val callCh = NotificationChannel(
            CHANNEL_CALLS,
            AndroidShellMessages.get("channel.calls.name"),
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = AndroidShellMessages.get("channel.calls.description")
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 300, 150, 300)
            setSound(
                callSound,
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            )
        }

        nm.createNotificationChannel(msgCh)
        nm.createNotificationChannel(callCh)
    }

    fun showPush(context: Context, title: String, body: String, kind: String = "message") {
        ensureChannels(context)
        val isCall = kind == "call"
        val channelId = if (isCall) CHANNEL_CALLS else CHANNEL_MESSAGES
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            context,
            if (isCall) 2 else 1,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val builder = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_launcher_fg)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(if (isCall) NotificationCompat.CATEGORY_MISSED_CALL else NotificationCompat.CATEGORY_MESSAGE)
            .setContentIntent(pi)

        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(notifCounter.incrementAndGet(), builder.build())
    }
}
