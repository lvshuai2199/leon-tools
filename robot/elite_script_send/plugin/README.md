# Elite 脚本下发 · ai-usage 插件

ai-usage 挂件（CursorUsage）的插件：弹窗里做上电/松闸、运动、脚本下发、轨迹记录与对比。
机器人通讯复用 `sender.py` / `state_listener.py` / `trajectory.py`，后台是 `elite_daemon.py`。

## 结构

```
plugin\
  plugin.json             挂件清单：窗口 1280x840，daemon = bin\EliteScriptSend.exe
  popup.html              挂件先打开这个，探到本机端口后跳到 http://127.0.0.1:17801/
  ui\                     真正的页面（HTML/CSS/JS），由后台同源提供
  bin\EliteScriptSend.exe 后台（PyInstaller 单文件），挂件拉起，工作目录 = 插件目录
  data\                   运行时设置（settings.json）与日志（logs\），不进 git
  traces\                 保存的轨迹 CSV / HTML，不进 git
```

## 开发

源码在 `robot\elite_script_send`。改完后台或页面后：

```bat
cd robot\elite_script_send
打包插件.bat                                  :: 生成 plugin\bin\EliteScriptSend.exe
..\..\..\ai-usage-widget\scripts\pack-plugin.bat "plugin"
```

不打包也能调：先 `python elite_daemon.py --root plugin`，再用浏览器打开
`http://127.0.0.1:17801/`。端口从 17801 起找空位，最多试 24 个；`popup.html` 会轮询探测。

## 数据与端口

- 端口：`127.0.0.1:17801-17824`，只监听本机。
- 设置：`data\settings.json`（IP/端口/超时、按距离记录、脚本正文、勾选状态）。
- 轨迹：只有点「保存轨迹」才写 `traces\traj_<时间>.csv` 和同名 `.html`；停止记录只留在内存里显示。
  下拉选中已保存轨迹后可「显示」或「删除」，删除是二次确认，CSV 和同名 HTML 一起删。
- 日志：后台自己写 `data\logs\daemon.log`（UTF-8、按 2 MB 轮转，保留 4 份），
  带时间、级别和模块名；挂件另外把 stdout 收进 `%APPDATA%\cursor-usage-widget\logs\daemon-plugin.log`。
  排查问题直接拿 `data\logs\` 整个目录；要更细的调试日志时设 `ELITE_LOG_LEVEL=DEBUG` 再启动。

## 页面约定

- 电源：上电 / 下电 / 松闸 / 上电+松闸。
- 运动：运行 / 停止 / 查询 / 清弹窗；勾选「运行前清空轨迹」后，点运行会先清空当前轨迹。
  程序运行中时「运行」按钮变灰显示「运行中」，后台也会拒绝重复 play。
- 状态：上电、抱闸、机械臂模式和程序运行都来自 30001 的 Robot mode 子报文，后台不再定时轮询 29999；
  「查询」按钮仍按需发一次 `task -r`。
- 坐标：笛卡尔、关节各给一个「复制字符串」，逗号分隔，顺序 X,Y,Z,Rx,Ry,Rz 与 J1..J6。
- 脚本下发：勾选后才显示，不做目录浏览。
- 轨迹：记录、停止、保存、清除；可选 `traces` 里已保存的轨迹显示；勾「对比」后并排两栏，相机同步。

## 桌面版

`elite_script_send_web.py` 是桌面外壳：用 pywebview（WebView2）打开同一份 `plugin/ui`，
后台同样是 `elite_daemon`。数据在 exe 旁边（`data/`、`traces/`），第一次启动会把
`last_settings.json` 里的 IP / 端口 / 脚本正文迁到 `data/settings.json`。

```bat
pip install pywebview pythonnet
打包.bat          :: 生成 build\dist\Elite脚本下发\，桌面快捷方式指向这个 exe
```

旧的原生 Qt 界面仍在 `elite_script_send_qt.py`，需要时可直接运行源码。
