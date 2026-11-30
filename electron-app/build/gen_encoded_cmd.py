"""生成 installer.nsh 里 ${KILL_OLD_APPS_CMD} 的 base64 值。

背景：NSIS 安装包以 GBK 代码页运行，taskkill /IM "一起听.exe" 的中文
进程名会被编码破坏而空转。PowerShell 的 -EncodedCommand 接收 UTF-16LE
的 base64，完全绕开代码页问题。

用法：python build/gen_encoded_cmd.py
输出：把它打印的 base64 复制替换 installer.nsh 里的 KILL_OLD_APPS_CMD。
"""
import base64

# 中文进程名用码点拼，避免本脚本自身编码问题
CN_APP = "".join(chr(c) for c in (0x4E00, 0x8D77, 0x542C))  # 一起听
NAMES = (CN_APP + ".exe", "yiqi-window-probe.exe")

script = (
    "$n=@('" + "','".join(NAMES) + "');"
    "$p=Get-CimInstance Win32_Process;"
    "foreach($x in $p){"
    "if($null -eq $x -or $null -eq $x.Name){continue};"
    "foreach($m in $n){"
    "if([string]::Equals($x.Name,$m,[StringComparison]::OrdinalIgnoreCase)){"
    "try{Stop-Process -Id $x.ProcessId -Force -ErrorAction Stop}catch{};"
    "break}}}"
)

encoded = base64.b64encode(script.encode("utf-16le")).decode("ascii")
print("解码后脚本：")
print(script)
print("\nbase64（填入 installer.nsh 的 KILL_OLD_APPS_CMD）：")
print(encoded)
