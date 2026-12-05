# INR Stock v2

A clean rebuild of the INR inventory system. Same platform as the original: a Google Sheet as the database, Google Apps Script as the server, and a web app that works on desktop and phone.

Menus:

| Menu | Pages |
|---|---|
| หน้าแรก | KPIs, ติดตาม (quotas, loans, maintenance due, deliveries due) |
| บันทึกเคส | บันทึกเคส (procedures and staff are multi-select dropdowns; devices with a substitution quota let you pick which piece is used), ประวัติเคส |
| คลังเวชภัณฑ์ | Stock list (Filter / ค่าเริ่มต้น) |
| รับ / จ่าย / โอน | Pop-ups for รับเข้า, จ่ายออก, โอนระหว่างคลัง (type to search items) and movement history |
| กระทบยอด | นับสต็อก (คลัง INR and คลังปลีก together), ตรวจยอด HO |
| แลก / ยืม | ของทดแทน, คลังสำรอง, แลกกับบริษัท, ยืม / ให้ยืม (item pickers can add a new item with +) |
| จัดซื้อ | E-Bidding, สัญญา, PO, ซื้อเฉพาะ, รับของ (receiving → stock in) |
| ครุภัณฑ์ | Assets, maintenance log, damage/restore, QR sticker 75×35 mm, QR scan |
| สถิติ | ภาพรวม, หัตถการ, การวินิจฉัย, อุปกรณ์ (with value), Stroke, สารทึบรังสี, เวร, บุคลากร, มูลค่าคลัง |
| ตั้งค่า | Lists, staff, groups, passcodes, connection. Opens without a passcode |

Phone bottom bar: หน้าแรก · บันทึกเคส · คลังเวชภัณฑ์ · รับ/จ่าย/โอน · เมนู.

## Files

| File | What it is |
|---|---|
| `index.html` | The app page |
| `app.js` | The whole web app in one file (it already contains a copy of `Code.js`) |
| `styles.css` | Look and layout (desktop and mobile) |
| `Code.js` | The server code. Paste it into Apps Script as `Code.gs`. It does not need to be on GitHub |
| `manifest.json` | Lets phones add the app to the home screen |
| `supabase-setup.sql` | Creates the Supabase table and security rules (run once) |

## 0. Online database (Supabase) — recommended

Since v3 the app can keep its data in Supabase instead of the Google Sheet. Saves show in well under a second and every device sees changes from the others within about 5 seconds. All rules still run from the same `Code.js`.

1. supabase.com → sign in → **New project** (region: Southeast Asia (Singapore)).
2. **SQL Editor → New query** → paste all of `supabase-setup.sql` → **Run**. (Safe to run again after an update: it adds what is missing.)
3. (v3.2: no login.) Since 2026-12-05 the app opens without a login screen: the database and photo bucket accept the publishable key alone (see `supabase-setup.sql`). Anyone who has the website address can read and change the data.
4. **Project Settings → API**: copy the *Project URL* and the *anon / publishable* key. Put them in `DEFAULT_SB_URL` / `DEFAULT_SB_KEY` at the top of `src/app-ui.js` and run `build.py`, or paste them in the app under ตั้งค่า → เชื่อมต่อ (that only sets up the one device).
5. Open the app, sign in, then ตั้งค่า → เชื่อมต่อ → **นำเข้าจาก Google Sheet** to copy the current sheet data across (passcodes stay the same).

Only signed-in users can read or write the data. A free Supabase project pauses after a week with no use. Open the Supabase dashboard to restart it.

### Photos and PDFs (v3.1)
Asset photos, damage photos and maintenance attachments go to the private Storage bucket `inr-files` (created by `supabase-setup.sql`; only signed-in users can see them). Rows keep only the path, as `sb:asset/2026/ASSET_….jpg`, and the app shows them through links that last 12 hours. A photo saved while offline stays inside the row until the next time the app opens online, then it is moved to Storage on its own. Photos saved before v3.1 are moved the same way.

### Google Sheet backup (v3.1)
The website reads and writes only Supabase. The Apps Script copies every table that changed into the Google Sheet every 10 minutes, so the Sheet is a full backup.
1. Apps Script editor: replace `Code.js` with the new one → Save.
2. Choose the function **installBackup** → **Run** → allow the permissions (it needs *external requests* and *triggers*). This starts the 10-minute timer.
3. **Deploy → Manage deployments → Edit → Version: New version → Deploy** (same /exec URL).
4. In the app: ตั้งค่า → รหัส → **สำรองไป Google Sheet → ตั้งค่า**: enter the settings passcode. The first full copy runs at once.

The card shows the time of the last copy and any error. Tables are rewritten whole on each copy, so edits made directly in the Sheet are overwritten. **นำเข้าจาก Google Sheet** works as a restore from this backup.

## 1. Demo mode

The app opens on your Google Sheet by default. To look around with sample data instead, open ตั้งค่า → เชื่อมต่อ → *ใช้ข้อมูลตัวอย่าง*. Demo data is stored only in that browser and never touches the sheet. ตั้งค่า → เชื่อมต่อ → *รีเซ็ตข้อมูลตัวอย่าง* starts over.

Default passcodes in demo and on a new sheet: **0000** (needed only to change passcodes), deletes **1234**.

## 2. Your Google Sheet (already set as the default)

The app now connects by default to the INR spreadsheet and the web app URL you gave (`DEFAULT_API_URL` in `app.js`, `DEFAULT_SPREADSHEET_ID` in `Code.js`). To make it work:

1. Open the Apps Script project that the web app URL belongs to. Replace everything in `Code.gs` with the whole of `Code.js`. Save.
2. **Deploy → Manage deployments → Edit (pencil) → Version: New version → Deploy.** Approve the permissions (Sheets and Drive). The URL stays the same.
3. Open the app. On the first load it creates all the tabs, passcodes and dropdown lists in the empty sheet by itself.
4. Go to **ตั้งค่า → เจ้าหน้าที่** and add staff first (every form asks who is recording), then add items in **คลังเวชภัณฑ์**.

Saving is instant: the app applies the change on screen right away (in well under a second) and writes it to the Google Sheet in the background. The refresh icon at the top turns amber while that write is still going, and if the sheet rejects it you get a red message and the page reloads the sheet's data. Deletes, new items and anything that needs a passcode still wait for the sheet (usually 1–3 seconds, which is Apps Script's own speed).

If a page ever cannot be shown, the app now says why (for example an old Code.js on the server) instead of staying blank.

To try without touching the sheet: ตั้งค่า → เชื่อมต่อ → *ใช้ข้อมูลตัวอย่าง*.

## 2b. Connect a different Google Sheet



> Test on a **copy** of your current spreadsheet first (File → Make a copy). The sheet layouts are the same as the original system, so v2 reads your existing items, history, groups, staff and lists. v2 now updates Substitution Quotas the same way, but still try it on a copy before switching the live sheet.

1. Open the spreadsheet → **Extensions → Apps Script**.
2. Delete what is in `Code.gs` and paste in the whole of `Code.js`. Save.
3. In the function menu choose **setup** and click **Run** (approve the permissions, including Google Drive, used for asset photos and files). It creates any missing tabs, including `Inventory` and the round 2 tabs, and seeds passcodes and dropdown lists if empty. It never deletes data.
   - Asset uploads go to a Drive folder called "INR Assets" (created automatically). To use your own folder, set the script property `ASSET_DRIVE_FOLDER_ID` (Project Settings → Script properties).
4. **Deploy → New deployment → Web app**: *Execute as* **Me**, *Who has access* **Anyone**. Copy the URL ending in `/exec`.
5. Open the app → **ตั้งค่า → เชื่อมต่อ**, paste the URL, click **ทดสอบ**, then **เชื่อมต่อ**.
   - To make it the default for everyone, put the URL in `DEFAULT_API_URL` near the top of `app.js`.
6. After any later change to `Code.gs` (including this update): paste the new `Code.js`, run **setup** again, then **Deploy → Manage deployments → Edit → Version: New version → Deploy**. The URL stays the same.

Optional: run `installKeepWarmTrigger` once to reduce slow first loads.

## 3. Publish the web app (GitHub Pages)

Upload `index.html`, `app.js`, `styles.css`, `manifest.json` to the GitHub repository (replace the old ones) → **Settings → Pages → Deploy from branch → main / root**. On iPhone open the page in Safari → Share → *Add to Home Screen*.

## What is fixed compared with the original

- Passcodes are checked on the server and can be changed in **ตั้งค่า → รหัส** (the original compared against a code written in the browser).
- Thai-only interface. The person recording is chosen on each form (stock, count, HO) and the last choice is remembered.
- `setup` creates the `Inventory` tab on a new sheet.
- An item that already has movements or cases cannot be deleted (it would leave history without a name). Adjust it to 0 instead.
- Editing a case keeps the contrast volume and records the edit as a new transaction (the old one is marked deleted, as before).

- Deletes in แลก/ยืม, ครุภัณฑ์ and จัดซื้อ are soft deletes (marked DELETED) and need the delete passcode. Records already used (e.g. a contract with POs, a received PO) cannot be cancelled or deleted.
- Receiving must be allocated exactly to the document quantity before it posts Stock In.

## QR stickers and scanning

ครุภัณฑ์ → open an asset → QR prints a 75×35 mm sticker. The scan button uses the camera; it needs the page over HTTPS (GitHub Pages is fine) or a phone. You can always type the asset ID instead.

## Sheet tabs used

`Inventory`, `Raw_data`, `Groups`, `Others`, `User`, `Settings`, `Announcements`, `Exchange_Quotas`, `Consignment_Hold`, `Loans_Transfers`, `Assets`, `EBidding`, `Contracts`, `Contract_PO`, `Specific_Purchase`, `Receiving` (same columns as the original handover document).
