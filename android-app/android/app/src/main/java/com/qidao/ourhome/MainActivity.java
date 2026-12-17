package com.qidao.ourhome;
import android.content.*;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
public class MainActivity extends BridgeActivity {
  @Override public void onCreate(Bundle savedInstanceState){
    registerPlugin(KeepAlivePlugin.class);
    super.onCreate(savedInstanceState);
    handleShare(getIntent());
    // 若保活曾开启，进程重建时自动恢复前台服务
    if(getSharedPreferences("ourhome",MODE_PRIVATE).getBoolean("keepalive",false)){
      Intent i=new Intent(this,KeepAliveService.class);
      if(android.os.Build.VERSION.SDK_INT>=26) startForegroundService(i); else startService(i);
    }
  }
  @Override protected void onNewIntent(Intent intent){ super.onNewIntent(intent); setIntent(intent); handleShare(intent); }
  private void handleShare(Intent intent){
    if(intent==null) return;
    if(Intent.ACTION_SEND.equals(intent.getAction()) && "text/plain".equals(intent.getType())){
      String text=intent.getStringExtra(Intent.EXTRA_TEXT);
      String subject=intent.getStringExtra(Intent.EXTRA_SUBJECT);
      String combined=((subject!=null&&!subject.isEmpty())?subject+"\n":"")+(text==null?"":text);
      if(!combined.trim().isEmpty()){
        getSharedPreferences("ourhome",MODE_PRIVATE).edit().putString("pendingShare",combined.trim()).apply();
      }
    }
  }
}
