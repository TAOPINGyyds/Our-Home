package com.qidao.ourhome;
import android.content.*;
import android.os.Build;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
@CapacitorPlugin(name="KeepAlive")
public class KeepAlivePlugin extends Plugin {
  @PluginMethod public void start(PluginCall call){
    Intent i=new Intent(getContext(),KeepAliveService.class);
    if(Build.VERSION.SDK_INT>=26) getContext().startForegroundService(i); else getContext().startService(i);
    getContext().getSharedPreferences("ourhome",Context.MODE_PRIVATE).edit().putBoolean("keepalive",true).apply();
    call.resolve(new JSObject().put("running",true));
  }
  @PluginMethod public void stop(PluginCall call){
    getContext().stopService(new Intent(getContext(),KeepAliveService.class));
    getContext().getSharedPreferences("ourhome",Context.MODE_PRIVATE).edit().putBoolean("keepalive",false).apply();
    call.resolve(new JSObject().put("running",false));
  }
  @PluginMethod public void status(PluginCall call){
    boolean pref=getContext().getSharedPreferences("ourhome",Context.MODE_PRIVATE).getBoolean("keepalive",false);
    call.resolve(new JSObject().put("running",KeepAliveService.running).put("enabled",pref));
  }
  @PluginMethod public void getPendingShare(PluginCall call){
    SharedPreferences sp=getContext().getSharedPreferences("ourhome",Context.MODE_PRIVATE);
    String text=sp.getString("pendingShare","");
    sp.edit().remove("pendingShare").apply();
    call.resolve(new JSObject().put("text",text==null?"":text));
  }
  @PluginMethod public void notify(PluginCall call){
    String title=call.getString("title","幽"); String body=call.getString("body","");
    android.app.NotificationManager nm=(android.app.NotificationManager)getContext().getSystemService(Context.NOTIFICATION_SERVICE);
    if(Build.VERSION.SDK_INT>=26){
      android.app.NotificationChannel ch=new android.app.NotificationChannel("messages","幽的消息",android.app.NotificationManager.IMPORTANCE_DEFAULT);
      nm.createNotificationChannel(ch);
    }
    Intent open=new Intent(getContext(),MainActivity.class);
    android.app.PendingIntent pi=android.app.PendingIntent.getActivity(getContext(),2,open,android.app.PendingIntent.FLAG_UPDATE_CURRENT|android.app.PendingIntent.FLAG_IMMUTABLE);
    android.app.Notification n=new androidx.core.app.NotificationCompat.Builder(getContext(),"messages")
      .setContentTitle(title).setContentText(body).setSmallIcon(R.mipmap.ic_launcher)
      .setContentIntent(pi).setAutoCancel(true).build();
    nm.notify((int)(System.currentTimeMillis()%100000),n);
    call.resolve();
  }
}
