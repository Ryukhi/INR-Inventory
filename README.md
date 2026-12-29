# INR Inventory (INR Stock v2) — v4.5.1

The INR inventory web app for desktop and phone. Updated 2026-12-06.

- **Website:** GitHub Pages (`ryukhi.github.io/INR-Inventory`). It is the only thing users open.
- **Database:** Supabase (project `aehepitzbpfgvcceyenz`, table `inr_rows`). The website reads and writes only here. A save shows up in under a second, and other devices see it within about 5 seconds.
- **Backup:** the Google Sheet "INR Stock v2". Apps Script copies every changed table from Supabase into the Sheet every 10 minutes. The Sheet is a copy only: edits made directly in the Sheet are overwritten.
- **No login.** Anyone who has the website address can read and change the data (including patient HN). Keep the link inside the team.

## Files

| File | What it is | Goes to |
|---|---|---|
| `index.html` | The app page | GitHub |
| `app.js` | The whole app in one file (about 400 KB; it already contains `Code.js`) | GitHub |
| `styles.css` | Look and layout (light/dark, desktop/phone) | GitHub |
| `manifest.json` | Makes the website installable on a phone home screen ("Add to Home Screen"): app name, icon, colours. It rarely changes, so upload it once | GitHub |
| `Code.js` | The rules engine and the Sheet backup script | Apps Script (as `Code.gs`) |
| `supabase-setup.sql` | Creates the Supabase table, photo bucket and access rules | Supabase SQL Editor (once) |
| `supabase-open-access.sql` | The no-login access rules | Supabase SQL Editor (once) |
| `dark-theme-lab.html` | Colour tool used to choose the theme. Not part of the app | Nothing |

## Updating the website (every new version)

1. GitHub → repository **INR-Inventory** → **Add file → Upload files**.
2. Drag in `index.html`, `app.js` and `styles.css` from this folder → **Commit changes**.
3. Wait 1–2 minutes, then open the app and press **Ctrl+Shift+R** (desktop) or reload (phone).

**Do not copy and paste the text of `app.js`** into GitHub's editor or from a file preview. The file is too big, so the paste gets cut off, and the app then stays on the loading spinner. Always upload the file itself. The uploaded `app.js` on GitHub should be about 400 KB.

The version number is in the header comment of `app.js` and in `?v=` inside `index.html`. Each new version changes it, so browsers load the new files instead of old cached ones.

## Updating Apps Script (only when `Code.js` changes)

1. Google Sheet → **Extensions → Apps Script** → replace everything in `Code.gs` with `Code.js` → Save.
2. **Deploy → Manage deployments → Edit (pencil) → Version: New version → Deploy.** The /exec address stays the same.

## Google Sheet backup (set up 2026-12-06)

Already on. To set it up again (for example on a new Sheet):
1. Paste `Code.js` into Apps Script as above.
2. Choose the function **installBackup** → **Run** → allow the permissions. This starts the 10-minute timer.
3. Deploy a new version (as above).
4. In the app: **ตั้งค่า → รหัส → สำรองไป Google Sheet → ตั้งค่า** → enter the settings passcode → **เปิดใช้**. The first full copy runs at once.

The same card shows the time of the last copy and has **สำรองตอนนี้** for an immediate copy.

## Data imported from "Import item.xlsx"

- **2026-12-05, Sheet1 (items):** 398 items with stock, 18 categories, and 23 groups made from shared HO IDs. Summary rows (รวม Axium, รวม Target, Neuroform atlas all size, Solitaire+Rebar set) were skipped. The recorder is "นำเข้า Excel".
- **2026-12-06, Sheet2–4 (history):** 372 cases (Feb–5 Dec 2026), 202 stock-in rows and 34 stock-out rows. Monthly usage matches the file's statistics sheet exactly. The opening balance is dated 2026-02-03 and worked out backwards, so today's stock still equals the file. Staff Duke, Praew, Ryu, Pal and Pueng were added, along with the file's diseases and procedures.
- The 4 cases that list "Solitaire+Rebar set" without a size were recorded as Solitaire stent set 3x20, with a note on each case.
- Imported rows have IDs that start with `ADD-IMP-`, `RCV-IMP-`, `ADJ-IMP-`, `USE-IMP-` or `TRF-IMP-`.

## Menus

| Menu | Pages |
|---|---|
| หน้าแรก | KPIs, announcements, items running low, contrast media, diagnosis chart, procedures this month, follow-ups |
| บันทึกเคส | บันทึกเคส, ประวัติเคส |
| คลังเวชภัณฑ์ | Stock list with category chips |
| รับ / จ่าย / โอน | Stock in, stock out, transfer between stores, movement history |
| กระทบยอด | INR Stock (count คลัง INR / คลังปลีก / คลังสำรอง), HO Stock (HO check) |
| แลก / ยืม | ของทดแทน, คลังสำรอง (รับฝาก + แลกกับบริษัท), ยืม / ให้ยืม |
| จัดซื้อ | E-Bidding, contracts, PO, special purchase, receiving |
| ครุภัณฑ์ | Assets, maintenance, QR stickers (75×35 mm) and QR scan |
| สถิติ | Overview, procedures, diagnosis, devices, contrast, shifts, staff, stock value |
| ตั้งค่า | Lists, staff, groups, passcodes, backup |

On a phone, the bottom bar holds หน้าแรก · บันทึกเคส · คลังเวชภัณฑ์ · รับ/จ่าย/โอน · เมนู.

## Passcodes

The passcodes are kept in the Supabase `Settings` rows and can be changed in **ตั้งค่า → รหัส**. Ryu has them. They are not written in this file.

## Version history (short)

- **4.7.0** (2026-12-29): company deposits (รับฝาก) are linked to cases.
  - บันทึกเคส: a คลังสำรอง line names the deposit it comes from (chosen by the user when there are several).
  - คลังสำรอง: used pieces go to ค้างแลก and are exchanged later, 1:1, with any item from คลัง INR or คลังปลีก. The exchanged item joins the deposit, so items left + ค้างแลก = quantity deposited.
  - คืนบริษัท takes out what is really left; blocked while something is ค้างแลก. Editing or deleting a case adjusts its exchanges.
  - Raw_data has a new last column, Hold Link. Paste the new Code.js into Apps Script so the Sheet backup copies it too.
- **4.6.2** (2026-12-29): the HN box in บันทึกเคส opens the full keyboard on phones, so letters and numbers can both be typed.
- **4.6.1** (2026-12-29): แลกกับบริษัท moved into the คลังสำรอง page (แลก button before รับฝาก, history below); the company name is optional.
- **4.6.0** (2026-12-29):
  - บันทึกเคส: each item is taken from คลังปลีก or คลังสำรอง (drop-down before the quantity left); the same item can be on two lines from different stores; the store is shown before the quantity, and stock is cut from that store. Contrast media unchanged (always คลังปลีก).
  - คลังเวชภัณฑ์: item detail (and group detail) shows every field.
  - กระทบยอด → HO Stock: HO Item ID column, tap to copy.
  - ยืม / ให้ยืม: a loan and its return history can be edited; its stock movements are replaced to match. Removing a return needs the แลก / ยืม passcode.
  - ของทดแทน: items and total are locked after creation; editing changes only which pieces are used and the note.
- **4.5.1** (2026-12-14): computer panels are back to the full page width (all the same width, centred); spare width is shared across columns, number columns centred; column moving, centred headers and resizing kept.
- **4.5.0** (2026-12-11): drag to reorder in ตั้งค่า (lists, items inside a group, saved at once); drag a table header to move a column (computer, saved per device); headers centred, tables flush with their frame; tables and their panels fit their data on the computer; กระทบยอด narrower and in คลังเวชภัณฑ์ order; light theme menu rail is white.
- **4.4.3** (2026-12-08): คลังเวชภัณฑ์ print = exactly the rows, columns and order on screen, headed "คลังเวชภัณฑ์ INR วันที่ …".
- **4.4.2** (2026-12-07): item pickers in every form (รับเข้า, จ่ายออก, โอน, แลก, ยืม, จัดซื้อ …) list items by the category order in ตั้งค่า, then A–Z.
- **4.4.1** (2026-12-07): case item picker shows only the current category header while scrolling; on the computer, date boxes are back to their pre-4.4.0 size.
- **4.4.0** (2026-12-06): Ryu's phone review, applied on desktop too.
  - หน้าแรก: only เคสวันนี้ / เคสเดือนนี้, then ประกาศ, สารทึบรังสี, ติดตาม, การวินิจฉัย, หัตถการ, เคสตามเวร (ใกล้หมด, ยอดติดลบ and the quick buttons removed).
  - บันทึกเคส: วันที่ + เวร and HN + การวินิจฉัย share rows; equal field heights; notes twice as tall; search 70% + หมวด; cart line = name | ml | qty | remove, substitute picker under the name, no คลังปลีก line.
  - ประวัติเคส / ความเคลื่อนไหว: From / To dates beside refresh + download; no trash button in movement history.
  - คลังเวชภัณฑ์: category is a typeable multi-select after search; green + icon replaces เพิ่มรายการ; item detail shows stores, then รวม + ยอด HO; ฟรี / เสียเงิน toggle; icon-only ลบ / รับเข้า / แก้ไข.
  - รับเข้า / จ่ายออก / โอน: ผู้บันทึก | วันที่ in one row; item rows รายการ | จำนวน | ลบ (7.5 : 2.5 : 1).
  - กระทบยอด: INR Stock and HO Stock are tables on the phone too.
  - แลกกับบริษัท button beside search; ปีงบ before search in จัดซื้อ; ครุภัณฑ์ scan beside search, filters + icons on one row.
  - iPhone date boxes are the same height as other fields.
- **4.3.4** (2026-12-06): บันทึกเคส → เลือกอุปกรณ์ lists every item (was capped at 150), in the same category-then-A–Z order as คลังเวชภัณฑ์, with category headers.
- **4.3.3** (2026-12-06): คลังเวชภัณฑ์ default sort follows the category order in ตั้งค่า, then A–Z inside each category; category rows use the same text size as items. Phone: category chips are one sideways-scrolling row; date filters sit side by side.
- **4.3.2** (2026-12-06): กระทบยอด tabs renamed to INR Stock / HO Stock. The phone bottom bar sits lower, like LINE.
- **4.3.1:** On กระทบยอด, ผู้บันทึก sits on the same row as the search box. "นับแล้ว … ช่อง" removed.
- **4.3.0:** Final light colours and a full function test.
- **4.0–4.2:** Icon-rail design, light/dark switch, motion, dark colours.
- **3.x:** Moved to Supabase, photos in Supabase Storage, Sheet backup, then no login.
