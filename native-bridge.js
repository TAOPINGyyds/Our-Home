/* 原生应用桥（Capacitor APK 内生效；网页版直接跳过）
   功能：原生保活开关替代网页保活项、系统分享接收、返回键处理、
   状态栏颜色随主题、真通知。 */
(function(){
  var Cap = window.Capacitor;
  if(!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform()) return;
  var P = Cap.Plugins || {};
  window.NativeHome = {
    isNative: true,
    kind: "capacitor",
    notify: function(title, body){
      if(P.KeepAlive) return P.KeepAlive.notify({title:title||"幽", body:body||""});
      return Promise.resolve();
    },
    /* 复用已打包的 Capacitor Share 插件；极简壳没有此能力时不暴露，
       app.js 会走复制/选择弹层，绝不退回 WebView Blob 下载。 */
    shareText: P.Share && P.Share.share ? function(title, text){
      return P.Share.share({title:title || "", text:String(text || "")});
    } : null
  };
  document.documentElement.classList.add("native-app");

  /* 状态栏随主题色 */
  function syncStatusBar(){
    var meta = document.querySelector('meta[name="theme-color"]');
    var color = meta ? meta.getAttribute("content") : "#faf6ec";
    if(P.StatusBar){
      P.StatusBar.setBackgroundColor({color:color}).catch(function(){});
      var dark = /#1|#2|#0/.test(color||"");
      P.StatusBar.setStyle({style: dark ? "DARK" : "LIGHT"}).catch(function(){});
    }
  }
  syncStatusBar();
  var metaEl = document.querySelector('meta[name="theme-color"]');
  if(metaEl && window.MutationObserver){
    new MutationObserver(syncStatusBar).observe(metaEl,{attributes:true,attributeFilter:["content"]});
  }
  setInterval(syncStatusBar, 4000);

  /* 通知权限 */
  if(P.LocalNotifications && P.LocalNotifications.requestPermissions){
    P.LocalNotifications.requestPermissions().catch(function(){});
  }

  /* 系统分享接收：填入聊天输入框 */
  function pullShare(){
    if(!P.KeepAlive) return;
    P.KeepAlive.getPendingShare().then(function(r){
      if(r && r.text){
        var box = document.getElementById("inputBox");
        if(box){
          box.value = (box.value ? box.value + "\n" : "") + r.text;
          box.dispatchEvent(new Event("input",{bubbles:true}));
          box.focus();
        }
      }
    }).catch(function(){});
  }
  pullShare();
  document.addEventListener("visibilitychange", function(){
    if(!document.hidden) pullShare();
  });
  if(P.App && P.App.addListener){
    P.App.addListener("appStateChange", function(s){ if(s.isActive) pullShare(); });
    /* 返回键：先关侧栏/弹层，否则退后台不杀进程 */
    P.App.addListener("backButton", function(){
      var drawer = document.querySelector(".drawer.open, #sidebar.open, .sidebar.open");
      var sheet = document.querySelector(".sheet.open, .modal.open, .bottom-sheet.open");
      if(sheet){
        var closeBtn = sheet.querySelector("[data-close], .sheet-close, .modal-close");
        if(closeBtn){ closeBtn.click(); return; }
        sheet.classList.remove("open"); return;
      }
      if(drawer){
        var scrim = document.querySelector(".scrim, .drawer-scrim, #sidebarScrim");
        if(scrim){ scrim.click(); return; }
        drawer.classList.remove("open"); return;
      }
      if(P.App.minimizeApp) P.App.minimizeApp();
    });
  }

  /* 设置页：网页保活项换成原生保活开关 */
  function setupNativeCard(){
    var card = document.getElementById("keepAliveCard");
    if(!card) return false;
    if(card.dataset.nativeDone) return true;
    card.dataset.nativeDone = "1";
    card.innerHTML =
      '<h3 class="card-title">后台保活</h3>' +
      '<p class="hint">原生应用前台服务：开启后通知栏常驻「幽在家」，切至后台回复与主动消息不易中断。</p>' +
      '<label class="check-field"><input type="checkbox" id="nativeKeepAlive"><span>前台服务保活</span></label>' +
      '<p class="hint" id="nativeKeepAliveStatus">保活状态：检测中</p>' +
      '<h4 class="card-title">系统电池设置</h4>' +
      '<p class="hint">建议将「幽的家」加入系统电池白名单（realme 参考路径）：设置 → 应用管理 → 幽的家 → 耗电管理 → 允许后台运行，并关闭智能省电限制；在最近任务界面下拉应用卡片锁定。</p>';
    var box = card.querySelector("#nativeKeepAlive");
    var status = card.querySelector("#nativeKeepAliveStatus");
    function render(running){
      box.checked = !!running;
      status.textContent = "保活状态：" + (running ? "运行中，通知栏可见「幽在家」" : "未开启");
    }
    if(P.KeepAlive){
      P.KeepAlive.status().then(function(r){ render(r.enabled || r.running); }).catch(function(){ render(false); });
      box.onchange = function(){
        var on = box.checked;
        var op = on ? P.KeepAlive.start() : P.KeepAlive.stop();
        op.then(function(){ render(on); }).catch(function(){
          render(!on);
          status.textContent = "保活状态：操作失败，请确认通知权限已开启";
        });
      };
    } else {
      render(false);
      status.textContent = "保活状态：原生插件未就绪";
    }
    return true;
  }
  var tries = 0;
  var timer = setInterval(function(){
    tries++;
    if(setupNativeCard() || tries > 60) clearInterval(timer);
  }, 500);
})();
