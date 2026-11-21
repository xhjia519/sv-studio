param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Link,
    [string]$OutDir,
    [string]$OutFile,
    [string]$Referer,
    [string]$Api = "http://127.0.0.1:8080/api/sv.php",
    [double]$Delay = 1.0,
    [int]$Max = 0,
    [switch]$Force,
    [switch]$NoIndex
)

# sv_download.ps1 - 短视频解析 + 无水印下载（单条 / TXT 批量一体）
#
# 用法:
#   单条下载:   .\sv_download.ps1 "分享链接或视频直链" [-OutDir 目录] [-OutFile 文件名]
#   批量下载:   .\sv_download.ps1 "D:\tools\fav_xxx_收藏夹名.txt" [-OutDir 目录] [-Max 条数]
#
# TXT 格式（bili_fav_shortlinks.py 的输出均兼容）:
#   纯短链模式:        每行一条 https://b23.tv/BVxxx
#   --with-title 模式:  短链<TAB>标题<TAB>UP主
#
# 批量模式选项:
#   -Max N         本次最多下载 N 条（0=不限，建议先用小数字试跑）
#   -Delay 秒      每条间隔（默认 1 秒，防风控）
#   -Force         覆盖已存在的文件（默认跳过已下载的，中断后可直接重跑续传）
#   -NoIndex       文件名不加序号前缀（默认加"序号_标题"保持与 TXT 同序）

$ErrorActionPreference = 'Stop'
$UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36'
$ProgressPreference = 'SilentlyContinue'   # PS5.1 必关, 否则下载极慢

# ---------- 工具函数 ----------
function Clean-Name([string]$s) {
    $s = ($s -replace '[\\/:*?"<>|\r\n\t]+', '_').Trim('_')
    if ($s.Length -gt 60) { $s = $s.Substring(0, 60) }
    if (-not $s) { $s = 'video' }
    return $s
}

function Resolve-VideoUrl([string]$link) {
    # 输入分享链接 -> 调本地接口解析; 输入直链 -> 直接用。返回 @{url, title}
    $isDirect = ($link -match '\.(mp4|m4s|flv)(\?|$)') -or
                ($link -match 'bilivideo\.com|douyinvod|zjcdn|xhscdn|akamaized|tos-ocean')
    if ($isDirect) {
        return @{ url = $link; title = $null }
    }
    $apiUrl = "${Api}?url=" + [System.Uri]::EscapeDataString($link)
    $resp = Invoke-RestMethod -Uri $apiUrl -TimeoutSec 60
    if ($resp.code -ne 200) {
        throw "解析失败: $($resp.msg)"
    }
    if (-not $resp.data.url) {
        throw "无视频直链（可能是图集/实况内容）"
    }
    return @{ url = $resp.data.url; title = $resp.data.title }
}

function Get-Referer([string]$url, [string]$override) {
    if ($override) { return $override }
    if ($url -match 'bilivideo\.com|bilibili')     { return 'https://www.bilibili.com/' }
    elseif ($url -match 'douyin|douyinvod|zjcdn')  { return 'https://www.douyin.com/' }
    elseif ($url -match 'xhscdn|xiaohongshu')      { return 'https://www.xiaohongshu.com/' }
    elseif ($url -match 'kuaishou')                { return 'https://www.kuaishou.com/' }
    else                                           { return 'https://www.bilibili.com/' }
}

function Invoke-Download([string]$url, [string]$referer, [string]$outFile) {
    # 下载到 .part 临时名, 成功后重命名到位; 失败时 .part 留待下次覆盖写入, 无需清理
    $tmp = "$outFile.part"
    & curl.exe -sS -L --retry 3 --retry-delay 2 --connect-timeout 20 -A $UA -H "Referer: $referer" -o $tmp $url
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $tmp)) {
        throw "下载失败 (curl exit $LASTEXITCODE)"
    }
    $sz = (Get-Item $tmp).Length
    if ($sz -lt 10KB) {
        throw "文件只有 $sz 字节, 可能是错误响应而非视频"
    }
    Move-Item -LiteralPath $tmp -Destination $outFile -Force
    return $sz
}

# ---------- 输入识别: 本地 TXT 文件 = 批量模式 ----------
$Link = $Link.Trim('"', "'").Trim()

if (Test-Path $Link -PathType Leaf) {
    # ============ 批量模式 ============
    $txtFile = (Resolve-Path $Link).Path
    Write-Output "[批量] 读入列表: $txtFile"
    $rows = @()
    foreach ($line in (Get-Content $txtFile -Encoding UTF8)) {
        $line = $line.Trim()
        if (-not $line) { continue }
        $cols = $line -split "`t"
        if ($cols[0] -notmatch '^https?://') { continue }
        $rows += @{
            link  = $cols[0]
            title = if ($cols.Count -gt 1) { $cols[1] } else { '' }
            up    = if ($cols.Count -gt 2) { $cols[2] } else { '' }
        }
    }
    if ($rows.Count -eq 0) {
        Write-Error "TXT 里没有找到任何 http(s) 链接"
        exit 1
    }
    $total = if ($Max -gt 0 -and $Max -lt $rows.Count) { $Max } else { $rows.Count }
    if (-not $OutDir) { $OutDir = "D:\Downloads" }
    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
    $stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
    $errLog = Join-Path $OutDir "download_errors_$stamp.txt"

    Write-Output ("[批量] 共 {0} 条, 本次处理 {1} 条, 输出目录 {2}" -f $rows.Count, $total, $OutDir)
    Write-Output ("[批量] 每条间隔 {0} 秒, 已存在文件{1}" -f $Delay, $(if ($Force) { '将被覆盖' } else { '自动跳过' }))

    $ok = 0; $skip = 0; $fail = 0; $failList = @()
    for ($i = 0; $i -lt $total; $i++) {
        $row = $rows[$i]
        $no = $i + 1
        try {
            $r = Resolve-VideoUrl $row.link
            $title = if ($r.title) { $r.title } elseif ($row.title) { $row.title } else { 'video' }
            $prefix = if ($NoIndex) { '' } else { "{0:D4}_" -f $no }
            $outFile = Join-Path $OutDir ((Clean-Name ($prefix + $title)) + '.mp4')

            if ((Test-Path $outFile) -and (Get-Item $outFile).Length -gt 10KB -and -not $Force) {
                $skip++
                Write-Output ("  [{0}/{1}] 跳过(已存在): {2}" -f $no, $total, $title)
                continue
            }

            $ref = Get-Referer $r.url $Referer
            $sz = Invoke-Download $r.url $ref $outFile
            $ok++
            Write-Output ("  [{0}/{1}] 完成 {2} -> {3} MB" -f $no, $total, $title, [math]::Round($sz/1MB, 2))
        } catch {
            $fail++
            $msg = "[$no/$total] $($row.link) => $($_.Exception.Message)"
            $failList += $msg
            Write-Output ("  [失败] {0}" -f $msg)
        }
        if ($i -lt $total - 1) { Start-Sleep -Seconds $Delay }
    }

    if ($failList.Count -gt 0) {
        $failList | Set-Content -Path $errLog -Encoding UTF8
        Write-Output "失败清单: $errLog"
    }
    Write-Output "================================================"
    Write-Output ("[汇总] 成功 {0} / 跳过 {1} / 失败 {2}（本次处理 {3} 条）" -f $ok, $skip, $fail, $total)
    if ($total -lt $rows.Count) { Write-Output ("提示: 还有 {0} 条未处理, 重跑同一命令会自动跳过已下载的, 从断点继续" -f ($rows.Count - $total)) }
    exit 0
}

# ============ 单条模式 ============
if ($Link -notmatch '^https?://') {
    Write-Error "参数应为分享链接、视频直链 URL 或 TXT 列表文件路径"
    exit 1
}

if (-not $OutDir) { $OutDir = "$env:USERPROFILE\Desktop" }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

Write-Output "[解析] $Link"
$r = Resolve-VideoUrl $Link
if ($r.title) { Write-Output "[解析] 标题: $($r.title)" }
$ref = Get-Referer $r.url $Referer
Write-Output "[下载] Referer: $ref"

if (-not $OutFile) {
    $name = if ($r.title) { $r.title } else { 'video' }
    $OutFile = Join-Path $OutDir ((Clean-Name $name) + '.mp4')
}

$sz = Invoke-Download $r.url $ref $OutFile
Write-Output "[完成] $OutFile ($([math]::Round($sz/1MB, 2)) MB)"
