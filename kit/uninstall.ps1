# Removes the Silence Cut panel from Premiere. Touches two things only: the link in the
# Adobe CEP extensions folder, and this user's PlayerDebugMode registry values.
#
# It deliberately leaves the kit folder alone — .venv, the 1.5 GB model and your settings
# all stay, so re-running install.bat later is quick instead of another full download.
# To remove those too, delete the kit folder yourself afterwards.
#
#   -Check       report what would be removed, change nothing
#   -KeepDebug   leave PlayerDebugMode alone (other Adobe panels may rely on it)
param(
  [switch]$Check,
  [switch]$KeepDebug
)

$ErrorActionPreference = 'Stop'
$CSXS = 9, 10, 11, 12

Write-Host ''
Write-Host '==============================================='
Write-Host '  Silence Cut Kit - ถอนการติดตั้ง'
if ($Check) { Write-Host '  (โหมดตรวจสอบ: ไม่เปลี่ยนแปลงอะไรทั้งสิ้น)' }
Write-Host '==============================================='
Write-Host ''

try {
  $link = Join-Path $env:APPDATA 'Adobe\CEP\extensions\silence-cut'
  if (Test-Path $link) {
    $item = Get-Item $link -Force
    if ($item.LinkType -ne 'Junction') {
      Write-Host "  [!] $link ไม่ใช่ลิงก์ที่ตัวติดตั้งสร้าง จึงไม่แตะ ลบเองถ้าต้องการ" -ForegroundColor Yellow
    } elseif ($Check) {
      Write-Host "  จะลบลิงก์: $link  (โฟลเดอร์ปลายทาง $($item.Target) ไม่ถูกลบ)"
    } else {
      $item.Delete()   # the link only; the kit folder it points at is untouched
      Write-Host "  [OK] ลบลิงก์แล้ว: $link" -ForegroundColor Green
    }
  } else {
    Write-Host '  [OK] ไม่มีลิงก์อยู่แล้ว (ถอนไปก่อนหน้านี้ หรือยังไม่เคยติดตั้ง)' -ForegroundColor Green
  }

  if ($KeepDebug) {
    Write-Host '  ข้าม PlayerDebugMode ตามที่สั่ง'
  } else {
    foreach ($v in $CSXS) {
      $key = "HKCU:\Software\Adobe\CSXS.$v"
      $cur = (Get-ItemProperty -Path $key -Name PlayerDebugMode -ErrorAction SilentlyContinue).PlayerDebugMode
      if ($null -eq $cur) { continue }
      if ($Check) {
        Write-Host "  จะลบค่า PlayerDebugMode ของ CSXS.$v (ตอนนี้ = $cur)"
      } else {
        Remove-ItemProperty -Path $key -Name PlayerDebugMode -ErrorAction SilentlyContinue
        Write-Host "  [OK] ลบ PlayerDebugMode ของ CSXS.$v แล้ว" -ForegroundColor Green
      }
    }
    Write-Host '  หมายเหตุ: ถ้าใช้แผง CEP ตัวอื่นที่ไม่ได้เซ็นชื่อ ให้รันด้วย -KeepDebug เพื่อไม่ให้แผงนั้นหยุดทำงาน'
  }

  Write-Host ''
  if ($Check) {
    Write-Host '  ตรวจสอบเสร็จ ไม่มีการเปลี่ยนแปลงใด ๆ'
  } else {
    Write-Host '  ถอนการติดตั้งเสร็จ — ปิด Premiere Pro แล้วเปิดใหม่'
    Write-Host '  โฟลเดอร์ชุดติดตั้งยังอยู่ครบ ลบเองได้ถ้าไม่ใช้แล้ว'
  }
  Write-Host ''
  exit 0

} catch {
  Write-Host ''
  Write-Host ("  [X] ถอนการติดตั้งไม่สำเร็จ: " + $_.Exception.Message) -ForegroundColor Red
  Write-Host ''
  exit 1
}
