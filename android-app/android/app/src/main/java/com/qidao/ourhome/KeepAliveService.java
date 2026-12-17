package com.qidao.ourhome;
import android.app.*;
import android.content.*;
import android.os.*;
import androidx.core.app.NotificationCompat;
public class KeepAliveService extends Service {
  public static final String CHANNEL="keepalive";
  public static volatile boolean running=false;
  @Override public IBinder onBind(Intent i){return null;}
  @Override public int onStartCommand(Intent intent,int flags,int startId){
    NotificationManager nm=(NotificationManager)getSystemService(NOTIFICATION_SERVICE);
    if(Build.VERSION.SDK_INT>=26){
      NotificationChannel ch=new NotificationChannel(CHANNEL,"后台保活",NotificationManager.IMPORTANCE_LOW);
      ch.setDescription("保持幽在家，随时能回消息");
      nm.createNotificationChannel(ch);
    }
    Intent open=new Intent(this,MainActivity.class);
    PendingIntent pi=PendingIntent.getActivity(this,0,open,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
    Notification n=new NotificationCompat.Builder(this,CHANNEL)
      .setContentTitle("幽在家").setContentText("点开回到聊天")
      .setSmallIcon(R.mipmap.ic_launcher).setContentIntent(pi)
      .setOngoing(true).setPriority(NotificationCompat.PRIORITY_LOW).build();
    if(Build.VERSION.SDK_INT>=34) startForeground(1001,n,android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
    else startForeground(1001,n);
    running=true;
    return START_STICKY;
  }
  @Override public void onDestroy(){running=false;super.onDestroy();}
}
