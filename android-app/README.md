# 幽的家 Android 应用

Capacitor 原生壳：WebView 加载线上地址 https://our-home.a19571252620.workers.dev ，
前端更新热更生效，无需重装；离线时显示本地兜底页。

原生能力：前台服务保活（通知栏「幽在家」）、真通知、系统分享接收、
返回键处理、状态栏颜色随主题。前端通过 native-bridge.js 检测原生环境。

包名 com.qidao.ourhome，应用名「幽的家」。

签名密钥 our-home.keystore 与密码文件只保存在本地，不进仓库；
丢失密钥将无法覆盖更新已安装应用，务必妥善备份。

构建：npm install 后 npx cap sync android，再用 Android Studio 或 Gradle
assembleRelease 构建。图标由前端 icons/icon-512.png 生成各尺寸，
二进制图标文件未随源码快照推送，本地工程中齐全。
