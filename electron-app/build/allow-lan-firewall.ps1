# ============================================================================
# 一起听 · 局域网访客防火墙放行（需管理员权限，本脚本由托盘菜单提权调用）
#
# 只在「专用网络 / 工作域」放行指定 TCP 端口，不会开放到公网网络。
# 规则名固定为「一起听-局域网点歌-端口」，重复执行会先删后建，保持幂等。
# 关闭访客能力时可在「高级安全 Windows Defender 防火墙」里删除该入站规则。
# ============================================================================
param(
    [Parameter(Mandatory = $true)]
    [int]$Port
)

$ErrorActionPreference = "Stop"

if ($Port -lt 1024 -or $Port -gt 65535) {
    [Console]::Error.WriteLine("端口必须在 1024..65535 之间：$Port")
    exit 1
}

$ruleName = "一起听-局域网点歌-$Port"

# 先删同名旧规则，保证幂等（换端口后旧规则不会残留）
netsh advfirewall firewall delete rule name="$ruleName" | Out-Null

# profile=private,domain：只在私网和域网络放行，公共网络（咖啡厅 WiFi）不开
netsh advfirewall firewall add rule `
    name="$ruleName" `
    dir=in `
    action=allow `
    protocol=TCP `
    localport=$Port `
    profile=private,domain `
    description="一起听桌面版手机扫码点歌访客入口" | Out-Null

if ($LASTEXITCODE -ne 0) {
    [Console]::Error.WriteLine("添加防火墙规则失败，请以管理员身份运行。exit=$LASTEXITCODE")
    exit 1
}

Write-Output "已放行 TCP $Port（专用网络/域网络）：$ruleName"
