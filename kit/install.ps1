# Silence Cut Kit installer. Safe to run again: every step checks before it acts.
#
#   -Check    report what is / is not ready and change nothing (dry run)
#   -Nvidia   also install the CUDA libraries (NVIDIA cards only; off by default)
#   -Yes      never ask, assume yes to the Python/ffmpeg install prompts
#
# Everything it writes lives in two places: this kit folder, and the current user's own
# Adobe CEP + registry settings. It never touches another user or anything system-wide.
param(
  [switch]$Check,
  [switch]$Nvidia,
  [switch]$Yes
)

$ErrorActionPreference = 'Stop'
$KIT    = $PSScriptRoot
$PANEL  = Join-Path $KIT 'panel'
$DEVCUT = Join-Path $KIT 'dev-cut'
$VENV   = Join-Path $DEVCUT '.venv'
$PY     = Join-Path $VENV 'Scripts\python.exe'
$LOG    = Join-Path $KIT 'install-log.txt'

# CSXS.9 is what Premiere Pro 2019 uses. The manifest allows PPRO up to 99.9, so a newer
# Premiere can load this panel too — but it reads its OWN CSXS key, and an unset key means
# it silently refuses an unsigned panel. Setting 9..12 costs nothing and saves that puzzle.
$CSXS = 9, 10, 11, 12

function Log($m) {
  $line = '[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss'), $m
  Add-Content -Path $LOG -Value $line -Encoding utf8
}
function Say($m)  { Write-Host $m;            Log $m }
function Ok($m)   { Write-Host "  [OK] $m" -ForegroundColor Green;  Log "OK: $m" }
function Warn($m) { Write-Host "  [!] $m"  -ForegroundColor Yellow; Log "WARN: $m" }
function Bad($m)  { Write-Host "  [X] $m"  -ForegroundColor Red;    Log "FAIL: $m" }

function Ask($question) {
  if ($Yes) { return $true }
  $a = Read-Host "$question [Y/n]"
  return ($a -eq '' -or $a -match '^[yY]')
}

function Have($exe) {
  $c = Get-Command $exe -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  return $null
}

# winget is how Windows 10/11 installs things without a browser trip. Missing on older
# builds, in which case we fall back to telling the user where to click.
function WingetInstall($id, $humanName, $downloadPage) {
  if (-not (Have 'winget')) {
    Bad "ไม่พบ winget บนเครื่องนี้ ติดตั้ง $humanName เองก่อน แล้วรัน install.bat อีกครั้ง"
    Say "    ดาวน์โหลด: $downloadPage"
    return $false
  }
  if (-not (Ask "    ติดตั้ง $humanName ให้อัตโนมัติเลยไหม")) {
    Say "    ข้ามไว้ก่อน — ติดตั้ง $humanName เองแล้วรัน install.bat อีกครั้ง ($downloadPage)"
    return $false
  }
  Say "    กำลังติดตั้ง $humanName ..."
  winget install --id $id -e --accept-source-agreements --accept-package-agreements --silent
  return ($LASTEXITCODE -eq 0)
}

Say ''
Say '==============================================='
Say '  Silence Cut Kit - ติดตั้ง'
if ($Check) { Say '  (โหมดตรวจสอบ: ไม่เปลี่ยนแปลงอะไรทั้งสิ้น)' }
Say '==============================================='
Log "kit=$KIT check=$Check nvidia=$Nvidia"

try {

  # ---------------------------------------------------------------- 0. kit layout
  Say ''
  Say '[0/6] ตรวจไฟล์ในชุดติดตั้ง'
  foreach ($need in @($PANEL, $DEVCUT, (Join-Path $PANEL 'index.html'), (Join-Path $PANEL 'CSXS\manifest.xml'), (Join-Path $DEVCUT 'requirements.txt'), (Join-Path $PANEL 'fonts\NotoSansThai-Regular.ttf'), (Join-Path $PANEL 'face.py'))) {
    if (-not (Test-Path $need)) { throw "ไฟล์ในชุดติดตั้งไม่ครบ ขาด: $need  (แตกไฟล์ zip ใหม่อีกครั้ง)" }
  }
  Ok "ไฟล์ครบ ที่ $KIT"
  if ($KIT -match '[\u0E00-\u0E7F]') {
    Warn 'เส้นทางของชุดติดตั้งมีตัวอักษรไทย บางเครื่องมีปัญหา — ถ้าติดตั้งไม่ผ่าน ลองย้ายไปไว้ที่ C:\silence-cut-kit'
  }

  # ---------------------------------------------------------------- 1. Python
  Say ''
  Say '[1/6] ตรวจ Python (ต้อง 3.10 ขึ้นไป แนะนำ 3.12)'
  $pyExe = Have 'py'
  if (-not $pyExe) { $pyExe = Have 'python' }
  $pyVer = $null
  if ($pyExe) {
    try { $pyVer = (& $pyExe -3 -c "import sys;print('%d.%d.%d'%sys.version_info[:3])" 2>$null) } catch {}
    if (-not $pyVer) { try { $pyVer = (& $pyExe -c "import sys;print('%d.%d.%d'%sys.version_info[:3])" 2>$null) } catch {} }
  }
  if ($pyVer) {
    Ok "พบ Python $pyVer ที่ $pyExe"
    $parts = $pyVer.Split('.')
    if ([int]$parts[0] -lt 3 -or ([int]$parts[0] -eq 3 -and [int]$parts[1] -lt 10)) {
      throw "Python $pyVer เก่าเกินไป ต้อง 3.10 ขึ้นไป — ติดตั้ง Python 3.12 แล้วรัน install.bat อีกครั้ง"
    }
  } else {
    Bad 'ไม่พบ Python'
    if ($Check) { Say '    (โหมดตรวจสอบ: ข้ามการติดตั้ง)' }
    elseif (WingetInstall 'Python.Python.3.12' 'Python 3.12' 'https://www.python.org/downloads/') {
      throw 'ติดตั้ง Python แล้ว — ปิดหน้าต่างนี้ เปิดใหม่ แล้วรัน install.bat อีกครั้ง (Windows ต้องรีเฟรช PATH ก่อน)'
    } else {
      throw 'ยังไม่มี Python จึงติดตั้งต่อไม่ได้'
    }
  }

  # ---------------------------------------------------------------- 2. ffmpeg
  Say ''
  Say '[2/6] ตรวจ ffmpeg'
  $ff = Have 'ffmpeg'
  if ($ff) {
    Ok "พบ ffmpeg ที่ $ff"
  } else {
    Bad 'ไม่พบ ffmpeg (ใช้สำหรับอ่านเสียงและส่งออกวิดีโอ)'
    if ($Check) { Say '    (โหมดตรวจสอบ: ข้ามการติดตั้ง)' }
    elseif (WingetInstall 'Gyan.FFmpeg' 'ffmpeg' 'https://www.gyan.dev/ffmpeg/builds/') {
      throw 'ติดตั้ง ffmpeg แล้ว — ปิดหน้าต่างนี้ เปิดใหม่ แล้วรัน install.bat อีกครั้ง (Windows ต้องรีเฟรช PATH ก่อน)'
    } else {
      throw 'ยังไม่มี ffmpeg จึงติดตั้งต่อไม่ได้'
    }
  }

  # ---------------------------------------------------------------- 3. venv + libraries
  Say ''
  Say '[3/6] เตรียม Python ส่วนตัวของชุดนี้ (.venv) และติดตั้งไลบรารี'
  if ($Check) {
    if (Test-Path $PY) { Ok "มี .venv แล้วที่ $VENV" } else { Warn "ยังไม่มี .venv (จะถูกสร้างตอนติดตั้งจริง)" }
  } else {
    if (-not (Test-Path $PY)) {
      Say '    สร้าง .venv ...'
      & $pyExe -3 -m venv $VENV
      if (-not (Test-Path $PY)) { & $pyExe -m venv $VENV }
      if (-not (Test-Path $PY)) { throw "สร้าง .venv ไม่สำเร็จที่ $VENV" }
    }
    Ok ".venv พร้อมที่ $VENV"
    Say '    ติดตั้งไลบรารี (ครั้งแรกใช้เวลาหลายนาที) ...'
    & $PY -m pip install --upgrade pip --quiet
    & $PY -m pip install -r (Join-Path $DEVCUT 'requirements.txt')
    if ($LASTEXITCODE -ne 0) { throw 'ติดตั้งไลบรารีไม่สำเร็จ — ดูรายละเอียดใน install-log.txt และตรวจว่าต่อเน็ตอยู่' }
    Ok 'ไลบรารีครบ'
  }

  # ---------------------------------------------------------------- 4. Whisper model
  Say ''
  Say '[4/6] โมเดลถอดเสียงไทย Thaweewat/whisper-th-medium-ct2 (~1.5 GB)'
  if ($Check) {
    $snap = Join-Path $DEVCUT 'models\hub'
    if (Test-Path $snap) { Ok 'มีโฟลเดอร์โมเดลอยู่แล้ว' } else { Warn 'ยังไม่มีโมเดล (จะถูกดาวน์โหลดตอนติดตั้งจริง ต้องต่อเน็ต)' }
  } else {
    & $PY (Join-Path $KIT 'get_model.py')
    if ($LASTEXITCODE -ne 0) { throw 'ดาวน์โหลดโมเดลไม่สำเร็จ — ตรวจอินเทอร์เน็ตแล้วรัน install.bat อีกครั้ง (ของที่โหลดไปแล้วจะไม่โหลดซ้ำ)' }
    Ok 'โมเดลพร้อม'
  }

  # ---------------------------------------------------------------- 4b. optional NVIDIA
  if ($Nvidia) {
    Say ''
    Say '[4b] ไลบรารี CUDA สำหรับการ์ดจอ NVIDIA (ไม่ใช่ค่าเริ่มต้น)'
    if ($Check) {
      Warn 'โหมดตรวจสอบ: ข้าม'
    } else {
      & $PY -m pip install nvidia-cublas-cu12 nvidia-cudnn-cu12
      if ($LASTEXITCODE -ne 0) { Warn 'ติดตั้งไลบรารี CUDA ไม่สำเร็จ — แผงจะใช้ CPU แทนได้ตามปกติ' }
      else { Ok 'ไลบรารี CUDA พร้อม — เลือก "การ์ดจอ NVIDIA" ได้ในแท็บตกแต่ง > ตั้งค่า' }
    }
  }

  # ---------------------------------------------------------------- 5. tell the panel where the kit is
  Say ''
  Say '[5/6] บอกแผงว่าชุดติดตั้งอยู่ที่ไหน (devcut-path.txt)'
  $cfg = Join-Path $PANEL 'devcut-path.txt'
  if ($Check) {
    Say "    จะเขียน: $cfg  ->  $DEVCUT"
  } else {
    Set-Content -Path $cfg -Value $DEVCUT -Encoding utf8 -NoNewline
    Ok "ชี้ไปที่ $DEVCUT"
  }

  # ---------------------------------------------------------------- 6. CEP
  Say ''
  Say '[6/6] ติดตั้งแผงเข้า Premiere (CEP)'
  foreach ($v in $CSXS) {
    $key = "HKCU:\Software\Adobe\CSXS.$v"
    if ($Check) {
      $cur = (Get-ItemProperty -Path $key -Name PlayerDebugMode -ErrorAction SilentlyContinue).PlayerDebugMode
      if ($cur -eq '1') { Ok "CSXS.$v PlayerDebugMode = 1 อยู่แล้ว" } else { Warn "CSXS.$v PlayerDebugMode ยังไม่ได้ตั้ง (ค่าปัจจุบัน: '$cur')" }
    } else {
      if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
      New-ItemProperty -Path $key -Name PlayerDebugMode -Value 1 -PropertyType String -Force | Out-Null
    }
  }
  if (-not $Check) { Ok ("ตั้ง PlayerDebugMode = 1 ให้ CSXS " + ($CSXS -join ', ')) }

  $ext  = Join-Path $env:APPDATA 'Adobe\CEP\extensions'
  $link = Join-Path $ext 'silence-cut'
  if ($Check) {
    if (Test-Path $link) {
      $item = Get-Item $link -Force
      Ok ("มีอยู่แล้ว: $link -> " + $item.Target + " (ชนิด: " + $item.LinkType + ")")
    } else {
      Warn "ยังไม่ได้ติดตั้ง จะสร้าง: $link -> $PANEL"
    }
  } else {
    New-Item -ItemType Directory -Force $ext | Out-Null
    if (Test-Path $link) {
      $item = Get-Item $link -Force
      if ($item.LinkType -ne 'Junction') { throw "$link มีอยู่แล้วและไม่ใช่ลิงก์ที่สคริปต์นี้สร้าง ลบเองก่อนแล้วรันใหม่" }
      $item.Delete()   # removes only the link, never the folder it points at
    }
    New-Item -ItemType Junction -Path $link -Target $PANEL | Out-Null
    Ok "$link -> $PANEL"
  }

  Say ''
  if ($Check) {
    Say '==============================================='
    Say '  ตรวจสอบเสร็จ ไม่มีการเปลี่ยนแปลงใด ๆ'
    Say '==============================================='
  } else {
    Say '==============================================='
    Say '  ติดตั้งเสร็จแล้ว — ปิด Premiere Pro แล้วเปิดใหม่'
    Say '  จากนั้นเปิดแผงที่เมนู Window > Extensions > Silence Cut'
    Say '==============================================='
  }
  Say ''
  Say "บันทึกการติดตั้งอยู่ที่: $LOG"
  exit 0

} catch {
  Say ''
  Say '==============================================='
  Bad ("ติดตั้งไม่สำเร็จ: " + $_.Exception.Message)
  Say '==============================================='
  Say ''
  Say "รายละเอียดทั้งหมดอยู่ที่: $LOG"
  Say 'แก้ตามข้อความข้างบนแล้วรัน install.bat ได้อีกครั้ง ของที่ทำไปแล้วจะไม่ทำซ้ำ'
  Log ($_.Exception.ToString())
  exit 1
}
