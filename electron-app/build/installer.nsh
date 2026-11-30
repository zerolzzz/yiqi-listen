; ============================================================================
; 一起听 —— NSIS 安装/卸载宏（2.0.0）
;
; ══════════════════════════════════════════════════════════════════════════
; 这一版的设计：只做「不得不说」的三件事，其余全部交给 electron-builder
; 和主程序自己兜底。
;
; 为什么这样设计（三轮失败的复盘）：
;   1.8.x 加图标配置 → 安装弹「Unable to open file: uninstallerIcon.ico」
;   1.9.x 加进程清理/改名 → 部分场景仍报「Unable to copy file: Uninstall ..」
;   诊断中发现的自伤问题：
;     · System::Call 少写一个结尾单引号 → 宏编译损坏，等于整段没生效
;     · FileWriteByte 写 BOM 在 NSIS 3 不可靠 → 整个 customInstall 中断
;     · System::Call SetEnvironmentVariable 不可用于给子进程传参
;     · NSIS 的 CreateShortCut 依赖 IShellLink，在部分令牌上下文静默失败
;   → 结论：自定义宏里每多一行，就多一个失败点。能交给别人的就别自己写。
;
; ══════════════════════════════════════════════════════════════════════════
; 本文件只做三件事
; ══════════════════════════════════════════════════════════════════════════
;
; ① customInit：结束占用安装目录的进程 + 把旧卸载器文件名腾出来
;    必须做：否则覆盖安装时 electron-builder 复制 Uninstall*.exe 会因
;    「文件被占用」失败（用户截图就是这个）。electron-builder 自带的
;    CHECK_APP_RUNNING 结束不了「上次安装中断留下的孤儿卸载器」。
;
; ② customUnInstall：补删 D 盘数据目录 + 中文名旧数据 + 防火墙规则
;    必须做：1.7.0 起数据搬到 D:\一起听数据，electron-builder 不知道。
;
; ③ 其余一律不碰：快捷方式、注册表、图标、界面 —— 全交给 electron-builder。
;
; 快捷方式的可靠性由主程序保证：
;   main.js 的 ensureShortcuts() 在每次启动时用 Electron 原生
;   shell.writeShortcutLink 检查并补建桌面/开始菜单快捷方式。
;   那是在正常用户权限下运行，不受安装器令牌上下文限制。
; ══════════════════════════════════════════════════════════════════════════

; ---------------------------------------------------------------------------
; 结束占用 $INSTDIR 的进程（含上次安装中断留下的孤儿卸载器）
;
; 实现要点：
;   · 用 PowerShell 枚举 ExecutablePath 做前缀匹配 —— 精确到「我们这个目录里的
;     进程」，不会误杀用户别处的同名程序。
;   · 路径通过**命令行参数**传入（-File script.ps1 "path"）。
;     不用环境变量（SetEnvironmentVariable 不传递给子进程，实测失效），
;     也不把中文写进 ps1（NSIS FileWrite 不带 BOM，PS 5.1 会按 ANSI 读成乱码）。
;   · ps1 本体保持纯 ASCII。
;   · 全部走 nsExec::ExecToLog：重定向输出，不弹黑框。
; ---------------------------------------------------------------------------
!macro KillAppsInInstallDir
  FileOpen $9 "$TEMP\yq_kill.ps1" w
  FileWrite $9 "$$ErrorActionPreference = 'SilentlyContinue'$\r$\n"
  FileWrite $9 "if ($$args.Count -lt 1) { exit 0 }$\r$\n"
  FileWrite $9 "$$d = $$args[0].TrimEnd('\')$\r$\n"
  FileWrite $9 "if (-not $$d) { exit 0 }$\r$\n"
  FileWrite $9 "$$hits = @()$\r$\n"
  FileWrite $9 "foreach ($$p in Get-Process) {$\r$\n"
  FileWrite $9 "  $$path = $$null$\r$\n"
  FileWrite $9 "  try { $$path = $$p.Path } catch { continue }$\r$\n"
  FileWrite $9 "  if (-not $$path) { continue }$\r$\n"
  FileWrite $9 "  if ($$path.StartsWith($$d + '\', [StringComparison]::OrdinalIgnoreCase)) {$\r$\n"
  FileWrite $9 "    $$hits += $$p.Id$\r$\n"
  FileWrite $9 "    try { Stop-Process -Id $$p.Id -Force -ErrorAction Stop } catch {} $\r$\n"
  FileWrite $9 "  }$\r$\n"
  FileWrite $9 "}$\r$\n"
  FileClose $9

  nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "$TEMP\yq_kill.ps1" "$INSTDIR"'
  Pop $0
  Delete "$TEMP\yq_kill.ps1"

  ; 兜底：按进程名再杀一次（PowerShell 被策略禁用时也能起作用）
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /IM "${UNINSTALL_FILENAME}"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /IM "一起听.exe"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /IM "yiqi-window-probe.exe"'
  Pop $0

  Sleep 700
!macroend

; ---------------------------------------------------------------------------
; 让旧卸载器的文件名空出来，保证 electron-builder 能写入新的
;
; 改名优先（同卷 rename 不受「正在运行」限制），失败才尝试删除。
; 用 ${UNINSTALL_FILENAME}，与 electron-builder 实际写入的名字严格一致
; （= "Uninstall ${PRODUCT_FILENAME}.exe"）。
; ---------------------------------------------------------------------------
!macro DetachUninstallerFile
  ${If} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
    ClearErrors
    Rename "$INSTDIR\${UNINSTALL_FILENAME}" "$INSTDIR\_old_uninst.bak"
    ${If} ${Errors}
      ClearErrors
      Delete "$INSTDIR\${UNINSTALL_FILENAME}"
      ClearErrors
    ${EndIf}
  ${EndIf}
  Delete "$INSTDIR\_old_uninst.bak"
!macroend

!macro customInit
  CreateDirectory "$INSTDIR"
  !insertmacro KillAppsInInstallDir
  !insertmacro DetachUninstallerFile
  ClearErrors
!macroend

!macro preInit
  SetOverwrite on
!macroend

; ============================================================================
; 卸载：不做进程操作，不碰 $INSTDIR。
;   主流程负责：删 $INSTDIR、删注册表项、删快捷方式、删 %APPDATA%\<app>。
;   这里只补 electron-builder 不知道的清理项。
; ============================================================================
!macro customUnInstall
  ; D 盘数据目录（1.7.0 起）。删两次防句柄未释放。
  RMDir /r "D:\一起听数据"
  RMDir /r "D:\一起听-Data"
  Sleep 400
  RMDir /r "D:\一起听数据"
  RMDir /r "D:\一起听-Data"

  ; C 盘旧数据（1.6.x 及更早，中文产品名）
  RMDir /r "$APPDATA\一起听"

  ; 旧版更新器残留
  RMDir /r "$LOCALAPPDATA\yiqi-listen-desktop-updater"
  RMDir /r "$LOCALAPPDATA\yiqi-updater"

  ; 防火墙规则（安装时 allow-lan-firewall.ps1 加过，主流程不管）
  nsExec::Exec 'netsh advfirewall firewall delete rule name="一起听 局域网点歌房"'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall delete rule name="一起听"'
  Pop $0

  ; 开机自启残留
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "一起听"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "yiqi-listen-desktop"

  ; 卸载后清掉主程序可能留下的快捷方式（ensureShortcuts 创建的）
  Delete "$DESKTOP\一起听.lnk"
  Delete "$SMPROGRAMS\一起听.lnk"

  ClearErrors
!macroend