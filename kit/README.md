# Silence Cut — แผงตัดต่ออัตโนมัติสำหรับ Premiere Pro

แผงเสริม (extension) สำหรับ Adobe Premiere Pro ที่ช่วยตัดช่วงเงียบ ถอดเสียงเป็นซับไทย
หาไฮไลต์ ทำคลิปแนวตั้ง ใส่เสียงประกอบ และเก็บกวาดไฟล์ขยะ ทุกอย่างทำงานในเครื่อง
ไม่ส่งไฟล์วิดีโอหรือเสียงออกไปที่ไหน

---

## สิ่งที่ต้องมีก่อน

| อะไร | รายละเอียด |
|---|---|
| ระบบปฏิบัติการ | Windows 10 หรือ 11 |
| Premiere Pro | รุ่น 2019 (13.x) ขึ้นไป |
| Python | 3.10 ขึ้นไป แนะนำ 3.12 — ตัวติดตั้งเสนอให้ติดตั้งอัตโนมัติถ้ายังไม่มี |
| ffmpeg | ตัวติดตั้งเสนอให้ติดตั้งอัตโนมัติถ้ายังไม่มี |
| พื้นที่ว่าง | ประมาณ **3 GB** (โมเดลถอดเสียง 1.5 GB + ไลบรารี Python ประมาณ 1 GB + ตัวแผง) |
| อินเทอร์เน็ต | ต้องต่อเน็ต**เฉพาะตอนติดตั้งครั้งแรก** หลังจากนั้นใช้งานออฟไลน์ได้ทั้งหมด |

การ์ดจอไม่จำเป็น ทุกอย่างทำงานบน CPU ได้ (ดูหัวข้อ "การ์ดจอ" ด้านล่าง)

---

## ติดตั้ง

1. แตกไฟล์ zip ไว้ในที่ที่**จะไม่ย้ายอีก** เช่น `C:\silence-cut-kit`
   (ตัวติดตั้งผูกแผงไว้กับตำแหน่งนี้ ถ้าย้ายโฟลเดอร์ทีหลังต้องรัน `install.bat` ใหม่)
2. **ปิด Premiere Pro ให้สนิท**
3. ดับเบิลคลิก **`install.bat`**
4. ทำตามที่หน้าต่างบอก ครั้งแรกใช้เวลาหลายนาทีเพราะต้องโหลดโมเดล 1.5 GB
5. เปิด Premiere Pro แล้วไปที่เมนู **Window → Extensions → Silence Cut**

ถ้าตัวติดตั้งบอกให้ติดตั้ง Python หรือ ffmpeg แล้วให้เปิดหน้าต่างใหม่ ให้**ปิดหน้าต่างนั้นแล้วดับเบิลคลิก
`install.bat` อีกครั้ง** — Windows ต้องรีเฟรชค่า PATH ก่อนถึงจะเห็นโปรแกรมที่เพิ่งติดตั้ง

รัน `install.bat` ซ้ำกี่ครั้งก็ได้ ของที่ทำไปแล้วจะไม่ทำซ้ำ โมเดลที่โหลดแล้วจะไม่โหลดใหม่

### อยากดูก่อนว่าจะเกิดอะไรขึ้น

เปิด PowerShell ในโฟลเดอร์นี้แล้วสั่ง

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Check
```

จะรายงานว่าอะไรพร้อมหรือยังไม่พร้อม โดย**ไม่เปลี่ยนแปลงอะไรเลย**

---

## แต่ละฟีเจอร์ใช้อะไร และตัวติดตั้งจัดให้ครบแล้วแค่ไหน

ติดตั้งเสร็จแล้วใช้ได้ทุกฟีเจอร์ทันที ไม่ต้องโหลดอะไรเพิ่ม ยกเว้นสองข้อที่ระบุไว้ด้านล่าง

| ฟีเจอร์ | ใช้อะไร | ตัวติดตั้งจัดให้ |
|---|---|---|
| **ตัดเงียบ** | ffmpeg (อ่านระดับเสียง) | ✅ ตรวจ/ติดตั้ง ffmpeg |
| **ถอดเสียง + ซับไทย** | Python, faster-whisper, โมเดล Thaweewat/whisper-th-medium-ct2, pythainlp (ตัดคำไทยไม่ให้ขาดกลางคำ), ฟอนต์ | ✅ ครบ — ฟอนต์ **Noto Sans Thai** และ **TH Sarabun New** แถมมาใน `panel\fonts\` ไม่ต้องติดตั้งลงเครื่อง |
| **ไฮไลต์** | บทถอดเสียง + ffmpeg | ✅ ครบ (ใช้ร่วมกับการถอดเสียง) |
| **คลิปแนวตั้ง + จับใบหน้า** | opencv-python-headless | ✅ ครบ — ไฟล์โมเดลจับใบหน้า (haarcascade) ติดมากับแพ็กเกจเอง ไม่ต้องโหลดเพิ่ม |
| **แท็บเสียง (SFX)** | โฟลเดอร์ไฟล์เสียงของคุณเอง | ⚠️ **ไม่มีเสียงแถมมา** — เปิดแท็บเสียงแล้วกด "เลือกโฟลเดอร์เสียง" ชี้ไปที่โฟลเดอร์ `.wav/.mp3/.aif/.m4a/.ogg/.flac` ของคุณ ถ้ายังไม่เลือก แท็บจะว่างและบอกให้เลือก ไม่ error |
| **แท็บเสียง (หรี่เสียงเพลง)** | เพลงที่อยู่ในไทม์ไลน์อยู่แล้ว | ✅ ไม่ต้องเตรียมอะไร |
| **แท็บตกแต่ง (โลโก้ / ข้อความหัวเรื่อง / เพลง)** | ไฟล์โลโก้และเพลงของคุณเอง | ⚠️ เลือกไฟล์เองในแผง ถ้ายังไม่เลือกก็ไม่ error |
| **แท็บไฟล์ขยะ** | ไม่ใช้อะไรเพิ่ม | ✅ |
| **ตั้งค่าการ์ดจอ** | CPU ใช้ได้เลย · NVIDIA ต้องลงไลบรารี CUDA เพิ่ม | ✅ CPU พร้อมใช้ · NVIDIA ดูหัวข้อด้านล่าง |
| **ตัวช่วยเบื้องหลัง (daemon)** | เปิดเองที่ `127.0.0.1:8731` เมื่อแผงเรียกใช้ครั้งแรก | ✅ แผงเปิดให้เอง ไม่ต้องสั่งเอง ไม่ต้องเปิดพอร์ตไฟร์วอลล์ เพราะเชื่อมในเครื่องตัวเองเท่านั้น |

---

## การ์ดจอ (ตั้งค่าความเร็วการถอดเสียง)

ในแผงไปที่แท็บ **ตกแต่ง → ตั้งค่า** จะมีให้เลือกสองแบบ

- **CPU** — ค่าเริ่มต้น ใช้ได้กับทุกเครื่อง **รวมถึงการ์ดจอ AMD และ Intel**
- **การ์ดจอ NVIDIA (CUDA)** — เร็วขึ้นเฉพาะเครื่องที่มีการ์ด NVIDIA

**ทำไมการ์ด AMD ถึงเร่งไม่ได้** ตัวถอดเสียงที่ใช้ (faster-whisper) รองรับเฉพาะ CUDA ของ NVIDIA
เท่านั้น การ์ด AMD จึงไม่มีทางเร่งได้ และต้องเลือก CPU

**NVIDIA เร่งอะไรได้บ้าง** เร่งเฉพาะ**ขั้นถอดเสียง** (ซับและไฮไลต์) ส่วนการตัดเงียบและการวางคลิป
ลงไทม์ไลน์ไม่เร็วขึ้น เพราะถูกจำกัดด้วยความเร็วของ Premiere เอง

**ถ้าจะใช้ NVIDIA** ต้องติดตั้งไลบรารี CUDA เพิ่ม โดยรัน

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Nvidia
```

ถ้าเลือก NVIDIA ไว้แต่เครื่องใช้ไม่ได้ (ไม่มีการ์ด ไม่มีไลบรารี หรือ VRAM ไม่พอ)
แผงจะ**ถอยกลับไปใช้ CPU ให้เองอัตโนมัติ** แล้วขึ้นข้อความบอกเหตุผล งานไม่ล้มเหลว

---

## อัปเดตเป็นรุ่นใหม่

1. ปิด Premiere Pro
2. แตกไฟล์ zip รุ่นใหม่**ทับโฟลเดอร์เดิม**
3. ดับเบิลคลิก `install.bat` อีกครั้ง
4. เปิด Premiere ใหม่

`.venv` และโมเดลที่โหลดไว้แล้วจะถูกใช้ต่อ ไม่ต้องโหลดใหม่

เช็กว่าได้รุ่นใหม่จริงไหม: ดูที่มุมบนของแผงจะมีข้อความ `build ...` บอกรุ่นอยู่

---

## ถอนการติดตั้ง

ดับเบิลคลิก **`uninstall.bat`** — เอาแผงออกจาก Premiere และลบค่าที่ตั้งไว้ในรีจิสทรีเท่านั้น
**ไม่ลบโฟลเดอร์ชุดติดตั้ง** ถ้าต้องการพื้นที่คืน ให้ลบโฟลเดอร์นี้เองหลังถอนเสร็จ

ถ้าใช้แผง CEP ตัวอื่นที่ไม่ได้เซ็นชื่ออยู่ด้วย ให้ถอนแบบไม่แตะค่ารีจิสทรี

```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1 -KeepDebug
```

---

## แก้ปัญหา

**บันทึกการติดตั้งอยู่ที่ `install-log.txt` ในโฟลเดอร์นี้** ถ้าติดตั้งไม่ผ่าน ส่งไฟล์นี้มาให้ดูได้

| อาการ | วิธีแก้ |
|---|---|
| ไม่เห็น Silence Cut ในเมนู Window → Extensions | ปิด Premiere ให้สนิทแล้วเปิดใหม่ · ถ้ายังไม่เห็น รัน `install.bat` ซ้ำแล้วดูว่าขั้นที่ 6 ผ่านไหม |
| แผงเปิดมาแต่ว่างเปล่า / ค้าง | ปิดแผงแล้วเปิดใหม่จากเมนู Window |
| แผงบอกว่า "ไม่พบ Python ของ Dev-Cut" | รัน `install.bat` ซ้ำ มันจะเขียน `panel\devcut-path.txt` ให้ใหม่เอง |
| ย้ายโฟลเดอร์ชุดติดตั้งแล้วแผงพัง | รัน `install.bat` ซ้ำที่ตำแหน่งใหม่ |
| ติดตั้งแล้วบอกว่าไม่พบ ffmpeg ทั้งที่เพิ่งติดตั้ง | ปิดหน้าต่างแล้วรัน `install.bat` ใหม่ (PATH ยังไม่รีเฟรช) |
| แท็บเสียงว่างเปล่า | ยังไม่ได้เลือกโฟลเดอร์เสียง — กดปุ่ม "เลือกโฟลเดอร์เสียง" (ชุดนี้ไม่มีไฟล์เสียงแถมมา) |
| ถอดเสียงช้ามาก | ปกติบน CPU · ดูหัวข้อ "การ์ดจอ" ว่าเครื่องเร่งได้ไหม |
| ขึ้นว่าใช้การ์ดจอ NVIDIA ไม่ได้ จึงใช้ CPU แทน | ไม่ใช่ความผิดพลาด งานยังเสร็จปกติ · ถ้าอยากใช้การ์ดจริง รัน `install.ps1 -Nvidia` |
| ตัวติดตั้งบอกว่าไม่พบ winget | ติดตั้ง Python 3.12 และ ffmpeg เองจากเว็บทางการ แล้วรัน `install.bat` ใหม่ |

เปิดเครื่องมือนักพัฒนาของแผงได้ที่ `http://localhost:8088` ขณะ Premiere เปิดอยู่ (สำหรับคนที่อ่าน error เป็น)

---

## มีอะไรอยู่ในชุดนี้

```
install.bat / uninstall.bat    ← ดับเบิลคลิกอันนี้
install.ps1 / uninstall.ps1    สคริปต์จริงที่ .bat เรียก
get_model.py                   ตัวโหลดโมเดลถอดเสียง
README.md                      ไฟล์นี้
สนใจพัฒนาฟีเจอร์อื่นๆ ติดต่อได้.txt   ช่องทางติดต่อผู้พัฒนา
panel\                         ตัวแผง (รวมฟอนต์ไทยใน panel\fonts\)
dev-cut\                       ที่อยู่ของ Python (.venv) และโมเดล ที่ตัวติดตั้งจะสร้างขึ้น
  LICENSE                      ← สัญญาอนุญาต
  THIRD_PARTY.md               ส่วนประกอบโอเพนซอร์สที่เรียกใช้
  requirements.txt             รายการไลบรารี Python
```

---

## English (short)

**What it is.** A Premiere Pro panel that cuts silences, transcribes Thai speech to subtitles,
finds highlights, makes vertical clips with face-aware framing, places sound effects, ducks
music and cleans up its own leftover files. Everything runs locally — no video or audio ever
leaves the machine.

**Requirements.** Windows 10/11 · Premiere Pro 2019 (13.x) or newer · Python 3.10+ (3.12
recommended) · ffmpeg · about 3 GB free disk · internet for the first install only.

**Install.** Unzip somewhere permanent, close Premiere, double-click `install.bat`, follow the
prompts, then reopen Premiere and go to **Window → Extensions → Silence Cut**. Running it
again is safe and skips whatever is already done. Use `install.ps1 -Check` for a dry run that
changes nothing.

**What the installer covers.** Python environment, faster-whisper, the Thai Whisper model,
pythainlp, OpenCV for face detection (its cascade file ships inside the package), the CEP
extension link and the registry flag an unsigned panel needs. Thai fonts (Noto Sans Thai and
TH Sarabun New) are bundled in `panel\fonts\` and are not installed system-wide. The helper
daemon starts itself on `127.0.0.1:8731` when the panel first needs it. **Not included:** sound
effect files — point the Audio tab at your own folder; the tab is simply empty until you do.

**GPU.** Transcription runs on CPU by default and works on every machine, AMD and Intel
graphics included — faster-whisper supports NVIDIA CUDA only, so an AMD card cannot speed it
up. NVIDIA only accelerates transcription, not the silence cutting or timeline work, which are
limited by Premiere itself. For NVIDIA, run `install.ps1 -Nvidia`; if CUDA cannot load or
fails mid-run, the panel falls back to CPU automatically and says so.

**Uninstall.** `uninstall.bat` removes the Premiere extension link and the registry setting
only. Add `-KeepDebug` if other unsigned CEP panels rely on `PlayerDebugMode`.

**Trouble?** Read `install-log.txt` in this folder.

---

## ติดต่อผู้พัฒนา

อยากได้ฟีเจอร์เพิ่ม อยากให้ปรับให้เข้ากับงานของคุณ หรือติดปัญหาการใช้งาน
ดูไฟล์ **`สนใจพัฒนาฟีเจอร์อื่นๆ ติดต่อได้.txt`** ในโฟลเดอร์นี้
หรือกดที่ชื่อ **DEV PATIPAN** บนหัวแผงเพื่อเปิดเฟซบุ๊กได้เลย

---

## สัญญาอนุญาต

ซอฟต์แวร์นี้**อยู่ระหว่างการพัฒนา ยังไม่ใช่รุ่นสมบูรณ์** และ**ห้ามแจกจ่ายหรือส่งต่อให้ผู้อื่น**
ไม่ว่าทั้งหมดหรือบางส่วน ลิขสิทธิ์เป็นของ **DEV PATIPAN**

This software is under active development and may not be redistributed or passed on to
anyone else, in whole or in part. Copyright belongs to DEV PATIPAN.

ฉบับเต็มอยู่ที่ `dev-cut\LICENSE` · ส่วนประกอบโอเพนซอร์สที่เรียกใช้อยู่ที่ `dev-cut\THIRD_PARTY.md`
